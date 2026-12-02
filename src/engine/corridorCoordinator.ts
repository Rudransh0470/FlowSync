import {
  AIActivityLogEntry,
  AdvancedCorridorPredictionNodeInput,
  AdvancedCorridorPredictionRequest,
  AdvancedCorridorPredictionResponse,
  AdvancedCorridorPredictionSnapshot,
  AnomalyEvaluationRequest,
  BackendEmergencyStatusSnapshot,
  BackendEmergencySyncRequest,
  BackendEmergencySyncResponse,
  BenchmarkConfigSpec,
  BenchmarkSuiteResult,
  CORRIDOR_BROADCAST_TARGET,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  CongestionForecast,
  CongestionStatus,
  CorridorAnomalySnapshot,
  CorridorCommunicationSnapshot,
  CorridorDemandPolicy,
  CorridorEmergencyPrioritySnapshot,
  CorridorEmergencyTrackingSnapshot,
  CorridorForecastSummary,
  CorridorGreenWaveSyncSummary,
  CorridorLinkState,
  CorridorLinkTelemetry,
  CorridorNodeTelemetry,
  CorridorOptimizationRequest,
  CorridorPlatoonSnapshot,
  CorridorSpillbackSnapshot,
  CorridorState,
  CorridorTransitRecord,
  Direction,
  DownstreamLinkCapacityEstimate,
  EmergencyPreemptionConfig,
  EmergencyTrackingConfig,
  ForecastRiskLevel,
  GreenWaveConfig,
  HistoricalAnalyticsSnapshot,
  HistoricalQueryFilter,
  HistoricalRecordBatchRequest,
  HistoricalSyncStatus,
  InteriorDemandMode,
  InternalVehicleRecord,
  IntersectionControllerState,
  LiveCorridorPerformanceTelemetry,
  OperatorEmergencyDispatchResult,
  OperatorEmergencyRequestInput,
  OptimizationDecision,
  OptimizationStrategy,
  PerformanceAnalyticsSnapshot,
  PerformanceSyncStatus,
  PlatoonDetectionConfig,
  SimulationConfig,
  SpillbackConfig,
  TrackedEmergencyVehicle,
  TrackedPlatoon,
} from '../types/traffic';
import { backendClient, BackendPredictionRequest } from '../services/backendClient';
import {
  CorridorMessageTransport,
  InMemoryCorridorCommunicationService,
  createCorridorMessage,
} from './corridorCommunication';
import { DepartureOutcome, IntersectionController } from './intersectionController';
import {
  DestinationCoordinationContext,
  GreenWaveCoordinator,
} from './greenWaveCoordinator';
import {
  CorridorEmergencyPriorityManager,
  EmergencyIntersectionContext,
} from './emergencyPreemption';
import { CorridorEmergencyTracker } from './emergencyTracker';
import { CorridorPlatoonTracker } from './platoonTracker';
import { CorridorSpillbackMonitor } from './spillbackProtection';
import { computeAdvancedCorridorPrediction, maxSpillbackRisk } from './corridorPrediction';
import { TrafficAnomalyManager } from './anomalyDetector';
import { HistoricalTrafficService } from './historicalTrafficService';
import {
  PerformanceAnalyticsService,
  buildIntersectionPerformanceReports,
  runMatchedStrategyBenchmarkSuite,
} from './performanceAnalytics';
import { maxRiskLevel } from './predictionEngine';
import { computeDirectionalQueueSlopes } from './predictiveOptimizer';

export interface CorridorLinkConfig {
  id: string;
  fromIntersectionId: string;
  toIntersectionId: string;
  fromDepartureDirection: Direction;
  toArrivalDirection: Direction;
  distanceMeters: number;
  nominalSpeedMps: number;
  congestionSlowdownFactor: number;
  continuationRate: number;
}

export interface CorridorCoordinatorOptions {
  corridorId?: string;
  config?: Partial<SimulationConfig>;
  linkDistanceMeters?: number;
  nominalSpeedMps?: number;
  congestionSlowdownFactor?: number;
  continuationRate?: number;
  enableReverseLinks?: boolean;
  interiorDemandMode?: InteriorDemandMode;
  interiorCorridorScale?: number;
  greenWaveEnabled?: boolean;
  greenWaveConfig?: Partial<Omit<GreenWaveConfig, 'enabled'>>;
  strategy?: OptimizationStrategy;
  communicationTransport?: CorridorMessageTransport;
  platoonConfig?: Partial<PlatoonDetectionConfig>;
  spillbackConfig?: Partial<SpillbackConfig>;
  enableSpillbackProtection?: boolean;
  emergencyTrackingConfig?: Partial<EmergencyTrackingConfig>;
  emergencyPreemptionConfig?: Partial<EmergencyPreemptionConfig>;
  enableCorridorEmergencyPreemption?: boolean;
  historyCollectionIntervalSec?: number;
  baseSeed?: number;
}

export interface DetectedPlatoon {
  linkId: string;
  fromIntersectionId: string;
  toIntersectionId: string;
  arrivalDirection: Direction;
  platoonSize: number;
  fixedPlatoonSize: number;
  earliestArrivalOffsetSec: number | null;
  latestArrivalOffsetSec: number | null;
  hasEmergency: boolean;
}

interface InternalCorridorLink {
  config: CorridorLinkConfig;
  adaptiveInTransit: CorridorTransitRecord[];
  fixedInTransit: CorridorTransitRecord[];
  recordedAdaptiveIds: Set<string>;
  deliveredAdaptiveIds: Set<string>;
  recordedFixedIds: Set<string>;
  deliveredFixedIds: Set<string>;
}

const DEFAULT_CORRIDOR_NODES = [
  {
    id: 'int-01',
    name: 'Main Street & 1st Avenue',
    arrivalSeed: 4242,
    role: 'Upstream',
  },
  {
    id: 'int-02',
    name: 'Main Street & Metropolitan Avenue',
    arrivalSeed: 5353,
    role: 'Middle',
  },
  {
    id: 'int-03',
    name: 'Main Street & 2nd Avenue',
    arrivalSeed: 6464,
    role: 'Downstream',
  },
] as const;

const DEFAULT_SCALE_BY_MODE: Record<InteriorDemandMode, number> = {
  full_local: 1.0,
  attenuated_corridor: 0.35,
  cross_street_only: 0.0,
};

/**
 * Deterministic 32-bit FNV-1a string hash mapped uniformly to [0, 1).
 * Avoids Math.random() so equivalent vehicle IDs in adaptive and fixed-time
 * modes always receive identical corridor continuation decisions.
 */
export function deterministicUnitHash(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 4294967296;
}

/**
 * Maximum retained per-link transit deduplication IDs once active buffer,
 * platoon, and emergency protections are preserved (AUD-03 bounded memory).
 */
export const MAX_LINK_TRANSIT_DEDUP_IDS = 128;

/**
 * Coordinates three independent IntersectionController instances along Main Street
 * (int-01 <-> int-02 <-> int-03) on a shared simulation clock with isolated
 * adaptive and fixed-time transit buffers, plus batched FastAPI optimization dispatch.
 */
export class CorridorCoordinator {
  public readonly corridorId: string;
  public corridorSecond: number = 0;
  public corridorEpoch: number = 0;
  public greenWaveEnabled: boolean = false;
  private greenWaveConfig: GreenWaveConfig;
  private activeCoordinatedNodes: string[] = [];

  // Batched Backend Integration State & Stage 4 Strategy Identity
  public useBackendOptimizer: boolean = true;
  public activeOptimizerSource: 'local' | 'backend' = 'local';
  private strategy: OptimizationStrategy = 'webster';
  private corridorStrategyVersion: number = 0;
  private corridorRequestSequence: number = 0;
  private activeCorridorRequestToken: number | null = null;
  private lastAcceptedCorridorDispatchSimSec: number = -1;
  private lastCorridorDispatchSimSec: number = -10;
  private isCorridorPredictionCallPending: boolean = false;
  private lastCorridorPredictionSimSec: number = -10;
  // Stage 6.3 Backend Emergency Synchronization State
  private emergencySyncSequence: number = 0;
  private activeEmergencySyncToken: number | null = null;
  private activeEmergencySyncRequestId: string | null = null;
  private lastEmergencySyncDispatchSimSec: number = -10;
  private lastAcceptedEmergencySyncSimSec: number = -1;
  private acceptedEmergencySyncRequestIds: Set<string> = new Set();
  // Stage 7.1 Advanced Corridor Prediction State
  private advancedPredSequence: number = 0;
  private activeAdvancedPredToken: number | null = null;
  private activeAdvancedPredRequestId: string | null = null;
  private lastAdvancedPredDispatchSimSec: number = -10;
  private lastAcceptedAdvancedPredSimSec: number = -1;
  private acceptedAdvancedPredRequestIds: Set<string> = new Set();
  private latestAdvancedPrediction: AdvancedCorridorPredictionSnapshot | null = null;
  // Stage 7.2 Intelligent Traffic Anomaly Detection State
  private readonly anomalyManager: TrafficAnomalyManager = new TrafficAnomalyManager();
  private anomalySequence: number = 0;
  private activeAnomalyToken: number | null = null;
  private activeAnomalyRequestId: string | null = null;
  private lastAnomalyDispatchSimSec: number = -10;
  private lastAcceptedAnomalySimSec: number = -1;
  private acceptedAnomalyRequestIds: Set<string> = new Set();
  private latestAnomalySnapshot: CorridorAnomalySnapshot | null = null;
  // Stage 7.3 Historical Traffic Analysis State (Strictly Read-Only Analytics)
  private readonly historicalService: HistoricalTrafficService;
  private historySyncSequence: number = 0;
  private activeHistoryToken: number | null = null;
  private activeHistoryRequestId: string | null = null;
  private lastAcceptedHistorySimSec: number = -1;
  private acceptedHistoryRequestIds: Set<string> = new Set();
  private historicalSyncStatus: HistoricalSyncStatus = 'fallback_local';
  private historicalLastBackendSyncSimSec: number | null = null;
  private historicalLastAcceptedReqId: string | null = null;
  private historicalStaleRejections: number = 0;
  private historicalDupRejections: number = 0;
  private historicalLastError: string | null = null;
  private backendEmergencyStatus: BackendEmergencyStatusSnapshot = {
    syncStatus: 'fallback_local',
    lastSyncSimSec: null,
    lastSyncEpoch: null,
    lastAcceptedRequestId: null,
    staleRejections: 0,
    duplicateRejections: 0,
    acceptedTelemetryCount: 0,
    rejectedTelemetryCount: 0,
    advisoriesByIntersection: {},
    backendActiveRequests: [],
    backendRecentRequests: [],
    lastError: null,
  };
  private diagnosticSequence: number = 0;
  public corridorDiagnostics: AIActivityLogEntry[] = [];

  // Explicit configurable demand policy for interior intersections
  private demandPolicy: CorridorDemandPolicy;
  private readonly interiorNodeIds: Set<string>;

  private readonly orderedNodeIds: string[];
  private readonly controllers: Map<string, IntersectionController> = new Map();
  private readonly links: InternalCorridorLink[] = [];
  private readonly outgoingLinkIndex: Map<string, InternalCorridorLink> = new Map();
  private readonly communicationService: CorridorMessageTransport;
  private readonly commSequenceByNode: Map<string, number> = new Map();
  private readonly platoonTracker: CorridorPlatoonTracker;
  private readonly emergencyTracker: CorridorEmergencyTracker;
  private readonly emergencyPriorityManager: CorridorEmergencyPriorityManager;
  private readonly enableCorridorEmergencyPreemption: boolean;
  private readonly greenWaveCoordinator: GreenWaveCoordinator = new GreenWaveCoordinator();
  private readonly spillbackMonitor: CorridorSpillbackMonitor;
  private readonly enableSpillbackProtection: boolean;
  private platoonVehiclesArrivedTotal: number = 0;
  private platoonVehiclesArrivedOnGreen: number = 0;
  // Stage 7.4 Read-Only Corridor Observational Metrics
  private transitArrivalsCount: number = 0;
  private transitTravelTimeSumSec: number = 0;
  private transitStopsOnArrivalCount: number = 0;
  private perfSaturationSecondsTotal: number = 0;
  private perfSafetyViolationsCount: number = 0;
  private perfMaxQueueByNode: Map<string, number> = new Map();
  private perfMaxWaitByNode: Map<string, number> = new Map();
  private perfRecordedEmergencyClearances: Map<string, number> = new Map();
  private perfRecordedEmergencyResponses: Map<string, number> = new Map();
  private readonly performanceService: PerformanceAnalyticsService = new PerformanceAnalyticsService();
  private perfSequence: number = 0;
  private activePerfToken: number | null = null;
  private activePerfRequestId: string | null = null;
  private acceptedPerfRequestIds: Set<string> = new Set();
  private perfSyncStatus: PerformanceSyncStatus = 'fallback_local';
  private perfLastBackendSyncSimSec: number | null = null;
  private perfLastAcceptedReqId: string | null = null;
  private perfStaleRejections: number = 0;
  private perfDupRejections: number = 0;
  private perfLastError: string | null = null;

  constructor(options: CorridorCoordinatorOptions = {}) {
    this.corridorId = options.corridorId ?? 'corridor-main-street';

    const distanceMeters = Math.max(10, options.linkDistanceMeters ?? 150);
    const nominalSpeedMps = Math.max(1, options.nominalSpeedMps ?? 12.5);
    const congestionSlowdownFactor = Math.max(0, options.congestionSlowdownFactor ?? 0.35);
    const continuationRate = Math.min(1, Math.max(0, options.continuationRate ?? 0.85));
    const enableReverseLinks = options.enableReverseLinks ?? true;

    this.greenWaveEnabled = options.greenWaveEnabled ?? false;
    this.strategy = options.strategy ?? 'webster';
    this.greenWaveConfig = {
      enabled: this.greenWaveEnabled,
      progressionSpeedMps: Math.max(1, options.greenWaveConfig?.progressionSpeedMps ?? nominalSpeedMps),
      platoonDetectionWindowSec: Math.max(1, options.greenWaveConfig?.platoonDetectionWindowSec ?? 8),
      minPlatoonSize: Math.max(1, options.greenWaveConfig?.minPlatoonSize ?? 2),
      maxGreenWaveBonus: Math.max(0, options.greenWaveConfig?.maxGreenWaveBonus ?? 24),
      spillbackDensityThreshold: Math.min(100, Math.max(20, options.greenWaveConfig?.spillbackDensityThreshold ?? 85)),
      minDownstreamCapacityPct: Math.min(80, Math.max(0, options.greenWaveConfig?.minDownstreamCapacityPct ?? 15)),
      linkOffsetsSec: options.greenWaveConfig?.linkOffsetsSec ? { ...options.greenWaveConfig.linkOffsetsSec } : {},
    };

    const demandMode: InteriorDemandMode = options.interiorDemandMode ?? 'full_local';
    const interiorScale = Math.min(
      1,
      Math.max(0, options.interiorCorridorScale ?? DEFAULT_SCALE_BY_MODE[demandMode])
    );
    this.demandPolicy = {
      interiorDemandMode: demandMode,
      interiorCorridorScale: interiorScale,
    };

    // With bidirectional arterial links, int-02 is strictly interior; when reverse links are disabled, both int-02 and int-03 are interior/downstream
    this.interiorNodeIds = enableReverseLinks ? new Set(['int-02']) : new Set(['int-02', 'int-03']);
    this.orderedNodeIds = DEFAULT_CORRIDOR_NODES.map((n) => n.id);

    // Instantiate three strictly isolated IntersectionController instances under batched backend control
    DEFAULT_CORRIDOR_NODES.forEach((node, idx) => {
      const isInterior = this.interiorNodeIds.has(node.id);
      const controller = new IntersectionController({
        id: node.id,
        name: node.name,
        arrivalSeed: options.baseSeed !== undefined ? options.baseSeed + idx * 1111 : node.arrivalSeed,
        config: options.config ? { ...options.config } : undefined,
        fixedPlan: {
          nsGreenDuration: 38,
          ewGreenDuration: 28,
        },
        externalBackendControl: true,
        corridorApproachArrivalScale: isInterior ? this.demandPolicy.interiorCorridorScale : 1.0,
        strategy: this.strategy,
      });
      this.controllers.set(node.id, controller);
    });

    // Primary forward arterial direction (Main St Southbound: int-01 -> int-02 -> int-03)
    const linkSpecs: CorridorLinkConfig[] = [
      {
        id: 'link-int-01-to-int-02-south',
        fromIntersectionId: 'int-01',
        toIntersectionId: 'int-02',
        fromDepartureDirection: 'south',
        toArrivalDirection: 'south',
        distanceMeters,
        nominalSpeedMps,
        congestionSlowdownFactor,
        continuationRate,
      },
      {
        id: 'link-int-02-to-int-03-south',
        fromIntersectionId: 'int-02',
        toIntersectionId: 'int-03',
        fromDepartureDirection: 'south',
        toArrivalDirection: 'south',
        distanceMeters,
        nominalSpeedMps,
        congestionSlowdownFactor,
        continuationRate,
      },
    ];

    // Supported reverse arterial direction (Main St Northbound: int-03 -> int-02 -> int-01)
    if (enableReverseLinks) {
      linkSpecs.push(
        {
          id: 'link-int-03-to-int-02-north',
          fromIntersectionId: 'int-03',
          toIntersectionId: 'int-02',
          fromDepartureDirection: 'north',
          toArrivalDirection: 'north',
          distanceMeters,
          nominalSpeedMps,
          congestionSlowdownFactor,
          continuationRate,
        },
        {
          id: 'link-int-02-to-int-01-north',
          fromIntersectionId: 'int-02',
          toIntersectionId: 'int-01',
          fromDepartureDirection: 'north',
          toArrivalDirection: 'north',
          distanceMeters,
          nominalSpeedMps,
          congestionSlowdownFactor,
          continuationRate,
        }
      );
    }

    linkSpecs.forEach((config) => {
      const link: InternalCorridorLink = {
        config: { ...config },
        adaptiveInTransit: [],
        fixedInTransit: [],
        recordedAdaptiveIds: new Set(),
        deliveredAdaptiveIds: new Set(),
        recordedFixedIds: new Set(),
        deliveredFixedIds: new Set(),
      };
      this.links.push(link);
      this.outgoingLinkIndex.set(this.makeRouteKey(config.fromIntersectionId, config.fromDepartureDirection), link);
    });

    this.communicationService =
      options.communicationTransport ??
      new InMemoryCorridorCommunicationService({
        intersectionIds: this.orderedNodeIds,
      });
    this.orderedNodeIds.forEach((id) => this.commSequenceByNode.set(id, 0));
    this.platoonTracker = new CorridorPlatoonTracker(options.platoonConfig);
    this.historicalService = new HistoricalTrafficService(options.historyCollectionIntervalSec);
    this.emergencyTracker = new CorridorEmergencyTracker({
      intersectionIds: this.orderedNodeIds,
      routeEdges: this.links.map((l) => ({
        linkId: l.config.id,
        fromIntersectionId: l.config.fromIntersectionId,
        toIntersectionId: l.config.toIntersectionId,
        direction: l.config.fromDepartureDirection,
      })),
      config: options.emergencyTrackingConfig,
    });
    this.enableSpillbackProtection = options.enableSpillbackProtection ?? true;
    this.enableCorridorEmergencyPreemption = options.enableCorridorEmergencyPreemption ?? true;
    this.emergencyPriorityManager = new CorridorEmergencyPriorityManager(options.emergencyPreemptionConfig);
    this.spillbackMonitor = new CorridorSpillbackMonitor({
      spillbackBlockOccupancyPct: this.greenWaveConfig.spillbackDensityThreshold,
      ...options.spillbackConfig,
    });
  }

  private makeRouteKey(intersectionId: string, direction: Direction): string {
    return `${intersectionId}:${direction}`;
  }

  /**
   * Computes link progression offset in whole seconds using either explicit per-link
   * overrides, progressionSpeedMps, or configured nominal link travel time.
   */
  public getLinkOffsetSec(linkConfig: CorridorLinkConfig): number {
    const pairKey = `${linkConfig.fromIntersectionId}->${linkConfig.toIntersectionId}`;
    const override = this.greenWaveConfig.linkOffsetsSec?.[pairKey];
    if (override !== undefined && override >= 1) {
      return Math.round(override);
    }
    return Math.max(1, Math.round(linkConfig.distanceMeters / this.greenWaveConfig.progressionSpeedMps));
  }

  /**
   * Computes cumulative progression offsets (sec) along orderedNodeIds using
   * configured link travel times (e.g. int-01: 0s, int-02: 12s, int-03: 24s).
   */
  public computeProgressionOffsetsSec(): Record<string, number> {
    const offsets: Record<string, number> = {};
    if (this.orderedNodeIds.length === 0) return offsets;

    offsets[this.orderedNodeIds[0]] = 0;
    for (let i = 1; i < this.orderedNodeIds.length; i++) {
      const prevId = this.orderedNodeIds[i - 1];
      const currId = this.orderedNodeIds[i];
      const link = this.links.find(
        (lnk) => lnk.config.fromIntersectionId === prevId && lnk.config.toIntersectionId === currId
      );
      const stepOffset = link
        ? this.getLinkOffsetSec(link.config)
        : Math.max(1, Math.round(150 / this.greenWaveConfig.progressionSpeedMps));
      offsets[currId] = offsets[prevId] + stepOffset;
    }

    return offsets;
  }

  /**
   * Deterministically detects approaching vehicle platoons in transit buffers
   * within the configured detection window, keeping adaptive and fixed populations separate.
   */
  public detectApproachingPlatoons(windowSec?: number): DetectedPlatoon[] {
    const effectiveWindow = Math.max(1, windowSec ?? this.greenWaveConfig.platoonDetectionWindowSec);
    const t = this.corridorSecond;

    return this.links.map((link) => {
      const adaptiveWindow = link.adaptiveInTransit.filter(
        (rec) => rec.expectedArrivalSecond > t && rec.expectedArrivalSecond <= t + effectiveWindow
      );
      const fixedWindow = link.fixedInTransit.filter(
        (rec) => rec.expectedArrivalSecond > t && rec.expectedArrivalSecond <= t + effectiveWindow
      );

      let earliestOffset: number | null = null;
      let latestOffset: number | null = null;
      let hasEmergency = false;

      adaptiveWindow.forEach((rec) => {
        const eta = Math.max(1, rec.expectedArrivalSecond - t);
        if (earliestOffset === null || eta < earliestOffset) earliestOffset = eta;
        if (latestOffset === null || eta > latestOffset) latestOffset = eta;
        if (rec.isEmergency) hasEmergency = true;
      });

      return {
        linkId: link.config.id,
        fromIntersectionId: link.config.fromIntersectionId,
        toIntersectionId: link.config.toIntersectionId,
        arrivalDirection: link.config.toArrivalDirection,
        platoonSize: adaptiveWindow.length,
        fixedPlatoonSize: fixedWindow.length,
        earliestArrivalOffsetSec: earliestOffset,
        latestArrivalOffsetSec: latestOffset,
        hasEmergency,
      };
    });
  }

  public setGreenWaveEnabled(enabled: boolean): void {
    this.greenWaveEnabled = enabled;
    this.greenWaveConfig = { ...this.greenWaveConfig, enabled };
    this.lastCorridorDispatchSimSec = -10;
    if (!enabled) {
      this.activeCoordinatedNodes = [];
      this.orderedNodeIds.forEach((id) => {
        const ctrl = this.controllers.get(id);
        if (ctrl) {
          ctrl.clearExternalBackendRecommendation(ctrl.simulationEpoch);
          ctrl.clearLocalGreenWaveAdvisory(ctrl.simulationEpoch);
        }
      });
    }
  }

  public updateGreenWaveConfig(patch: Partial<GreenWaveConfig>): void {
    const nextEnabled = patch.enabled ?? this.greenWaveEnabled;
    this.greenWaveEnabled = nextEnabled;
    this.greenWaveConfig = {
      ...this.greenWaveConfig,
      ...patch,
      enabled: nextEnabled,
      progressionSpeedMps: Math.max(1, patch.progressionSpeedMps ?? this.greenWaveConfig.progressionSpeedMps),
      platoonDetectionWindowSec: Math.max(
        1,
        Math.round(patch.platoonDetectionWindowSec ?? this.greenWaveConfig.platoonDetectionWindowSec)
      ),
      minPlatoonSize: Math.max(1, Math.round(patch.minPlatoonSize ?? this.greenWaveConfig.minPlatoonSize)),
      maxGreenWaveBonus: Math.max(0, patch.maxGreenWaveBonus ?? this.greenWaveConfig.maxGreenWaveBonus),
      spillbackDensityThreshold: Math.min(
        100,
        Math.max(20, Math.round(patch.spillbackDensityThreshold ?? this.greenWaveConfig.spillbackDensityThreshold))
      ),
      minDownstreamCapacityPct: Math.min(
        80,
        Math.max(0, Math.round(patch.minDownstreamCapacityPct ?? this.greenWaveConfig.minDownstreamCapacityPct))
      ),
      linkOffsetsSec: patch.linkOffsetsSec
        ? { ...patch.linkOffsetsSec }
        : { ...(this.greenWaveConfig.linkOffsetsSec ?? {}) },
    };
    this.lastCorridorDispatchSimSec = -10;
  }

  public getGreenWaveConfig(): GreenWaveConfig {
    return {
      ...this.greenWaveConfig,
      linkOffsetsSec: { ...(this.greenWaveConfig.linkOffsetsSec ?? {}) },
    };
  }

  /**
   * Computes nominal (free-flow) link travel time in whole simulation seconds (>= 1).
   */
  public getBaseTravelTimeSec(linkConfig: CorridorLinkConfig): number {
    return Math.max(1, Math.round(linkConfig.distanceMeters / linkConfig.nominalSpeedMps));
  }

  /**
   * Computes deterministic link travel time (>= 1s) adjusted by downstream approach density.
   * Uses mode-isolated queue density so adaptive and fixed-time benchmarks never cross-influence.
   */
  public computeTravelTimeSec(linkConfig: CorridorLinkConfig, mode: 'adaptive' | 'fixed'): number {
    const baseSec = this.getBaseTravelTimeSec(linkConfig);
    const destController = this.controllers.get(linkConfig.toIntersectionId);
    if (!destController) return baseSec;

    const queueLen = destController.getApproachQueueLength(linkConfig.toArrivalDirection, mode);
    const downstreamDensity = Math.min(100, Math.round((queueLen / 20) * 100));
    const adjusted = Math.round(baseSec * (1 + linkConfig.congestionSlowdownFactor * (downstreamDensity / 100)));
    return Math.max(1, adjusted);
  }

  /**
   * Deterministic continuation decision:
   * - Emergency vehicles always continue along valid corridor links (100% retention).
   * - Standard traffic continues based on deterministic hash of vehicle.id vs continuationRate.
   * - Vehicles failing continuation or departing cross-streets/termini cleanly exit the corridor.
   */
  public shouldContinueAlongCorridor(vehicle: InternalVehicleRecord, linkConfig: CorridorLinkConfig): boolean {
    if (!vehicle || !vehicle.id) return false;
    if (vehicle.type === 'emergency') return true;
    return deterministicUnitHash(vehicle.id) < linkConfig.continuationRate;
  }

  /**
   * Advances the entire three-intersection corridor by exactly 1 simulation second:
   * 1. Dispatches non-blocking batched corridor optimization every >= 2 simulation seconds.
   * 2. Steps each IntersectionController once on the unified clock.
   * 3. Atomically records departing corridor vehicles into mode-specific transit buffers.
   * 4. Delivers matured transit records (expectedArrivalSecond <= corridorSecond) to destinations.
   */
  public step(): CorridorState {
    this.corridorSecond += 1;
    const t = this.corridorSecond;

    // 1. Batched non-blocking corridor dispatch
    this.dispatchAsyncCorridorOptimization();

    const approachingByDest = new Map<string, number>();
    this.detectApproachingPlatoons().forEach((platoon) => {
      approachingByDest.set(
        platoon.toIntersectionId,
        (approachingByDest.get(platoon.toIntersectionId) ?? 0) + platoon.platoonSize
      );
    });

    // 2. Step each intersection exactly once on the unified clock
    this.orderedNodeIds.forEach((nodeId) => {
      const controller = this.controllers.get(nodeId);
      if (!controller) return;

      controller.step({
        upstreamArrivingSoon: approachingByDest.get(nodeId) ?? 0,
        onDepartureCandidate: (mode, direction, vehicle) => {
          return this.handleDepartureCandidate(controller.id, mode, direction, vehicle, t);
        },
      });
    });

    // 3. Deliver vehicles whose transit duration has completed at tick `t`
    this.deliverMaturedTransitVehicles(t);

    // 3.25 Detect & track vehicle platoons from real transit buffers (strictly observational)
    const newlyDetectedPlatoons = this.updatePlatoonTracking(t);

    // 3.35 Stage 6.1 Informational Emergency Vehicle Detection & Tracking (strictly read-only)
    const emergencyTransitions = this.updateEmergencyTracking(t);

    // 3.4 AUD-03 Bounded FIFO pruning for link transit deduplication sets (protects active transfers, platoons, emergencies)
    this.pruneLinkTrackingSets(t);

    // 3.5 Publish informational intersection-to-intersection telemetry (strictly read-only to signal state)
    this.publishCorridorTelemetry(t, newlyDetectedPlatoons, emergencyTransitions);

    // 3.6 Stage 6.2 Controlled Corridor Emergency Preemption & Safe Recovery
    this.synchronizeEmergencyPriorityCorridor(t);

    // 3.75 Stage 5.3 Intelligent Green-Wave Synchronization via Stage 5.1/5.2 telemetry
    this.synchronizeGreenWaveCorridor(t);

    // 4. Batched non-blocking congestion prediction, Stage 7.1 prediction, Stage 7.2 anomaly evaluation & Stage 6.3 emergency sync (advisory only)
    this.dispatchAsyncCorridorPrediction(approachingByDest);
    const advReq = this.buildAdvancedCorridorPredictionRequest(t, approachingByDest);
    this.updateLocalAdvancedPrediction(advReq);
    this.dispatchAsyncAdvancedCorridorPrediction(advReq);
    const anomalyReq = this.buildAnomalyEvaluationRequest(advReq);
    this.updateLocalAnomalies(anomalyReq);
    this.dispatchAsyncAnomalyEvaluation(anomalyReq);
    this.collectAndSyncHistoricalInterval(t);
    this.updatePerformanceMetricsTick(t);
    this.dispatchAsyncBackendEmergencySync();

    return this.getCorridorState();
  }

  private updatePlatoonTracking(simSec: number): TrackedPlatoon[] {
    try {
      const inputs = this.links.map((link) => ({
        linkId: link.config.id,
        originIntersectionId: link.config.fromIntersectionId,
        destinationIntersectionId: link.config.toIntersectionId,
        direction: link.config.fromDepartureDirection,
        currentTravelTimeSec: this.computeTravelTimeSec(link.config, 'adaptive'),
        activeRecords: link.adaptiveInTransit,
        deliveredVehicleIds: link.deliveredAdaptiveIds,
      }));
      return this.platoonTracker.updateFromLinks(simSec, inputs);
    } catch {
      return [];
    }
  }

  private updateEmergencyTracking(simSec: number): TrackedEmergencyVehicle[] {
    try {
      const directions: Direction[] = ['north', 'south', 'east', 'west'];
      const queuesByIntersection: Array<{
        intersectionId: string;
        direction: Direction;
        records: InternalVehicleRecord[];
        intendedNextIntersectionId: string | null;
        linkId: string | null;
      }> = [];

      this.orderedNodeIds.forEach((nodeId) => {
        const ctrl = this.controllers.get(nodeId);
        if (!ctrl) return;
        directions.forEach((dir) => {
          const outLink = this.outgoingLinkIndex.get(this.makeRouteKey(nodeId, dir));
          queuesByIntersection.push({
            intersectionId: nodeId,
            direction: dir,
            records: ctrl.getEmergencyQueueSnapshot(dir, 'adaptive'),
            intendedNextIntersectionId: outLink ? outLink.config.toIntersectionId : null,
            linkId: outLink ? outLink.config.id : null,
          });
        });
      });

      const inTransitByLink = this.links.map((link) => ({
        linkId: link.config.id,
        fromIntersectionId: link.config.fromIntersectionId,
        toIntersectionId: link.config.toIntersectionId,
        direction: link.config.fromDepartureDirection,
        records: link.adaptiveInTransit,
        deliveredIds: link.deliveredAdaptiveIds,
      }));

      return this.emergencyTracker.syncFromCorridorState({
        simulationSecond: simSec,
        queuesByIntersection,
        inTransitByLink,
      });
    } catch {
      return [];
    }
  }

  private nextCommSequence(intersectionId: string): number {
    const next = (this.commSequenceByNode.get(intersectionId) ?? 0) + 1;
    this.commSequenceByNode.set(intersectionId, next);
    return next;
  }

  /**
   * Publishes existing controller telemetry into the corridor communication service.
   * Informational only in Stage 5.1: must never throw, block simulation, or alter signal control.
   */
  private publishCorridorTelemetry(
    simSec: number,
    newlyDetectedPlatoons: TrackedPlatoon[] = [],
    emergencyTransitions: TrackedEmergencyVehicle[] = []
  ): void {
    try {
      this.orderedNodeIds.forEach((id) => {
        const ctrl = this.controllers.get(id);
        if (!ctrl) return;

        const inter = ctrl.intersection;
        const approaches = inter.approaches;
        const history = ctrl.getTelemetryHistory();
        const latestSample = history.length > 0 ? history[history.length - 1] : null;
        const forecast = ctrl.getForecast();
        const maxDensityPct = Math.max(
          approaches.north.trafficDensity,
          approaches.south.trafficDensity,
          approaches.east.trafficDensity,
          approaches.west.trafficDensity
        );

        const queuesByDirection = {
          north: approaches.north.vehicleCount,
          south: approaches.south.vehicleCount,
          east: approaches.east.vehicleCount,
          west: approaches.west.vehicleCount,
        };
        const densityByDirection = {
          north: approaches.north.trafficDensity,
          south: approaches.south.trafficDensity,
          east: approaches.east.trafficDensity,
          west: approaches.west.trafficDensity,
        };

        this.communicationService.publish(
          createCorridorMessage({
            sourceIntersectionId: id,
            destination: CORRIDOR_BROADCAST_TARGET,
            messageType: 'TRAFFIC_TELEMETRY',
            simulationSecond: simSec,
            sequenceNumber: this.nextCommSequence(id),
            payload: {
              queuesByDirection,
              totalQueued: inter.totalVehiclesQueued,
              arrivalsThisSec: latestSample && latestSample.second === simSec ? latestSample.arrivals : null,
              departuresThisSec: latestSample && latestSample.second === simSec ? latestSample.departures : null,
              arrivalRatePerMin: forecast ? forecast.arrivalRatePerMin : null,
              departureRatePerMin: forecast ? forecast.departureRatePerMin : null,
              densityByDirection,
              maxDensityPct,
              averageWaitTimeSec: inter.averageWaitTimeOverall,
              simulationSecond: simSec,
            },
          }),
          simSec
        );

        const remainingGreenTimeSec =
          inter.currentPhase === 'NORTH_SOUTH_GREEN' || inter.currentPhase === 'EAST_WEST_GREEN'
            ? inter.countdown
            : null;

        this.communicationService.publish(
          createCorridorMessage({
            sourceIntersectionId: id,
            destination: CORRIDOR_BROADCAST_TARGET,
            messageType: 'SIGNAL_STATUS',
            simulationSecond: simSec,
            sequenceNumber: this.nextCommSequence(id),
            payload: {
              currentPhase: inter.currentPhase,
              targetPhase: inter.targetPhase,
              phaseTimeElapsedSec: inter.phaseTimeElapsed,
              remainingGreenTimeSec,
              emergencyActive: inter.emergencyActive,
              optimizationStrategy: ctrl.getStrategy(),
              simulationSecond: simSec,
            },
          }),
          simSec
        );

        if (simSec === 1 || simSec % 2 === 0) {
          this.communicationService.publish(
            createCorridorMessage({
              sourceIntersectionId: id,
              destination: CORRIDOR_BROADCAST_TARGET,
              messageType: 'QUEUE_UPDATE',
              simulationSecond: simSec,
              sequenceNumber: this.nextCommSequence(id),
              payload: {
                queuesByDirection,
                totalQueued: inter.totalVehiclesQueued,
                densityByDirection,
                maxDensityPct,
                averageWaitTimeSec: inter.averageWaitTimeOverall,
                simulationSecond: simSec,
              },
            }),
            simSec
          );
        }

        if (simSec === 1 || simSec % 5 === 0) {
          this.communicationService.publish(
            createCorridorMessage({
              sourceIntersectionId: id,
              destination: CORRIDOR_BROADCAST_TARGET,
              messageType: 'HEARTBEAT',
              simulationSecond: simSec,
              sequenceNumber: this.nextCommSequence(id),
              payload: {
                optimizationStrategy: ctrl.getStrategy(),
                emergencyActive: inter.emergencyActive,
                simulationSecond: simSec,
              },
            }),
            simSec
          );
        }
      });

      // Publish directed link downstream status from downstream node to upstream neighbor
      this.links.forEach((link) => {
        const upstreamId = link.config.fromIntersectionId;
        const downstreamId = link.config.toIntersectionId;
        const downstreamCtrl = this.controllers.get(downstreamId);
        const approachDir = link.config.toArrivalDirection;

        this.communicationService.publish(
          createCorridorMessage({
            sourceIntersectionId: downstreamId,
            destination: upstreamId,
            messageType: 'DOWNSTREAM_STATUS',
            simulationSecond: simSec,
            sequenceNumber: this.nextCommSequence(downstreamId),
            payload: {
              downstreamIntersectionId: downstreamId,
              linkId: link.config.id,
              downstreamQueueTotal: downstreamCtrl ? downstreamCtrl.intersection.totalVehiclesQueued : null,
              downstreamApproachQueue: downstreamCtrl
                ? downstreamCtrl.intersection.approaches[approachDir].vehicleCount
                : null,
              downstreamDensityPct: downstreamCtrl
                ? downstreamCtrl.intersection.approaches[approachDir].trafficDensity
                : null,
              inTransitCount: link.adaptiveInTransit.length,
              simulationSecond: simSec,
            },
          }),
          simSec
        );
      });

      // Publish PLATOON_DETECTED events when new platoons form on corridor links
      newlyDetectedPlatoons.forEach((platoon) => {
        this.communicationService.publish(
          createCorridorMessage({
            sourceIntersectionId: platoon.originIntersectionId,
            destination: platoon.destinationIntersectionId,
            messageType: 'PLATOON_DETECTED',
            simulationSecond: simSec,
            sequenceNumber: this.nextCommSequence(platoon.originIntersectionId),
            payload: {
              platoonId: platoon.platoonId,
              originIntersectionId: platoon.originIntersectionId,
              destinationIntersectionId: platoon.destinationIntersectionId,
              linkId: platoon.linkId,
              direction: platoon.direction,
              estimatedVehicleCount: platoon.estimatedVehicleCount,
              departureSecond: platoon.firstDepartureSecond,
              expectedArrivalSecond: platoon.expectedArrivalSecond,
              confidenceLevel: platoon.confidenceLevel,
              confidenceScore: platoon.confidenceScore,
              simulationSecond: simSec,
            },
          }),
          simSec
        );
      });

      // Publish Stage 6.1 versioned EMERGENCY_TELEMETRY on lifecycle updates (informational only)
      emergencyTransitions.forEach((em) => {
        this.communicationService.publish(
          createCorridorMessage({
            sourceIntersectionId: em.currentIntersectionId,
            destination: CORRIDOR_BROADCAST_TARGET,
            messageType: 'EMERGENCY_TELEMETRY',
            simulationSecond: simSec,
            sequenceNumber: this.nextCommSequence(em.currentIntersectionId),
            payload: {
              schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
              vehicleId: em.vehicleId,
              category: em.category,
              currentIntersectionId: em.currentIntersectionId,
              travelDirection: em.travelDirection,
              intendedNextIntersectionId: em.intendedNextIntersectionId,
              detectionTimestampSec: em.detectedAtSecond,
              lastUpdateTimestampSec: em.lastUpdatedSecond,
              estimatedArrivalSecond: em.estimatedArrivalSecond,
              trackingStatus: em.status,
              simulationSecond: simSec,
            },
          }),
          simSec
        );
      });
    } catch {
      // Communication failure must never stop or alter traffic signal control
    }
  }

  /**
   * Stage 6.2 Controlled Corridor Emergency Preemption & Recovery.
   * Evaluates validated emergency tracking data, coordinates downstream signal preparation,
   * falls back deterministically to local-queue preemption during communication outages,
   * and restores normal adaptive/predictive optimization cleanly after verified passage/timeout.
   */
  private synchronizeEmergencyPriorityCorridor(simSec: number): void {
    if (!this.enableCorridorEmergencyPreemption) {
      this.orderedNodeIds.forEach((id) => {
        const ctrl = this.controllers.get(id);
        if (ctrl) ctrl.clearCorridorEmergencyPriority(ctrl.simulationEpoch);
      });
      return;
    }

    const commSnapshot = this.communicationService.getHealthSnapshot(simSec);
    const commHealthy = commSnapshot.metrics.serviceAvailable;
    const trackingSnap = this.emergencyTracker.getSnapshot(simSec);

    // During communication outage, restrict active emergency requests strictly to local intersection queue records
    // so stale remote transit announcements cannot initiate or hold cross-node preparation offline.
    const eligibleVehicles = commHealthy
      ? trackingSnap.activeVehicles
      : trackingSnap.activeVehicles
        .filter((v) => v.sourceType === 'queue' && v.status === 'detected')
        .map((v) => ({
          ...v,
          intendedNextIntersectionId: null,
        }));

    const intersections = new Map<string, EmergencyIntersectionContext>();
    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (!ctrl) return;
      const a = ctrl.intersection.approaches;
      intersections.set(id, {
        intersectionId: id,
        currentPhase: ctrl.intersection.currentPhase,
        phaseTimeElapsed: ctrl.intersection.phaseTimeElapsed,
        manualEmergencyActive: ctrl.intersection.emergencyActive,
        queuesByDirection: {
          north: a.north.vehicleCount,
          south: a.south.vehicleCount,
          east: a.east.vehicleCount,
          west: a.west.vehicleCount,
        },
        maxWaitByAxis: {
          NORTH_SOUTH: Math.max(a.north.currentWaitTime, a.south.currentWaitTime),
          EAST_WEST: Math.max(a.east.currentWaitTime, a.west.currentWaitTime),
        },
        config: ctrl.config,
      });
    });

    const result = this.emergencyPriorityManager.evaluateCorridor({
      currentSecond: simSec,
      trackedVehicles: eligibleVehicles,
      recentVehicles: trackingSnap.recentVehicles,
      intersections,
    });

    const grantByTarget = new Map(result.grants.map((g) => [g.targetIntersectionId, g]));
    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (!ctrl) return;
      const grant = grantByTarget.get(id);
      if (grant) {
        ctrl.applyCorridorEmergencyPriority(
          {
            requestId: grant.requestId,
            vehicleId: grant.vehicleId,
            category: grant.category,
            targetAxis: grant.targetAxis,
            etaSecond: grant.etaSecond,
            expiresAtSimSec: grant.expiresAtSimSec,
            reason: grant.reason,
          },
          ctrl.simulationEpoch
        );
      } else {
        ctrl.clearCorridorEmergencyPriority(ctrl.simulationEpoch);
      }
    });
  }

  /**
   * Evaluates tracked corridor platoons against downstream safety/fairness gates,
   * routes valid recommendations via Stage 5.1 communication, and asks destination
   * controllers to validate and confirm application cleanly.
   */
  private synchronizeGreenWaveCorridor(simSec: number): void {
    try {
      const commSnapshot = this.communicationService.getHealthSnapshot(simSec);
      const commHealthy = commSnapshot.metrics.serviceAvailable;

      const destinations = new Map<string, DestinationCoordinationContext>();
      this.orderedNodeIds.forEach((id) => {
        const ctrl = this.controllers.get(id);
        if (!ctrl) return;
        const a = ctrl.intersection.approaches;
        destinations.set(id, {
          intersectionId: id,
          strategy: ctrl.getStrategy(),
          currentPhase: ctrl.intersection.currentPhase,
          phaseTimeElapsed: ctrl.intersection.phaseTimeElapsed,
          emergencyActive: ctrl.intersection.emergencyActive,
          config: ctrl.config,
          queuesByDirection: {
            north: a.north.vehicleCount,
            south: a.south.vehicleCount,
            east: a.east.vehicleCount,
            west: a.west.vehicleCount,
          },
          densityByDirection: {
            north: a.north.trafficDensity,
            south: a.south.trafficDensity,
            east: a.east.trafficDensity,
            west: a.west.trafficDensity,
          },
          maxWaitByAxis: {
            NORTH_SOUTH: Math.max(a.north.currentWaitTime, a.south.currentWaitTime),
            EAST_WEST: Math.max(a.east.currentWaitTime, a.west.currentWaitTime),
          },
        });
      });

      const platoonSnapshot = this.platoonTracker.getSnapshot(simSec);

      // Evaluate Stage 5.4 downstream capacity & spillback risk from real Stage 5.1/5.2 telemetry
      const spillbackInputs = this.links.map((link) => {
        const destId = link.config.toIntersectionId;
        const dir = link.config.toArrivalDirection;
        const telemetry = commSnapshot.latestTelemetryByIntersection[destId];
        const sig = commSnapshot.latestSignalStatusByIntersection[destId];
        const opposingQueue =
          telemetry
            ? dir === 'north' || dir === 'south'
              ? telemetry.queuesByDirection.east + telemetry.queuesByDirection.west
              : telemetry.queuesByDirection.north + telemetry.queuesByDirection.south
            : null;

        return {
          linkId: link.config.id,
          originIntersectionId: link.config.fromIntersectionId,
          destinationIntersectionId: destId,
          direction: link.config.fromDepartureDirection,
          measuredQueueVehicles: telemetry ? telemetry.queuesByDirection[dir] : null,
          measuredDensityPct: telemetry ? telemetry.densityByDirection[dir] : null,
          measuredOpposingQueueVehicles: opposingQueue,
          measuredActivePhase: sig ? sig.currentPhase : null,
          measuredPhaseCountdownSec: sig ? sig.remainingGreenTimeSec : null,
          telemetryTimestampSec: telemetry ? telemetry.simulationSecond : null,
          inTransitRecords: link.adaptiveInTransit,
          approachingPlatoons: platoonSnapshot.activePlatoons,
          deliveredVehicleIds: link.deliveredAdaptiveIds,
        };
      });

      const spillbackAssessments: Map<string, DownstreamLinkCapacityEstimate> =
        this.spillbackMonitor.evaluateCorridorLinks({
          currentSecond: simSec,
          inputs: spillbackInputs,
          protectionEnabled: this.enableSpillbackProtection,
        });

      const evalResult = this.greenWaveCoordinator.evaluateCorridor({
        currentSecond: simSec,
        greenWaveEnabled: this.greenWaveEnabled,
        greenWaveConfig: this.greenWaveConfig,
        communicationHealthy: commHealthy,
        activePlatoons: platoonSnapshot.activePlatoons,
        destinations,
        spillbackAssessments,
        enableSpillbackProtection: this.enableSpillbackProtection,
      });

      if (!this.greenWaveEnabled || !commHealthy) {
        this.orderedNodeIds.forEach((id) => {
          const ctrl = this.controllers.get(id);
          if (ctrl) {
            ctrl.clearLocalGreenWaveAdvisory(ctrl.simulationEpoch);
            ctrl.clearLocalSpillbackHold(ctrl.simulationEpoch);
          }
        });
        return;
      }

      // Apply bounded Stage 5.4 upstream metering holds when downstream links are SATURATED/RECOVERING
      const originsWithActiveHold = new Set<string>();
      if (this.enableSpillbackProtection) {
        this.links.forEach((link) => {
          const est = spillbackAssessments.get(link.config.id);
          if (!est) return;
          const needsHold =
            (est.capacityStatus === 'SATURATED' || est.capacityStatus === 'RECOVERING') &&
            !est.circularWaitDetected;
          if (!needsHold) return;

          const originCtrl = this.controllers.get(link.config.fromIntersectionId);
          const epAxes = this.emergencyPriorityManager.getSnapshot(simSec).activeTargetAxesByIntersection;
          const originUnderStage62Emergency =
            this.enableCorridorEmergencyPreemption && epAxes[link.config.fromIntersectionId] !== null && epAxes[link.config.fromIntersectionId] !== undefined;
          if (!originCtrl || originCtrl.getStrategy() === 'fixed' || originCtrl.intersection.emergencyActive || originUnderStage62Emergency) {
            return;
          }

          const hasEmergencyOnLink = platoonSnapshot.activePlatoons.some(
            (p) => p.linkId === link.config.id && p.hasEmergency
          );
          if (hasEmergencyOnLink) {
            return;
          }

          const blockedAxis: 'NORTH_SOUTH' | 'EAST_WEST' =
            link.config.fromDepartureDirection === 'north' || link.config.fromDepartureDirection === 'south'
              ? 'NORTH_SOUTH'
              : 'EAST_WEST';

          const holdRes = originCtrl.applyLocalSpillbackHold(
            {
              blockedAxis,
              downstreamIntersectionId: link.config.toIntersectionId,
              reason: est.decisionReason,
              expiresAtSimSec: simSec + 2,
            },
            originCtrl.simulationEpoch
          );
          if (holdRes.applied) {
            originsWithActiveHold.add(originCtrl.id);
          }
        });
      }

      this.orderedNodeIds.forEach((id) => {
        if (!originsWithActiveHold.has(id)) {
          const ctrl = this.controllers.get(id);
          if (ctrl) {
            ctrl.clearLocalSpillbackHold(ctrl.simulationEpoch);
          }
        }
      });

      const grantedTargets = new Set<string>(evalResult.grants.map((g) => g.targetIntersectionId));
      this.orderedNodeIds.forEach((id) => {
        if (!grantedTargets.has(id)) {
          const ctrl = this.controllers.get(id);
          if (ctrl) {
            ctrl.clearLocalGreenWaveAdvisory(ctrl.simulationEpoch);
          }
        }
      });

      evalResult.grants.forEach((grant) => {
        const msg = createCorridorMessage({
          sourceIntersectionId: grant.originIntersectionId,
          destination: grant.targetIntersectionId,
          messageType: 'GREEN_WAVE_RECOMMENDATION',
          simulationSecond: simSec,
          sequenceNumber: this.nextCommSequence(grant.originIntersectionId),
          payload: {
            recommendationId: grant.recommendationId,
            platoonId: grant.platoonId,
            originIntersectionId: grant.originIntersectionId,
            targetIntersectionId: grant.targetIntersectionId,
            direction: grant.direction,
            targetPhase: grant.targetPhase,
            expectedArrivalSecond: grant.expectedArrivalSecond,
            recommendedGreenStartSec: grant.recommendedGreenStartSec,
            recommendedGreenEndSec: grant.recommendedGreenEndSec,
            recommendedGreenDurationSec: grant.recommendedGreenDurationSec,
            expiresAtSimSec: grant.expiresAtSimSec,
            confidenceScore: grant.confidenceScore,
            confidenceLevel: grant.confidenceLevel,
            explanation: grant.explanation,
            simulationSecond: simSec,
          },
        });

        const pubResult = this.communicationService.publish(msg, simSec);
        if (!pubResult.accepted || !pubResult.deliveredTo.includes(grant.targetIntersectionId)) {
          this.greenWaveCoordinator.recordControllerOutcome(
            grant.recommendationId,
            false,
            pubResult.rejectionReason ?? 'Green-wave communication delivery failed'
          );
          return;
        }

        // Verify target inbox received the exact validated frame cleanly
        const inboxMsgs = this.communicationService.getDeliveredMessages(grant.targetIntersectionId, 30);
        const deliveredFrame = inboxMsgs.find((m) => m.messageId === msg.messageId);
        const destCtrl = this.controllers.get(grant.targetIntersectionId);

        if (!deliveredFrame || !destCtrl) {
          this.greenWaveCoordinator.recordControllerOutcome(
            grant.recommendationId,
            false,
            'Target controller inbox missing validated green-wave frame'
          );
          return;
        }

        const platoonById = new Map(platoonSnapshot.activePlatoons.map((p) => [p.platoonId, p]));
        const matchingPlatoon = platoonById.get(grant.platoonId);
        const outcome = destCtrl.applyLocalGreenWaveAdvisory(
          {
            recommendationId: grant.recommendationId,
            platoonId: grant.platoonId,
            targetPhase: grant.targetPhase,
            recommendedGreenDurationSec: grant.recommendedGreenDurationSec,
            recommendedGreenStartSec: grant.recommendedGreenStartSec,
            recommendedGreenEndSec: grant.recommendedGreenEndSec,
            expectedArrivalSecond: grant.expectedArrivalSecond,
            expiresAtSimSec: grant.expiresAtSimSec,
            confidenceScore: grant.confidenceScore,
            generatedAtSimSec: grant.generatedAtSimSec,
            hasEmergency: Boolean(matchingPlatoon?.hasEmergency),
          },
          destCtrl.simulationEpoch
        );
        this.greenWaveCoordinator.recordControllerOutcome(grant.recommendationId, outcome.applied, outcome.reason);
      });
    } catch {
      // Synchronization error must never interrupt local controller operation
    }
  }

  private dispatchAsyncCorridorPrediction(approachingByDest: Map<string, number>): void {
    if (!this.useBackendOptimizer) return;
    if (this.corridorSecond - this.lastCorridorPredictionSimSec < 4) return;
    if (this.isCorridorPredictionCallPending || backendClient.hasCorridorPredictionInFlight()) return;

    const requestEpoch = this.corridorEpoch;
    const dispatchSimSec = this.corridorSecond;
    this.lastCorridorPredictionSimSec = dispatchSimSec;

    const capturedNodeEpochs = new Map<string, number>();
    const payloads: BackendPredictionRequest[] = [];

    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (!ctrl) return;
      capturedNodeEpochs.set(id, ctrl.simulationEpoch);
      const approaches = ctrl.intersection.approaches;
      const maxDensity = Math.max(
        approaches.north.trafficDensity,
        approaches.south.trafficDensity,
        approaches.east.trafficDensity,
        approaches.west.trafficDensity
      );
      const maxWait = Math.max(
        approaches.north.currentWaitTime,
        approaches.south.currentWaitTime,
        approaches.east.currentWaitTime,
        approaches.west.currentWaitTime
      );
      payloads.push({
        intersectionId: id,
        simulationSecond: dispatchSimSec,
        currentQueue: ctrl.intersection.totalVehiclesQueued,
        maxDensity,
        averageWaitTime: ctrl.intersection.averageWaitTimeOverall,
        maxWaitTime: maxWait,
        history: ctrl.getTelemetryHistory(),
        upstreamArrivingSoon: approachingByDest.get(id) ?? 0,
      });
    });

    this.isCorridorPredictionCallPending = true;

    backendClient
      .requestCorridorPrediction({
        simulationSecond: dispatchSimSec,
        intersections: payloads,
      })
      .then((res) => {
        if (this.corridorEpoch !== requestEpoch || !res) return;
        for (const [nodeId, nodeForecast] of Object.entries(res.nodeForecasts)) {
          const ctrl = this.controllers.get(nodeId);
          const nodeEpoch = capturedNodeEpochs.get(nodeId);
          if (ctrl && nodeEpoch !== undefined) {
            ctrl.applyExternalBackendForecast(nodeForecast, nodeEpoch);
          }
        }
      })
      .catch(() => {
        // Offline / failure preserves local forecasts automatically
      })
      .finally(() => {
        this.isCorridorPredictionCallPending = false;
      });
  }

  /**
   * Stage 6.3 Non-Blocking Backend Emergency Priority Synchronization.
   * Synchronizes versioned emergency telemetry and validates backend advisories strictly
   * against epoch, strategyVersion, requestId, and freshness bounds without transferring
   * final safety authority away from the local corridor coordinator.
   */
  private dispatchAsyncBackendEmergencySync(): void {
    if (!this.useBackendOptimizer || !this.enableCorridorEmergencyPreemption) {
      this.backendEmergencyStatus.syncStatus = 'fallback_local';
      return;
    }

    const activeTracking = this.emergencyTracker.getSnapshot(this.corridorSecond).activeVehicles;
    const interval = activeTracking.length > 0 ? 1 : 3;
    if (this.corridorSecond - this.lastEmergencySyncDispatchSimSec < interval) {
      return;
    }
    if (this.activeEmergencySyncToken !== null || backendClient.hasEmergencySyncInFlight()) {
      return;
    }

    const requestEpoch = this.corridorEpoch;
    const requestStrategyVersion = this.corridorStrategyVersion;
    const dispatchSimSec = this.corridorSecond;
    const token = ++this.emergencySyncSequence;
    const requestId = `esync-e${requestEpoch}-v${requestStrategyVersion}-t${dispatchSimSec}-s${token}`;

    this.lastEmergencySyncDispatchSimSec = dispatchSimSec;
    this.activeEmergencySyncToken = token;
    this.activeEmergencySyncRequestId = requestId;
    this.backendEmergencyStatus.syncStatus = 'syncing';

    const syncReq: BackendEmergencySyncRequest = {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: requestEpoch,
      simulationSecond: dispatchSimSec,
      strategyVersion: requestStrategyVersion,
      requestId,
      telemetry: activeTracking.map((v) => ({
        schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
        simulationEpoch: requestEpoch,
        simulationSecond: dispatchSimSec,
        requestId,
        vehicleId: v.vehicleId,
        category: v.category,
        categorySource: v.categorySource,
        currentIntersectionId: v.currentIntersectionId,
        travelDirection: v.travelDirection,
        intendedNextIntersectionId: v.intendedNextIntersectionId,
        detectionTimestampSec: v.detectedAtSecond,
        lastUpdateTimestampSec: v.lastUpdatedSecond,
        estimatedArrivalSecond: v.estimatedArrivalSecond,
        trackingStatus: v.status,
        sequenceNumber: v.sequenceNumber,
      })),
      intersections: this.orderedNodeIds
        .map((id) => {
          const ctrl = this.controllers.get(id);
          if (!ctrl) return null;
          const a = ctrl.intersection.approaches;
          return {
            intersectionId: id,
            currentPhase: ctrl.intersection.currentPhase,
            phaseTimeElapsed: ctrl.intersection.phaseTimeElapsed,
            minGreen: ctrl.config.minGreenTime,
            maxGreen: ctrl.config.maxGreenTime,
            starvationThreshold: ctrl.config.starvationThreshold,
            nsMaxWaitTime: Math.max(a.north.currentWaitTime, a.south.currentWaitTime),
            ewMaxWaitTime: Math.max(a.east.currentWaitTime, a.west.currentWaitTime),
            emergencyDirection: ctrl.intersection.emergencyDirection,
            strategy: ctrl.getStrategy(),
            strategyVersion: ctrl.strategyVersion,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    };

    backendClient
      .requestEmergencySync(syncReq)
      .then((res) => {
        if (
          !this.useBackendOptimizer ||
          !this.enableCorridorEmergencyPreemption ||
          this.corridorEpoch !== requestEpoch ||
          this.corridorStrategyVersion !== requestStrategyVersion ||
          this.activeEmergencySyncToken !== token ||
          this.activeEmergencySyncRequestId !== requestId
        ) {
          return;
        }
        if (!res) {
          this.backendEmergencyStatus.syncStatus = backendClient.getAvailable() ? 'fallback_local' : 'offline';
          this.backendEmergencyStatus.lastError = backendClient.getAvailable()
            ? 'Backend emergency sync returned no valid payload; local coordinator active'
            : 'Backend unreachable; deterministic local emergency control active';
          return;
        }
        this.applyValidatedBackendEmergencySyncResponse(
          res,
          dispatchSimSec,
          requestEpoch,
          requestStrategyVersion,
          requestId
        );
      })
      .catch(() => {
        if (this.corridorEpoch === requestEpoch && this.activeEmergencySyncToken === token) {
          this.backendEmergencyStatus.syncStatus = 'offline';
          this.backendEmergencyStatus.lastError = 'Backend emergency sync error; local authority active';
        }
      })
      .finally(() => {
        if (this.activeEmergencySyncToken === token) {
          this.activeEmergencySyncToken = null;
          this.activeEmergencySyncRequestId = null;
        }
      });
  }

  /**
   * Validates incoming Stage 6.3 backend emergency sync responses strictly against epoch,
   * strategyVersion, requestId, freshness bounds, and duplicate request guards.
   * Preserves local CorridorEmergencyPriorityManager + safetyStateMachine authority.
   */
  public applyValidatedBackendEmergencySyncResponse(
    res: BackendEmergencySyncResponse,
    dispatchSimSec: number,
    expectedEpoch: number = this.corridorEpoch,
    expectedStrategyVersion: number = this.corridorStrategyVersion,
    expectedRequestId?: string
  ): boolean {
    if (!res || typeof res !== 'object') {
      return false;
    }
    if (res.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION) {
      this.backendEmergencyStatus.staleRejections += 1;
      return false;
    }
    if (res.simulationEpoch !== this.corridorEpoch || res.simulationEpoch !== expectedEpoch) {
      this.backendEmergencyStatus.staleRejections += 1;
      return false;
    }
    if (res.strategyVersion !== this.corridorStrategyVersion || res.strategyVersion !== expectedStrategyVersion) {
      this.backendEmergencyStatus.staleRejections += 1;
      return false;
    }
    if (expectedRequestId && res.requestId !== expectedRequestId) {
      this.backendEmergencyStatus.staleRejections += 1;
      return false;
    }
    if (this.acceptedEmergencySyncRequestIds.has(res.requestId)) {
      this.backendEmergencyStatus.duplicateRejections += 1;
      return false;
    }
    const age = this.corridorSecond - dispatchSimSec;
    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > 5 ||
      res.simulationSecond < this.lastAcceptedEmergencySyncSimSec ||
      res.simulationSecond > this.corridorSecond
    ) {
      this.backendEmergencyStatus.staleRejections += 1;
      return false;
    }

    this.acceptedEmergencySyncRequestIds.add(res.requestId);
    if (this.acceptedEmergencySyncRequestIds.size > 100) {
      const oldest = this.acceptedEmergencySyncRequestIds.values().next().value;
      if (oldest !== undefined) this.acceptedEmergencySyncRequestIds.delete(oldest);
    }

    this.lastAcceptedEmergencySyncSimSec = Math.max(this.lastAcceptedEmergencySyncSimSec, res.simulationSecond);
    this.backendEmergencyStatus = {
      syncStatus: 'synced',
      lastSyncSimSec: res.simulationSecond,
      lastSyncEpoch: res.simulationEpoch,
      lastAcceptedRequestId: res.requestId,
      staleRejections: this.backendEmergencyStatus.staleRejections,
      duplicateRejections: this.backendEmergencyStatus.duplicateRejections,
      acceptedTelemetryCount: res.acceptedTelemetryCount,
      rejectedTelemetryCount: res.rejectedTelemetryCount,
      advisoriesByIntersection: { ...res.advisoriesByIntersection },
      backendActiveRequests: [...res.activeRequests],
      backendRecentRequests: [...res.recentRequests],
      lastError: null,
    };

    return true;
  }

  /**
   * Validates and dispatches a manual Stage 6.3 operator emergency request through
   * the exact same Stage 6.1/6.2 validation, route checks, safety gates, and mandatory clearances
   * as an automatically detected emergency vehicle.
   */
  public submitOperatorEmergencyRequest(
    input: OperatorEmergencyRequestInput
  ): OperatorEmergencyDispatchResult {
    const ctrl = this.controllers.get(input.intersectionId);
    if (!ctrl) {
      return { accepted: false, reason: `Unknown intersection '${input.intersectionId}'.` };
    }

    const simSec = this.corridorSecond;
    const rawId = input.vehicleId?.trim();
    const vehicleId =
      rawId && rawId.length > 0
        ? rawId
        : `op-${input.category}-${input.intersectionId}-${simSec}-${++this.emergencySyncSequence}`;

    const outLink = this.outgoingLinkIndex.get(this.makeRouteKey(input.intersectionId, input.travelDirection));
    const intendedNextIntersectionId = outLink ? outLink.config.toIntersectionId : null;

    const regResult = this.emergencyTracker.registerObservation(
      {
        vehicleId,
        category: input.category,
        currentIntersectionId: input.intersectionId,
        travelDirection: input.travelDirection,
        intendedNextIntersectionId,
        timestampSec: simSec,
        detectionTimestampSec: simSec,
        estimatedArrivalSecond: null,
        status: 'detected',
        sourceType: 'queue',
        statusReason: `Operator-validated ${input.category.toUpperCase()} dispatch at ${input.intersectionId} (${input.travelDirection.toUpperCase()})`,
      },
      simSec
    );

    if (!regResult.accepted) {
      return {
        accepted: false,
        reason: regResult.rejectionReason ?? 'Operator emergency request failed safety/validation checks.',
      };
    }

    ctrl.receiveTransferredVehicles(
      input.travelDirection,
      [
        {
          id: vehicleId,
          direction: input.travelDirection,
          entrySecond: simSec,
          type: 'emergency',
          emergencyCategory: input.category,
          originIntersectionId: input.intersectionId,
          corridorEntrySecond: simSec,
        },
      ],
      'adaptive'
    );

    this.synchronizeEmergencyPriorityCorridor(simSec);

    const reqId = `opreq-e${this.corridorEpoch}-t${simSec}-${vehicleId}`;
    this.logCorridorDiagnostic(
      'EMERGENCY_OVERRIDE',
      `Operator Emergency Dispatched (${input.category.toUpperCase()})`,
      `Validated emergency ${vehicleId} placed on ${input.intersectionId} (${input.travelDirection.toUpperCase()}). Mandatory clearance and safety checks remain enforced.`,
      'warning',
      input.intersectionId
    );

    if (this.useBackendOptimizer) {
      void backendClient.submitOperatorEmergencyRequest({
        schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
        simulationEpoch: this.corridorEpoch,
        simulationSecond: simSec,
        requestId: reqId,
        vehicleId,
        category: input.category,
        intersectionId: input.intersectionId,
        travelDirection: input.travelDirection,
        intendedNextIntersectionId,
      });
    }

    return {
      accepted: true,
      reason: `Validated operator emergency '${vehicleId}' active at ${input.intersectionId} (${input.travelDirection.toUpperCase()}).`,
      vehicleId,
      requestId: reqId,
    };
  }

  /**
   * Stage 7.1 Advanced Corridor Congestion Prediction builder.
   * Aggregates read-only telemetry from stages 1-6 (rolling history, comm freshness,
   * platoon transit, green-wave state, downstream spillback, emergency status) without altering signals.
   */
  public buildAdvancedCorridorPredictionRequest(
    simSec: number,
    approachingByDest: Map<string, number> = new Map()
  ): AdvancedCorridorPredictionRequest {
    const commSnapshot = this.communicationService.getHealthSnapshot(simSec);
    const platoonSnap = this.platoonTracker.getSnapshot(simSec);
    const spillbackSnap = this.spillbackMonitor.getSnapshot(this.enableSpillbackProtection);
    const gwStats = this.greenWaveCoordinator.getStats(simSec);
    const epSnap = this.emergencyPriorityManager.getSnapshot(simSec);

    const activeGwTargets = new Set(
      gwStats.activeRecommendations.filter((r) => r.appliedToController).map((r) => r.targetIntersectionId)
    );

    const computeSimpleSlope = (vals: number[]): number => {
      if (vals.length < 2) return 0;
      const mx = (vals.length - 1) / 2;
      const my = vals.reduce((a, b) => a + b, 0) / vals.length;
      let num = 0;
      let den = 0;
      for (let i = 0; i < vals.length; i++) {
        const dx = i - mx;
        num += dx * (vals[i] - my);
        den += dx * dx;
      }
      return den > 0 ? num / den : 0;
    };

    const nodeInputs: AdvancedCorridorPredictionNodeInput[] = [];
    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (!ctrl) return;
      const history = ctrl.getTelemetryHistory();
      const approaches = ctrl.intersection.approaches;
      const maxDensity = Math.max(
        approaches.north.trafficDensity,
        approaches.south.trafficDensity,
        approaches.east.trafficDensity,
        approaches.west.trafficDensity
      );
      const maxWait = Math.max(
        approaches.north.currentWaitTime,
        approaches.south.currentWaitTime,
        approaches.east.currentWaitTime,
        approaches.west.currentWaitTime
      );
      const nsQueued = approaches.north.vehicleCount + approaches.south.vehicleCount;
      const ewQueued = approaches.east.vehicleCount + approaches.west.vehicleCount;
      const lastTelemetrySecond = history.length > 0 ? history[history.length - 1].second : null;

      const nodeComm = commSnapshot.metrics.nodeHealth[id];
      const latestCommTelemetry = commSnapshot.latestTelemetryByIntersection[id];
      const nodeTelemetryAgeSec = latestCommTelemetry
        ? Math.max(0, simSec - latestCommTelemetry.simulationSecond)
        : null;
      const nodeTelemetryFresh = Boolean(
        commSnapshot.metrics.serviceAvailable &&
        latestCommTelemetry &&
        nodeTelemetryAgeSec !== null &&
        nodeTelemetryAgeSec <= 5 &&
        (!nodeComm || nodeComm.status === 'connected')
      );

      let inboundTransitVehicles = 0;
      let upstreamQueueSlopePerSec = 0;
      let upstreamCount = 0;
      this.links.forEach((link) => {
        if (link.config.toIntersectionId === id) {
          inboundTransitVehicles += link.adaptiveInTransit.length;
          const upCtrl = this.controllers.get(link.config.fromIntersectionId);
          if (upCtrl) {
            const upHist = upCtrl.getTelemetryHistory();
            if (upHist.length >= 2) {
              upstreamQueueSlopePerSec += computeSimpleSlope(upHist.map((s) => s.totalQueued));
              upstreamCount += 1;
            }
          }
        }
      });
      if (upstreamCount > 1) {
        upstreamQueueSlopePerSec /= upstreamCount;
      }

      const inboundPlatoonFromTracker = platoonSnap.activePlatoons
        .filter(
          (p) =>
            p.destinationIntersectionId === id &&
            (p.status === 'detected' || p.status === 'in_transit' || p.status === 'approaching')
        )
        .reduce((sum, p) => sum + Math.max(0, p.estimatedVehicleCount - p.arrivedVehicleCount), 0);
      const inboundPlatoonVehicles = Math.max(
        approachingByDest.get(id) ?? 0,
        inboundPlatoonFromTracker
      );

      const outgoingEstimates = spillbackSnap.linkEstimates.filter(
        (est) => est.originIntersectionId === id
      );
      const downstreamOccupancyPct = outgoingEstimates.reduce(
        (mx, est) => Math.max(mx, est.projectedOccupancyPct ?? est.currentOccupancyPct ?? 0),
        0
      );
      let downstreamCapacityStatus: AdvancedCorridorPredictionNodeInput['downstreamCapacityStatus'] =
        'AVAILABLE';
      let downstreamSpillbackRisk: AdvancedCorridorPredictionNodeInput['downstreamSpillbackRisk'] =
        'NONE';
      const spillRank: Record<string, number> = {
        NONE: 0,
        UNKNOWN: 1,
        ELEVATED: 2,
        HIGH: 3,
        CRITICAL: 4,
      };
      const capRank: Record<string, number> = {
        AVAILABLE: 0,
        CONSTRAINED: 1,
        RECOVERING: 2,
        SATURATED: 3,
        UNAVAILABLE: 4,
      };
      outgoingEstimates.forEach((est) => {
        if ((capRank[est.capacityStatus] ?? 0) > (capRank[downstreamCapacityStatus] ?? 0)) {
          downstreamCapacityStatus = est.capacityStatus;
        }
        if ((spillRank[est.spillbackRisk] ?? 0) > (spillRank[downstreamSpillbackRisk] ?? 0)) {
          downstreamSpillbackRisk = est.spillbackRisk;
        }
      });

      const epAxis = epSnap.activeTargetAxesByIntersection[id];
      const emergencyActive = Boolean(
        ctrl.intersection.emergencyActive || (epAxis !== undefined && epAxis !== null)
      );

      nodeInputs.push({
        intersectionId: id,
        simulationSecond: simSec,
        currentQueue: ctrl.intersection.totalVehiclesQueued,
        maxDensity,
        averageWaitTime: ctrl.intersection.averageWaitTimeOverall,
        maxWaitTime: maxWait,
        nsQueued,
        ewQueued,
        lastTelemetrySecond,
        commAvailable: commSnapshot.metrics.serviceAvailable,
        nodeTelemetryFresh,
        nodeTelemetryAgeSec,
        inboundPlatoonVehicles,
        inboundTransitVehicles,
        upstreamQueueSlopePerSec: Math.round(upstreamQueueSlopePerSec * 1000) / 1000,
        greenWaveActiveForNode: this.greenWaveEnabled && activeGwTargets.has(id),
        spillbackHoldActive: ctrl.isSpillbackHoldActive(),
        downstreamCapacityStatus,
        downstreamSpillbackRisk,
        downstreamOccupancyPct,
        emergencyActive,
        history,
      });
    });

    return {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: this.corridorEpoch,
      simulationSecond: simSec,
      strategyVersion: this.corridorStrategyVersion,
      requestId: `advpred-e${this.corridorEpoch}-v${this.corridorStrategyVersion}-t${simSec}-s${++this.advancedPredSequence}`,
      intersections: nodeInputs,
    };
  }

  private updateLocalAdvancedPrediction(req: AdvancedCorridorPredictionRequest): void {
    const localResp = computeAdvancedCorridorPrediction(req);
    const prev = this.latestAdvancedPrediction;
    const preserveRecentBackend =
      Boolean(
        this.useBackendOptimizer &&
        prev &&
        prev.source === 'backend' &&
        prev.simulationEpoch === this.corridorEpoch &&
        prev.strategyVersion === this.corridorStrategyVersion &&
        prev.lastBackendSyncSimSec !== null &&
        req.simulationSecond - prev.lastBackendSyncSimSec <= 2
      );

    this.latestAdvancedPrediction = {
      schemaVersion: localResp.schemaVersion,
      simulationEpoch: localResp.simulationEpoch,
      simulationSecond: localResp.simulationSecond,
      strategyVersion: localResp.strategyVersion,
      source: preserveRecentBackend && prev ? prev.source : 'local',
      syncStatus: !this.useBackendOptimizer
        ? 'fallback_local'
        : prev?.syncStatus ?? 'fallback_local',
      lastBackendSyncSimSec: prev?.lastBackendSyncSimSec ?? null,
      lastAcceptedRequestId: prev?.lastAcceptedRequestId ?? null,
      staleRejections: prev?.staleRejections ?? 0,
      duplicateRejections: prev?.duplicateRejections ?? 0,
      staleNodeIds: localResp.staleNodeIds,
      missingNodeIds: localResp.missingNodeIds,
      totalCurrentQueue: localResp.totalCurrentQueue,
      predictedTotalQueue30s: localResp.predictedTotalQueue30s,
      predictedTotalQueue60s: localResp.predictedTotalQueue60s,
      predictedTotalQueue120s: localResp.predictedTotalQueue120s,
      corridorCongestionLevel: localResp.corridorCongestionLevel,
      corridorSpillbackRisk: localResp.corridorSpillbackRisk,
      corridorTrend: localResp.corridorTrend,
      averageConfidence: localResp.averageConfidence,
      highestRiskIntersectionId: localResp.highestRiskIntersectionId,
      nodePredictions: localResp.nodePredictions,
      lastError: prev?.lastError ?? null,
    };
  }

  private dispatchAsyncAdvancedCorridorPrediction(req: AdvancedCorridorPredictionRequest): void {
    if (!this.useBackendOptimizer) {
      if (this.latestAdvancedPrediction) {
        this.latestAdvancedPrediction.syncStatus = 'fallback_local';
        this.latestAdvancedPrediction.source = 'local';
      }
      return;
    }
    if (this.corridorSecond - this.lastAdvancedPredDispatchSimSec < 2) return;
    if (this.activeAdvancedPredToken !== null || backendClient.hasAdvancedPredictionInFlight()) {
      return;
    }

    const requestEpoch = req.simulationEpoch;
    const requestStrategyVersion = req.strategyVersion;
    const dispatchSimSec = req.simulationSecond;
    const requestId = req.requestId;
    const token = ++this.advancedPredSequence;

    this.lastAdvancedPredDispatchSimSec = dispatchSimSec;
    this.activeAdvancedPredToken = token;
    this.activeAdvancedPredRequestId = requestId;
    if (this.latestAdvancedPrediction) {
      this.latestAdvancedPrediction.syncStatus = 'syncing';
    }

    backendClient
      .requestAdvancedCorridorPrediction(req)
      .then((res) => {
        if (
          !this.useBackendOptimizer ||
          this.corridorEpoch !== requestEpoch ||
          this.corridorStrategyVersion !== requestStrategyVersion ||
          this.activeAdvancedPredToken !== token ||
          this.activeAdvancedPredRequestId !== requestId
        ) {
          return;
        }
        if (!res) {
          if (this.latestAdvancedPrediction) {
            this.latestAdvancedPrediction.syncStatus = backendClient.getAvailable()
              ? 'fallback_local'
              : 'offline';
            this.latestAdvancedPrediction.source = 'local';
            this.latestAdvancedPrediction.lastError = backendClient.getAvailable()
              ? 'Backend returned no valid advanced prediction; local forecast active'
              : 'Backend unreachable; deterministic local prediction active';
          }
          return;
        }
        this.applyValidatedBackendAdvancedPrediction(
          res,
          dispatchSimSec,
          requestEpoch,
          requestStrategyVersion,
          requestId
        );
      })
      .catch(() => {
        if (
          this.corridorEpoch === requestEpoch &&
          this.activeAdvancedPredToken === token &&
          this.latestAdvancedPrediction
        ) {
          this.latestAdvancedPrediction.syncStatus = 'offline';
          this.latestAdvancedPrediction.source = 'local';
          this.latestAdvancedPrediction.lastError =
            'Backend prediction request error; deterministic local prediction active';
        }
      })
      .finally(() => {
        if (this.activeAdvancedPredToken === token) {
          this.activeAdvancedPredToken = null;
          this.activeAdvancedPredRequestId = null;
        }
      });
  }

  /**
   * Validates Stage 7.1 backend prediction responses strictly against schemaVersion,
   * simulationEpoch, strategyVersion, requestId, duplicate IDs, and 0..5s staleness bounds.
   */
  public applyValidatedBackendAdvancedPrediction(
    res: AdvancedCorridorPredictionResponse,
    dispatchSimSec: number,
    expectedEpoch: number = this.corridorEpoch,
    expectedStrategyVersion: number = this.corridorStrategyVersion,
    expectedRequestId?: string
  ): boolean {
    if (!res || typeof res !== 'object') return false;

    const bumpStale = () => {
      if (this.latestAdvancedPrediction) {
        this.latestAdvancedPrediction.staleRejections += 1;
      }
    };

    if (res.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION) {
      bumpStale();
      return false;
    }
    if (res.simulationEpoch !== this.corridorEpoch || res.simulationEpoch !== expectedEpoch) {
      bumpStale();
      return false;
    }
    if (
      res.strategyVersion !== this.corridorStrategyVersion ||
      res.strategyVersion !== expectedStrategyVersion
    ) {
      bumpStale();
      return false;
    }
    if (expectedRequestId && res.requestId !== expectedRequestId) {
      bumpStale();
      return false;
    }
    if (this.acceptedAdvancedPredRequestIds.has(res.requestId)) {
      if (this.latestAdvancedPrediction) {
        this.latestAdvancedPrediction.duplicateRejections += 1;
      }
      return false;
    }

    const age = this.corridorSecond - dispatchSimSec;
    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > 5 ||
      res.simulationSecond < this.lastAcceptedAdvancedPredSimSec ||
      res.simulationSecond > this.corridorSecond
    ) {
      bumpStale();
      return false;
    }

    this.acceptedAdvancedPredRequestIds.add(res.requestId);
    if (this.acceptedAdvancedPredRequestIds.size > 100) {
      const oldest = this.acceptedAdvancedPredRequestIds.values().next().value;
      if (oldest !== undefined) this.acceptedAdvancedPredRequestIds.delete(oldest);
    }

    this.lastAcceptedAdvancedPredSimSec = Math.max(
      this.lastAcceptedAdvancedPredSimSec,
      res.simulationSecond
    );

    const prevStale = this.latestAdvancedPrediction?.staleRejections ?? 0;
    const prevDup = this.latestAdvancedPrediction?.duplicateRejections ?? 0;

    this.latestAdvancedPrediction = {
      schemaVersion: res.schemaVersion,
      simulationEpoch: res.simulationEpoch,
      simulationSecond: res.simulationSecond,
      strategyVersion: res.strategyVersion,
      source: 'backend',
      syncStatus: 'synced',
      lastBackendSyncSimSec: res.simulationSecond,
      lastAcceptedRequestId: res.requestId,
      staleRejections: prevStale,
      duplicateRejections: prevDup,
      staleNodeIds: [...res.staleNodeIds],
      missingNodeIds: [...res.missingNodeIds],
      totalCurrentQueue: res.totalCurrentQueue,
      predictedTotalQueue30s: res.predictedTotalQueue30s,
      predictedTotalQueue60s: res.predictedTotalQueue60s,
      predictedTotalQueue120s: res.predictedTotalQueue120s,
      corridorCongestionLevel: res.corridorCongestionLevel,
      corridorSpillbackRisk: res.corridorSpillbackRisk,
      corridorTrend: res.corridorTrend,
      averageConfidence: res.averageConfidence,
      highestRiskIntersectionId: res.highestRiskIntersectionId,
      nodePredictions: { ...res.nodePredictions },
      lastError: null,
    };
    return true;
  }

  /**
   * Stage 7.2 Intelligent Traffic Anomaly Detection request builder.
   * Uses read-only telemetry and Stage 7.1 prediction context; never modifies signals.
   */
  public buildAnomalyEvaluationRequest(
    advReq?: AdvancedCorridorPredictionRequest
  ): AnomalyEvaluationRequest {
    const baseReq = advReq ?? this.buildAdvancedCorridorPredictionRequest(this.corridorSecond);
    const advSnap = this.latestAdvancedPrediction;
    return {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: baseReq.simulationEpoch,
      simulationSecond: baseReq.simulationSecond,
      strategyVersion: baseReq.strategyVersion,
      requestId: `anom-e${baseReq.simulationEpoch}-v${baseReq.strategyVersion}-t${baseReq.simulationSecond}-s${++this.anomalySequence}`,
      nodes: baseReq.intersections.map((nodeInp) => {
        const ctrl = this.controllers.get(nodeInp.intersectionId);
        const pred = advSnap?.nodePredictions?.[nodeInp.intersectionId];
        return {
          nodeInput: nodeInp,
          arrivalRateLevel: ctrl?.config.arrivalRateLevel ?? 'moderate',
          activePhase: ctrl?.intersection.currentPhase ?? 'NORTH_SOUTH_GREEN',
          phaseTimeElapsed: ctrl?.intersection.phaseTimeElapsed ?? 0,
          minGreenTime: ctrl?.config.minGreenTime ?? 10,
          predictedQueue60s: pred?.horizons[60].predictedQueueLength ?? nodeInp.currentQueue,
          predictedSpillbackRisk: pred?.predictedSpillbackRisk ?? nodeInp.downstreamSpillbackRisk,
        };
      }),
    };
  }

  private updateLocalAnomalies(req: AnomalyEvaluationRequest): void {
    const localSnap = this.anomalyManager.evaluate(req);
    const prev = this.latestAnomalySnapshot;
    const preserveRecentBackend =
      Boolean(
        this.useBackendOptimizer &&
          prev &&
          prev.source === 'backend' &&
          prev.simulationEpoch === this.corridorEpoch &&
          prev.strategyVersion === this.corridorStrategyVersion &&
          prev.lastBackendSyncSimSec !== null &&
          req.simulationSecond - prev.lastBackendSyncSimSec <= 2
      );

    this.latestAnomalySnapshot = {
      ...localSnap,
      source: preserveRecentBackend && prev ? prev.source : 'local',
      syncStatus: !this.useBackendOptimizer
        ? 'fallback_local'
        : prev?.syncStatus ?? 'fallback_local',
      lastBackendSyncSimSec: prev?.lastBackendSyncSimSec ?? null,
      lastAcceptedRequestId: prev?.lastAcceptedRequestId ?? null,
      staleRejections: prev?.staleRejections ?? 0,
      duplicateRejections: prev?.duplicateRejections ?? 0,
      lastError: prev?.lastError ?? null,
    };
  }

  private dispatchAsyncAnomalyEvaluation(req: AnomalyEvaluationRequest): void {
    if (!this.useBackendOptimizer) {
      if (this.latestAnomalySnapshot) {
        this.latestAnomalySnapshot.syncStatus = 'fallback_local';
        this.latestAnomalySnapshot.source = 'local';
      }
      return;
    }
    if (this.corridorSecond - this.lastAnomalyDispatchSimSec < 2) return;
    if (this.activeAnomalyToken !== null || backendClient.hasAnomalyEvalInFlight()) {
      return;
    }

    const requestEpoch = req.simulationEpoch;
    const requestStrategyVersion = req.strategyVersion;
    const dispatchSimSec = req.simulationSecond;
    const requestId = req.requestId;
    const token = ++this.anomalySequence;

    this.lastAnomalyDispatchSimSec = dispatchSimSec;
    this.activeAnomalyToken = token;
    this.activeAnomalyRequestId = requestId;
    if (this.latestAnomalySnapshot) {
      this.latestAnomalySnapshot.syncStatus = 'syncing';
    }

    backendClient
      .evaluateTrafficAnomalies(req)
      .then((res) => {
        if (
          !this.useBackendOptimizer ||
          this.corridorEpoch !== requestEpoch ||
          this.corridorStrategyVersion !== requestStrategyVersion ||
          this.activeAnomalyToken !== token ||
          this.activeAnomalyRequestId !== requestId
        ) {
          return;
        }
        if (!res) {
          if (this.latestAnomalySnapshot) {
            this.latestAnomalySnapshot.syncStatus = backendClient.getAvailable()
              ? 'fallback_local'
              : 'offline';
            this.latestAnomalySnapshot.source = 'local';
            this.latestAnomalySnapshot.lastError = backendClient.getAvailable()
              ? 'Backend returned no valid anomaly payload; local detector active'
              : 'Backend unreachable; deterministic local anomaly detector active';
          }
          return;
        }
        this.applyValidatedBackendAnomalyResponse(
          res,
          dispatchSimSec,
          requestEpoch,
          requestStrategyVersion,
          requestId
        );
      })
      .catch(() => {
        if (
          this.corridorEpoch === requestEpoch &&
          this.activeAnomalyToken === token &&
          this.latestAnomalySnapshot
        ) {
          this.latestAnomalySnapshot.syncStatus = 'offline';
          this.latestAnomalySnapshot.source = 'local';
          this.latestAnomalySnapshot.lastError =
            'Backend anomaly detection error; deterministic local detector active';
        }
      })
      .finally(() => {
        if (this.activeAnomalyToken === token) {
          this.activeAnomalyToken = null;
          this.activeAnomalyRequestId = null;
        }
      });
  }

  /**
   * Validates incoming Stage 7.2 backend anomaly snapshots strictly against schemaVersion,
   * epoch, strategyVersion, requestId, duplicate IDs, and 0..5s staleness bounds.
   */
  public applyValidatedBackendAnomalyResponse(
    res: CorridorAnomalySnapshot,
    dispatchSimSec: number,
    expectedEpoch: number = this.corridorEpoch,
    expectedStrategyVersion: number = this.corridorStrategyVersion,
    expectedRequestId?: string
  ): boolean {
    if (!res || typeof res !== 'object') return false;

    const bumpStale = () => {
      if (this.latestAnomalySnapshot) {
        this.latestAnomalySnapshot.staleRejections += 1;
      }
    };

    if (res.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION) {
      bumpStale();
      return false;
    }
    if (res.simulationEpoch !== this.corridorEpoch || res.simulationEpoch !== expectedEpoch) {
      bumpStale();
      return false;
    }
    if (
      res.strategyVersion !== this.corridorStrategyVersion ||
      res.strategyVersion !== expectedStrategyVersion
    ) {
      bumpStale();
      return false;
    }
    if (expectedRequestId && res.requestId !== expectedRequestId) {
      bumpStale();
      return false;
    }
    if (this.acceptedAnomalyRequestIds.has(res.requestId)) {
      if (this.latestAnomalySnapshot) {
        this.latestAnomalySnapshot.duplicateRejections += 1;
      }
      return false;
    }

    const age = this.corridorSecond - dispatchSimSec;
    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > 5 ||
      res.simulationSecond < this.lastAcceptedAnomalySimSec ||
      res.simulationSecond > this.corridorSecond
    ) {
      bumpStale();
      return false;
    }

    this.acceptedAnomalyRequestIds.add(res.requestId);
    if (this.acceptedAnomalyRequestIds.size > 100) {
      const oldest = this.acceptedAnomalyRequestIds.values().next().value;
      if (oldest !== undefined) this.acceptedAnomalyRequestIds.delete(oldest);
    }

    this.lastAcceptedAnomalySimSec = Math.max(this.lastAcceptedAnomalySimSec, res.simulationSecond);
    const prevStale = this.latestAnomalySnapshot?.staleRejections ?? 0;
    const prevDup = this.latestAnomalySnapshot?.duplicateRejections ?? 0;

    this.latestAnomalySnapshot = {
      ...res,
      source: 'backend',
      syncStatus: 'synced',
      lastBackendSyncSimSec: res.simulationSecond,
      lastAcceptedRequestId: res.requestId,
      staleRejections: prevStale + (res.staleRejections ?? 0),
      duplicateRejections: prevDup + (res.duplicateRejections ?? 0),
      activeAnomalies: [...res.activeAnomalies],
      recentHistory: [...res.recentHistory],
      corridorEvents: [...res.corridorEvents],
      rejectedReasons: [...res.rejectedReasons],
      lastError: null,
    };
    return true;
  }

  /**
   * Stage 7.3 Historical Traffic Analysis interval collector and async backend sync.
   * Tied strictly to simulation seconds (collectionIntervalSec), read-only, bounded, and epoch-isolated.
   */
  private collectAndSyncHistoricalInterval(simSec: number): void {
    if (!this.historicalService.shouldCollectAtSecond(simSec)) return;

    const spillSnap = this.spillbackMonitor.getSnapshot(this.enableSpillbackProtection);
    const anomSnap = this.latestAnomalySnapshot;
    const epSnap = this.emergencyPriorityManager.getSnapshot(simSec);
    const nodes = this.orderedNodeIds
      .map((id) => {
        const ctrl = this.controllers.get(id);
        if (!ctrl) return null;
        const inter = ctrl.intersection;
        const a = inter.approaches;
        const maxDens = Math.max(
          a.north.trafficDensity,
          a.south.trafficDensity,
          a.east.trafficDensity,
          a.west.trafficDensity
        );
        const spillActive = spillSnap.linkEstimates.some(
          (est) =>
            est.originIntersectionId === id &&
            (est.capacityStatus === 'SATURATED' || est.spillbackRisk === 'CRITICAL')
        );
        const epAxis = epSnap.activeTargetAxesByIntersection[id];
        const emgActive = Boolean(inter.emergencyActive || (epAxis !== undefined && epAxis !== null));
        const anomCnt = anomSnap
          ? anomSnap.activeAnomalies.filter((an) => an.intersectionId === id).length
          : 0;

        return {
          intersectionId: id,
          nsVehicles: a.north.vehicleCount + a.south.vehicleCount,
          ewVehicles: a.east.vehicleCount + a.west.vehicleCount,
          totalQueueLength: inter.totalVehiclesQueued,
          averageWaitTimeSec: inter.averageWaitTimeOverall,
          trafficDensityPct: maxDens,
          cumulativeVehiclesServed: inter.totalVehiclesServed,
          congestionLevel: inter.overallCongestion,
          signalPhase: inter.currentPhase,
          phaseTimeElapsed: inter.phaseTimeElapsed,
          greenDurationScheduled: inter.phaseTimeTotal,
          emergencyActive: emgActive,
          spillbackActive: spillActive || ctrl.isSpillbackHoldActive(),
          anomalyCount: anomCnt,
          strategy: ctrl.getStrategy(),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const { records, events } = this.historicalService.recordCorridorInterval({
      epoch: this.corridorEpoch,
      simulationSecond: simSec,
      nodes,
    });

    if (!this.useBackendOptimizer || records.length === 0) {
      this.historicalSyncStatus = 'fallback_local';
      return;
    }
    if (this.activeHistoryToken !== null || backendClient.hasHistoricalSyncInFlight()) {
      return;
    }

    const requestEpoch = this.corridorEpoch;
    const requestStrategyVersion = this.corridorStrategyVersion;
    const token = ++this.historySyncSequence;
    const requestId = `hrec-e${requestEpoch}-t${simSec}-s${token}`;
    const batchReq: HistoricalRecordBatchRequest = {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: requestEpoch,
      simulationSecond: simSec,
      requestId,
      records,
      events,
    };

    this.activeHistoryToken = token;
    this.activeHistoryRequestId = requestId;
    this.historicalSyncStatus = 'syncing';

    backendClient
      .recordHistoricalBatch(batchReq)
      .then((res) => {
        if (
          !this.useBackendOptimizer ||
          this.corridorEpoch !== requestEpoch ||
          this.corridorStrategyVersion !== requestStrategyVersion ||
          this.activeHistoryToken !== token ||
          this.activeHistoryRequestId !== requestId
        ) {
          return;
        }
        if (!res) {
          this.historicalSyncStatus = backendClient.getAvailable() ? 'fallback_local' : 'offline';
          this.historicalLastError = backendClient.getAvailable()
            ? 'Backend historical sync returned no valid payload; local repository active'
            : 'Backend unreachable; deterministic local historical repository active';
          return;
        }
        this.applyValidatedBackendHistoryResponse(
          res.snapshot,
          simSec,
          requestEpoch,
          requestId,
          requestStrategyVersion
        );
      })
      .catch(() => {
        if (
          this.corridorEpoch === requestEpoch &&
          this.corridorStrategyVersion === requestStrategyVersion &&
          this.activeHistoryToken === token
        ) {
          this.historicalSyncStatus = 'offline';
          this.historicalLastError = 'Backend historical sync error; local repository active';
        }
      })
      .finally(() => {
        if (this.activeHistoryToken === token) {
          this.activeHistoryToken = null;
          this.activeHistoryRequestId = null;
        }
      });
  }

  /**
   * Validates incoming Stage 7.3 backend historical snapshots strictly against schemaVersion,
   * simulationEpoch, strategyVersion, duplicate requestId, and chronological ordering.
   */
  public applyValidatedBackendHistoryResponse(
    snap: HistoricalAnalyticsSnapshot,
    dispatchSimSec: number,
    expectedEpoch: number = this.corridorEpoch,
    expectedRequestId?: string,
    expectedStrategyVersion: number = this.corridorStrategyVersion
  ): boolean {
    if (!snap || typeof snap !== 'object') return false;
    if (snap.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION) {
      this.historicalStaleRejections += 1;
      return false;
    }
    if (snap.simulationEpoch !== this.corridorEpoch || snap.simulationEpoch !== expectedEpoch) {
      this.historicalStaleRejections += 1;
      return false;
    }
    if (expectedStrategyVersion !== this.corridorStrategyVersion) {
      this.historicalStaleRejections += 1;
      return false;
    }
    if (expectedRequestId && snap.lastAcceptedRequestId && snap.lastAcceptedRequestId !== expectedRequestId) {
      this.historicalStaleRejections += 1;
      return false;
    }
    if (expectedRequestId && this.acceptedHistoryRequestIds.has(expectedRequestId)) {
      this.historicalDupRejections += 1;
      return false;
    }
    const age = this.corridorSecond - dispatchSimSec;
    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > 8 ||
      snap.simulationSecond < this.lastAcceptedHistorySimSec ||
      snap.simulationSecond > this.corridorSecond
    ) {
      this.historicalStaleRejections += 1;
      return false;
    }

    if (expectedRequestId) {
      this.acceptedHistoryRequestIds.add(expectedRequestId);
      if (this.acceptedHistoryRequestIds.size > 100) {
        const oldest = this.acceptedHistoryRequestIds.values().next().value;
        if (oldest !== undefined) this.acceptedHistoryRequestIds.delete(oldest);
      }
      this.historicalLastAcceptedReqId = expectedRequestId;
    }
    this.lastAcceptedHistorySimSec = Math.max(this.lastAcceptedHistorySimSec, snap.simulationSecond);
    this.historicalSyncStatus = 'synced';
    this.historicalLastBackendSyncSimSec = snap.simulationSecond;
    this.historicalLastError = null;
    return true;
  }

  public queryHistoricalAnalytics(
    filter: HistoricalQueryFilter = {}
  ): HistoricalAnalyticsSnapshot {
    const local = this.historicalService.query(filter);
    return {
      ...local,
      source: this.historicalSyncStatus === 'synced' && this.useBackendOptimizer ? 'backend' : 'local',
      syncStatus: this.useBackendOptimizer ? this.historicalSyncStatus : 'fallback_local',
      lastBackendSyncSimSec: this.historicalLastBackendSyncSimSec,
      lastAcceptedRequestId: this.historicalLastAcceptedReqId,
      staleRejections: this.historicalStaleRejections,
      duplicateRejections: this.historicalDupRejections,
      lastError: this.historicalLastError,
    };
  }

  public getHistoricalAnalyticsSnapshot(): HistoricalAnalyticsSnapshot {
    return this.queryHistoricalAnalytics({
      simulationEpoch: this.corridorEpoch,
      intersectionId: 'all',
      windowSec: 60,
    });
  }

  public getHistoricalService(): HistoricalTrafficService {
    return this.historicalService;
  }

  /**
   * Stage 7.4 strictly read-only per-tick performance observation collector.
   * Updates max queues/waits, saturation duration, safety invariant faults,
   * and emergency response/clearance durations without modifying signal control.
   */
  private updatePerformanceMetricsTick(simSec: number): void {
    let anySaturated = false;
    const spillSnap = this.spillbackMonitor.getSnapshot(this.enableSpillbackProtection);
    if (spillSnap.saturatedLinkCount > 0) {
      anySaturated = true;
    }
    if (anySaturated) {
      this.perfSaturationSecondsTotal += 1;
    }

    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (!ctrl) return;
      const inter = ctrl.intersection;
      if (inter.safetyViolationDetected) {
        this.perfSafetyViolationsCount += 1;
      }
      const a = inter.approaches;
      const nodeMaxW = Math.max(
        a.north.currentWaitTime,
        a.south.currentWaitTime,
        a.east.currentWaitTime,
        a.west.currentWaitTime
      );
      this.perfMaxQueueByNode.set(
        id,
        Math.max(this.perfMaxQueueByNode.get(id) ?? 0, inter.totalVehiclesQueued)
      );
      this.perfMaxWaitByNode.set(id, Math.max(this.perfMaxWaitByNode.get(id) ?? 0, nodeMaxW));
    });

    const epSnap = this.emergencyPriorityManager.getSnapshot(simSec);
    epSnap.activeRequests.forEach((req) => {
      if (
        (req.status === 'serving' || req.status === 'preparing' || req.status === 'active') &&
        !this.perfRecordedEmergencyResponses.has(req.vehicleId)
      ) {
        const respSec =
          req.servingStartedSecond !== null
            ? Math.max(0, req.servingStartedSecond - req.createdAtSecond)
            : Math.max(0, simSec - req.createdAtSecond);
        this.perfRecordedEmergencyResponses.set(req.vehicleId, respSec);
      }
    });

    const trSnap = this.emergencyTracker.getSnapshot(simSec);
    trSnap.recentVehicles.forEach((v) => {
      if (v.status === 'cleared' && !this.perfRecordedEmergencyClearances.has(v.vehicleId)) {
        this.perfRecordedEmergencyClearances.set(
          v.vehicleId,
          Math.max(1, v.lastUpdatedSecond - v.detectedAtSecond)
        );
      }
    });
  }

  public getLivePerformanceTelemetry(): LiveCorridorPerformanceTelemetry {
    const trSnap = this.emergencyTracker.getSnapshot(this.corridorSecond);
    const epSnap = this.emergencyPriorityManager.getSnapshot(this.corridorSecond);
    const plSnap = this.platoonTracker.getSnapshot(this.corridorSecond);

    let uniqueCorridorVehiclesServed = 0;
    let intersectionPassesServed = 0;
    const maxQueueByNode: Record<string, number> = {};
    const maxWaitByNode: Record<string, number> = {};

    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (!ctrl) return;
      intersectionPassesServed += ctrl.intersection.totalVehiclesServed;
      const tb = ctrl.getTrafficBreakdown();
      uniqueCorridorVehiclesServed += tb.adaptive.corridorExited;
      maxQueueByNode[id] = this.perfMaxQueueByNode.get(id) ?? ctrl.intersection.totalVehiclesQueued;
      maxWaitByNode[id] = this.perfMaxWaitByNode.get(id) ?? 0;
    });

    const completedEmergencyUnits = trSnap.recentVehicles.filter((v) => v.status === 'cleared').length;
    const totalEmergencyUnits = trSnap.activeVehicles.length + trSnap.recentVehicles.length;

    return {
      simulationEpoch: this.corridorEpoch,
      simulationSecond: this.corridorSecond,
      durationSec: this.corridorSecond,
      uniqueCorridorVehiclesServed,
      intersectionPassesServed,
      maxQueueByNode,
      maxWaitByNode,
      saturationSecondsTotal: this.perfSaturationSecondsTotal,
      transitArrivalsCount: this.transitArrivalsCount,
      transitTravelTimeSumSec: this.transitTravelTimeSumSec,
      transitStopsOnArrivalCount: this.transitStopsOnArrivalCount,
      platoonDetectedCount: plSnap.totalDetectedCount,
      platoonArrivedCount: plSnap.totalArrivedCount,
      platoonVehiclesArrivedTotal: this.platoonVehiclesArrivedTotal,
      platoonVehiclesArrivedOnGreen: this.platoonVehiclesArrivedOnGreen,
      emergencyUnitsTotal: totalEmergencyUnits,
      emergencyUnitsCompleted: completedEmergencyUnits,
      emergencyResponseTimeSamplesSec: Array.from(this.perfRecordedEmergencyResponses.values()),
      emergencyClearanceTimeSamplesSec: Array.from(this.perfRecordedEmergencyClearances.values()),
      emergencyPreemptionActivations: epSnap.totalRequestsCreated,
      safetyInvariantViolations: this.perfSafetyViolationsCount,
      strategyPerNode: this.getCorridorStrategies(),
      globalStrategy: this.strategy,
    };
  }

  /**
   * Executes a reproducible matched-seed Stage 7.4 comparison benchmark across
   * Fixed, Webster, and Predictive strategies plus feature impact controls,
   * using isolated coordinator instances without mutating this live corridor.
   */
  public runMatchedPerformanceBenchmark(
    partialConfig: Partial<BenchmarkConfigSpec> = {}
  ): BenchmarkSuiteResult {
    const config: BenchmarkConfigSpec = {
      scenario: partialConfig.scenario ?? 'moderate',
      durationSec: Math.max(30, Math.min(600, Math.round(partialConfig.durationSec ?? 120))),
      baseSeed: Math.max(1, Math.round(partialConfig.baseSeed ?? 8400)),
      collectionIntervalSec: Math.max(1, Math.round(partialConfig.collectionIntervalSec ?? 5)),
      greenWaveEnabled: partialConfig.greenWaveEnabled ?? true,
      enableSpillbackProtection: partialConfig.enableSpillbackProtection ?? true,
      enableCorridorEmergencyPreemption: partialConfig.enableCorridorEmergencyPreemption ?? true,
      repeatedRuns: Math.max(1, Math.min(5, Math.round(partialConfig.repeatedRuns ?? 1))),
    };

    const result = runMatchedStrategyBenchmarkSuite({
      config,
      simulationEpoch: this.corridorEpoch,
      generatedAtSimSec: this.corridorSecond,
      includeFeatureImpacts: true,
      executor: (runParams) => {
        const sim = new CorridorCoordinator({
          strategy: runParams.strategy,
          baseSeed: runParams.seed,
          greenWaveEnabled: runParams.greenWaveEnabled,
          enableSpillbackProtection: runParams.enableSpillbackProtection,
          enableCorridorEmergencyPreemption: runParams.enableCorridorEmergencyPreemption,
          historyCollectionIntervalSec: runParams.collectionIntervalSec,
          config: { arrivalRateLevel: runParams.arrivalRateLevel },
        });
        sim.setUseBackendOptimizer(false);

        for (let t = 1; t <= runParams.durationSec; t++) {
          if (runParams.injectEmergencyAtSec !== undefined && t === runParams.injectEmergencyAtSec) {
            sim.submitOperatorEmergencyRequest({
              category: 'ambulance',
              intersectionId: 'int-01',
              travelDirection: 'south',
              vehicleId: `bench-amb-${runParams.strategy}-${runParams.seed}`,
            });
          }
          sim.step();
        }

        const records = sim.getHistoricalService().getRecordsForEpoch(0);
        const liveTelemetry = sim.getLivePerformanceTelemetry();
        const intersections = buildIntersectionPerformanceReports({
          records,
          liveTelemetry,
        });
        return { records, liveTelemetry, intersections };
      },
    });

    this.performanceService.addBenchmarkResult(result);

    if (this.useBackendOptimizer && !backendClient.hasPerformanceSyncInFlight()) {
      const requestEpoch = this.corridorEpoch;
      const requestStrategyVersion = this.corridorStrategyVersion;
      const reqId = `perf-e${requestEpoch}-t${this.corridorSecond}-s${++this.perfSequence}`;
      const token = this.perfSequence;
      const dispatchSimSec = this.corridorSecond;
      this.activePerfToken = token;
      this.activePerfRequestId = reqId;
      this.perfSyncStatus = 'syncing';

      backendClient
        .submitPerformanceBenchmark({
          simulationEpoch: requestEpoch,
          simulationSecond: dispatchSimSec,
          requestId: reqId,
          benchmark: result,
          liveTelemetry: this.getLivePerformanceTelemetry(),
        })
        .then((snap) => {
          if (
            !this.useBackendOptimizer ||
            this.corridorEpoch !== requestEpoch ||
            this.corridorStrategyVersion !== requestStrategyVersion ||
            this.activePerfToken !== token ||
            this.activePerfRequestId !== reqId
          ) {
            return;
          }
          if (!snap) {
            this.perfSyncStatus = backendClient.getAvailable() ? 'fallback_local' : 'offline';
            this.perfLastError = backendClient.getAvailable()
              ? 'Backend performance sync returned invalid payload; local analytics active'
              : 'Backend unreachable; deterministic local analytics active';
            return;
          }
          this.applyValidatedBackendPerformanceResponse(
            snap,
            dispatchSimSec,
            requestEpoch,
            reqId,
            requestStrategyVersion
          );
        })
        .catch(() => {
          if (
            this.corridorEpoch === requestEpoch &&
            this.corridorStrategyVersion === requestStrategyVersion &&
            this.activePerfToken === token
          ) {
            this.perfSyncStatus = 'offline';
            this.perfLastError = 'Backend performance sync error; local analytics active';
          }
        })
        .finally(() => {
          if (this.activePerfToken === token) {
            this.activePerfToken = null;
            this.activePerfRequestId = null;
          }
        });
    }

    return result;
  }

  public applyValidatedBackendPerformanceResponse(
    snap: PerformanceAnalyticsSnapshot,
    dispatchSimSec: number,
    expectedEpoch: number = this.corridorEpoch,
    expectedRequestId?: string,
    expectedStrategyVersion: number = this.corridorStrategyVersion
  ): boolean {
    if (!snap || typeof snap !== 'object') return false;
    if (snap.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION) {
      this.perfStaleRejections += 1;
      return false;
    }
    if (snap.simulationEpoch !== this.corridorEpoch || snap.simulationEpoch !== expectedEpoch) {
      this.perfStaleRejections += 1;
      return false;
    }
    if (expectedStrategyVersion !== this.corridorStrategyVersion) {
      this.perfStaleRejections += 1;
      return false;
    }
    if (expectedRequestId && snap.lastAcceptedRequestId && snap.lastAcceptedRequestId !== expectedRequestId) {
      this.perfStaleRejections += 1;
      return false;
    }
    if (expectedRequestId && this.acceptedPerfRequestIds.has(expectedRequestId)) {
      this.perfDupRejections += 1;
      return false;
    }
    const age = this.corridorSecond - dispatchSimSec;
    if (!Number.isFinite(age) || age < 0 || age > 10) {
      this.perfStaleRejections += 1;
      return false;
    }

    if (expectedRequestId) {
      this.acceptedPerfRequestIds.add(expectedRequestId);
      if (this.acceptedPerfRequestIds.size > 100) {
        const oldest = this.acceptedPerfRequestIds.values().next().value;
        if (oldest !== undefined) this.acceptedPerfRequestIds.delete(oldest);
      }
      this.perfLastAcceptedReqId = expectedRequestId;
    }
    this.perfSyncStatus = 'synced';
    this.perfLastBackendSyncSimSec = snap.simulationSecond;
    this.perfLastError = null;
    return true;
  }

  public getPerformanceAnalyticsSnapshot(): PerformanceAnalyticsSnapshot {
    const base = this.performanceService.buildSnapshot({
      epochRecords: this.historicalService.getRecordsForEpoch(this.corridorEpoch),
      liveTelemetry: this.getLivePerformanceTelemetry(),
      collectionIntervalSec: this.historicalService.getCollectionIntervalSec(),
    });
    return {
      ...base,
      source: this.perfSyncStatus === 'synced' && this.useBackendOptimizer ? 'backend' : 'local',
      syncStatus: this.useBackendOptimizer ? this.perfSyncStatus : 'fallback_local',
      lastBackendSyncSimSec: this.perfLastBackendSyncSimSec,
      lastAcceptedRequestId: this.perfLastAcceptedReqId,
      staleRejections: this.perfStaleRejections,
      duplicateRejections: this.perfDupRejections,
      lastError: this.perfLastError,
    };
  }

  /**
   * Assembles one batched telemetry payload for all corridor intersections and dispatches
   * asynchronously to POST /api/corridor/optimize. Enforces throttling (>= 2s),
   * request token isolation, per-node epoch & strategyVersion checks, and 0..6s staleness bounds.
   */
  private dispatchAsyncCorridorOptimization(): void {
    if (!this.useBackendOptimizer) return;
    if (this.corridorSecond - this.lastCorridorDispatchSimSec < 2) return;
    if (this.activeCorridorRequestToken !== null || backendClient.hasCorridorRequestInFlight()) return;

    const requestToken = ++this.corridorRequestSequence;
    const requestEpoch = this.corridorEpoch;
    const dispatchSimSec = this.corridorSecond;
    this.lastCorridorDispatchSimSec = dispatchSimSec;
    this.activeCorridorRequestToken = requestToken;

    const capturedNodeEpochs = new Map<string, number>();
    const capturedNodeStrategyVersions = new Map<string, number>();
    const capturedNodeStrategies = new Map<string, OptimizationStrategy>();
    const nodeTelemetry: CorridorNodeTelemetry[] = [];

    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (!ctrl) return;

      const nodeStrategy = ctrl.getStrategy();
      capturedNodeEpochs.set(id, ctrl.simulationEpoch);
      capturedNodeStrategyVersions.set(id, ctrl.strategyVersion);
      capturedNodeStrategies.set(id, nodeStrategy);

      const approaches = ctrl.intersection.approaches;
      const nsVehicles = approaches.north.vehicleCount + approaches.south.vehicleCount;
      const ewVehicles = approaches.east.vehicleCount + approaches.west.vehicleCount;
      const nsDensity = Math.round((approaches.north.trafficDensity + approaches.south.trafficDensity) / 2);
      const ewDensity = Math.round((approaches.east.trafficDensity + approaches.west.trafficDensity) / 2);
      const nsMaxWaitTime = Math.max(approaches.north.currentWaitTime, approaches.south.currentWaitTime);
      const ewMaxWaitTime = Math.max(approaches.east.currentWaitTime, approaches.west.currentWaitTime);

      const slopes =
        nodeStrategy === 'predictive'
          ? computeDirectionalQueueSlopes(ctrl.getTelemetryHistory())
          : undefined;

      nodeTelemetry.push({
        intersectionId: id,
        nsVehicles,
        ewVehicles,
        nsDensity,
        ewDensity,
        nsMaxWaitTime,
        ewMaxWaitTime,
        currentPhase: ctrl.intersection.currentPhase,
        phaseTimeElapsed: ctrl.intersection.phaseTimeElapsed,
        minGreen: ctrl.config.minGreenTime,
        maxGreen: ctrl.config.maxGreenTime,
        starvationThreshold: ctrl.config.starvationThreshold,
        emergencyDirection: ctrl.intersection.emergencyDirection,
        strategy: nodeStrategy,
        ...(nodeStrategy === 'predictive'
          ? {
            forecast: ctrl.getForecast(),
            nsAxisSlopePerSec: slopes?.nsAxisSlopePerSec,
            ewAxisSlopePerSec: slopes?.ewAxisSlopePerSec,
          }
          : {}),
      });
    });

    const detectedPlatoons = this.detectApproachingPlatoons();
    const platoonByLinkId = new Map<string, DetectedPlatoon>();
    detectedPlatoons.forEach((p) => platoonByLinkId.set(p.linkId, p));

    const linkTelemetry: CorridorLinkTelemetry[] = this.links.map((link) => {
      const destCtrl = this.controllers.get(link.config.toIntersectionId);
      const downstreamDensity = destCtrl
        ? destCtrl.intersection.approaches[link.config.toArrivalDirection].trafficDensity
        : 0;
      const platoon = platoonByLinkId.get(link.config.id);

      return {
        fromId: link.config.fromIntersectionId,
        toId: link.config.toIntersectionId,
        direction: link.config.fromDepartureDirection,
        adaptiveInTransit: link.adaptiveInTransit.length,
        fixedInTransit: link.fixedInTransit.length,
        travelTimeSec: this.computeTravelTimeSec(link.config, 'adaptive'),
        downstreamDensity,
        arrivingSoonCount: platoon ? platoon.platoonSize : 0,
        fixedArrivingSoonCount: platoon ? platoon.fixedPlatoonSize : 0,
        earliestArrivalOffsetSec: platoon ? platoon.earliestArrivalOffsetSec : null,
        linkOffsetSec: this.getLinkOffsetSec(link.config),
      };
    });

    const req: CorridorOptimizationRequest = {
      simulationSecond: dispatchSimSec,
      greenWaveEnabled: this.greenWaveEnabled,
      greenWaveConfig: {
        progressionSpeedMps: this.greenWaveConfig.progressionSpeedMps,
        platoonDetectionWindowSec: this.greenWaveConfig.platoonDetectionWindowSec,
        minPlatoonSize: this.greenWaveConfig.minPlatoonSize,
        maxGreenWaveBonus: this.greenWaveConfig.maxGreenWaveBonus,
        spillbackDensityThreshold: this.greenWaveConfig.spillbackDensityThreshold,
        minDownstreamCapacityPct: this.greenWaveConfig.minDownstreamCapacityPct,
        linkOffsetsSec: { ...(this.greenWaveConfig.linkOffsetsSec ?? {}) },
      },
      corridorOrder: [...this.orderedNodeIds],
      links: linkTelemetry,
      intersections: nodeTelemetry,
    };

    backendClient
      .requestCorridorOptimization(req)
      .then((res) => {
        if (this.corridorEpoch !== requestEpoch || this.activeCorridorRequestToken !== requestToken) {
          return;
        }

        const age = this.corridorSecond - dispatchSimSec;
        if (!Number.isFinite(age) || age < 0 || age > 6) {
          this.logCorridorDiagnostic(
            'SIMULATION_EVENT',
            'Discarded Stale Corridor Response',
            `Batched response dispatched at t=${dispatchSimSec}s arrived outside freshness window at t=${this.corridorSecond}s; keeping fresh local evaluation.`,
            'warning'
          );
          return;
        }

        if (
          this.lastAcceptedCorridorDispatchSimSec >= 0 &&
          dispatchSimSec < this.lastAcceptedCorridorDispatchSimSec
        ) {
          return;
        }

        if (!res) {
          this.orderedNodeIds.forEach((id) => {
            const ctrl = this.controllers.get(id);
            const nodeEpoch = capturedNodeEpochs.get(id);
            const nodeStrategyVer = capturedNodeStrategyVersions.get(id);
            if (ctrl && nodeEpoch !== undefined) {
              ctrl.clearExternalBackendRecommendation(nodeEpoch, nodeStrategyVer);
            }
          });
          this.activeCoordinatedNodes = [];
          this.activeOptimizerSource = 'local';
          return;
        }

        let appliedCount = 0;
        const coordinatedSet: string[] = [];

        nodeTelemetry.forEach((telemetry) => {
          const id = telemetry.intersectionId;
          const ctrl = this.controllers.get(id);
          const nodeEpoch = capturedNodeEpochs.get(id);
          const nodeStrategyVer = capturedNodeStrategyVersions.get(id);
          const expectedNodeStrategy = capturedNodeStrategies.get(id);
          if (!ctrl || nodeEpoch === undefined || nodeStrategyVer === undefined || !expectedNodeStrategy) {
            return;
          }

          const nodeDecision = res.decisions?.[id];
          if (
            nodeDecision &&
            nodeDecision.intersectionId === id &&
            (nodeDecision.strategy === 'fixed' ||
              nodeDecision.strategy === 'webster' ||
              nodeDecision.strategy === 'predictive') &&
            nodeDecision.strategy === expectedNodeStrategy &&
            (nodeDecision.selectedPhase === 'NORTH_SOUTH' || nodeDecision.selectedPhase === 'EAST_WEST') &&
            nodeDecision.recommendedGreenDuration > 0
          ) {
            const gwApplied = Boolean(
              this.greenWaveEnabled &&
              ctrl.getStrategy() !== 'fixed' &&
              !ctrl.intersection.emergencyActive &&
              nodeDecision.greenWaveApplied
            );

            const decision: OptimizationDecision = {
              id: `opt-corridor-${id}-t${dispatchSimSec}-r${requestToken}`,
              intersectionId: id,
              timestamp: new Date().toLocaleTimeString(),
              strategy: nodeDecision.strategy,
              selectedPhase: nodeDecision.selectedPhase,
              targetState: nodeDecision.selectedPhase === 'NORTH_SOUTH' ? 'NORTH_SOUTH_GREEN' : 'EAST_WEST_GREEN',
              recommendedGreenDuration: nodeDecision.recommendedGreenDuration,
              congestionStatus: nodeDecision.congestionStatus,
              reason: nodeDecision.reason,
              inputs: {
                nsVehicles: telemetry.nsVehicles,
                ewVehicles: telemetry.ewVehicles,
                nsDensity: telemetry.nsDensity,
                ewDensity: telemetry.ewDensity,
                nsMaxWaitTime: telemetry.nsMaxWaitTime,
                ewMaxWaitTime: telemetry.ewMaxWaitTime,
                currentPhase: telemetry.currentPhase,
              },
              metrics: {
                nsScore: nodeDecision.metrics.nsScore,
                ewScore: nodeDecision.metrics.ewScore,
                starvationDetected: nodeDecision.reason.toLowerCase().includes('starvation'),
                starvingDirection: nodeDecision.reason.toLowerCase().includes('starvation')
                  ? nodeDecision.selectedPhase === 'EAST_WEST'
                    ? ctrl.intersection.approaches.east.currentWaitTime >=
                      ctrl.intersection.approaches.west.currentWaitTime
                      ? 'east'
                      : 'west'
                    : ctrl.intersection.approaches.north.currentWaitTime >=
                      ctrl.intersection.approaches.south.currentWaitTime
                      ? 'north'
                      : 'south'
                  : null,
              },
              ...(nodeDecision.predictiveContext ? { predictiveContext: nodeDecision.predictiveContext } : {}),
              greenWave: {
                eligible: Boolean(nodeDecision.greenWaveEligible),
                applied: gwApplied,
                spillbackThrottled: Boolean(nodeDecision.spillbackThrottled),
                targetArrivalOffsetSec: nodeDecision.targetArrivalOffsetSec ?? 0,
                appliedBonus: nodeDecision.appliedBonus ?? 0,
                approachingPlatoonSize: nodeDecision.approachingPlatoonSize ?? 0,
                suppressionReason: nodeDecision.suppressionReason ?? null,
              },
            };

            if (
              ctrl.applyExternalBackendRecommendation(
                decision,
                dispatchSimSec,
                nodeEpoch,
                nodeStrategyVer
              )
            ) {
              appliedCount += 1;
              if (gwApplied) {
                coordinatedSet.push(id);
              }
            }
          } else {
            ctrl.clearExternalBackendRecommendation(nodeEpoch, nodeStrategyVer);
            this.logCorridorDiagnostic(
              'OPTIMIZATION_CYCLE',
              `Fallback Activated for ${id}`,
              `Batched backend response omitted or mismatched valid decision for ${id}; local deterministic optimizer retained for this intersection.`,
              'warning',
              id
            );
            ctrl.logActivity(
              'OPTIMIZATION_CYCLE',
              'Local Fallback Active (Node Fallback)',
              `Batched backend response could not be applied to ${id}. Continuing with local deterministic rules.`,
              { intersectionId: id, source: 'local' },
              'warning'
            );
          }
        });

        if (appliedCount > 0) {
          this.lastAcceptedCorridorDispatchSimSec = dispatchSimSec;
        }
        this.activeCoordinatedNodes = coordinatedSet;
        this.activeOptimizerSource = appliedCount > 0 ? 'backend' : 'local';
      })
      .catch(() => {
        if (this.corridorEpoch === requestEpoch && this.activeCorridorRequestToken === requestToken) {
          this.orderedNodeIds.forEach((id) => {
            const ctrl = this.controllers.get(id);
            const nodeEpoch = capturedNodeEpochs.get(id);
            const nodeStrategyVer = capturedNodeStrategyVersions.get(id);
            if (ctrl && nodeEpoch !== undefined) {
              ctrl.clearExternalBackendRecommendation(nodeEpoch, nodeStrategyVer);
            }
          });
          this.activeCoordinatedNodes = [];
          this.activeOptimizerSource = 'local';
        }
      })
      .finally(() => {
        if (this.activeCorridorRequestToken === requestToken) {
          this.activeCorridorRequestToken = null;
        }
      });
  }

  private logCorridorDiagnostic(
    eventType: AIActivityLogEntry['eventType'],
    title: string,
    description: string,
    severity: AIActivityLogEntry['severity'] = 'info',
    intersectionId?: string
  ): void {
    const entry: AIActivityLogEntry = {
      id: `corridor-diag-t${this.corridorSecond}-s${++this.diagnosticSequence}`,
      intersectionId,
      timestamp: new Date().toLocaleTimeString(),
      eventType,
      title,
      description,
      metadata: intersectionId ? { intersectionId } : undefined,
      severity,
    };
    this.corridorDiagnostics.unshift(entry);
    if (this.corridorDiagnostics.length > 50) {
      this.corridorDiagnostics.pop();
    }
  }

  private handleDepartureCandidate(
    sourceIntersectionId: string,
    mode: 'adaptive' | 'fixed',
    direction: Direction,
    vehicle: InternalVehicleRecord,
    currentSecond: number
  ): DepartureOutcome {
    const link = this.outgoingLinkIndex.get(this.makeRouteKey(sourceIntersectionId, direction));
    if (!link) {
      // Boundary exit (east/west cross street or corridor terminus)
      return 'exit';
    }

    if (!this.shouldContinueAlongCorridor(vehicle, link.config)) {
      // Vehicle turned off the corridor cleanly
      return 'exit';
    }

    return this.recordTransfer(link, vehicle, mode, currentSecond) ? 'transfer' : 'reject';
  }

  private recordTransfer(
    link: InternalCorridorLink,
    vehicle: InternalVehicleRecord,
    mode: 'adaptive' | 'fixed',
    currentSecond: number
  ): boolean {
    if (!vehicle || !vehicle.id) return false;
    const destController = this.controllers.get(link.config.toIntersectionId);
    if (!destController) return false;

    const recordedIds = mode === 'adaptive' ? link.recordedAdaptiveIds : link.recordedFixedIds;
    const buffer = mode === 'adaptive' ? link.adaptiveInTransit : link.fixedInTransit;

    if (recordedIds.has(vehicle.id)) {
      return false;
    }

    const travelTimeSec = this.computeTravelTimeSec(link.config, mode);
    const expectedArrivalSecond = currentSecond + travelTimeSec;

    const transitRecord: CorridorTransitRecord = {
      vehicle: {
        ...vehicle,
        corridorEntrySecond: vehicle.corridorEntrySecond ?? vehicle.entrySecond,
      },
      vehicleId: vehicle.id,
      originIntersectionId: link.config.fromIntersectionId,
      destinationIntersectionId: link.config.toIntersectionId,
      departureDirection: link.config.fromDepartureDirection,
      arrivalDirection: link.config.toArrivalDirection,
      entrySecond: currentSecond,
      expectedArrivalSecond,
      isEmergency: vehicle.type === 'emergency',
      mode,
    };

    recordedIds.add(vehicle.id);
    buffer.push(transitRecord);
    return true;
  }

  private deliverMaturedTransitVehicles(currentSecond: number): void {
    this.links.forEach((link) => {
      this.deliverLinkModeBuffer(link, 'adaptive', currentSecond);
      this.deliverLinkModeBuffer(link, 'fixed', currentSecond);
    });
  }

  private deliverLinkModeBuffer(
    link: InternalCorridorLink,
    mode: 'adaptive' | 'fixed',
    currentSecond: number
  ): void {
    const buffer = mode === 'adaptive' ? link.adaptiveInTransit : link.fixedInTransit;
    if (buffer.length === 0) return;

    const deliveredIds = mode === 'adaptive' ? link.deliveredAdaptiveIds : link.deliveredFixedIds;
    const destController = this.controllers.get(link.config.toIntersectionId);
    if (!destController) return;

    const remaining: CorridorTransitRecord[] = [];

    for (const record of buffer) {
      if (record.expectedArrivalSecond <= currentSecond) {
        if (deliveredIds.has(record.vehicleId)) {
          continue;
        }

        const accepted = destController.receiveTransferredVehicles(
          record.arrivalDirection,
          [
            {
              ...record.vehicle,
              originIntersectionId: record.originIntersectionId,
            },
          ],
          mode
        );

        if (accepted === 1) {
          deliveredIds.add(record.vehicleId);
          if (mode === 'adaptive') {
            this.transitArrivalsCount += 1;
            this.transitTravelTimeSumSec += Math.max(1, currentSecond - record.entrySecond);
            const destLight = destController.intersection.approaches[record.arrivalDirection].signalLight;
            if (destLight !== 'GREEN') {
              this.transitStopsOnArrivalCount += 1;
            }
            if (this.platoonTracker.isTrackedVehicle(record.vehicleId)) {
              this.platoonVehiclesArrivedTotal += 1;
              if (destLight === 'GREEN') {
                this.platoonVehiclesArrivedOnGreen += 1;
              }
            }
          }
        } else {
          remaining.push(record);
        }
      } else {
        remaining.push(record);
      }
    }

    if (mode === 'adaptive') {
      link.adaptiveInTransit = remaining;
    } else {
      link.fixedInTransit = remaining;
    }
  }

  private pruneLinkIdSet(
    idSet: Set<string>,
    protectedIds: Set<string>,
    maxSize: number
  ): void {
    if (idSet.size <= maxSize) return;
    for (const id of idSet) {
      if (idSet.size <= maxSize) break;
      if (!protectedIds.has(id)) {
        idSet.delete(id);
      }
    }
  }

  /**
   * AUD-03: Deterministically prunes delivered/recorded vehicle ID sets once they exceed
   * MAX_LINK_TRANSIT_DEDUP_IDS while preserving IDs still in transit buffers, active platoons,
   * or live emergency tracking/destination queues.
   */
  private pruneLinkTrackingSets(currentSecond: number): void {
    const needsPrune = this.links.some(
      (l) =>
        l.recordedAdaptiveIds.size > MAX_LINK_TRANSIT_DEDUP_IDS ||
        l.deliveredAdaptiveIds.size > MAX_LINK_TRANSIT_DEDUP_IDS ||
        l.recordedFixedIds.size > MAX_LINK_TRANSIT_DEDUP_IDS ||
        l.deliveredFixedIds.size > MAX_LINK_TRANSIT_DEDUP_IDS
    );
    if (!needsPrune) return;

    const activePlatoonIds = new Set<string>();
    this.platoonTracker.getSnapshot(currentSecond).activePlatoons.forEach((p) => {
      p.vehicleIds.forEach((vid) => activePlatoonIds.add(vid));
    });

    const activeEmergencyIds = new Set<string>();
    this.emergencyTracker.getSnapshot(currentSecond).activeVehicles.forEach((ev) => {
      activeEmergencyIds.add(ev.vehicleId);
    });

    this.links.forEach((link) => {
      const destCtrl = this.controllers.get(link.config.toIntersectionId);

      if (
        link.recordedAdaptiveIds.size > MAX_LINK_TRANSIT_DEDUP_IDS ||
        link.deliveredAdaptiveIds.size > MAX_LINK_TRANSIT_DEDUP_IDS
      ) {
        const protectedAdaptive = new Set<string>();
        link.adaptiveInTransit.forEach((r) => protectedAdaptive.add(r.vehicleId));
        activePlatoonIds.forEach((vid) => protectedAdaptive.add(vid));
        activeEmergencyIds.forEach((vid) => protectedAdaptive.add(vid));
        if (destCtrl) {
          destCtrl.getQueueSnapshot(link.config.toArrivalDirection, 'adaptive').forEach((rec) => {
            if (rec.type === 'emergency') protectedAdaptive.add(rec.id);
          });
        }
        this.pruneLinkIdSet(link.recordedAdaptiveIds, protectedAdaptive, MAX_LINK_TRANSIT_DEDUP_IDS);
        this.pruneLinkIdSet(link.deliveredAdaptiveIds, protectedAdaptive, MAX_LINK_TRANSIT_DEDUP_IDS);
      }

      if (
        link.recordedFixedIds.size > MAX_LINK_TRANSIT_DEDUP_IDS ||
        link.deliveredFixedIds.size > MAX_LINK_TRANSIT_DEDUP_IDS
      ) {
        const protectedFixed = new Set<string>();
        link.fixedInTransit.forEach((r) => protectedFixed.add(r.vehicleId));
        if (destCtrl) {
          destCtrl.getQueueSnapshot(link.config.toArrivalDirection, 'fixed').forEach((rec) => {
            if (rec.type === 'emergency') protectedFixed.add(rec.id);
          });
        }
        this.pruneLinkIdSet(link.recordedFixedIds, protectedFixed, MAX_LINK_TRANSIT_DEDUP_IDS);
        this.pruneLinkIdSet(link.deliveredFixedIds, protectedFixed, MAX_LINK_TRANSIT_DEDUP_IDS);
      }
    });
  }

  public getLinkDedupStats(): Array<{
    linkId: string;
    recordedAdaptiveCount: number;
    deliveredAdaptiveCount: number;
    recordedFixedCount: number;
    deliveredFixedCount: number;
    adaptiveInTransitCount: number;
    fixedInTransitCount: number;
  }> {
    return this.links.map((link) => ({
      linkId: link.config.id,
      recordedAdaptiveCount: link.recordedAdaptiveIds.size,
      deliveredAdaptiveCount: link.deliveredAdaptiveIds.size,
      recordedFixedCount: link.recordedFixedIds.size,
      deliveredFixedCount: link.deliveredFixedIds.size,
      adaptiveInTransitCount: link.adaptiveInTransit.length,
      fixedInTransitCount: link.fixedInTransit.length,
    }));
  }

  /**
   * Updates the interior-node local arrival policy dynamically across interior intersections.
   */
  public setInteriorDemandPolicy(mode: InteriorDemandMode, customScale?: number): void {
    const scale = Math.min(1, Math.max(0, customScale ?? DEFAULT_SCALE_BY_MODE[mode]));
    this.demandPolicy = {
      interiorDemandMode: mode,
      interiorCorridorScale: scale,
    };

    this.interiorNodeIds.forEach((nodeId) => {
      this.controllers.get(nodeId)?.setCorridorApproachArrivalScale(scale);
    });
  }

  public getInteriorDemandPolicy(): CorridorDemandPolicy {
    return { ...this.demandPolicy };
  }

  /**
   * Resets corridor epoch, clock, backend dispatch tracking, transit buffers, and all controllers.
   */
  public reset(): void {
    this.corridorEpoch += 1;
    this.corridorSecond = 0;
    this.lastCorridorDispatchSimSec = -10;
    this.lastAcceptedCorridorDispatchSimSec = -1;
    this.activeCorridorRequestToken = null;
    this.lastCorridorPredictionSimSec = -10;
    this.isCorridorPredictionCallPending = false;
    this.activeEmergencySyncToken = null;
    this.activeEmergencySyncRequestId = null;
    this.lastEmergencySyncDispatchSimSec = -10;
    this.lastAcceptedEmergencySyncSimSec = -1;
    this.acceptedEmergencySyncRequestIds.clear();
    this.activeAdvancedPredToken = null;
    this.activeAdvancedPredRequestId = null;
    this.lastAdvancedPredDispatchSimSec = -10;
    this.lastAcceptedAdvancedPredSimSec = -1;
    this.acceptedAdvancedPredRequestIds.clear();
    this.latestAdvancedPrediction = null;
    this.activeAnomalyToken = null;
    this.activeAnomalyRequestId = null;
    this.lastAnomalyDispatchSimSec = -10;
    this.lastAcceptedAnomalySimSec = -1;
    this.acceptedAnomalyRequestIds.clear();
    this.latestAnomalySnapshot = null;
    this.anomalyManager.reset(this.corridorEpoch);
    this.activeHistoryToken = null;
    this.activeHistoryRequestId = null;
    this.lastAcceptedHistorySimSec = -1;
    this.acceptedHistoryRequestIds.clear();
    this.historicalSyncStatus = 'fallback_local';
    this.historicalLastBackendSyncSimSec = null;
    this.historicalLastAcceptedReqId = null;
    this.historicalLastError = null;
    this.historicalService.resetForEpoch(this.corridorEpoch);
    this.activePerfToken = null;
    this.activePerfRequestId = null;
    this.acceptedPerfRequestIds.clear();
    this.perfSyncStatus = 'fallback_local';
    this.perfLastBackendSyncSimSec = null;
    this.perfLastAcceptedReqId = null;
    this.perfLastError = null;
    this.performanceService.resetForEpoch(this.corridorEpoch);
    this.backendEmergencyStatus = {
      syncStatus: 'fallback_local',
      lastSyncSimSec: null,
      lastSyncEpoch: null,
      lastAcceptedRequestId: null,
      staleRejections: 0,
      duplicateRejections: 0,
      acceptedTelemetryCount: 0,
      rejectedTelemetryCount: 0,
      advisoriesByIntersection: {},
      backendActiveRequests: [],
      backendRecentRequests: [],
      lastError: null,
    };
    this.diagnosticSequence = 0;
    this.activeOptimizerSource = 'local';
    this.activeCoordinatedNodes = [];
    this.corridorDiagnostics = [];

    backendClient.invalidateCorridorOptimizationRequest();
    void backendClient.resetEmergencyBackend(this.corridorEpoch);
    void backendClient.resetAdvancedPredictionBackend(this.corridorEpoch);
    void backendClient.resetAnomalyBackend(this.corridorEpoch);
    void backendClient.resetHistoricalBackend(this.corridorEpoch);
    void backendClient.resetPerformanceBackend(this.corridorEpoch);

    this.links.forEach((link) => {
      link.adaptiveInTransit = [];
      link.fixedInTransit = [];
      link.recordedAdaptiveIds.clear();
      link.deliveredAdaptiveIds.clear();
      link.recordedFixedIds.clear();
      link.deliveredFixedIds.clear();
    });

    this.orderedNodeIds.forEach((id) => {
      this.controllers.get(id)?.reset();
      this.commSequenceByNode.set(id, 0);
    });
    this.communicationService.reset();
    this.platoonTracker.reset();
    this.emergencyTracker.reset();
    this.emergencyPriorityManager.reset();
    this.greenWaveCoordinator.reset();
    this.spillbackMonitor.reset();
    this.platoonVehiclesArrivedTotal = 0;
    this.platoonVehiclesArrivedOnGreen = 0;
    this.transitArrivalsCount = 0;
    this.transitTravelTimeSumSec = 0;
    this.transitStopsOnArrivalCount = 0;
    this.perfSaturationSecondsTotal = 0;
    this.perfSafetyViolationsCount = 0;
    this.perfMaxQueueByNode.clear();
    this.perfMaxWaitByNode.clear();
    this.perfRecordedEmergencyClearances.clear();
    this.perfRecordedEmergencyResponses.clear();
  }

  public getSpillbackMonitor(): CorridorSpillbackMonitor {
    return this.spillbackMonitor;
  }

  public getEmergencyTracker(): CorridorEmergencyTracker {
    return this.emergencyTracker;
  }

  public getEmergencyTrackingSnapshot(): CorridorEmergencyTrackingSnapshot {
    return this.emergencyTracker.getSnapshot(this.corridorSecond);
  }

  public getEmergencyPriorityManager(): CorridorEmergencyPriorityManager {
    return this.emergencyPriorityManager;
  }

  public getEmergencyPrioritySnapshot(): CorridorEmergencyPrioritySnapshot {
    return this.emergencyPriorityManager.getSnapshot(this.corridorSecond);
  }

  public getBackendEmergencyStatusSnapshot(): BackendEmergencyStatusSnapshot {
    return {
      ...this.backendEmergencyStatus,
      advisoriesByIntersection: { ...this.backendEmergencyStatus.advisoriesByIntersection },
      backendActiveRequests: [...this.backendEmergencyStatus.backendActiveRequests],
      backendRecentRequests: [...this.backendEmergencyStatus.backendRecentRequests],
    };
  }

  public getSpillbackSnapshot(): CorridorSpillbackSnapshot {
    return this.spillbackMonitor.getSnapshot(this.enableSpillbackProtection);
  }

  public getAdvancedPredictionSnapshot(): AdvancedCorridorPredictionSnapshot {
    if (!this.latestAdvancedPrediction) {
      const req = this.buildAdvancedCorridorPredictionRequest(this.corridorSecond);
      this.updateLocalAdvancedPrediction(req);
    }
    const snap = this.latestAdvancedPrediction!;
    return {
      ...snap,
      staleNodeIds: [...snap.staleNodeIds],
      missingNodeIds: [...snap.missingNodeIds],
      nodePredictions: { ...snap.nodePredictions },
    };
  }

  public getAnomalySnapshot(): CorridorAnomalySnapshot {
    if (!this.latestAnomalySnapshot) {
      const req = this.buildAnomalyEvaluationRequest();
      this.updateLocalAnomalies(req);
    }
    const snap = this.latestAnomalySnapshot!;
    return {
      ...snap,
      severityDistribution: { ...snap.severityDistribution },
      activeAnomalies: [...snap.activeAnomalies],
      recentHistory: [...snap.recentHistory],
      corridorEvents: [...snap.corridorEvents],
      rejectedReasons: [...snap.rejectedReasons],
    };
  }

  public getGreenWaveCoordinator(): GreenWaveCoordinator {
    return this.greenWaveCoordinator;
  }

  public getGreenWaveSyncSummary(): CorridorGreenWaveSyncSummary {
    const commHealthy = this.communicationService.getHealthSnapshot(this.corridorSecond).metrics.serviceAvailable;
    const stats = this.greenWaveCoordinator.getStats(this.corridorSecond);
    return {
      enabled: this.greenWaveEnabled,
      simulationSecond: this.corridorSecond,
      activeRecommendations: stats.activeRecommendations,
      recentRecommendations: stats.recentRecommendations,
      totalGenerated: stats.totalGenerated,
      totalApplied: stats.totalApplied,
      totalRejected: stats.totalRejected,
      totalRejectedCongestion: stats.totalRejectedCongestion,
      totalPendingRecovery: stats.totalPendingRecovery,
      totalExpired: stats.totalExpired,
      platoonVehiclesArrivedOnGreen: this.platoonVehiclesArrivedOnGreen,
      platoonVehiclesArrivedTotal: this.platoonVehiclesArrivedTotal,
      communicationHealthy: commHealthy,
      lastSyncSimSec: stats.lastSyncSimSec,
    };
  }

  public getCommunicationService(): CorridorMessageTransport {
    return this.communicationService;
  }

  public getCommunicationSnapshot(): CorridorCommunicationSnapshot {
    return this.communicationService.getHealthSnapshot(this.corridorSecond);
  }

  public getPlatoonTracker(): CorridorPlatoonTracker {
    return this.platoonTracker;
  }

  public getPlatoonSnapshot(): CorridorPlatoonSnapshot {
    return this.platoonTracker.getSnapshot(this.corridorSecond);
  }

  public getIntersectionIds(): string[] {
    return [...this.orderedNodeIds];
  }

  public getIntersectionState(intersectionId: string): IntersectionControllerState | null {
    const controller = this.controllers.get(intersectionId);
    return controller ? controller.getState() : null;
  }

  public getController(intersectionId: string): IntersectionController | undefined {
    return this.controllers.get(intersectionId);
  }

  public updateConfig(patch: Partial<SimulationConfig>): void {
    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (ctrl) {
        ctrl.config = { ...ctrl.config, ...patch };
      }
    });
  }

  /**
   * Invalidates all in-flight asynchronous corridor backend request tokens and aborts pending HTTP calls
   * across optimization, emergency sync, advanced prediction, anomaly detection, history, and performance.
   */
  private invalidateAllAsyncBackendRequests(resetDispatchCooldowns: boolean = false): void {
    this.activeCorridorRequestToken = null;
    this.activeEmergencySyncToken = null;
    this.activeEmergencySyncRequestId = null;
    this.activeAdvancedPredToken = null;
    this.activeAdvancedPredRequestId = null;
    this.activeAnomalyToken = null;
    this.activeAnomalyRequestId = null;
    this.activeHistoryToken = null;
    this.activeHistoryRequestId = null;
    this.activePerfToken = null;
    this.activePerfRequestId = null;

    if (resetDispatchCooldowns) {
      this.lastAcceptedCorridorDispatchSimSec = -1;
      this.lastCorridorDispatchSimSec = -10;
      this.lastEmergencySyncDispatchSimSec = -10;
      this.lastAdvancedPredDispatchSimSec = -10;
      this.lastAnomalyDispatchSimSec = -10;
    }

    backendClient.invalidateCorridorOptimizationRequest();
    backendClient.invalidateEmergencyRequests();
    backendClient.invalidateAdvancedPredictionRequests();
    backendClient.invalidateAnomalyRequests();
    backendClient.invalidateHistoricalRequests();
    backendClient.invalidatePerformanceRequests();
  }

  /**
   * AUD-02: Propagates backend health-probe connectivity state across Stages 6.3-7.4
   * synchronization indicators without discarding local simulation or historical data.
   */
  public syncBackendConnectivity(alive: boolean): void {
    if (!alive) {
      this.activeOptimizerSource = 'local';
      this.invalidateAllAsyncBackendRequests(false);
      this.orderedNodeIds.forEach((id) => {
        const ctrl = this.controllers.get(id);
        if (ctrl) ctrl.clearExternalBackendRecommendation(ctrl.simulationEpoch);
      });

      const targetStatus = this.useBackendOptimizer ? 'offline' : 'fallback_local';
      this.backendEmergencyStatus.syncStatus = targetStatus;
      this.historicalSyncStatus = targetStatus;
      this.perfSyncStatus = targetStatus;

      if (!this.latestAdvancedPrediction) {
        this.updateLocalAdvancedPrediction(this.buildAdvancedCorridorPredictionRequest(this.corridorSecond));
      }
      if (this.latestAdvancedPrediction) {
        this.latestAdvancedPrediction.source = 'local';
        this.latestAdvancedPrediction.syncStatus = targetStatus;
      }

      if (!this.latestAnomalySnapshot) {
        this.updateLocalAnomalies(this.buildAnomalyEvaluationRequest());
      }
      if (this.latestAnomalySnapshot) {
        this.latestAnomalySnapshot.source = 'local';
        this.latestAnomalySnapshot.syncStatus = targetStatus;
      }

      if (this.useBackendOptimizer) {
        this.backendEmergencyStatus.lastError =
          'Backend unreachable; deterministic local emergency control active';
        if (this.latestAdvancedPrediction) {
          this.latestAdvancedPrediction.lastError =
            'Backend unreachable; deterministic local prediction active';
        }
        if (this.latestAnomalySnapshot) {
          this.latestAnomalySnapshot.lastError =
            'Backend unreachable; deterministic local anomaly detector active';
        }
        this.historicalLastError =
          'Backend unreachable; deterministic local historical repository active';
        this.perfLastError = 'Backend unreachable; deterministic local analytics active';
      }
      return;
    }

    // On reconnection, restore local-ready status and reset dispatch cooldowns without fabricating 'synced'
    if (this.useBackendOptimizer) {
      if (this.backendEmergencyStatus.syncStatus === 'offline') {
        this.backendEmergencyStatus.syncStatus = 'fallback_local';
        this.backendEmergencyStatus.lastError = null;
      }
      if (this.latestAdvancedPrediction && this.latestAdvancedPrediction.syncStatus === 'offline') {
        this.latestAdvancedPrediction.syncStatus = 'fallback_local';
        this.latestAdvancedPrediction.lastError = null;
      }
      if (this.latestAnomalySnapshot && this.latestAnomalySnapshot.syncStatus === 'offline') {
        this.latestAnomalySnapshot.syncStatus = 'fallback_local';
        this.latestAnomalySnapshot.lastError = null;
      }
      if (this.historicalSyncStatus === 'offline') {
        this.historicalSyncStatus = 'fallback_local';
        this.historicalLastError = null;
      }
      if (this.perfSyncStatus === 'offline') {
        this.perfSyncStatus = 'fallback_local';
        this.perfLastError = null;
      }
      this.lastCorridorDispatchSimSec = -10;
      this.lastEmergencySyncDispatchSimSec = -10;
      this.lastAdvancedPredDispatchSimSec = -10;
      this.lastAnomalyDispatchSimSec = -10;
    }
  }

  public setUseBackendOptimizer(enabled: boolean): void {
    this.useBackendOptimizer = enabled;
    if (!enabled) {
      this.activeOptimizerSource = 'local';
      this.lastAcceptedCorridorDispatchSimSec = -1;
      this.invalidateAllAsyncBackendRequests(false);
      this.backendEmergencyStatus.syncStatus = 'fallback_local';
      if (this.latestAdvancedPrediction) {
        this.latestAdvancedPrediction.syncStatus = 'fallback_local';
        this.latestAdvancedPrediction.source = 'local';
      }
      if (this.latestAnomalySnapshot) {
        this.latestAnomalySnapshot.syncStatus = 'fallback_local';
        this.latestAnomalySnapshot.source = 'local';
      }
      this.historicalSyncStatus = 'fallback_local';
      this.perfSyncStatus = 'fallback_local';
    }
    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (ctrl) {
        ctrl.useBackendOptimizer = enabled;
        if (!enabled) {
          ctrl.activeOptimizerSource = 'local';
        }
      }
    });
  }

  public getStrategy(): OptimizationStrategy {
    return this.strategy;
  }

  public getCorridorStrategies(): Record<string, OptimizationStrategy> {
    const strategies: Record<string, OptimizationStrategy> = {};
    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (ctrl) {
        strategies[id] = ctrl.getStrategy();
      }
    });
    return strategies;
  }

  public setStrategy(nextStrategy: OptimizationStrategy): void {
    if (nextStrategy !== 'fixed' && nextStrategy !== 'webster' && nextStrategy !== 'predictive') {
      return;
    }
    const anyNodeChanged = this.orderedNodeIds.some(
      (id) => this.controllers.get(id)?.getStrategy() !== nextStrategy
    );
    if (this.strategy === nextStrategy && !anyNodeChanged) {
      return;
    }

    this.strategy = nextStrategy;
    this.corridorStrategyVersion += 1;
    this.activeOptimizerSource = 'local';
    this.invalidateAllAsyncBackendRequests(true);

    if (this.historicalSyncStatus === 'syncing') {
      this.historicalSyncStatus =
        this.historicalLastBackendSyncSimSec !== null ? 'synced' : 'fallback_local';
    }
    if (this.perfSyncStatus === 'syncing') {
      this.perfSyncStatus = this.perfLastBackendSyncSimSec !== null ? 'synced' : 'fallback_local';
    }

    this.orderedNodeIds.forEach((id) => {
      this.controllers.get(id)?.setStrategy(nextStrategy);
    });

    this.logCorridorDiagnostic(
      'SIMULATION_EVENT',
      `Corridor Strategy Changed to ${nextStrategy.toUpperCase()}`,
      `Corridor nodes updated to ${nextStrategy} without resetting queues, clocks, or clearance intervals.`,
      'info'
    );
  }

  public setNodeStrategy(intersectionId: string, nextStrategy: OptimizationStrategy): boolean {
    if (nextStrategy !== 'fixed' && nextStrategy !== 'webster' && nextStrategy !== 'predictive') {
      return false;
    }
    const ctrl = this.controllers.get(intersectionId);
    if (!ctrl) return false;
    if (ctrl.getStrategy() === nextStrategy) {
      return false;
    }

    ctrl.setStrategy(nextStrategy);
    this.corridorStrategyVersion += 1;
    this.invalidateAllAsyncBackendRequests(true);

    if (this.historicalSyncStatus === 'syncing') {
      this.historicalSyncStatus =
        this.historicalLastBackendSyncSimSec !== null ? 'synced' : 'fallback_local';
    }
    if (this.perfSyncStatus === 'syncing') {
      this.perfSyncStatus = this.perfLastBackendSyncSimSec !== null ? 'synced' : 'fallback_local';
    }
    return true;
  }

  public triggerEmergency(intersectionId: string, direction: Direction): void {
    this.activeCoordinatedNodes = this.activeCoordinatedNodes.filter((id) => id !== intersectionId);
    this.controllers.get(intersectionId)?.triggerEmergency(direction);
  }

  public clearEmergency(intersectionId: string): void {
    this.controllers.get(intersectionId)?.clearEmergency();
  }

  /**
   * Returns a cloned, immutable-safe corridor state snapshot for UI and telemetry consumers.
   */
  public getCorridorState(): CorridorState {
    const intersections: IntersectionControllerState[] = [];
    const perIntersectionQueueCounts: Record<string, number> = {};
    const perIntersectionFixedQueueCounts: Record<string, number> = {};

    let totalVehiclesQueued = 0;
    let totalFixedVehiclesQueued = 0;
    let totalVehiclesServed = 0;
    let weightedWaitSum = 0;
    let highestCongestionRank = 0;
    let bottleneckIntersectionId: string | null = null;
    let maxBottleneckQueued = -1;

    const congestionRank: Record<CongestionStatus, number> = {
      LOW: 0,
      MODERATE: 1,
      HIGH: 2,
      CRITICAL: 3,
    };
    const rankToCongestion: CongestionStatus[] = ['LOW', 'MODERATE', 'HIGH', 'CRITICAL'];

    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (!ctrl) return;

      const state = ctrl.getState();
      intersections.push(state);

      const adaptiveQueued = state.intersection.totalVehiclesQueued;
      const fixedQueued = ctrl.getFixedTotalQueued();

      perIntersectionQueueCounts[id] = adaptiveQueued;
      perIntersectionFixedQueueCounts[id] = fixedQueued;

      totalVehiclesQueued += adaptiveQueued;
      totalFixedVehiclesQueued += fixedQueued;
      totalVehiclesServed += state.intersection.totalVehiclesServed;
      weightedWaitSum += state.intersection.averageWaitTimeOverall * state.intersection.totalVehiclesServed;

      const rank = congestionRank[state.intersection.overallCongestion];
      if (rank > highestCongestionRank) {
        highestCongestionRank = rank;
      }

      if (adaptiveQueued > maxBottleneckQueued && rank >= 2) {
        maxBottleneckQueued = adaptiveQueued;
        bottleneckIntersectionId = id;
      }
    });

    const adaptiveVehiclesInTransit: CorridorTransitRecord[] = [];
    const fixedVehiclesInTransit: CorridorTransitRecord[] = [];
    const linkStates: CorridorLinkState[] = [];

    const detectedPlatoons = this.detectApproachingPlatoons();
    const platoonByLinkId = new Map<string, DetectedPlatoon>();
    detectedPlatoons.forEach((p) => platoonByLinkId.set(p.linkId, p));

    const progressionOffsetsSec = this.computeProgressionOffsetsSec();

    this.links.forEach((link) => {
      const adaptiveClone = link.adaptiveInTransit.map((rec) => ({
        ...rec,
        vehicle: { ...rec.vehicle },
      }));
      const fixedClone = link.fixedInTransit.map((rec) => ({
        ...rec,
        vehicle: { ...rec.vehicle },
      }));

      adaptiveVehiclesInTransit.push(...adaptiveClone);
      fixedVehiclesInTransit.push(...fixedClone);

      const baseTravelTimeSec = this.getBaseTravelTimeSec(link.config);
      const linkOffsetSec = this.getLinkOffsetSec(link.config);
      const platoon = platoonByLinkId.get(link.config.id);
      const arrivingSoonCount = platoon ? platoon.platoonSize : 0;
      const fixedArrivingSoonCount = platoon ? platoon.fixedPlatoonSize : 0;

      linkStates.push({
        id: link.config.id,
        fromIntersectionId: link.config.fromIntersectionId,
        toIntersectionId: link.config.toIntersectionId,
        fromDepartureDirection: link.config.fromDepartureDirection,
        toArrivalDirection: link.config.toArrivalDirection,
        distanceMeters: link.config.distanceMeters,
        nominalSpeedMps: link.config.nominalSpeedMps,
        baseTravelTimeSec,
        currentTravelTimeSec: this.computeTravelTimeSec(link.config, 'adaptive'),
        currentFixedTravelTimeSec: this.computeTravelTimeSec(link.config, 'fixed'),
        vehiclesInTransit: adaptiveClone.length,
        fixedVehiclesInTransit: fixedClone.length,
        arrivingSoonCount,
        fixedArrivingSoonCount,
        platoonDetected: arrivingSoonCount >= this.greenWaveConfig.minPlatoonSize,
        greenWaveOffsetSec: linkOffsetSec,
        cumulativeOffsetSec: progressionOffsetsSec[link.config.toIntersectionId] ?? linkOffsetSec,
        continuationRate: link.config.continuationRate,
      });
    });

    const gwStats = this.greenWaveCoordinator.getStats(this.corridorSecond);
    const localCoordinated = gwStats.activeRecommendations
      .filter((r) => r.appliedToController)
      .map((r) => r.targetIntersectionId);
    const combinedCoordinated = Array.from(new Set([...this.activeCoordinatedNodes, ...localCoordinated]));

    const filteredCoordinatedNodes = this.greenWaveEnabled
      ? combinedCoordinated.filter((id) => !this.controllers.get(id)?.intersection.emergencyActive)
      : [];

    const nodeForecasts: Record<string, CongestionForecast> = {};
    const riskLevels: ForecastRiskLevel[] = [];
    const riskRank: Record<ForecastRiskLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };
    let totalCurrentQueueForecast = 0;
    let total30s = 0;
    let total60s = 0;
    let total120s = 0;
    let confidenceSum = 0;
    let highestRiskIntersectionId: string | null = null;
    let bestRiskKey = -1;
    let hasBackendForecast = false;

    intersections.forEach((nodeState) => {
      if (!nodeState.forecast) return;
      const f = nodeState.forecast;
      nodeForecasts[nodeState.id] = f;
      riskLevels.push(f.riskLevel);
      if (f.source === 'backend') hasBackendForecast = true;
      totalCurrentQueueForecast += f.currentQueue;
      total30s += f.horizons[30].predictedQueue;
      total60s += f.horizons[60].predictedQueue;
      total120s += f.horizons[120].predictedQueue;
      confidenceSum += f.confidence;

      const scoreKey = riskRank[f.riskLevel] * 1000 + f.horizons[60].predictedQueue;
      if (scoreKey > bestRiskKey) {
        bestRiskKey = scoreKey;
        highestRiskIntersectionId = nodeState.id;
      }
    });

    const forecastCount = Object.keys(nodeForecasts).length;
    const forecastSummary: CorridorForecastSummary | null =
      forecastCount > 0
        ? {
          simulationSecond: this.corridorSecond,
          source: hasBackendForecast ? 'backend' : 'local',
          totalCurrentQueue: totalCurrentQueueForecast,
          predictedTotalQueue30s: total30s,
          predictedTotalQueue60s: total60s,
          predictedTotalQueue120s: total120s,
          corridorRiskLevel: maxRiskLevel(riskLevels),
          averageConfidence: Math.round((confidenceSum / forecastCount) * 100) / 100,
          highestRiskIntersectionId,
          nodeForecasts,
        }
        : null;

    return {
      corridorId: this.corridorId,
      simulationSecond: this.corridorSecond,
      corridorEpoch: this.corridorEpoch,
      greenWaveEnabled: this.greenWaveEnabled,
      greenWaveConfig: this.getGreenWaveConfig(),
      progressionOffsetsSec,
      activeOptimizerSource: this.activeOptimizerSource,
      demandPolicy: { ...this.demandPolicy },
      intersections,
      links: linkStates,
      adaptiveVehiclesInTransit,
      fixedVehiclesInTransit,
      perIntersectionQueueCounts,
      perIntersectionFixedQueueCounts,
      coordinatedNodes: filteredCoordinatedNodes,
      bottleneckIntersectionId,
      overallCongestion: rankToCongestion[highestCongestionRank],
      totalVehiclesQueued,
      totalFixedVehiclesQueued,
      totalVehiclesServed,
      totalAdaptiveInTransit: adaptiveVehiclesInTransit.length,
      totalFixedInTransit: fixedVehiclesInTransit.length,
      averageWaitTimeOverall: totalVehiclesServed > 0 ? Math.round(weightedWaitSum / totalVehiclesServed) : 0,
      corridorDiagnostics: [...this.corridorDiagnostics],
      forecastSummary,
      advancedPrediction: this.getAdvancedPredictionSnapshot(),
      anomalySnapshot: this.getAnomalySnapshot(),
      historicalAnalytics: this.getHistoricalAnalyticsSnapshot(),
      performanceAnalytics: this.getPerformanceAnalyticsSnapshot(),
      optimizationStrategy: this.strategy,
      nodeStrategies: this.getCorridorStrategies(),
      communication: this.getCommunicationSnapshot(),
      platoonSummary: this.getPlatoonSnapshot(),
      greenWaveSync: this.getGreenWaveSyncSummary(),
      spillbackSummary: this.getSpillbackSnapshot(),
      emergencyTracking: this.getEmergencyTrackingSnapshot(),
      emergencyPriority: this.getEmergencyPrioritySnapshot(),
      backendEmergencySync: this.getBackendEmergencyStatusSnapshot(),
    };
  }
}

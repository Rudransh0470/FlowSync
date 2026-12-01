import {
  AIActivityLogEntry,
  CongestionStatus,
  CorridorDemandPolicy,
  CorridorLinkState,
  CorridorLinkTelemetry,
  CorridorNodeTelemetry,
  CorridorOptimizationRequest,
  CorridorState,
  CorridorTransitRecord,
  Direction,
  InteriorDemandMode,
  InternalVehicleRecord,
  IntersectionControllerState,
  OptimizationDecision,
  SimulationConfig,
} from '../types/traffic';
import { backendClient } from '../services/backendClient';
import { DepartureOutcome, IntersectionController } from './intersectionController';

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
 * Coordinates three independent IntersectionController instances along Main Street
 * (int-01 <-> int-02 <-> int-03) on a shared simulation clock with isolated
 * adaptive and fixed-time transit buffers, plus batched FastAPI optimization dispatch.
 */
export class CorridorCoordinator {
  public readonly corridorId: string;
  public corridorSecond: number = 0;
  public corridorEpoch: number = 0;
  public greenWaveEnabled: boolean = false; // Green-wave coordination remains disabled in Step 3

  // Batched Backend Integration State
  public useBackendOptimizer: boolean = true;
  public activeOptimizerSource: 'local' | 'backend' = 'local';
  private isCorridorBackendCallPending: boolean = false;
  private lastCorridorDispatchSimSec: number = -10;
  public corridorDiagnostics: AIActivityLogEntry[] = [];

  // Explicit configurable demand policy for interior intersections
  private demandPolicy: CorridorDemandPolicy;
  private readonly interiorNodeIds: Set<string>;

  private readonly orderedNodeIds: string[];
  private readonly controllers: Map<string, IntersectionController> = new Map();
  private readonly links: InternalCorridorLink[] = [];
  private readonly outgoingLinkIndex: Map<string, InternalCorridorLink> = new Map();

  constructor(options: CorridorCoordinatorOptions = {}) {
    this.corridorId = options.corridorId ?? 'corridor-main-street';

    const distanceMeters = Math.max(10, options.linkDistanceMeters ?? 150);
    const nominalSpeedMps = Math.max(1, options.nominalSpeedMps ?? 12.5);
    const congestionSlowdownFactor = Math.max(0, options.congestionSlowdownFactor ?? 0.35);
    const continuationRate = Math.min(1, Math.max(0, options.continuationRate ?? 0.85));
    const enableReverseLinks = options.enableReverseLinks ?? true;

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
    DEFAULT_CORRIDOR_NODES.forEach((node) => {
      const isInterior = this.interiorNodeIds.has(node.id);
      const controller = new IntersectionController({
        id: node.id,
        name: node.name,
        arrivalSeed: node.arrivalSeed,
        config: options.config ? { ...options.config } : undefined,
        fixedPlan: {
          nsGreenDuration: 38,
          ewGreenDuration: 28,
        },
        externalBackendControl: true,
        corridorApproachArrivalScale: isInterior ? this.demandPolicy.interiorCorridorScale : 1.0,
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
  }

  private makeRouteKey(intersectionId: string, direction: Direction): string {
    return `${intersectionId}:${direction}`;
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

    // 2. Step each intersection exactly once on the unified clock
    this.orderedNodeIds.forEach((nodeId) => {
      const controller = this.controllers.get(nodeId);
      if (!controller) return;

      controller.step({
        onDepartureCandidate: (mode, direction, vehicle) => {
          return this.handleDepartureCandidate(controller.id, mode, direction, vehicle, t);
        },
      });
    });

    // 3. Deliver vehicles whose transit duration has completed at tick `t`
    this.deliverMaturedTransitVehicles(t);

    return this.getCorridorState();
  }

  /**
   * Assembles one batched telemetry payload for all three intersections and dispatches
   * asynchronously to POST /api/corridor/optimize. Enforces throttling (>= 2s),
   * dedicated corridor in-flight locking, epoch verification, and staleness checks.
   */
  private dispatchAsyncCorridorOptimization(): void {
    if (!this.useBackendOptimizer) return;
    if (this.corridorSecond - this.lastCorridorDispatchSimSec < 2) return;
    if (this.isCorridorBackendCallPending || backendClient.hasCorridorRequestInFlight()) return;

    const requestEpoch = this.corridorEpoch;
    const dispatchSimSec = this.corridorSecond;
    this.lastCorridorDispatchSimSec = dispatchSimSec;

    const capturedNodeEpochs = new Map<string, number>();
    const nodeTelemetry: CorridorNodeTelemetry[] = [];

    this.orderedNodeIds.forEach((id) => {
      const ctrl = this.controllers.get(id);
      if (!ctrl) return;

      capturedNodeEpochs.set(id, ctrl.simulationEpoch);
      const approaches = ctrl.intersection.approaches;
      const nsVehicles = approaches.north.vehicleCount + approaches.south.vehicleCount;
      const ewVehicles = approaches.east.vehicleCount + approaches.west.vehicleCount;
      const nsDensity = Math.round((approaches.north.trafficDensity + approaches.south.trafficDensity) / 2);
      const ewDensity = Math.round((approaches.east.trafficDensity + approaches.west.trafficDensity) / 2);
      const nsMaxWaitTime = Math.max(approaches.north.currentWaitTime, approaches.south.currentWaitTime);
      const ewMaxWaitTime = Math.max(approaches.east.currentWaitTime, approaches.west.currentWaitTime);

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
      });
    });

    const linkTelemetry: CorridorLinkTelemetry[] = this.links.map((link) => {
      const destCtrl = this.controllers.get(link.config.toIntersectionId);
      const downstreamDensity = destCtrl
        ? destCtrl.intersection.approaches[link.config.toArrivalDirection].trafficDensity
        : 0;

      return {
        fromId: link.config.fromIntersectionId,
        toId: link.config.toIntersectionId,
        direction: link.config.fromDepartureDirection,
        adaptiveInTransit: link.adaptiveInTransit.length,
        fixedInTransit: link.fixedInTransit.length,
        travelTimeSec: this.computeTravelTimeSec(link.config, 'adaptive'),
        downstreamDensity,
        arrivingSoonCount: link.adaptiveInTransit.filter((rec) => rec.expectedArrivalSecond <= dispatchSimSec + 8).length,
      };
    });

    const req: CorridorOptimizationRequest = {
      simulationSecond: dispatchSimSec,
      greenWaveEnabled: this.greenWaveEnabled,
      corridorOrder: [...this.orderedNodeIds],
      links: linkTelemetry,
      intersections: nodeTelemetry,
    };

    this.isCorridorBackendCallPending = true;

    backendClient
      .requestCorridorOptimization(req)
      .then((res) => {
        // Discard responses belonging to a prior simulation epoch (e.g. reset happened in flight)
        if (this.corridorEpoch !== requestEpoch) {
          return;
        }

        // Discard stale responses if simulation time drifted past the freshness window (> 6s)
        if (Math.abs(this.corridorSecond - dispatchSimSec) > 6) {
          this.logCorridorDiagnostic(
            'SIMULATION_EVENT',
            'Discarded Stale Corridor Response',
            `Batched response dispatched at t=${dispatchSimSec}s arrived too late at t=${this.corridorSecond}s; keeping fresh local evaluation.`,
            'warning'
          );
          return;
        }

        if (!res) {
          // Backend offline, timed out, or malformed response -> fallback locally per node
          this.orderedNodeIds.forEach((id) => {
            const ctrl = this.controllers.get(id);
            const nodeEpoch = capturedNodeEpochs.get(id);
            if (ctrl && nodeEpoch !== undefined) {
              ctrl.clearExternalBackendRecommendation(nodeEpoch);
            }
          });
          this.activeOptimizerSource = 'local';
          return;
        }

        let appliedCount = 0;

        nodeTelemetry.forEach((telemetry) => {
          const id = telemetry.intersectionId;
          const ctrl = this.controllers.get(id);
          const nodeEpoch = capturedNodeEpochs.get(id);
          if (!ctrl || nodeEpoch === undefined) return;

          const nodeDecision = res.decisions?.[id];
          if (
            nodeDecision &&
            nodeDecision.intersectionId === id &&
            (nodeDecision.selectedPhase === 'NORTH_SOUTH' || nodeDecision.selectedPhase === 'EAST_WEST') &&
            nodeDecision.recommendedGreenDuration > 0
          ) {
            const decision: OptimizationDecision = {
              id: `opt-corridor-${id}-${Date.now()}`,
              intersectionId: id,
              timestamp: new Date().toLocaleTimeString(),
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
            };

            if (ctrl.applyExternalBackendRecommendation(decision, dispatchSimSec, nodeEpoch)) {
              appliedCount += 1;
            }
          } else {
            // Missing or invalid decision for this node -> clear cache and fall back locally
            ctrl.clearExternalBackendRecommendation(nodeEpoch);
            this.logCorridorDiagnostic(
              'OPTIMIZATION_CYCLE',
              `Fallback Activated for ${id}`,
              `Batched backend response omitted valid decision for ${id}; local deterministic optimizer retained for this intersection.`,
              'warning',
              id
            );
            ctrl.logActivity(
              'OPTIMIZATION_CYCLE',
              'Local Fallback Active (Missing Node Decision)',
              `Batched backend response did not include decision for ${id}. Continuing with local deterministic rules.`,
              { intersectionId: id, source: 'local' },
              'warning'
            );
          }
        });

        this.activeOptimizerSource = appliedCount > 0 ? 'backend' : 'local';
      })
      .catch(() => {
        if (this.corridorEpoch === requestEpoch) {
          this.orderedNodeIds.forEach((id) => {
            const ctrl = this.controllers.get(id);
            const nodeEpoch = capturedNodeEpochs.get(id);
            if (ctrl && nodeEpoch !== undefined) {
              ctrl.clearExternalBackendRecommendation(nodeEpoch);
            }
          });
          this.activeOptimizerSource = 'local';
        }
      })
      .finally(() => {
        this.isCorridorBackendCallPending = false;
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
      id: `corridor-diag-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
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
    this.activeOptimizerSource = 'local';
    this.corridorDiagnostics = [];

    if (!backendClient.hasCorridorRequestInFlight()) {
      this.isCorridorBackendCallPending = false;
    }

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
    });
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

  public setUseBackendOptimizer(enabled: boolean): void {
    this.useBackendOptimizer = enabled;
    if (!enabled) {
      this.activeOptimizerSource = 'local';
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

  public triggerEmergency(intersectionId: string, direction: Direction): void {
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
      const arrivingSoonCount = link.adaptiveInTransit.filter(
        (rec) => rec.expectedArrivalSecond <= this.corridorSecond + 8
      ).length;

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
        greenWaveOffsetSec: baseTravelTimeSec,
        continuationRate: link.config.continuationRate,
      });
    });

    return {
      corridorId: this.corridorId,
      simulationSecond: this.corridorSecond,
      corridorEpoch: this.corridorEpoch,
      greenWaveEnabled: this.greenWaveEnabled,
      activeOptimizerSource: this.activeOptimizerSource,
      demandPolicy: { ...this.demandPolicy },
      intersections,
      links: linkStates,
      adaptiveVehiclesInTransit,
      fixedVehiclesInTransit,
      perIntersectionQueueCounts,
      perIntersectionFixedQueueCounts,
      coordinatedNodes: [],
      bottleneckIntersectionId,
      overallCongestion: rankToCongestion[highestCongestionRank],
      totalVehiclesQueued,
      totalFixedVehiclesQueued,
      totalVehiclesServed,
      totalAdaptiveInTransit: adaptiveVehiclesInTransit.length,
      totalFixedInTransit: fixedVehiclesInTransit.length,
      averageWaitTimeOverall: totalVehiclesServed > 0 ? Math.round(weightedWaitSum / totalVehiclesServed) : 0,
      corridorDiagnostics: [...this.corridorDiagnostics],
    };
  }
}

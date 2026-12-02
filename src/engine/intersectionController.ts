import {
  AIActivityLogEntry,
  ComparisonMetrics,
  CongestionForecast,
  Direction,
  DirectionMetrics,
  DualComparisonState,
  InternalVehicleRecord,
  IntersectionControllerState,
  IntersectionData,
  OptimizationDecision,
  OptimizationStrategy,
  SafetyRejectionRecord,
  SafetyValidationResult,
  SignalState,
  SimulationConfig,
  TrafficFlowBreakdown,
  TrafficTelemetrySample,
  Vehicle,
} from '../types/traffic';
import { backendClient, BackendOptimizationRequest } from '../services/backendClient';
import { DeterministicTrafficArrivals } from './arrivalGenerator';
import { FixedTimeController, FixedTimePlan } from './fixedTimeController';
import { PredictiveCongestionEngine } from './predictionEngine';
import { computeDirectionalQueueSlopes, evaluateStrategyOptimization } from './predictiveOptimizer';
import { getDirectionLights, verifySignalSafety } from './safetyStateMachine';
import {
  createSafetyRejectionRecord,
  validateOptimizationDecision,
  validateSignalTransitionStep,
} from './safetyValidator';
import { deterministicEventId, hashSeededUnit } from './seededRandom';

export type DepartureOutcome = boolean | 'transfer' | 'exit' | 'reject';

export interface IntersectionControllerOptions {
  id?: string;
  name?: string;
  arrivalSeed?: number;
  config?: Partial<SimulationConfig>;
  fixedPlan?: Partial<FixedTimePlan>;
  externalBackendControl?: boolean;
  corridorApproachArrivalScale?: number;
  strategy?: OptimizationStrategy;
}

export interface IntersectionStepOptions {
  onDepartureCandidate?: (
    mode: 'adaptive' | 'fixed',
    direction: Direction,
    vehicle: InternalVehicleRecord
  ) => DepartureOutcome;
  upstreamArrivingSoon?: number;
}

export interface IntersectionStepDepartures {
  adaptive: Record<Direction, InternalVehicleRecord[]>;
  fixed: Record<Direction, InternalVehicleRecord[]>;
}

/**
 * Reusable single-intersection simulation and signal safety controller.
 * Manages independent queues, arrivals, adaptive optimization, fixed-time baseline,
 * emergency preemption, safety verification, and backend telemetry epoch/throttling.
 */
export class IntersectionController {
  public readonly id: string;
  public readonly name: string;
  public config: SimulationConfig;
  public simulationSecond: number = 0;

  // Backend Optimization Integration & Stage 4 Strategy Authority
  private _useBackendOptimizer: boolean = true;
  public activeOptimizerSource: 'local' | 'backend' = 'local';
  public simulationEpoch: number = 0;
  private strategy: OptimizationStrategy = 'webster';
  public strategyVersion: number = 0;
  private lastAcceptedBackendDispatchSimSec: number = -1;
  private readonly externalBackendControl: boolean;
  private corridorApproachArrivalScale: number;
  private cachedBackendRecommendation: {
    decision: OptimizationDecision;
    dispatchSimSec: number;
    epoch: number;
    strategyVersion: number;
    strategy: OptimizationStrategy;
  } | null = null;
  private backendRequestSequence: number = 0;
  private activeBackendRequestToken: number | null = null;
  private lastBackendDispatchSimSec: number = -10;
  private activeGreenWaveAdvisory: {
    recommendationId: string;
    platoonId: string;
    targetPhase: 'NORTH_SOUTH' | 'EAST_WEST';
    recommendedGreenDurationSec: number;
    recommendedGreenStartSec: number;
    recommendedGreenEndSec: number;
    expectedArrivalSecond: number;
    expiresAtSimSec: number;
    confidenceScore: number;
    hasEmergency: boolean;
    epoch: number;
    strategyVersion: number;
  } | null = null;
  private activeUpstreamSpillbackHold: {
    blockedAxis: 'NORTH_SOUTH' | 'EAST_WEST';
    downstreamIntersectionId: string;
    reason: string;
    expiresAtSimSec: number;
    epoch: number;
    strategyVersion: number;
  } | null = null;
  private activeCorridorEmergencyPriority: {
    requestId: string;
    vehicleId: string;
    category: string;
    targetAxis: 'NORTH_SOUTH' | 'EAST_WEST';
    etaSecond: number | null;
    expiresAtSimSec: number;
    reason: string;
    epoch: number;
  } | null = null;

  // Separate traffic flow accounting per benchmark mode
  private trafficBreakdown: TrafficFlowBreakdown = {
    adaptive: { localGenerated: 0, transferredIn: 0, transferredOut: 0, corridorExited: 0 },
    fixed: { localGenerated: 0, transferredIn: 0, transferredOut: 0, corridorExited: 0 },
  };

  // Active Adaptive State
  public intersection: IntersectionData;
  private queues: Record<Direction, InternalVehicleRecord[]> = {
    north: [],
    south: [],
    east: [],
    west: [],
  };
  private queueEntrySecondSum: Record<Direction, number> = {
    north: 0,
    south: 0,
    east: 0,
    west: 0,
  };
  private totalWaitTimeServed: number = 0;
  private totalVehiclesServed: number = 0;
  private peakQueue: number = 0;

  // Fixed-Time Parallel Baseline (strictly independent from adaptive queues)
  private fixedController: FixedTimeController;
  private fixedQueues: Record<Direction, InternalVehicleRecord[]> = {
    north: [],
    south: [],
    east: [],
    west: [],
  };
  private fixedTotalWaitTimeServed: number = 0;
  private fixedTotalVehiclesServed: number = 0;
  private fixedPeakQueue: number = 0;

  // Deterministic arrival feed shared identically by adaptive and fixed baselines
  private readonly arrivalSeed: number;
  private arrivalGenerator: DeterministicTrafficArrivals;

  // History & Logs
  public activityLogs: AIActivityLogEntry[] = [];
  public optimizationHistory: OptimizationDecision[] = [];
  public safetyRejections: SafetyRejectionRecord[] = [];
  public lastSafetyValidation: SafetyValidationResult | null = null;
  private predictionEngine: PredictiveCongestionEngine;
  private pendingTransferredArrivals: number = 0;
  private lastPredictionDispatchSimSec: number = -10;
  private isPredictionCallPending: boolean = false;
  private eventSequence: number = 0;
  public comparisonHistory: Array<{
    time: number;
    fixedWait: number;
    adaptiveWait: number;
    fixedQueue: number;
    adaptiveQueue: number;
    fixedThroughput: number;
    adaptiveThroughput: number;
  }> = [];

  // Animation Vehicles on Map
  public activeVehicles: Vehicle[] = [];

  constructor(options: IntersectionControllerOptions = {}) {
    this.id = options.id ?? 'int-central-01';
    this.name = options.name ?? 'Main Street & Metropolitan Avenue';
    this.arrivalSeed = options.arrivalSeed ?? 4242;
    this.externalBackendControl = options.externalBackendControl ?? false;
    this.corridorApproachArrivalScale = Math.min(1, Math.max(0, options.corridorApproachArrivalScale ?? 1.0));
    this.strategy = options.strategy ?? 'webster';

    const customConfig = options.config;
    this.config = {
      minGreenTime: customConfig?.minGreenTime ?? 10,
      maxGreenTime: customConfig?.maxGreenTime ?? 60,
      yellowTime: customConfig?.yellowTime ?? 4,
      allRedTime: customConfig?.allRedTime ?? 2,
      starvationThreshold: customConfig?.starvationThreshold ?? 50,
      arrivalRateLevel: customConfig?.arrivalRateLevel ?? 'moderate',
      simulationSpeed: customConfig?.simulationSpeed ?? 1,
      pedestrianCall: customConfig?.pedestrianCall ?? false,
    };

    this.arrivalGenerator = new DeterministicTrafficArrivals(this.arrivalSeed);
    this.predictionEngine = new PredictiveCongestionEngine(this.id, 30);
    this.fixedController = new FixedTimeController({
      nsGreenDuration: options.fixedPlan?.nsGreenDuration ?? 38,
      ewGreenDuration: options.fixedPlan?.ewGreenDuration ?? 28,
      yellowDuration: options.fixedPlan?.yellowDuration ?? this.config.yellowTime,
      allRedDuration: options.fixedPlan?.allRedDuration ?? this.config.allRedTime,
    });

    this.intersection = this.createInitialIntersection();
    this.seedInitialVehicles();
  }

  private createInitialIntersection(): IntersectionData {
    const defaultApproach = (dir: Direction, label: string): DirectionMetrics => ({
      direction: dir,
      label,
      vehicleCount: 0,
      trafficDensity: 0,
      currentWaitTime: 0,
      avgWaitTime: 0,
      totalDeparted: 0,
      signalLight: dir === 'north' || dir === 'south' ? 'GREEN' : 'RED',
      flowRate: 12,
      maxQueueSeen: 0,
    });

    return {
      id: this.id,
      name: this.name,
      approaches: {
        north: defaultApproach('north', 'Northbound (Main St)'),
        south: defaultApproach('south', 'Southbound (Main St)'),
        east: defaultApproach('east', 'Eastbound (Metro Ave)'),
        west: defaultApproach('west', 'Westbound (Metro Ave)'),
      },
      currentPhase: 'NORTH_SOUTH_GREEN',
      targetPhase: 'NORTH_SOUTH_GREEN',
      phaseTimeElapsed: 0,
      phaseTimeTotal: 25,
      countdown: 25,
      overallCongestion: 'LOW',
      totalVehiclesQueued: 0,
      totalVehiclesServed: 0,
      averageWaitTimeOverall: 0,
      safetyViolationDetected: false,
      activeClearance: false,
      emergencyActive: false,
      emergencyDirection: null,
    };
  }

  private seedInitialVehicles(): void {
    const initialCounts: Record<Direction, number> = {
      north: 6,
      south: 5,
      east: 8,
      west: 7,
    };

    const directions: Direction[] = ['north', 'south', 'east', 'west'];
    directions.forEach((dir) => {
      for (let i = 0; i < initialCounts[dir]; i++) {
        const record: InternalVehicleRecord = {
          id: `veh-init-${this.id}-${dir}-${i}`,
          direction: dir,
          entrySecond: -(initialCounts[dir] - i) * 3,
          type: i === 0 && dir === 'north' ? 'bus' : 'car',
          originIntersectionId: this.id,
        };
        this.queues[dir].push({ ...record });
        this.queueEntrySecondSum[dir] += record.entrySecond;
        this.fixedQueues[dir].push({ ...record });
      }
    });

    this.updateApproachMetrics();
    this.logActivity(
      'SIMULATION_EVENT',
      'Simulation Initialized',
      'Central traffic simulation engine ready. Safe signal state machine operational.',
      { phase: this.intersection.currentPhase, intersectionId: this.id },
      'info'
    );
  }

  private shouldRetainLocalCorridorArrival(arrivalKey: string): boolean {
    if (this.corridorApproachArrivalScale >= 1) return true;
    if (this.corridorApproachArrivalScale <= 0) return false;
    let hash = 0x811c9dc5;
    for (let i = 0; i < arrivalKey.length; i++) {
      hash ^= arrivalKey.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    const unit = (hash >>> 0) / 4294967296;
    return unit < this.corridorApproachArrivalScale;
  }

  public setCorridorApproachArrivalScale(scale: number): void {
    this.corridorApproachArrivalScale = Math.min(1, Math.max(0, scale));
  }

  public get useBackendOptimizer(): boolean {
    return this._useBackendOptimizer;
  }

  public set useBackendOptimizer(enabled: boolean) {
    this._useBackendOptimizer = enabled;
    if (!enabled) {
      this.invalidateBackendCache();
    }
  }

  private invalidateBackendCache(): void {
    this.cachedBackendRecommendation = null;
    this.lastAcceptedBackendDispatchSimSec = -1;
    this.activeBackendRequestToken = null;
    this.activeOptimizerSource = 'local';
    if (!this.externalBackendControl) {
      backendClient.invalidateOptimizationRequest();
    }
  }

  public getStrategy(): OptimizationStrategy {
    return this.strategy;
  }

  public getStrategyVersion(): number {
    return this.strategyVersion;
  }

  /**
   * Switches active optimization strategy without resetting simulationSecond, queues,
   * telemetry history, metrics, active phases, or mandatory clearance timers.
   * Increments strategyVersion and invalidates any in-flight/cached backend decisions.
   */
  public setStrategy(nextStrategy: OptimizationStrategy): void {
    if (nextStrategy !== 'fixed' && nextStrategy !== 'webster' && nextStrategy !== 'predictive') {
      return;
    }
    if (nextStrategy === this.strategy) {
      return;
    }

    const previousStrategy = this.strategy;
    this.strategy = nextStrategy;
    this.strategyVersion += 1;
    this.cachedBackendRecommendation = null;
    this.lastAcceptedBackendDispatchSimSec = -1;
    this.activeBackendRequestToken = null;
    this.lastBackendDispatchSimSec = -10;
    this.activeOptimizerSource = 'local';
    this.activeGreenWaveAdvisory = null;
    this.activeUpstreamSpillbackHold = null;
    this.activeCorridorEmergencyPriority = null;

    if (!this.externalBackendControl) {
      backendClient.invalidateOptimizationRequest();
    }

    this.logActivity(
      'SIMULATION_EVENT',
      `Optimization Strategy Changed to ${nextStrategy.toUpperCase()}`,
      `Switched active control strategy from ${previousStrategy} to ${nextStrategy} at T+${this.simulationSecond}s without resetting queues or clearances.`,
      {
        intersectionId: this.id,
        strategy: nextStrategy,
        strategyVersion: this.strategyVersion,
      },
      'info'
    );
  }

  private evaluateLocalStrategyDecision(currentPhase: SignalState): OptimizationDecision {
    return evaluateStrategyOptimization(this.strategy, {
      intersectionId: this.id,
      approaches: this.intersection.approaches,
      currentPhase,
      targetPhase: this.intersection.targetPhase,
      phaseElapsed: this.intersection.phaseTimeElapsed,
      config: this.config,
      emergencyDirection: this.intersection.emergencyDirection,
      simulationSecond: this.simulationSecond,
      forecast: this.predictionEngine.getLatestForecast(),
      history: this.predictionEngine.getRollingHistory(),
    });
  }

  private acceptBackendRecommendation(
    decision: OptimizationDecision,
    dispatchSimSec: number,
    expectedEpoch: number,
    expectedStrategyVersion: number | undefined,
    source: 'backend' | 'corridor'
  ): boolean {
    if (!this.useBackendOptimizer) {
      return false;
    }
    if (this.simulationEpoch !== expectedEpoch) {
      return false;
    }
    if (expectedStrategyVersion !== undefined && this.strategyVersion !== expectedStrategyVersion) {
      return false;
    }

    const hasValidStrategy =
      decision.strategy === 'fixed' ||
      decision.strategy === 'webster' ||
      decision.strategy === 'predictive';

    if (expectedStrategyVersion !== undefined || source === 'backend') {
      // Strategy-aware HTTP and Stage 4 integration paths strictly require a matching strategy tag.
      if (!hasValidStrategy || decision.strategy !== this.strategy) {
        return false;
      }
    } else if (decision.strategy !== undefined) {
      // Legacy 3-argument direct synthetic fixture helper tolerates omitted undefined strategy only.
      if (!hasValidStrategy || decision.strategy !== this.strategy) {
        return false;
      }
    }

    if (decision.intersectionId && decision.intersectionId !== this.id) {
      return false;
    }

    const age = this.simulationSecond - dispatchSimSec;
    if (!Number.isFinite(age) || age < 0 || age > 6) {
      return false;
    }

    if (
      (this.lastAcceptedBackendDispatchSimSec >= 0 && dispatchSimSec < this.lastAcceptedBackendDispatchSimSec) ||
      (this.cachedBackendRecommendation !== null && dispatchSimSec < this.cachedBackendRecommendation.dispatchSimSec)
    ) {
      return false;
    }

    const validation = validateOptimizationDecision({
      decision,
      source,
      intersectionId: this.id,
      currentPhase: this.intersection.currentPhase,
      phaseTimeElapsed: this.intersection.phaseTimeElapsed,
      config: this.config,
      approaches: this.intersection.approaches,
      emergencyActive: this.intersection.emergencyActive,
      emergencyDirection: this.intersection.emergencyDirection,
      checkedAtSimSec: this.simulationSecond,
    });
    this.lastSafetyValidation = validation;

    if (!validation.valid) {
      this.recordSafetyRejection(
        decision,
        validation,
        `Rejected ${source} optimization recommendation; retained safe local fallback.`
      );
      this.cachedBackendRecommendation = null;
      this.activeOptimizerSource = 'local';
      return false;
    }

    if (this.intersection.emergencyActive) {
      this.activeOptimizerSource = 'local';
      return false;
    }

    this.cachedBackendRecommendation = {
      decision: {
        ...decision,
        intersectionId: this.id,
        strategy: decision.strategy ?? this.strategy,
      },
      dispatchSimSec,
      epoch: this.simulationEpoch,
      strategyVersion: this.strategyVersion,
      strategy: this.strategy,
    };
    this.lastAcceptedBackendDispatchSimSec = dispatchSimSec;
    this.activeOptimizerSource = 'backend';
    return true;
  }

  /**
   * Accepts an externally dispatched backend recommendation (e.g., from a batched corridor request).
   * Enforces simulation epoch, strategy version, freshness (0..6s), monotonic order, emergency autonomy, and safety gates.
   */
  public applyExternalBackendRecommendation(
    decision: OptimizationDecision,
    dispatchSimSec: number,
    expectedEpoch: number,
    expectedStrategyVersion?: number
  ): boolean {
    return this.acceptBackendRecommendation(
      decision,
      dispatchSimSec,
      expectedEpoch,
      expectedStrategyVersion,
      'corridor'
    );
  }

  /**
   * Clears cached external backend recommendation when a node misses a decision or backend fails.
   */
  public clearExternalBackendRecommendation(expectedEpoch: number, expectedStrategyVersion?: number): void {
    if (this.simulationEpoch !== expectedEpoch) {
      return;
    }
    if (expectedStrategyVersion !== undefined && this.strategyVersion !== expectedStrategyVersion) {
      return;
    }
    this.cachedBackendRecommendation = null;
    this.activeOptimizerSource = 'local';
  }

  /**
   * Accepts a local Stage 5.3 corridor Green-Wave advisory through full safety, bounds,
   * epoch, strategy, expiration, emergency, and anti-starvation gates.
   * Never bypasses clearances, min/max green, or local authoritative control.
   */
  public applyLocalGreenWaveAdvisory(
    advisory: {
      recommendationId: string;
      platoonId: string;
      targetPhase: 'NORTH_SOUTH' | 'EAST_WEST';
      recommendedGreenDurationSec: number;
      recommendedGreenStartSec?: number;
      recommendedGreenEndSec?: number;
      expectedArrivalSecond: number;
      expiresAtSimSec: number;
      confidenceScore: number;
      generatedAtSimSec: number;
      hasEmergency?: boolean;
    },
    expectedEpoch: number
  ): { applied: boolean; reason: string } {
    if (this.simulationEpoch !== expectedEpoch) {
      return { applied: false, reason: 'Stale simulation epoch' };
    }
    if (this.strategy === 'fixed') {
      return { applied: false, reason: 'Fixed strategy ignores corridor green-wave recommendations' };
    }
    if (this.intersection.emergencyActive) {
      return { applied: false, reason: 'Emergency preemption active on intersection' };
    }
    if (!Number.isFinite(advisory.generatedAtSimSec) || advisory.generatedAtSimSec > this.simulationSecond) {
      return { applied: false, reason: 'Future-timestamped recommendation rejected' };
    }
    if (!Number.isFinite(advisory.expiresAtSimSec) || this.simulationSecond > advisory.expiresAtSimSec) {
      return { applied: false, reason: 'Expired green-wave recommendation rejected' };
    }
    const hasEmergency = Boolean(advisory.hasEmergency);
    const minConfidence = hasEmergency ? 0.01 : 0.48;
    if (!Number.isFinite(advisory.confidenceScore) || advisory.confidenceScore < minConfidence) {
      return { applied: false, reason: 'Low confidence green-wave recommendation rejected' };
    }

    const clearanceLead = Math.max(2, this.config.yellowTime + this.config.allRedTime);
    const startSec = advisory.recommendedGreenStartSec ?? advisory.generatedAtSimSec;
    const endSec =
      advisory.recommendedGreenEndSec ?? startSec + advisory.recommendedGreenDurationSec;
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
      return { applied: false, reason: 'Invalid recommended green window bounds' };
    }
    if (this.simulationSecond < startSec - clearanceLead) {
      this.activeGreenWaveAdvisory = null;
      return {
        applied: false,
        reason: `Recommendation queued outside activation lead window (opens at T+${Math.max(0, startSec - clearanceLead)}s)`,
      };
    }

    const minGreen = Math.max(1, this.config.minGreenTime);
    const maxGreen = Math.max(minGreen, this.config.maxGreenTime);
    const boundedDuration = Math.max(minGreen, Math.min(maxGreen, Math.round(advisory.recommendedGreenDurationSec)));
    const targetState: SignalState =
      advisory.targetPhase === 'NORTH_SOUTH' ? 'NORTH_SOUTH_GREEN' : 'EAST_WEST_GREEN';

    const localBaseline = this.evaluateLocalStrategyDecision(this.intersection.currentPhase);
    if (localBaseline.metrics.starvationDetected && localBaseline.selectedPhase !== advisory.targetPhase) {
      this.activeGreenWaveAdvisory = null;
      return {
        applied: false,
        reason: 'Anti-starvation protection reserves priority for opposing waiting traffic',
      };
    }

    const candidateDecision: OptimizationDecision = {
      ...localBaseline,
      id: `gw-advisory-${this.id}-${advisory.recommendationId}`,
      selectedPhase: advisory.targetPhase,
      targetState,
      recommendedGreenDuration: Math.max(
        minGreen,
        Math.min(
          maxGreen,
          localBaseline.selectedPhase === advisory.targetPhase
            ? Math.max(localBaseline.recommendedGreenDuration, boundedDuration)
            : boundedDuration
        )
      ),
      reason: `Corridor Green-Wave advisory (${advisory.platoonId}) validated locally for ${advisory.targetPhase}.`,
    };

    const validation = validateOptimizationDecision({
      decision: candidateDecision,
      source: 'corridor',
      intersectionId: this.id,
      currentPhase: this.intersection.currentPhase,
      phaseTimeElapsed: this.intersection.phaseTimeElapsed,
      config: this.config,
      approaches: this.intersection.approaches,
      emergencyActive: this.intersection.emergencyActive,
      emergencyDirection: this.intersection.emergencyDirection,
      checkedAtSimSec: this.simulationSecond,
    });
    this.lastSafetyValidation = validation;

    if (!validation.valid) {
      this.activeGreenWaveAdvisory = null;
      this.recordSafetyRejection(
        candidateDecision,
        validation,
        'Rejected local green-wave advisory; retained safe intersection strategy.'
      );
      return {
        applied: false,
        reason: validation.violations.map((v) => v.message).join(' | '),
      };
    }

    this.activeGreenWaveAdvisory = {
      recommendationId: advisory.recommendationId,
      platoonId: advisory.platoonId,
      targetPhase: advisory.targetPhase,
      recommendedGreenDurationSec: boundedDuration,
      recommendedGreenStartSec: startSec,
      recommendedGreenEndSec: endSec,
      expectedArrivalSecond: advisory.expectedArrivalSecond,
      expiresAtSimSec: advisory.expiresAtSimSec,
      confidenceScore: advisory.confidenceScore,
      hasEmergency,
      epoch: this.simulationEpoch,
      strategyVersion: this.strategyVersion,
    };

    return {
      applied: true,
      reason: `Validated & active on ${this.id} until T+${advisory.expiresAtSimSec}s`,
    };
  }

  public clearLocalGreenWaveAdvisory(expectedEpoch?: number): void {
    if (expectedEpoch !== undefined && this.simulationEpoch !== expectedEpoch) {
      return;
    }
    this.activeGreenWaveAdvisory = null;
  }

  /**
   * Stage 5.4 Upstream Release Metering / Spillback Hold.
   * Prevents an upstream controller from continuously pumping traffic into a
   * saturated or recovering downstream link when safe opposing cross-street service
   * is available, without ever violating clearances, min/max green, emergency, or starvation.
   */
  public applyLocalSpillbackHold(
    hold: {
      blockedAxis: 'NORTH_SOUTH' | 'EAST_WEST';
      downstreamIntersectionId: string;
      reason: string;
      expiresAtSimSec: number;
    },
    expectedEpoch: number
  ): { applied: boolean; reason: string } {
    if (this.simulationEpoch !== expectedEpoch) {
      return { applied: false, reason: 'Stale simulation epoch' };
    }
    if (this.strategy === 'fixed') {
      return { applied: false, reason: 'Fixed strategy ignores upstream spillback metering' };
    }
    if (this.intersection.emergencyActive) {
      return { applied: false, reason: 'Emergency preemption active on intersection' };
    }
    if (!Number.isFinite(hold.expiresAtSimSec) || this.simulationSecond > hold.expiresAtSimSec) {
      return { applied: false, reason: 'Expired spillback hold rejected' };
    }

    const a = this.intersection.approaches;
    const blockedAxisWait =
      hold.blockedAxis === 'NORTH_SOUTH'
        ? Math.max(a.north.currentWaitTime, a.south.currentWaitTime)
        : Math.max(a.east.currentWaitTime, a.west.currentWaitTime);
    const blockedAxisMaxDensity =
      hold.blockedAxis === 'NORTH_SOUTH'
        ? Math.max(a.north.trafficDensity, a.south.trafficDensity)
        : Math.max(a.east.trafficDensity, a.west.trafficDensity);
    const guardWait = Math.min(25, Math.max(10, this.config.starvationThreshold - 4));
    if (blockedAxisWait >= guardWait || blockedAxisMaxDensity >= 65) {
      this.activeUpstreamSpillbackHold = null;
      return {
        applied: false,
        reason: 'Local axis wait/density guard released upstream spillback hold to preserve local discharge',
      };
    }

    const opposingQueue =
      hold.blockedAxis === 'NORTH_SOUTH'
        ? a.east.vehicleCount + a.west.vehicleCount
        : a.north.vehicleCount + a.south.vehicleCount;
    if (opposingQueue <= 0) {
      this.activeUpstreamSpillbackHold = null;
      return { applied: false, reason: 'Opposing cross-street empty; no safe alternative phase to meter onto' };
    }

    this.activeUpstreamSpillbackHold = {
      blockedAxis: hold.blockedAxis,
      downstreamIntersectionId: hold.downstreamIntersectionId,
      reason: hold.reason,
      expiresAtSimSec: hold.expiresAtSimSec,
      epoch: this.simulationEpoch,
      strategyVersion: this.strategyVersion,
    };

    return { applied: true, reason: `Upstream metering active toward ${hold.downstreamIntersectionId}` };
  }

  public clearLocalSpillbackHold(expectedEpoch?: number): void {
    if (expectedEpoch !== undefined && this.simulationEpoch !== expectedEpoch) {
      return;
    }
    this.activeUpstreamSpillbackHold = null;
  }

  public isSpillbackHoldActive(): boolean {
    return this.activeUpstreamSpillbackHold !== null;
  }

  /**
   * Stage 6.2 Controlled Corridor Emergency Preemption.
   * Overrides ordinary green-wave and spillback holds while remaining strictly subject
   * to safetyStateMachine clearances (yellow/all-red), min/max green, and anti-starvation bounds.
   */
  public applyCorridorEmergencyPriority(
    grant: {
      requestId: string;
      vehicleId: string;
      category: string;
      targetAxis: 'NORTH_SOUTH' | 'EAST_WEST';
      etaSecond: number | null;
      expiresAtSimSec: number;
      reason: string;
    },
    expectedEpoch: number
  ): { applied: boolean; reason: string } {
    if (this.simulationEpoch !== expectedEpoch) {
      return { applied: false, reason: 'Stale simulation epoch' };
    }
    if (this.intersection.emergencyActive) {
      this.activeCorridorEmergencyPriority = null;
      return { applied: false, reason: 'Manual local emergency preemption holds priority' };
    }
    if (
      (grant.targetAxis !== 'NORTH_SOUTH' && grant.targetAxis !== 'EAST_WEST') ||
      !Number.isFinite(grant.expiresAtSimSec) ||
      this.simulationSecond > grant.expiresAtSimSec
    ) {
      this.activeCorridorEmergencyPriority = null;
      return { applied: false, reason: 'Invalid or expired corridor emergency priority grant' };
    }

    const a = this.intersection.approaches;
    const opposingWait =
      grant.targetAxis === 'NORTH_SOUTH'
        ? Math.max(a.east.currentWaitTime, a.west.currentWaitTime)
        : Math.max(a.north.currentWaitTime, a.south.currentWaitTime);
    const guardWait = Math.max(12, this.config.starvationThreshold - 4);
    if (opposingWait >= guardWait) {
      this.activeCorridorEmergencyPriority = null;
      return {
        applied: false,
        reason: `Anti-starvation fairness released emergency hold (${opposingWait}s >= ${guardWait}s)`,
      };
    }

    // Stage 6.2 overrides ordinary green-wave and upstream spillback holds cleanly
    this.activeGreenWaveAdvisory = null;
    this.activeUpstreamSpillbackHold = null;
    this.activeCorridorEmergencyPriority = {
      requestId: grant.requestId,
      vehicleId: grant.vehicleId,
      category: grant.category,
      targetAxis: grant.targetAxis,
      etaSecond: grant.etaSecond,
      expiresAtSimSec: grant.expiresAtSimSec,
      reason: grant.reason,
      epoch: this.simulationEpoch,
    };

    return { applied: true, reason: `Stage 6.2 emergency priority armed for ${grant.vehicleId} (${grant.targetAxis})` };
  }

  public clearCorridorEmergencyPriority(expectedEpoch?: number): void {
    if (expectedEpoch !== undefined && this.simulationEpoch !== expectedEpoch) {
      return;
    }
    this.activeCorridorEmergencyPriority = null;
  }

  /**
   * Advances this intersection by 1 simulation second.
   * Optionally coordinates departure acceptance before popping vehicles from queues.
   */
  public step(options?: IntersectionStepOptions): IntersectionStepDepartures {
    this.simulationSecond += 1;
    const t = this.simulationSecond;

    // 1. Process Identical Deterministic Vehicle Arrivals into independent queues
    const arrivals = this.arrivalGenerator.getArrivalsAtSecond(t, this.config.arrivalRateLevel);
    const directions: Direction[] = ['north', 'south', 'east', 'west'];
    let retainedLocalArrivals = 0;

    directions.forEach((dir) => {
      const count = arrivals[dir];
      const isCorridorAxis = dir === 'north' || dir === 'south';
      for (let i = 0; i < count; i++) {
        if (isCorridorAxis && !this.shouldRetainLocalCorridorArrival(`${t}:${this.id}:${dir}:${i}`)) {
          continue;
        }

        const type: InternalVehicleRecord['type'] =
          this.intersection.emergencyDirection === dir && i === 0
            ? 'emergency'
            : hashSeededUnit(this.arrivalSeed, t, dir, i, 'veh-type') < 0.1
            ? 'bus'
            : 'car';

        const record: InternalVehicleRecord = {
          id: `veh-${t}-${this.id}-${dir}-${i}`,
          direction: dir,
          entrySecond: t,
          type,
          originIntersectionId: this.id,
          corridorEntrySecond: t,
        };

        this.queues[dir].push({ ...record });
        this.queueEntrySecondSum[dir] += record.entrySecond;
        this.fixedQueues[dir].push({ ...record });
        this.trafficBreakdown.adaptive.localGenerated += 1;
        this.trafficBreakdown.fixed.localGenerated += 1;
        retainedLocalArrivals += 1;
      }
    });

    // 2. Dispatch Non-blocking Asynchronous Optimization to FastAPI Backend (unless batched externally)
    if (!this.externalBackendControl) {
      this.dispatchAsyncBackendOptimization();
    }

    // 3. Run Deterministic Adaptive Traffic Optimization & Signal State Machine
    this.stepAdaptiveSignal();

    // 4. Step Fixed-Time Baseline in Parallel
    this.stepFixedSignal();

    // 5. Process Vehicle Departures for Adaptive Intersection
    const adaptiveDepartures = this.processAdaptiveDepartures(options?.onDepartureCandidate);

    // 6. Process Vehicle Departures for Fixed Intersection
    const fixedDepartures = this.processFixedDepartures(options?.onDepartureCandidate);

    // 7. Update Approach Metrics & Congestion
    this.updateApproachMetrics();

    // 7.5 Update Rolling Predictive Congestion Engine (strictly decoupled from signal switching)
    const adaptiveDeparturesCount =
      adaptiveDepartures.north.length +
      adaptiveDepartures.south.length +
      adaptiveDepartures.east.length +
      adaptiveDepartures.west.length;
    const totalArrivalsThisSec = retainedLocalArrivals + this.pendingTransferredArrivals;
    this.pendingTransferredArrivals = 0;

    const approaches = this.intersection.approaches;
    const sample: TrafficTelemetrySample = {
      second: t,
      arrivals: totalArrivalsThisSec,
      departures: adaptiveDeparturesCount,
      totalQueued: this.intersection.totalVehiclesQueued,
      nsQueued: approaches.north.vehicleCount + approaches.south.vehicleCount,
      ewQueued: approaches.east.vehicleCount + approaches.west.vehicleCount,
      avgWaitTime: this.intersection.averageWaitTimeOverall,
      maxWaitTime: Math.max(
        approaches.north.currentWaitTime,
        approaches.south.currentWaitTime,
        approaches.east.currentWaitTime,
        approaches.west.currentWaitTime
      ),
      maxDensity: Math.max(
        approaches.north.trafficDensity,
        approaches.south.trafficDensity,
        approaches.east.trafficDensity,
        approaches.west.trafficDensity
      ),
    };
    this.predictionEngine.recordTelemetrySample(sample, options?.upstreamArrivingSoon ?? 0);

    if (!this.externalBackendControl) {
      this.dispatchAsyncPrediction(sample, options?.upstreamArrivingSoon ?? 0);
    }

    // 8. Safety Invariant Assertion
    const safetyCheck = verifySignalSafety(getDirectionLights(this.intersection.currentPhase));
    if (!safetyCheck.isSafe) {
      this.intersection.safetyViolationDetected = true;
      this.logActivity(
        'SAFETY_CHECK',
        'CRITICAL SAFETY INTERLOCK FAULT',
        safetyCheck.violationMessage || 'Conflict detected',
        { intersectionId: this.id },
        'alert'
      );
      this.intersection.currentPhase = 'ALL_RED';
    }

    // 9. Record Snapshot for Analytics and Comparison
    if (t % 2 === 0) {
      this.recordComparisonSnapshot();
    }

    return {
      adaptive: adaptiveDepartures,
      fixed: fixedDepartures,
    };
  }

  private stepAdaptiveSignal(): void {
    const current = this.intersection.currentPhase;
    this.intersection.phaseTimeElapsed += 1;

    // Evaluate optimization recommendations: use valid fresh backend cache for active strategy unless emergency or disabled
    let optimization: OptimizationDecision | null = null;
    const cache = this.cachedBackendRecommendation;
    const cacheAge = cache !== null ? this.simulationSecond - cache.dispatchSimSec : -1;
    const isCachedFreshAndMatching =
      cache !== null &&
      cache.epoch === this.simulationEpoch &&
      cache.strategyVersion === this.strategyVersion &&
      cache.strategy === this.strategy &&
      cacheAge >= 0 &&
      cacheAge <= 6;

    if (
      this.useBackendOptimizer &&
      !this.intersection.emergencyActive &&
      isCachedFreshAndMatching &&
      cache
    ) {
      const candidate = cache.decision;
      const cacheValidation = validateOptimizationDecision({
        decision: candidate,
        source: candidate.greenWave ? 'corridor' : 'backend',
        intersectionId: this.id,
        currentPhase: current,
        phaseTimeElapsed: this.intersection.phaseTimeElapsed,
        config: this.config,
        approaches: this.intersection.approaches,
        emergencyActive: this.intersection.emergencyActive,
        emergencyDirection: this.intersection.emergencyDirection,
        checkedAtSimSec: this.simulationSecond,
      });
      this.lastSafetyValidation = cacheValidation;

      if (cacheValidation.valid) {
        optimization = candidate;
        this.activeOptimizerSource = 'backend';
      } else {
        this.recordSafetyRejection(
          candidate,
          cacheValidation,
          'Rejected cached backend recommendation on live revalidation; reverting to local strategy evaluator.'
        );
        this.cachedBackendRecommendation = null;
      }
    } else if (cache !== null && !isCachedFreshAndMatching) {
      // Cache expired or mismatched epoch/strategy -> expire cleanly
      this.cachedBackendRecommendation = null;
    }

    if (!optimization) {
      optimization = this.evaluateLocalStrategyDecision(current);
      this.activeOptimizerSource = 'local';

      const localValidation = validateOptimizationDecision({
        decision: optimization,
        source: 'local',
        intersectionId: this.id,
        currentPhase: current,
        phaseTimeElapsed: this.intersection.phaseTimeElapsed,
        config: this.config,
        approaches: this.intersection.approaches,
        emergencyActive: this.intersection.emergencyActive,
        emergencyDirection: this.intersection.emergencyDirection,
        checkedAtSimSec: this.simulationSecond,
      });
      this.lastSafetyValidation = localValidation;
      if (!localValidation.valid) {
        this.recordSafetyRejection(
          optimization,
          localValidation,
          'Local optimizer decision violated safety bounds; clamping recommendation within safe bounds.'
        );
        optimization = {
          ...optimization,
          recommendedGreenDuration: Math.max(
            this.config.minGreenTime,
            Math.min(this.config.maxGreenTime, Math.round(optimization.recommendedGreenDuration))
          ),
        };
      }
    }

    // Revalidate active Stage 5.3 Green-Wave advisory against live state before applying
    if (this.activeGreenWaveAdvisory) {
      const gw = this.activeGreenWaveAdvisory;
      const clearanceLead = Math.max(2, this.config.yellowTime + this.config.allRedTime);
      const advisoryValid =
        gw.epoch === this.simulationEpoch &&
        gw.strategyVersion === this.strategyVersion &&
        this.strategy !== 'fixed' &&
        !this.intersection.emergencyActive &&
        this.simulationSecond <= gw.expiresAtSimSec &&
        !optimization.metrics.starvationDetected;

      if (!advisoryValid) {
        this.activeGreenWaveAdvisory = null;
      } else if (this.simulationSecond >= gw.recommendedGreenStartSec - clearanceLead) {
        const gwTargetState: SignalState =
          gw.targetPhase === 'NORTH_SOUTH' ? 'NORTH_SOUTH_GREEN' : 'EAST_WEST_GREEN';
        const minGreen = Math.max(1, this.config.minGreenTime);
        const maxGreen = Math.max(minGreen, this.config.maxGreenTime);
        const remainingWindowTarget =
          current === gwTargetState
            ? this.intersection.phaseTimeElapsed + Math.max(0, gw.recommendedGreenEndSec - this.simulationSecond)
            : gw.recommendedGreenDurationSec;
        const combinedDuration = Math.max(
          minGreen,
          Math.min(
            maxGreen,
            optimization.selectedPhase === gw.targetPhase
              ? Math.max(optimization.recommendedGreenDuration, gw.recommendedGreenDurationSec, remainingWindowTarget)
              : Math.max(gw.recommendedGreenDurationSec, remainingWindowTarget)
          )
        );

        const gwCandidate: OptimizationDecision = {
          ...optimization,
          selectedPhase: gw.targetPhase,
          targetState: gwTargetState,
          recommendedGreenDuration: combinedDuration,
          reason: `${optimization.reason} [Green-Wave Sync: ${gw.platoonId}]`,
          greenWave: {
            eligible: true,
            applied: true,
            spillbackThrottled: false,
            targetArrivalOffsetSec: Math.max(0, gw.expectedArrivalSecond - this.simulationSecond),
            appliedBonus: Math.max(0, combinedDuration - optimization.recommendedGreenDuration),
            approachingPlatoonSize: optimization.greenWave?.approachingPlatoonSize ?? 0,
            suppressionReason: null,
          },
        };

        const gwValidation = validateOptimizationDecision({
          decision: gwCandidate,
          source: 'corridor',
          intersectionId: this.id,
          currentPhase: current,
          phaseTimeElapsed: this.intersection.phaseTimeElapsed,
          config: this.config,
          approaches: this.intersection.approaches,
          emergencyActive: this.intersection.emergencyActive,
          emergencyDirection: this.intersection.emergencyDirection,
          checkedAtSimSec: this.simulationSecond,
        });
        this.lastSafetyValidation = gwValidation;

        if (gwValidation.valid) {
          optimization = gwCandidate;
        } else {
          this.activeGreenWaveAdvisory = null;
          this.recordSafetyRejection(
            gwCandidate,
            gwValidation,
            'Green-wave advisory failed live revalidation; fell back cleanly to local optimizer.'
          );
        }
      }
    }

    // Revalidate active Stage 5.4 Upstream Spillback Metering Hold against live state & safety rules
    if (this.activeUpstreamSpillbackHold) {
      const hold = this.activeUpstreamSpillbackHold;
      const a = this.intersection.approaches;
      const blockedAxisWait =
        hold.blockedAxis === 'NORTH_SOUTH'
          ? Math.max(a.north.currentWaitTime, a.south.currentWaitTime)
          : Math.max(a.east.currentWaitTime, a.west.currentWaitTime);
      const blockedAxisMaxDensity =
        hold.blockedAxis === 'NORTH_SOUTH'
          ? Math.max(a.north.trafficDensity, a.south.trafficDensity)
          : Math.max(a.east.trafficDensity, a.west.trafficDensity);
      const opposingQueue =
        hold.blockedAxis === 'NORTH_SOUTH'
          ? a.east.vehicleCount + a.west.vehicleCount
          : a.north.vehicleCount + a.south.vehicleCount;
      const guardWait = Math.min(25, Math.max(10, this.config.starvationThreshold - 4));
      const holdValid =
        hold.epoch === this.simulationEpoch &&
        hold.strategyVersion === this.strategyVersion &&
        this.strategy !== 'fixed' &&
        !this.intersection.emergencyActive &&
        this.simulationSecond <= hold.expiresAtSimSec &&
        !optimization.metrics.starvationDetected &&
        blockedAxisWait < guardWait &&
        blockedAxisMaxDensity < 65 &&
        opposingQueue > 0;

      if (!holdValid) {
        this.activeUpstreamSpillbackHold = null;
      } else {
        const reliefAxis: 'NORTH_SOUTH' | 'EAST_WEST' =
          hold.blockedAxis === 'NORTH_SOUTH' ? 'EAST_WEST' : 'NORTH_SOUTH';
        const reliefState: SignalState =
          reliefAxis === 'NORTH_SOUTH' ? 'NORTH_SOUTH_GREEN' : 'EAST_WEST_GREEN';
        const minGreen = Math.max(1, this.config.minGreenTime);
        const maxGreen = Math.max(minGreen, this.config.maxGreenTime);
        const holdDuration =
          optimization.selectedPhase === reliefAxis
            ? Math.max(minGreen, Math.min(maxGreen, Math.max(optimization.recommendedGreenDuration, 22)))
            : Math.max(minGreen, Math.min(maxGreen, 18));

        const holdCandidate: OptimizationDecision = {
          ...optimization,
          selectedPhase: reliefAxis,
          targetState: reliefState,
          recommendedGreenDuration: holdDuration,
          reason: `${optimization.reason} [Stage 5.4 Upstream Hold toward ${hold.downstreamIntersectionId}]`,
          greenWave: {
            eligible: false,
            applied: false,
            spillbackThrottled: true,
            targetArrivalOffsetSec: 0,
            appliedBonus: 0,
            approachingPlatoonSize: 0,
            suppressionReason: hold.reason,
          },
        };

        const holdValidation = validateOptimizationDecision({
          decision: holdCandidate,
          source: 'corridor',
          intersectionId: this.id,
          currentPhase: current,
          phaseTimeElapsed: this.intersection.phaseTimeElapsed,
          config: this.config,
          approaches: this.intersection.approaches,
          emergencyActive: this.intersection.emergencyActive,
          emergencyDirection: this.intersection.emergencyDirection,
          checkedAtSimSec: this.simulationSecond,
        });
        this.lastSafetyValidation = holdValidation;

        if (holdValidation.valid) {
          optimization = holdCandidate;
        } else {
          this.activeUpstreamSpillbackHold = null;
        }
      }
    }

    // Stage 6.2 Controlled Corridor Emergency Priority (overrides green-wave & spillback; strictly safety-validated)
    if (this.activeCorridorEmergencyPriority) {
      const ep = this.activeCorridorEmergencyPriority;
      const a = this.intersection.approaches;
      const opposingWait =
        ep.targetAxis === 'NORTH_SOUTH'
          ? Math.max(a.east.currentWaitTime, a.west.currentWaitTime)
          : Math.max(a.north.currentWaitTime, a.south.currentWaitTime);
      const starvationLimit = Math.max(12, this.config.starvationThreshold - 4);
      const epValid =
        ep.epoch === this.simulationEpoch &&
        !this.intersection.emergencyActive &&
        this.simulationSecond <= ep.expiresAtSimSec &&
        !optimization.metrics.starvationDetected &&
        opposingWait < starvationLimit;

      if (!epValid) {
        this.activeCorridorEmergencyPriority = null;
      } else {
        const epTargetState: SignalState =
          ep.targetAxis === 'NORTH_SOUTH' ? 'NORTH_SOUTH_GREEN' : 'EAST_WEST_GREEN';
        const minGreen = Math.max(1, this.config.minGreenTime);
        const maxGreen = Math.max(minGreen, this.config.maxGreenTime);
        const epDuration = Math.max(minGreen, Math.min(maxGreen, Math.max(optimization.recommendedGreenDuration, 26)));

        const epCandidate: OptimizationDecision = {
          ...optimization,
          selectedPhase: ep.targetAxis,
          targetState: epTargetState,
          recommendedGreenDuration: epDuration,
          reason: `${optimization.reason} [Stage 6.2 Corridor Emergency: ${ep.vehicleId} (${ep.category})]`,
        };

        const epValidation = validateOptimizationDecision({
          decision: epCandidate,
          source: 'corridor',
          intersectionId: this.id,
          currentPhase: current,
          phaseTimeElapsed: this.intersection.phaseTimeElapsed,
          config: this.config,
          approaches: this.intersection.approaches,
          emergencyActive: this.intersection.emergencyActive,
          emergencyDirection: this.intersection.emergencyDirection,
          checkedAtSimSec: this.simulationSecond,
        });
        this.lastSafetyValidation = epValidation;

        if (epValidation.valid) {
          optimization = epCandidate;
        } else {
          this.activeCorridorEmergencyPriority = null;
          this.recordSafetyRejection(
            epCandidate,
            epValidation,
            'Stage 6.2 emergency priority failed safety validation; reverted cleanly to safe local optimization.'
          );
        }
      }
    }

    this.intersection.overallCongestion = optimization.congestionStatus;

    // Mandatory state machine progression with Yellow and All-Red clearance
    if (current === 'NORTH_SOUTH_GREEN') {
      this.intersection.activeClearance = false;

      const starvationActive = optimization.metrics.starvationDetected && optimization.selectedPhase === 'EAST_WEST';
      const maxGreenExceeded = this.intersection.phaseTimeElapsed >= this.config.maxGreenTime;
      const optimizerWantsChange =
        optimization.selectedPhase === 'EAST_WEST' && this.intersection.phaseTimeElapsed >= this.config.minGreenTime;

      if (maxGreenExceeded || starvationActive || optimizerWantsChange) {
        const transitionCheck = validateSignalTransitionStep({
          from: current,
          to: 'NORTH_SOUTH_YELLOW',
          phaseElapsed: this.intersection.phaseTimeElapsed,
          config: this.config,
          starvationOverrideActive: starvationActive,
          intersectionId: this.id,
          checkedAtSimSec: this.simulationSecond,
        });
        if (transitionCheck.valid) {
          this.intersection.currentPhase = 'NORTH_SOUTH_YELLOW';
          this.intersection.phaseTimeElapsed = 0;
          this.intersection.phaseTimeTotal = this.config.yellowTime;
          this.intersection.targetPhase = 'EAST_WEST_GREEN';
          this.intersection.activeClearance = true;

          this.logOptimizationEvent(optimization);
        } else {
          this.recordSafetyRejection(
            optimization,
            transitionCheck,
            'Blocked unsafe transition out of NORTH_SOUTH_GREEN before safety constraints satisfied.'
          );
        }
      } else {
        this.intersection.phaseTimeTotal = optimization.recommendedGreenDuration;
      }
    } else if (current === 'NORTH_SOUTH_YELLOW') {
      this.intersection.activeClearance = true;
      if (this.intersection.phaseTimeElapsed >= this.config.yellowTime) {
        const transitionCheck = validateSignalTransitionStep({
          from: current,
          to: 'ALL_RED',
          phaseElapsed: this.intersection.phaseTimeElapsed,
          config: this.config,
          intersectionId: this.id,
          checkedAtSimSec: this.simulationSecond,
        });
        if (transitionCheck.valid) {
          this.intersection.currentPhase = 'ALL_RED';
          this.intersection.phaseTimeElapsed = 0;
          this.intersection.phaseTimeTotal = this.config.allRedTime;
          this.intersection.targetPhase = 'EAST_WEST_GREEN';
        }
      }
    } else if (current === 'ALL_RED') {
      this.intersection.activeClearance = true;
      if (this.intersection.phaseTimeElapsed >= this.config.allRedTime) {
        const transitionCheck = validateSignalTransitionStep({
          from: current,
          to: this.intersection.targetPhase,
          phaseElapsed: this.intersection.phaseTimeElapsed,
          config: this.config,
          intersectionId: this.id,
          checkedAtSimSec: this.simulationSecond,
        });
        if (transitionCheck.valid) {
          this.intersection.currentPhase = this.intersection.targetPhase;
          this.intersection.phaseTimeElapsed = 0;
          this.intersection.phaseTimeTotal = optimization.recommendedGreenDuration;
          this.intersection.activeClearance = false;

          this.logActivity(
            'PHASE_CHANGE',
            `Signal Phase Changed to ${this.intersection.currentPhase}`,
            `Transition completed with yellow and all-red clearance. Allocated ${this.intersection.phaseTimeTotal}s green.`,
            {
              intersectionId: this.id,
              phase: this.intersection.currentPhase,
              greenDuration: this.intersection.phaseTimeTotal,
            },
            'success'
          );
        }
      }
    } else if (current === 'EAST_WEST_GREEN') {
      this.intersection.activeClearance = false;

      const starvationActive = optimization.metrics.starvationDetected && optimization.selectedPhase === 'NORTH_SOUTH';
      const maxGreenExceeded = this.intersection.phaseTimeElapsed >= this.config.maxGreenTime;
      const optimizerWantsChange =
        optimization.selectedPhase === 'NORTH_SOUTH' && this.intersection.phaseTimeElapsed >= this.config.minGreenTime;

      if (maxGreenExceeded || starvationActive || optimizerWantsChange) {
        const transitionCheck = validateSignalTransitionStep({
          from: current,
          to: 'EAST_WEST_YELLOW',
          phaseElapsed: this.intersection.phaseTimeElapsed,
          config: this.config,
          starvationOverrideActive: starvationActive,
          intersectionId: this.id,
          checkedAtSimSec: this.simulationSecond,
        });
        if (transitionCheck.valid) {
          this.intersection.currentPhase = 'EAST_WEST_YELLOW';
          this.intersection.phaseTimeElapsed = 0;
          this.intersection.phaseTimeTotal = this.config.yellowTime;
          this.intersection.targetPhase = 'NORTH_SOUTH_GREEN';
          this.intersection.activeClearance = true;

          this.logOptimizationEvent(optimization);
        } else {
          this.recordSafetyRejection(
            optimization,
            transitionCheck,
            'Blocked unsafe transition out of EAST_WEST_GREEN before safety constraints satisfied.'
          );
        }
      } else {
        this.intersection.phaseTimeTotal = optimization.recommendedGreenDuration;
      }
    } else if (current === 'EAST_WEST_YELLOW') {
      this.intersection.activeClearance = true;
      if (this.intersection.phaseTimeElapsed >= this.config.yellowTime) {
        const transitionCheck = validateSignalTransitionStep({
          from: current,
          to: 'ALL_RED',
          phaseElapsed: this.intersection.phaseTimeElapsed,
          config: this.config,
          intersectionId: this.id,
          checkedAtSimSec: this.simulationSecond,
        });
        if (transitionCheck.valid) {
          this.intersection.currentPhase = 'ALL_RED';
          this.intersection.phaseTimeElapsed = 0;
          this.intersection.phaseTimeTotal = this.config.allRedTime;
          this.intersection.targetPhase = 'NORTH_SOUTH_GREEN';
        }
      }
    }

    // Update synchronized direction lights
    const lights = getDirectionLights(this.intersection.currentPhase);
    this.intersection.approaches.north.signalLight = lights.north;
    this.intersection.approaches.south.signalLight = lights.south;
    this.intersection.approaches.east.signalLight = lights.east;
    this.intersection.approaches.west.signalLight = lights.west;

    // Update countdown
    this.intersection.countdown = Math.max(0, this.intersection.phaseTimeTotal - this.intersection.phaseTimeElapsed);
  }

  /**
   * Non-blocking async dispatch with epoch, strategyVersion, and monotonic requestToken protection
   * plus 2-sim-second throttling.
   */
  private dispatchAsyncBackendOptimization(): void {
    if (!this.useBackendOptimizer) return;
    if (this.simulationSecond - this.lastBackendDispatchSimSec < 2) return;
    if (this.activeBackendRequestToken !== null || backendClient.hasRequestInFlight()) return;

    const requestToken = ++this.backendRequestSequence;
    const requestEpoch = this.simulationEpoch;
    const requestStrategyVersion = this.strategyVersion;
    const requestStrategy = this.strategy;
    const dispatchSimSec = this.simulationSecond;
    this.lastBackendDispatchSimSec = dispatchSimSec;
    this.activeBackendRequestToken = requestToken;

    const approaches = this.intersection.approaches;
    const nsVehicles = approaches.north.vehicleCount + approaches.south.vehicleCount;
    const ewVehicles = approaches.east.vehicleCount + approaches.west.vehicleCount;
    const nsDensity = Math.round((approaches.north.trafficDensity + approaches.south.trafficDensity) / 2);
    const ewDensity = Math.round((approaches.east.trafficDensity + approaches.west.trafficDensity) / 2);
    const nsMaxWaitTime = Math.max(approaches.north.currentWaitTime, approaches.south.currentWaitTime);
    const ewMaxWaitTime = Math.max(approaches.east.currentWaitTime, approaches.west.currentWaitTime);

    const slopes =
      requestStrategy === 'predictive'
        ? computeDirectionalQueueSlopes(this.predictionEngine.getRollingHistory())
        : undefined;

    const req: BackendOptimizationRequest = {
      nsVehicles,
      ewVehicles,
      nsDensity,
      ewDensity,
      nsMaxWaitTime,
      ewMaxWaitTime,
      currentPhase: this.intersection.currentPhase,
      minGreen: this.config.minGreenTime,
      maxGreen: this.config.maxGreenTime,
      starvationThreshold: this.config.starvationThreshold,
      strategy: requestStrategy,
      phaseElapsed: this.intersection.phaseTimeElapsed,
      targetPhase: this.intersection.targetPhase,
      simulationSecond: dispatchSimSec,
      ...(requestStrategy === 'predictive'
        ? {
            forecast: this.predictionEngine.getLatestForecast(),
            nsAxisSlopePerSec: slopes?.nsAxisSlopePerSec,
            ewAxisSlopePerSec: slopes?.ewAxisSlopePerSec,
          }
        : {}),
    };

    backendClient
      .requestOptimization(req)
      .then((res) => {
        if (
          this.activeBackendRequestToken !== requestToken ||
          this.simulationEpoch !== requestEpoch ||
          this.strategyVersion !== requestStrategyVersion ||
          this.strategy !== requestStrategy
        ) {
          return;
        }

        const hasMatchingValidStrategy =
          res !== null &&
          (res.strategy === 'fixed' || res.strategy === 'webster' || res.strategy === 'predictive') &&
          res.strategy === requestStrategy;

        if (res && hasMatchingValidStrategy) {
          const decision: OptimizationDecision = {
            id: `opt-backend-${this.id}-t${dispatchSimSec}-r${requestToken}`,
            intersectionId: this.id,
            timestamp: new Date().toLocaleTimeString(),
            strategy: res.strategy,
            selectedPhase: res.selectedPhase,
            targetState: res.selectedPhase === 'NORTH_SOUTH' ? 'NORTH_SOUTH_GREEN' : 'EAST_WEST_GREEN',
            recommendedGreenDuration: res.recommendedGreenDuration,
            congestionStatus: res.congestionStatus,
            reason: res.reason,
            inputs: {
              nsVehicles,
              ewVehicles,
              nsDensity,
              ewDensity,
              nsMaxWaitTime,
              ewMaxWaitTime,
              currentPhase: this.intersection.currentPhase,
            },
            metrics: {
              nsScore: res.metrics.nsScore,
              ewScore: res.metrics.ewScore,
              starvationDetected: res.reason.toLowerCase().includes('starvation'),
              starvingDirection: res.reason.toLowerCase().includes('starvation')
                ? res.selectedPhase === 'EAST_WEST'
                  ? approaches.east.currentWaitTime >= approaches.west.currentWaitTime
                    ? 'east'
                    : 'west'
                  : approaches.north.currentWaitTime >= approaches.south.currentWaitTime
                  ? 'north'
                  : 'south'
                : null,
            },
            ...(res.predictiveContext ? { predictiveContext: res.predictiveContext } : {}),
          };

          this.acceptBackendRecommendation(
            decision,
            dispatchSimSec,
            requestEpoch,
            requestStrategyVersion,
            'backend'
          );
        } else {
          this.cachedBackendRecommendation = null;
          this.activeOptimizerSource = 'local';
        }
      })
      .catch(() => {
        if (
          this.activeBackendRequestToken === requestToken &&
          this.simulationEpoch === requestEpoch &&
          this.strategyVersion === requestStrategyVersion
        ) {
          this.cachedBackendRecommendation = null;
          this.activeOptimizerSource = 'local';
        }
      })
      .finally(() => {
        if (this.activeBackendRequestToken === requestToken) {
          this.activeBackendRequestToken = null;
        }
      });
  }

  private dispatchAsyncPrediction(sample: TrafficTelemetrySample, upstreamArrivingSoon: number): void {
    if (!this.useBackendOptimizer) return;
    if (this.simulationSecond - this.lastPredictionDispatchSimSec < 4) return;
    if (this.isPredictionCallPending || backendClient.hasPredictionRequestInFlight()) return;

    const requestEpoch = this.simulationEpoch;
    this.lastPredictionDispatchSimSec = this.simulationSecond;
    this.isPredictionCallPending = true;

    backendClient
      .requestPrediction({
        intersectionId: this.id,
        simulationSecond: sample.second,
        currentQueue: sample.totalQueued,
        maxDensity: sample.maxDensity,
        averageWaitTime: sample.avgWaitTime,
        maxWaitTime: sample.maxWaitTime,
        history: this.predictionEngine.getRollingHistory(),
        upstreamArrivingSoon,
      })
      .then((res) => {
        if (this.simulationEpoch !== requestEpoch || !res) return;
        this.predictionEngine.applyBackendForecastIfFresher(res);
      })
      .catch(() => {
        // Offline / failure silently keeps local deterministic forecast
      })
      .finally(() => {
        this.isPredictionCallPending = false;
      });
  }

  public getForecast(): CongestionForecast | null {
    return this.predictionEngine.getLatestForecast();
  }

  public getTelemetryHistory(): TrafficTelemetrySample[] {
    return this.predictionEngine.getRollingHistory();
  }

  public applyExternalBackendForecast(forecast: CongestionForecast, expectedEpoch: number): boolean {
    if (this.simulationEpoch !== expectedEpoch) return false;
    const latest = this.predictionEngine.getLatestForecast();
    if (latest && forecast.generatedAtSimSec < latest.generatedAtSimSec) {
      return false;
    }
    return this.predictionEngine.applyBackendForecastIfFresher(forecast);
  }

  private stepFixedSignal(): void {
    this.fixedController.step(this.config);
  }

  private processLaneDepartures(
    mode: 'adaptive' | 'fixed',
    phase: SignalState,
    queues: Record<Direction, InternalVehicleRecord[]>,
    onDepart: (dir: Direction, waitTime: number) => void,
    onDepartureCandidate?: IntersectionStepOptions['onDepartureCandidate']
  ): Record<Direction, InternalVehicleRecord[]> {
    const lights = getDirectionLights(phase);
    const directions: Direction[] = ['north', 'south', 'east', 'west'];
    const departedByDir: Record<Direction, InternalVehicleRecord[]> = {
      north: [],
      south: [],
      east: [],
      west: [],
    };

    directions.forEach((dir) => {
      const light = lights[dir];
      const queue = queues[dir];
      if (queue.length === 0) return;

      // Physically realistic pull-over yielding in adaptive mode ONLY while signal light is GREEN:
      // an emergency vehicle may advance at most 1 queue position per green tick ahead of yielding ordinary traffic,
      // never advancing during RED/YELLOW/ALL_RED and never jumping multiple slots or bypassing clearances.
      if (mode === 'adaptive' && light === 'GREEN' && queue.length > 1) {
        for (let idx = 1; idx < queue.length; idx++) {
          if (queue[idx].type === 'emergency' && queue[idx - 1].type !== 'emergency') {
            const yieldingCar = queue[idx - 1];
            queue[idx - 1] = queue[idx];
            queue[idx] = yieldingCar;
            break;
          }
        }
      }

      const candidate = queue[0];
      if (!candidate) return;

      const chance =
        light === 'GREEN'
          ? mode === 'adaptive' && candidate.type === 'emergency'
            ? 1.0
            : 0.65
          : light === 'YELLOW'
          ? 0.25
          : 0;
      const roll = hashSeededUnit(this.arrivalSeed, this.simulationSecond, dir, 'lane-depart');
      if (chance > 0 && roll < chance) {
        // Only remove vehicle from source queue if transfer/exit recording succeeds
        let outcome: DepartureOutcome = 'exit';
        if (onDepartureCandidate) {
          outcome = onDepartureCandidate(mode, dir, { ...candidate });
          if (outcome === false || outcome === 'reject') {
            return;
          }
        }

        const departed = queue.shift();
        if (departed) {
          if (mode === 'adaptive') {
            this.queueEntrySecondSum[dir] -= departed.entrySecond;
          }
          const waitTime = Math.max(1, this.simulationSecond - departed.entrySecond);
          onDepart(dir, waitTime);
          departedByDir[dir].push({ ...departed });

          if (outcome === 'transfer') {
            this.trafficBreakdown[mode].transferredOut += 1;
          } else {
            this.trafficBreakdown[mode].corridorExited += 1;
          }
        }
      }
    });

    return departedByDir;
  }

  private processAdaptiveDepartures(
    onDepartureCandidate?: IntersectionStepOptions['onDepartureCandidate']
  ): Record<Direction, InternalVehicleRecord[]> {
    return this.processLaneDepartures(
      'adaptive',
      this.intersection.currentPhase,
      this.queues,
      (dir, waitTime) => {
        this.totalWaitTimeServed += waitTime;
        this.totalVehiclesServed += 1;
        this.intersection.approaches[dir].totalDeparted += 1;
      },
      onDepartureCandidate
    );
  }

  private processFixedDepartures(
    onDepartureCandidate?: IntersectionStepOptions['onDepartureCandidate']
  ): Record<Direction, InternalVehicleRecord[]> {
    return this.processLaneDepartures(
      'fixed',
      this.fixedController.currentPhase,
      this.fixedQueues,
      (_dir, waitTime) => {
        this.fixedTotalWaitTimeServed += waitTime;
        this.fixedTotalVehiclesServed += 1;
      },
      onDepartureCandidate
    );
  }

  /**
   * Accepts transferred vehicles from an adjacent corridor link into either adaptive or fixed queues.
   * Re-stamps entrySecond to the current intersection simulation second while preserving vehicle identity and type.
   */
  public receiveTransferredVehicles(
    direction: Direction,
    vehicles: InternalVehicleRecord[],
    mode: 'adaptive' | 'fixed'
  ): number {
    if (!vehicles || vehicles.length === 0) return 0;

    const targetQueue = mode === 'adaptive' ? this.queues[direction] : this.fixedQueues[direction];
    let acceptedCount = 0;

    vehicles.forEach((v) => {
      if (!v || !v.id) return;
      const assignedEntrySecond = this.simulationSecond;
      targetQueue.push({
        ...v,
        direction,
        entrySecond: assignedEntrySecond,
        originIntersectionId: v.originIntersectionId ?? this.id,
        corridorEntrySecond: v.corridorEntrySecond ?? v.entrySecond,
      });
      if (mode === 'adaptive') {
        this.queueEntrySecondSum[direction] += assignedEntrySecond;
      }
      acceptedCount += 1;
    });

    if (acceptedCount > 0) {
      this.trafficBreakdown[mode].transferredIn += acceptedCount;
      if (mode === 'adaptive') {
        this.pendingTransferredArrivals += acceptedCount;
      }
      this.updateApproachMetrics();
      const latestSnapshot = this.comparisonHistory[this.comparisonHistory.length - 1];
      if (latestSnapshot && latestSnapshot.time === this.simulationSecond) {
        latestSnapshot.adaptiveQueue = this.intersection.totalVehiclesQueued;
        latestSnapshot.fixedQueue = this.getFixedTotalQueued();
      }
    }

    return acceptedCount;
  }

  public getTrafficBreakdown(): TrafficFlowBreakdown {
    return {
      adaptive: { ...this.trafficBreakdown.adaptive },
      fixed: { ...this.trafficBreakdown.fixed },
    };
  }

  public getApproachQueueLength(direction: Direction, mode: 'adaptive' | 'fixed' = 'adaptive'): number {
    return mode === 'adaptive' ? this.queues[direction].length : this.fixedQueues[direction].length;
  }

  public getFixedTotalQueued(): number {
    return (
      this.fixedQueues.north.length +
      this.fixedQueues.south.length +
      this.fixedQueues.east.length +
      this.fixedQueues.west.length
    );
  }

  public getQueueSnapshot(direction: Direction, mode: 'adaptive' | 'fixed' = 'adaptive'): InternalVehicleRecord[] {
    const src = mode === 'adaptive' ? this.queues[direction] : this.fixedQueues[direction];
    return src.map((v) => ({ ...v }));
  }

  /**
   * Returns cloned queued emergency vehicle records in O(N_scan) without cloning ordinary queued vehicles,
   * avoiding O(Q) per-tick object allocations during corridor emergency tracking under heavy queue buildup.
   */
  public getEmergencyQueueSnapshot(
    direction: Direction,
    mode: 'adaptive' | 'fixed' = 'adaptive'
  ): InternalVehicleRecord[] {
    const src = mode === 'adaptive' ? this.queues[direction] : this.fixedQueues[direction];
    const emergency: InternalVehicleRecord[] = [];
    for (let i = 0; i < src.length; i++) {
      if (src[i].type === 'emergency') {
        emergency.push({ ...src[i] });
      }
    }
    return emergency;
  }

  private updateApproachMetrics(): void {
    const directions: Direction[] = ['north', 'south', 'east', 'west'];
    let totalQueued = 0;

    directions.forEach((dir) => {
      const queue = this.queues[dir];
      const count = queue.length;
      totalQueued += count;

      if (count > this.intersection.approaches[dir].maxQueueSeen) {
        this.intersection.approaches[dir].maxQueueSeen = count;
      }

      const density = Math.min(100, Math.round((count / 20) * 100));

      let oldestWait = 0;
      let sumWait = 0;
      if (count > 0) {
        oldestWait = Math.max(0, this.simulationSecond - queue[0].entrySecond);
        sumWait = Math.max(0, count * this.simulationSecond - this.queueEntrySecondSum[dir]);
      }

      const avgWait = count > 0 ? Math.round(sumWait / count) : 0;

      this.intersection.approaches[dir].vehicleCount = count;
      this.intersection.approaches[dir].trafficDensity = density;
      this.intersection.approaches[dir].currentWaitTime = oldestWait;
      this.intersection.approaches[dir].avgWaitTime = avgWait;
    });

    if (totalQueued > this.peakQueue) {
      this.peakQueue = totalQueued;
    }

    const fixedQueueCount =
      this.fixedQueues.north.length +
      this.fixedQueues.south.length +
      this.fixedQueues.east.length +
      this.fixedQueues.west.length;
    if (fixedQueueCount > this.fixedPeakQueue) {
      this.fixedPeakQueue = fixedQueueCount;
    }

    this.intersection.totalVehiclesQueued = totalQueued;
    this.intersection.totalVehiclesServed = this.totalVehiclesServed;
    this.intersection.averageWaitTimeOverall =
      this.totalVehiclesServed > 0 ? Math.round(this.totalWaitTimeServed / this.totalVehiclesServed) : 0;
  }

  private recordComparisonSnapshot(): void {
    const fixedQueueCount =
      this.fixedQueues.north.length +
      this.fixedQueues.south.length +
      this.fixedQueues.east.length +
      this.fixedQueues.west.length;

    const adaptiveQueueCount = this.intersection.totalVehiclesQueued;

    const fixedAvgWait =
      this.fixedTotalVehiclesServed > 0
        ? Math.round(this.fixedTotalWaitTimeServed / this.fixedTotalVehiclesServed)
        : 18;

    const adaptiveAvgWait = this.intersection.averageWaitTimeOverall || 12;

    this.comparisonHistory.push({
      time: this.simulationSecond,
      fixedWait: fixedAvgWait,
      adaptiveWait: adaptiveAvgWait,
      fixedQueue: fixedQueueCount,
      adaptiveQueue: adaptiveQueueCount,
      fixedThroughput: this.fixedTotalVehiclesServed,
      adaptiveThroughput: this.totalVehiclesServed,
    });

    if (this.comparisonHistory.length > 50) {
      this.comparisonHistory.shift();
    }
  }

  private logOptimizationEvent(optimization: OptimizationDecision): void {
    this.optimizationHistory.unshift(optimization);
    if (this.optimizationHistory.length > 30) this.optimizationHistory.pop();

    const isStarvation = optimization.metrics.starvationDetected;
    const severity = isStarvation ? 'warning' : 'info';
    const eventType = isStarvation ? 'STARVATION_PREVENTION' : 'OPTIMIZATION_CYCLE';

    const sourceTag = this.activeOptimizerSource === 'backend' ? '[FastAPI Backend]' : '[Local Optimizer]';
    const title = isStarvation
      ? `${sourceTag} Anti-Starvation Threshold Triggered`
      : `${sourceTag} Rule-Based Optimization Decision`;

    this.logActivity(
      eventType,
      title,
      optimization.reason,
      {
        intersectionId: this.id,
        selectedPhase: optimization.selectedPhase,
        greenDuration: optimization.recommendedGreenDuration,
        nsScore: optimization.metrics.nsScore,
        ewScore: optimization.metrics.ewScore,
        source: this.activeOptimizerSource,
      },
      severity
    );
  }

  private recordSafetyRejection(
    decision: OptimizationDecision,
    validation: SafetyValidationResult,
    actionTaken: string
  ): void {
    const record = createSafetyRejectionRecord(
      this.id,
      this.intersection.currentPhase,
      validation,
      actionTaken,
      ++this.eventSequence
    );
    this.safetyRejections.unshift(record);
    if (this.safetyRejections.length > 50) {
      this.safetyRejections.pop();
    }

    const summary = validation.violations.map((v) => `[${v.code}] ${v.message}`).join(' | ');
    this.logActivity(
      'SAFETY_CHECK',
      `Safety Validator Rejected ${validation.source.toUpperCase()} Proposal`,
      `${summary} -> ${actionTaken}`,
      {
        intersectionId: this.id,
        proposedPhase: decision.selectedPhase,
        proposedDuration: decision.recommendedGreenDuration,
        source: validation.source === 'corridor' || validation.source === 'backend' ? 'backend' : 'local',
      },
      'warning'
    );
  }

  public getSafetyRejections(): SafetyRejectionRecord[] {
    return [...this.safetyRejections];
  }

  public logActivity(
    eventType: AIActivityLogEntry['eventType'],
    title: string,
    description: string,
    metadata?: Record<string, any>,
    severity: AIActivityLogEntry['severity'] = 'info'
  ): void {
    const entry: AIActivityLogEntry = {
      id: deterministicEventId(`log-${this.id}`, this.simulationSecond, ++this.eventSequence),
      intersectionId: this.id,
      timestamp: new Date().toLocaleTimeString(),
      eventType,
      title,
      description,
      metadata,
      severity,
    };

    this.activityLogs.unshift(entry);
    if (this.activityLogs.length > 100) {
      this.activityLogs.pop();
    }
  }

  public getComparisonMetrics(): DualComparisonState {
    const fixedQueueCount =
      this.fixedQueues.north.length +
      this.fixedQueues.south.length +
      this.fixedQueues.east.length +
      this.fixedQueues.west.length;

    const fixedAvgWait =
      this.fixedTotalVehiclesServed > 0
        ? Math.round(this.fixedTotalWaitTimeServed / this.fixedTotalVehiclesServed)
        : 22;

    const adaptiveAvgWait = this.intersection.averageWaitTimeOverall || 14;

    const waitImprovement = fixedAvgWait > 0 ? ((fixedAvgWait - adaptiveAvgWait) / fixedAvgWait) * 100 : 25;
    const throughputImprovement =
      this.fixedTotalVehiclesServed > 0
        ? ((this.totalVehiclesServed - this.fixedTotalVehiclesServed) / this.fixedTotalVehiclesServed) * 100
        : 15;

    const efficiency = Math.max(10, Math.min(95, Math.round(50 + waitImprovement * 0.6 + throughputImprovement * 0.4)));

    const fixedMetrics: ComparisonMetrics = {
      averageWaitTime: fixedAvgWait,
      totalProcessed: this.fixedTotalVehiclesServed,
      averageQueueLength: Math.round(fixedQueueCount * 0.85 + 2),
      trafficEfficiency: Math.max(30, Math.min(65, 50 - Math.round(waitImprovement * 0.3))),
      peakQueueLength: Math.max(fixedQueueCount, this.fixedPeakQueue),
      currentQueue: fixedQueueCount,
      timeUnderCongestionSec: Math.round(this.simulationSecond * 0.38),
    };

    const adaptiveMetrics: ComparisonMetrics = {
      averageWaitTime: adaptiveAvgWait,
      totalProcessed: this.totalVehiclesServed,
      averageQueueLength: Math.round(this.intersection.totalVehiclesQueued * 0.75 + 1),
      trafficEfficiency: efficiency,
      peakQueueLength: this.peakQueue,
      currentQueue: this.intersection.totalVehiclesQueued,
      timeUnderCongestionSec: Math.round(this.simulationSecond * 0.14),
    };

    return {
      fixedTime: fixedMetrics,
      adaptive: adaptiveMetrics,
      history: [...this.comparisonHistory],
    };
  }

  public getState(): IntersectionControllerState {
    return {
      id: this.id,
      name: this.name,
      intersection: {
        ...this.intersection,
        approaches: {
          north: { ...this.intersection.approaches.north },
          south: { ...this.intersection.approaches.south },
          east: { ...this.intersection.approaches.east },
          west: { ...this.intersection.approaches.west },
        },
      },
      simulationSecond: this.simulationSecond,
      simulationEpoch: this.simulationEpoch,
      useBackendOptimizer: this.useBackendOptimizer,
      activeOptimizerSource: this.activeOptimizerSource,
      optimizationStrategy: this.strategy,
      comparisonData: this.getComparisonMetrics(),
      optimizationHistory: [...this.optimizationHistory],
      activityLogs: [...this.activityLogs],
      trafficBreakdown: this.getTrafficBreakdown(),
      safetyRejections: [...this.safetyRejections],
      lastSafetyValidation: this.lastSafetyValidation,
      forecast: this.predictionEngine.getLatestForecast(),
    };
  }

  public reset(): void {
    this.simulationEpoch += 1;
    this.simulationSecond = 0;
    this.eventSequence = 0;
    this.safetyRejections = [];
    this.lastSafetyValidation = null;
    this.pendingTransferredArrivals = 0;
    this.lastPredictionDispatchSimSec = -10;
    this.isPredictionCallPending = false;
    this.predictionEngine.reset();
    this.totalWaitTimeServed = 0;
    this.totalVehiclesServed = 0;
    this.peakQueue = 0;
    this.fixedTotalWaitTimeServed = 0;
    this.fixedTotalVehiclesServed = 0;
    this.fixedPeakQueue = 0;
    this.trafficBreakdown = {
      adaptive: { localGenerated: 0, transferredIn: 0, transferredOut: 0, corridorExited: 0 },
      fixed: { localGenerated: 0, transferredIn: 0, transferredOut: 0, corridorExited: 0 },
    };
    this.lastBackendDispatchSimSec = -10;
    this.cachedBackendRecommendation = null;
    this.lastAcceptedBackendDispatchSimSec = -1;
    this.activeBackendRequestToken = null;
    this.activeOptimizerSource = 'local';
    this.activeGreenWaveAdvisory = null;
    this.activeUpstreamSpillbackHold = null;
    this.activeCorridorEmergencyPriority = null;

    if (!this.externalBackendControl) {
      backendClient.invalidateOptimizationRequest();
    }

    this.queues = { north: [], south: [], east: [], west: [] };
    this.queueEntrySecondSum = { north: 0, south: 0, east: 0, west: 0 };
    this.fixedQueues = { north: [], south: [], east: [], west: [] };
    this.fixedController.reset();
    this.arrivalGenerator = new DeterministicTrafficArrivals(this.arrivalSeed);

    this.intersection = this.createInitialIntersection();
    this.seedInitialVehicles();
    this.comparisonHistory = [];

    this.logActivity(
      'SIMULATION_EVENT',
      'Simulation Reset',
      'Traffic queues, signal controllers, and performance metrics reset to baseline seed.',
      { intersectionId: this.id },
      'info'
    );
  }

  public triggerEmergency(direction: Direction): void {
    this.intersection.emergencyActive = true;
    this.intersection.emergencyDirection = direction;
    this.activeGreenWaveAdvisory = null;
    this.activeUpstreamSpillbackHold = null;
    this.activeCorridorEmergencyPriority = null;

    this.logActivity(
      'EMERGENCY_OVERRIDE',
      `Emergency Vehicle Preemption: ${direction.toUpperCase()}`,
      `Priority vehicle approach detected on ${direction.toUpperCase()}. Signal transitioning safely to grant immediate green.`,
      { intersectionId: this.id, direction },
      'alert'
    );
  }

  public clearEmergency(): void {
    this.intersection.emergencyActive = false;
    this.intersection.emergencyDirection = null;

    this.logActivity(
      'EMERGENCY_OVERRIDE',
      'Emergency Preemption Cleared',
      'Emergency vehicle cleared intersection. Signal controller returning to adaptive optimization.',
      { intersectionId: this.id },
      'info'
    );
  }

  /**
   * Requests a manual phase transition strictly through Yellow -> All-Red clearance intervals.
   * Never switches conflicting greens directly.
   */
  public requestPhaseTransition(targetPhase: 'NORTH_SOUTH_GREEN' | 'EAST_WEST_GREEN'): boolean {
    const intermediateYellow: SignalState | null =
      targetPhase === 'NORTH_SOUTH_GREEN' && this.intersection.currentPhase === 'EAST_WEST_GREEN'
        ? 'EAST_WEST_YELLOW'
        : targetPhase === 'EAST_WEST_GREEN' && this.intersection.currentPhase === 'NORTH_SOUTH_GREEN'
        ? 'NORTH_SOUTH_YELLOW'
        : null;

    if (!intermediateYellow) {
      return false;
    }

    const transitionCheck = validateSignalTransitionStep({
      from: this.intersection.currentPhase,
      to: intermediateYellow,
      phaseElapsed: this.intersection.phaseTimeElapsed,
      config: this.config,
      isManualOverride: true,
      intersectionId: this.id,
      checkedAtSimSec: this.simulationSecond,
    });
    this.lastSafetyValidation = transitionCheck;

    if (!transitionCheck.valid) {
      this.logActivity(
        'SAFETY_CHECK',
        'Manual Phase Transition Blocked by Safety Validator',
        transitionCheck.violations.map((v) => v.message).join(' | '),
        { intersectionId: this.id, phase: this.intersection.currentPhase },
        'alert'
      );
      return false;
    }

    this.intersection.currentPhase = intermediateYellow;
    this.intersection.phaseTimeElapsed = 0;
    this.intersection.phaseTimeTotal = this.config.yellowTime;
    this.intersection.targetPhase = targetPhase;
    this.intersection.activeClearance = true;

    const lights = getDirectionLights(this.intersection.currentPhase);
    this.intersection.approaches.north.signalLight = lights.north;
    this.intersection.approaches.south.signalLight = lights.south;
    this.intersection.approaches.east.signalLight = lights.east;
    this.intersection.approaches.west.signalLight = lights.west;
    this.intersection.countdown = Math.max(0, this.intersection.phaseTimeTotal - this.intersection.phaseTimeElapsed);

    this.logActivity(
      'PHASE_CHANGE',
      `Manual Clearance Initiated (${this.intersection.currentPhase})`,
      `Operator requested transition toward ${targetPhase}. Enforcing mandatory ${this.config.yellowTime}s yellow + ${this.config.allRedTime}s all-red clearance.`,
      { intersectionId: this.id, phase: this.intersection.currentPhase },
      'info'
    );
    return true;
  }
}

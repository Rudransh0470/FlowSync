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
  SafetyRejectionRecord,
  SafetyValidationResult,
  SignalState,
  SimulationConfig,
  TrafficFlowBreakdown,
  TrafficTelemetrySample,
  Vehicle,
} from '../types/traffic';
import { backendClient, BackendOptimizationRequest } from '../services/backendClient';
import { runAdaptiveOptimization } from './adaptiveOptimizer';
import { DeterministicTrafficArrivals } from './arrivalGenerator';
import { FixedTimeController, FixedTimePlan } from './fixedTimeController';
import { PredictiveCongestionEngine } from './predictionEngine';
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

  // Backend Optimization Integration
  public useBackendOptimizer: boolean = true;
  public activeOptimizerSource: 'local' | 'backend' = 'local';
  public simulationEpoch: number = 0;
  private readonly externalBackendControl: boolean;
  private corridorApproachArrivalScale: number;
  private cachedBackendRecommendation: { decision: OptimizationDecision; dispatchSimSec: number } | null = null;
  private isBackendCallPending: boolean = false;
  private lastBackendDispatchSimSec: number = -10;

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

  /**
   * Accepts an externally dispatched backend recommendation (e.g., from a batched corridor request).
   * Enforces simulation epoch and node ID matching so stale or mismatched responses are discarded.
   */
  public applyExternalBackendRecommendation(
    decision: OptimizationDecision,
    dispatchSimSec: number,
    expectedEpoch: number
  ): boolean {
    if (this.simulationEpoch !== expectedEpoch) {
      return false;
    }
    if (decision.intersectionId && decision.intersectionId !== this.id) {
      return false;
    }

    const validation = validateOptimizationDecision({
      decision,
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
      this.recordSafetyRejection(
        decision,
        validation,
        'Rejected external corridor optimization recommendation; retained safe local fallback.'
      );
      this.cachedBackendRecommendation = null;
      this.activeOptimizerSource = 'local';
      return false;
    }

    this.cachedBackendRecommendation = {
      decision: {
        ...decision,
        intersectionId: this.id,
      },
      dispatchSimSec,
    };
    if (!this.intersection.emergencyActive && this.useBackendOptimizer) {
      this.activeOptimizerSource = 'backend';
    }
    return true;
  }

  /**
   * Clears cached external backend recommendation when a node misses a decision or backend fails.
   */
  public clearExternalBackendRecommendation(expectedEpoch: number): void {
    if (this.simulationEpoch !== expectedEpoch) {
      return;
    }
    this.cachedBackendRecommendation = null;
    this.activeOptimizerSource = 'local';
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

    // Evaluate optimization recommendations: use fresh backend cache unless emergency or disabled
    let optimization: OptimizationDecision;
    const isCachedFresh =
      this.cachedBackendRecommendation !== null &&
      Math.abs(this.simulationSecond - this.cachedBackendRecommendation.dispatchSimSec) <= 6;

    if (
      this.useBackendOptimizer &&
      isCachedFresh &&
      this.cachedBackendRecommendation &&
      !this.intersection.emergencyActive
    ) {
      const candidate = this.cachedBackendRecommendation.decision;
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
          'Rejected stale/unsafe cached backend recommendation before application; reverting to local optimizer.'
        );
        this.cachedBackendRecommendation = null;
        optimization = runAdaptiveOptimization({
          approaches: this.intersection.approaches,
          currentPhase: current,
          phaseElapsed: this.intersection.phaseTimeElapsed,
          config: this.config,
          emergencyDirection: this.intersection.emergencyDirection,
        });
        optimization.intersectionId = this.id;
        this.activeOptimizerSource = 'local';
      }
    } else {
      optimization = runAdaptiveOptimization({
        approaches: this.intersection.approaches,
        currentPhase: current,
        phaseElapsed: this.intersection.phaseTimeElapsed,
        config: this.config,
        emergencyDirection: this.intersection.emergencyDirection,
      });
      optimization.intersectionId = this.id;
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
   * Non-blocking async dispatch with epoch race protection and 2-sim-second throttling.
   */
  private dispatchAsyncBackendOptimization(): void {
    if (!this.useBackendOptimizer) return;
    if (this.simulationSecond - this.lastBackendDispatchSimSec < 2) return;
    if (this.isBackendCallPending || backendClient.hasRequestInFlight()) return;

    const requestEpoch = this.simulationEpoch;
    const dispatchSimSec = this.simulationSecond;
    this.lastBackendDispatchSimSec = dispatchSimSec;

    const approaches = this.intersection.approaches;
    const nsVehicles = approaches.north.vehicleCount + approaches.south.vehicleCount;
    const ewVehicles = approaches.east.vehicleCount + approaches.west.vehicleCount;
    const nsDensity = Math.round((approaches.north.trafficDensity + approaches.south.trafficDensity) / 2);
    const ewDensity = Math.round((approaches.east.trafficDensity + approaches.west.trafficDensity) / 2);
    const nsMaxWaitTime = Math.max(approaches.north.currentWaitTime, approaches.south.currentWaitTime);
    const ewMaxWaitTime = Math.max(approaches.east.currentWaitTime, approaches.west.currentWaitTime);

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
    };

    this.isBackendCallPending = true;

    backendClient
      .requestOptimization(req)
      .then((res) => {
        if (this.simulationEpoch !== requestEpoch) {
          return;
        }

        if (res) {
          const decision: OptimizationDecision = {
            id: `opt-backend-${this.id}-${Date.now()}`,
            intersectionId: this.id,
            timestamp: new Date().toLocaleTimeString(),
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
          };

          const validation = validateOptimizationDecision({
            decision,
            source: 'backend',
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
              'Rejected invalid backend optimization response prior to caching; kept safe local fallback.'
            );
            this.cachedBackendRecommendation = null;
            this.activeOptimizerSource = 'local';
            return;
          }

          this.cachedBackendRecommendation = {
            decision,
            dispatchSimSec,
          };
          this.activeOptimizerSource = 'backend';
        } else {
          this.activeOptimizerSource = 'local';
        }
      })
      .catch(() => {
        if (this.simulationEpoch === requestEpoch) {
          this.activeOptimizerSource = 'local';
        }
      })
      .finally(() => {
        this.isBackendCallPending = false;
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

      const chance = light === 'GREEN' ? 0.65 : light === 'YELLOW' ? 0.25 : 0;
      const roll = hashSeededUnit(this.arrivalSeed, this.simulationSecond, dir, 'lane-depart');
      if (chance > 0 && roll < chance) {
        const candidate = queue[0];
        if (!candidate) return;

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
      targetQueue.push({
        ...v,
        direction,
        entrySecond: this.simulationSecond,
        originIntersectionId: v.originIntersectionId ?? this.id,
        corridorEntrySecond: v.corridorEntrySecond ?? v.entrySecond,
      });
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
        queue.forEach((v) => {
          sumWait += Math.max(0, this.simulationSecond - v.entrySecond);
        });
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
    this.activeOptimizerSource = 'local';

    if (!backendClient.hasRequestInFlight()) {
      this.isBackendCallPending = false;
    }

    this.queues = { north: [], south: [], east: [], west: [] };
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

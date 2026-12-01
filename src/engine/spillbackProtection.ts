import {
  CorridorSpillbackSnapshot,
  CorridorTransitRecord,
  Direction,
  DownstreamCapacityStatus,
  DownstreamLinkCapacityEstimate,
  SignalState,
  SpillbackConfig,
  SpillbackRiskLevel,
  TrackedPlatoon,
} from '../types/traffic';

export const DEFAULT_SPILLBACK_CONFIG: SpillbackConfig = {
  nominalApproachCapacityVehicles: 20,
  warningOccupancyPct: 65,
  spillbackBlockOccupancyPct: 85,
  recoveryOccupancyPct: 75,
  minAvailableCapacityVehicles: 3,
  maxTelemetryAgeSec: 5,
  predictionHorizonSec: 12,
};

export interface SpillbackLinkInput {
  linkId: string;
  originIntersectionId: string;
  destinationIntersectionId: string;
  direction: Direction;
  measuredQueueVehicles: number | null;
  measuredDensityPct: number | null;
  measuredOpposingQueueVehicles: number | null;
  measuredActivePhase: SignalState | null;
  measuredPhaseCountdownSec: number | null;
  telemetryTimestampSec: number | null;
  inTransitRecords: CorridorTransitRecord[];
  approachingPlatoons: TrackedPlatoon[];
  deliveredVehicleIds?: ReadonlySet<string>;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function isAxisGreen(phase: SignalState | null, direction: Direction): boolean {
  if (!phase) return false;
  if (direction === 'north' || direction === 'south') {
    return phase === 'NORTH_SOUTH_GREEN';
  }
  return phase === 'EAST_WEST_GREEN';
}

/**
 * Pure deterministic Stage 5.4 downstream capacity and spillback risk evaluator.
 * Strictly separates measured simulation values from projected capacity estimates.
 */
export function evaluateDownstreamLinkCapacity(params: {
  input: SpillbackLinkInput;
  currentSecond: number;
  config?: SpillbackConfig;
  previouslyBlocked?: boolean;
}): DownstreamLinkCapacityEstimate {
  const {
    input,
    currentSecond,
    config = DEFAULT_SPILLBACK_CONFIG,
    previouslyBlocked = false,
  } = params;

  const nominal = Math.max(1, config.nominalApproachCapacityVehicles);
  const horizonEnd = currentSecond + Math.max(1, config.predictionHorizonSec);

  // Deduplicate arriving vehicle IDs across active transit records & approaching platoons on this link
  const arrivingVehicleIds = new Set<string>();
  input.inTransitRecords.forEach((rec) => {
    if (
      rec.mode === 'adaptive' &&
      rec.originIntersectionId === input.originIntersectionId &&
      rec.destinationIntersectionId === input.destinationIntersectionId &&
      rec.departureDirection === input.direction &&
      rec.expectedArrivalSecond <= horizonEnd
    ) {
      arrivingVehicleIds.add(rec.vehicleId);
    }
  });
  input.approachingPlatoons.forEach((plt) => {
    if (
      plt.linkId === input.linkId &&
      plt.direction === input.direction &&
      (plt.status === 'detected' || plt.status === 'in_transit' || plt.status === 'approaching') &&
      plt.remainingTravelTimeSec !== null &&
      plt.remainingTravelTimeSec <= config.predictionHorizonSec
    ) {
      const candidateIds =
        input.deliveredVehicleIds !== undefined
          ? plt.vehicleIds
          : plt.arrivedVehicleCount > 0
          ? plt.vehicleIds.slice(plt.arrivedVehicleCount)
          : plt.vehicleIds;
      candidateIds.forEach((vid) => {
        if (!input.deliveredVehicleIds?.has(vid)) {
          arrivingVehicleIds.add(vid);
        }
      });
    }
  });
  const estimatedArrivingVehicles = arrivingVehicleIds.size;

  const telemetryAgeSec =
    input.telemetryTimestampSec !== null && Number.isFinite(input.telemetryTimestampSec)
      ? currentSecond - input.telemetryTimestampSec
      : null;

  const telemetryValid =
    input.measuredQueueVehicles !== null &&
    Number.isFinite(input.measuredQueueVehicles) &&
    input.measuredQueueVehicles >= 0 &&
    input.measuredDensityPct !== null &&
    Number.isFinite(input.measuredDensityPct) &&
    telemetryAgeSec !== null &&
    telemetryAgeSec >= 0 &&
    telemetryAgeSec <= config.maxTelemetryAgeSec;

  if (!telemetryValid) {
    const staleDetail =
      telemetryAgeSec === null
        ? 'Missing downstream telemetry'
        : telemetryAgeSec < 0
        ? 'Future-timestamped telemetry rejected'
        : `Stale downstream telemetry (${telemetryAgeSec}s > ${config.maxTelemetryAgeSec}s)`;

    return {
      linkId: input.linkId,
      originIntersectionId: input.originIntersectionId,
      destinationIntersectionId: input.destinationIntersectionId,
      direction: input.direction,
      measuredQueueVehicles: null,
      measuredDensityPct: null,
      measuredOpposingQueueVehicles: null,
      measuredActivePhase: null,
      inTransitVehicles: input.inTransitRecords.length,
      telemetryAgeSec,
      telemetryFresh: false,
      nominalCapacityVehicles: nominal,
      estimatedArrivingVehicles,
      estimatedDischargeVehicles: 0,
      projectedOccupancyVehicles: null,
      projectedOccupancyPct: null,
      availableCapacityVehicles: null,
      currentOccupancyPct: null,
      capacityStatus: 'UNAVAILABLE',
      spillbackRisk: 'UNKNOWN',
      spillbackPredicted: true,
      recoveringFromSpillback: false,
      circularWaitDetected: false,
      decisionReason: `${staleDetail} — green-wave paused; autonomous local fallback active.`,
    };
  }

  const measuredQueue = input.measuredQueueVehicles!;
  const measuredDensity = clamp(input.measuredDensityPct!, 0, 100);
  const currentOccupancyPct = clamp(Math.round((measuredQueue / nominal) * 100), 0, 200);
  const availableCapacityVehicles = Math.max(0, nominal - measuredQueue);

  // Conservative discharge estimate while downstream receiving phase is currently GREEN
  const activeGreenDischargeWindow = isAxisGreen(input.measuredActivePhase, input.direction)
    ? clamp(Math.round(input.measuredPhaseCountdownSec ?? 0), 0, config.predictionHorizonSec)
    : 0;
  const estimatedDischargeVehicles = Math.min(measuredQueue, activeGreenDischargeWindow);

  const projectedOccupancyVehicles = Math.max(
    0,
    measuredQueue + estimatedArrivingVehicles - estimatedDischargeVehicles
  );
  const projectedOccupancyPct = clamp(
    Math.round((projectedOccupancyVehicles / nominal) * 100),
    0,
    250
  );
  const projectedHeadroom = nominal - projectedOccupancyVehicles;

  const saturatedCondition =
    measuredDensity >= config.spillbackBlockOccupancyPct ||
    currentOccupancyPct >= config.spillbackBlockOccupancyPct ||
    projectedOccupancyPct >= 100 ||
    availableCapacityVehicles < config.minAvailableCapacityVehicles ||
    projectedHeadroom < config.minAvailableCapacityVehicles;

  const recoveringCondition =
    !saturatedCondition &&
    previouslyBlocked &&
    (currentOccupancyPct > config.recoveryOccupancyPct ||
      projectedOccupancyPct > config.recoveryOccupancyPct);

  const constrainedCondition =
    !saturatedCondition &&
    !recoveringCondition &&
    (currentOccupancyPct >= config.warningOccupancyPct ||
      projectedOccupancyPct >= config.warningOccupancyPct);

  let capacityStatus: DownstreamCapacityStatus = 'AVAILABLE';
  let spillbackRisk: SpillbackRiskLevel = 'NONE';
  let spillbackPredicted = false;
  let recoveringFromSpillback = false;
  let decisionReason = `Downstream capacity nominal (${availableCapacityVehicles} veh headroom; projected ${projectedOccupancyPct}%).`;

  if (saturatedCondition) {
    capacityStatus = 'SATURATED';
    spillbackRisk = currentOccupancyPct >= 95 || projectedOccupancyPct >= 110 ? 'CRITICAL' : 'HIGH';
    spillbackPredicted = true;
    decisionReason = `Spillback predicted: ${measuredQueue}/${nominal} veh (${currentOccupancyPct}% current, ${projectedOccupancyPct}% projected with +${estimatedArrivingVehicles} arriving).`;
  } else if (recoveringCondition) {
    capacityStatus = 'RECOVERING';
    spillbackRisk = 'ELEVATED';
    spillbackPredicted = true;
    recoveringFromSpillback = true;
    decisionReason = `Pending capacity recovery: downstream draining (${projectedOccupancyPct}% projected > ${config.recoveryOccupancyPct}% hysteresis threshold).`;
  } else if (constrainedCondition) {
    capacityStatus = 'CONSTRAINED';
    spillbackRisk = 'ELEVATED';
    spillbackPredicted = false;
    decisionReason = `Elevated downstream occupancy (${projectedOccupancyPct}% projected); coordination permitted with monitoring.`;
  }

  return {
    linkId: input.linkId,
    originIntersectionId: input.originIntersectionId,
    destinationIntersectionId: input.destinationIntersectionId,
    direction: input.direction,
    measuredQueueVehicles: measuredQueue,
    measuredDensityPct: measuredDensity,
    measuredOpposingQueueVehicles: input.measuredOpposingQueueVehicles,
    measuredActivePhase: input.measuredActivePhase,
    inTransitVehicles: input.inTransitRecords.length,
    telemetryAgeSec,
    telemetryFresh: true,
    nominalCapacityVehicles: nominal,
    estimatedArrivingVehicles,
    estimatedDischargeVehicles,
    projectedOccupancyVehicles,
    projectedOccupancyPct,
    availableCapacityVehicles,
    currentOccupancyPct,
    capacityStatus,
    spillbackRisk,
    spillbackPredicted,
    recoveringFromSpillback,
    circularWaitDetected: false,
    decisionReason,
  };
}

/**
 * Stateful Stage 5.4 monitor tracking capacity hysteresis recovery, real spillback
 * pressure ticks, and bidirectional mutual circular-waiting guards across ticks.
 */
export class CorridorSpillbackMonitor {
  private readonly config: SpillbackConfig;
  private blockedLinkIds: Set<string> = new Set();
  private totalSpillbackBlocks: number = 0;
  private spillbackIncidentsObserved: number = 0;
  private circularWaitPreventionCount: number = 0;
  private latestEstimates: DownstreamLinkCapacityEstimate[] = [];
  private latestSecond: number = 0;

  constructor(config?: Partial<SpillbackConfig>) {
    const blockPct = clamp(
      Math.round(config?.spillbackBlockOccupancyPct ?? DEFAULT_SPILLBACK_CONFIG.spillbackBlockOccupancyPct),
      40,
      100
    );
    const recoveryPct = clamp(
      Math.round(config?.recoveryOccupancyPct ?? DEFAULT_SPILLBACK_CONFIG.recoveryOccupancyPct),
      20,
      blockPct - 5
    );
    const warningPct = clamp(
      Math.round(config?.warningOccupancyPct ?? DEFAULT_SPILLBACK_CONFIG.warningOccupancyPct),
      20,
      recoveryPct
    );
    this.config = {
      nominalApproachCapacityVehicles: Math.max(
        5,
        Math.round(config?.nominalApproachCapacityVehicles ?? DEFAULT_SPILLBACK_CONFIG.nominalApproachCapacityVehicles)
      ),
      warningOccupancyPct: warningPct,
      spillbackBlockOccupancyPct: blockPct,
      recoveryOccupancyPct: recoveryPct,
      minAvailableCapacityVehicles: Math.max(
        1,
        Math.round(config?.minAvailableCapacityVehicles ?? DEFAULT_SPILLBACK_CONFIG.minAvailableCapacityVehicles)
      ),
      maxTelemetryAgeSec: Math.max(
        1,
        Math.round(config?.maxTelemetryAgeSec ?? DEFAULT_SPILLBACK_CONFIG.maxTelemetryAgeSec)
      ),
      predictionHorizonSec: Math.max(
        2,
        Math.round(config?.predictionHorizonSec ?? DEFAULT_SPILLBACK_CONFIG.predictionHorizonSec)
      ),
    };
  }

  public getConfig(): SpillbackConfig {
    return { ...this.config };
  }

  public evaluateCorridorLinks(params: {
    currentSecond: number;
    inputs: SpillbackLinkInput[];
    protectionEnabled: boolean;
  }): Map<string, DownstreamLinkCapacityEstimate> {
    const { currentSecond, inputs, protectionEnabled } = params;
    this.latestSecond = currentSecond;

    const estimates: DownstreamLinkCapacityEstimate[] = inputs.map((input) => {
      const prevBlocked = this.blockedLinkIds.has(input.linkId);
      const est = evaluateDownstreamLinkCapacity({
        input,
        currentSecond,
        config: this.config,
        previouslyBlocked: prevBlocked,
      });

      if (protectionEnabled) {
        if (est.capacityStatus === 'SATURATED') {
          this.blockedLinkIds.add(input.linkId);
          this.totalSpillbackBlocks += 1;
        } else if (est.capacityStatus === 'AVAILABLE' || est.capacityStatus === 'CONSTRAINED') {
          this.blockedLinkIds.delete(input.linkId);
        }
      } else {
        this.blockedLinkIds.delete(input.linkId);
      }

      // Count actual observed saturation incidents (destination density >= block threshold while link carries/receives traffic)
      if (
        est.telemetryFresh &&
        est.measuredDensityPct !== null &&
        est.measuredDensityPct >= this.config.spillbackBlockOccupancyPct &&
        est.inTransitVehicles > 0
      ) {
        this.spillbackIncidentsObserved += 1;
      }

      return est;
    });

    // Detect reciprocal link pairs (A -> B and B -> A) both predicting spillback to guard against circular waiting
    const byPair = new Map<string, DownstreamLinkCapacityEstimate>();
    estimates.forEach((e) => byPair.set(`${e.originIntersectionId}->${e.destinationIntersectionId}`, e));

    estimates.forEach((est) => {
      const reverse = byPair.get(`${est.destinationIntersectionId}->${est.originIntersectionId}`);
      if (
        protectionEnabled &&
        reverse &&
        est.spillbackPredicted &&
        reverse.spillbackPredicted &&
        est.capacityStatus === 'SATURATED' &&
        reverse.capacityStatus === 'SATURATED'
      ) {
        est.circularWaitDetected = true;
        est.decisionReason = `${est.decisionReason} [Circular-wait guard: local discharge stays autonomous]`;
        if (est.originIntersectionId < est.destinationIntersectionId) {
          this.circularWaitPreventionCount += 1;
        }
      }
    });

    this.latestEstimates = estimates;
    const map = new Map<string, DownstreamLinkCapacityEstimate>();
    estimates.forEach((e) => map.set(e.linkId, e));
    return map;
  }

  public getSnapshot(protectionEnabled: boolean): CorridorSpillbackSnapshot {
    return {
      config: { ...this.config },
      simulationSecond: this.latestSecond,
      protectionEnabled,
      linkEstimates: this.latestEstimates.map((e) => ({ ...e })),
      saturatedLinkCount: this.latestEstimates.filter((e) => e.capacityStatus === 'SATURATED').length,
      recoveringLinkCount: this.latestEstimates.filter((e) => e.capacityStatus === 'RECOVERING').length,
      totalSpillbackBlocks: this.totalSpillbackBlocks,
      spillbackIncidentsObserved: this.spillbackIncidentsObserved,
      circularWaitPreventionCount: this.circularWaitPreventionCount,
    };
  }

  public reset(): void {
    this.blockedLinkIds.clear();
    this.totalSpillbackBlocks = 0;
    this.spillbackIncidentsObserved = 0;
    this.circularWaitPreventionCount = 0;
    this.latestEstimates = [];
    this.latestSecond = 0;
  }
}

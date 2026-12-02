import {
  Direction,
  DownstreamLinkCapacityEstimate,
  GreenWaveConfig,
  GreenWaveRecommendation,
  OptimizationStrategy,
  SignalState,
  SimulationConfig,
  TrackedPlatoon,
} from '../types/traffic';

export interface DestinationCoordinationContext {
  intersectionId: string;
  strategy: OptimizationStrategy;
  currentPhase: SignalState;
  phaseTimeElapsed: number;
  emergencyActive: boolean;
  config: SimulationConfig;
  queuesByDirection: Record<Direction, number>;
  densityByDirection: Record<Direction, number>;
  maxWaitByAxis: {
    NORTH_SOUTH: number;
    EAST_WEST: number;
  };
}

export interface GreenWaveEvaluationResult {
  grants: GreenWaveRecommendation[];
  allEvaluated: GreenWaveRecommendation[];
}

export const MIN_COORDINATION_CONFIDENCE = 0.48;
export const MAX_RETAINED_RECOMMENDATIONS = 24;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function getAxisForDirection(direction: Direction): 'NORTH_SOUTH' | 'EAST_WEST' {
  return direction === 'north' || direction === 'south' ? 'NORTH_SOUTH' : 'EAST_WEST';
}

export function getOpposingAxis(axis: 'NORTH_SOUTH' | 'EAST_WEST'): 'NORTH_SOUTH' | 'EAST_WEST' {
  return axis === 'NORTH_SOUTH' ? 'EAST_WEST' : 'NORTH_SOUTH';
}

/**
 * Pure deterministic calculation of target green window [startSec, endSec] and clamped
 * recommended green duration from real platoon telemetry and downstream approach state.
 */
export function computePlatoonGreenWindow(params: {
  platoon: TrackedPlatoon;
  target: DestinationCoordinationContext;
  currentSecond: number;
}): {
  expectedArrivalSecond: number;
  remainingTravelTimeSec: number;
  recommendedGreenStartSec: number;
  recommendedGreenEndSec: number;
  recommendedGreenDurationSec: number;
  expiresAtSimSec: number;
} | null {
  const { platoon, target, currentSecond } = params;
  if (
    platoon.expectedArrivalSecond === null ||
    platoon.remainingTravelTimeSec === null ||
    platoon.confidenceScore === null ||
    !Number.isFinite(platoon.expectedArrivalSecond)
  ) {
    return null;
  }

  const arrivalSec = platoon.expectedArrivalSecond;
  const remainingSec = Math.max(0, arrivalSec - currentSecond);
  const approachQueue = target.queuesByDirection[platoon.direction] ?? 0;
  const approachDensity = target.densityByDirection[platoon.direction] ?? 0;

  // Lead clearance buffer clears queued downstream vehicles right before platoon arrival
  const leadBufferSec = clamp(Math.round(approachQueue * 0.25) + 2, 2, 4);
  const minEta = platoon.minExpectedArrivalSecond ?? arrivalSec;
  const maxEta = platoon.maxExpectedArrivalSecond ?? arrivalSec;
  const spreadHalfSec = Math.max(0, Math.round((maxEta - minEta) / 2));

  const clearanceLead = target.config.yellowTime + target.config.allRedTime;
  const minGreen = Math.max(1, target.config.minGreenTime);
  const maxGreen = Math.max(minGreen, target.config.maxGreenTime);

  const rawStart = Math.max(currentSecond, arrivalSec - leadBufferSec - spreadHalfSec);
  const dwellNeed = minGreen + platoon.estimatedVehicleCount * 2 + Math.round(approachDensity * 0.08);
  const arrivalCoverage =
    remainingSec <= clearanceLead + 4
      ? Math.max(dwellNeed, remainingSec + spreadHalfSec + Math.max(4, platoon.estimatedVehicleCount * 2))
      : dwellNeed;

  const recommendedGreenDurationSec = clamp(Math.round(arrivalCoverage), minGreen, maxGreen);
  const recommendedGreenStartSec = rawStart;
  const recommendedGreenEndSec = rawStart + recommendedGreenDurationSec;
  const expiresAtSimSec = Math.max(currentSecond + 2, maxEta + 2);

  return {
    expectedArrivalSecond: arrivalSec,
    remainingTravelTimeSec: remainingSec,
    recommendedGreenStartSec,
    recommendedGreenEndSec,
    recommendedGreenDurationSec,
    expiresAtSimSec,
  };
}

/**
 * Pure deterministic Stage 5.3 Green-Wave Synchronization evaluator.
 * Produces safety-filtered, non-conflicting coordination recommendations without directly
 * mutating signal controllers or bypassing local safety validation.
 */
export class GreenWaveCoordinator {
  private ordinal: number = 0;
  private recommendations: GreenWaveRecommendation[] = [];
  private totalGenerated: number = 0;
  private totalApplied: number = 0;
  private totalRejected: number = 0;
  private totalRejectedCongestion: number = 0;
  private totalPendingRecovery: number = 0;
  private totalExpired: number = 0;
  private lastSyncSimSec: number | null = null;

  /**
   * Evaluates active tracked platoons against downstream intersection constraints and resolves
   * multi-platoon or opposing-axis conflicts deterministically.
   */
  public evaluateCorridor(params: {
    currentSecond: number;
    greenWaveEnabled: boolean;
    greenWaveConfig: GreenWaveConfig;
    communicationHealthy: boolean;
    activePlatoons: TrackedPlatoon[];
    destinations: Map<string, DestinationCoordinationContext>;
    spillbackAssessments?: Map<string, DownstreamLinkCapacityEstimate>;
    enableSpillbackProtection?: boolean;
  }): GreenWaveEvaluationResult {
    const {
      currentSecond,
      greenWaveEnabled,
      greenWaveConfig,
      communicationHealthy,
      activePlatoons,
      destinations,
      spillbackAssessments,
      enableSpillbackProtection = true,
    } = params;

    // Expire previous active pending/applied recommendations whose window lapsed
    this.recommendations.forEach((rec) => {
      if ((rec.status === 'pending' || rec.status === 'applied') && currentSecond > rec.expiresAtSimSec) {
        rec.status = 'expired';
        rec.appliedToController = false;
        rec.statusReason = `Expired at T+${currentSecond}s (valid through T+${rec.expiresAtSimSec}s)`;
        this.totalExpired += 1;
      }
    });

    if (!greenWaveEnabled || !communicationHealthy) {
      const reason = !greenWaveEnabled
        ? 'Green-Wave synchronization disabled'
        : 'Corridor communication unavailable — local fallback active';
      this.invalidateActiveRecommendations(reason);
      return { grants: [], allEvaluated: [] };
    }

    // Invalidate prior active grants whose destination intersection now blocks green-wave (emergency/fixed)
    destinations.forEach((dest, targetId) => {
      if (dest.emergencyActive || dest.strategy === 'fixed') {
        const blockReason = dest.emergencyActive
          ? `Invalidated: emergency preemption active on ${targetId}`
          : `Invalidated: ${targetId} switched to fixed strategy`;
        this.invalidateActiveForTarget(targetId, blockReason);
      }
    });

    if (activePlatoons.length === 0) {
      return { grants: [], allEvaluated: [] };
    }

    const lookaheadSec = Math.max(8, Math.round(greenWaveConfig.platoonDetectionWindowSec) + 2);
    const candidatesByTarget = new Map<
      string,
      Array<{ priorityKey: [number, number, number]; rec: GreenWaveRecommendation }>
    >();
    const nonGrantOutcomes: GreenWaveRecommendation[] = [];

    // Sort active platoons deterministically for stable tie-breaking
    const sortedPlatoons = [...activePlatoons].sort(
      (a, b) =>
        (a.expectedArrivalSecond ?? 999999) - (b.expectedArrivalSecond ?? 999999) ||
        a.platoonId.localeCompare(b.platoonId)
    );

    for (const platoon of sortedPlatoons) {
      if (platoon.status !== 'detected' && platoon.status !== 'in_transit' && platoon.status !== 'approaching') {
        continue;
      }

      const target = destinations.get(platoon.destinationIntersectionId);
      if (!target) continue;

      const targetAxis = getAxisForDirection(platoon.direction);
      const opposingAxis = getOpposingAxis(targetAxis);
      const windowEst = computePlatoonGreenWindow({ platoon, target, currentSecond });

      if (!windowEst) {
        this.totalRejected += 1;
        nonGrantOutcomes.push(
          this.buildRecommendation({
            platoon,
            currentSecond,
            targetAxis,
            windowEst: {
              expectedArrivalSecond: currentSecond,
              remainingTravelTimeSec: 0,
              recommendedGreenStartSec: currentSecond,
              recommendedGreenEndSec: currentSecond + target.config.minGreenTime,
              recommendedGreenDurationSec: target.config.minGreenTime,
              expiresAtSimSec: currentSecond + 1,
            },
            confidenceScore: 0,
            status: 'rejected',
            reason: 'Platoon ETA / travel-time telemetry unavailable',
          })
        );
        continue;
      }

      const confScore = platoon.confidenceScore ?? 0;

      // Gate 1: Reject low-confidence ordinary platoons cleanly; emergency-bearing platoons
      // retain evaluation eligibility if confidence !== 'unavailable' (active downstream preemption still dominates in Gate 3)
      if (
        platoon.confidenceLevel === 'unavailable' ||
        (!platoon.hasEmergency && (platoon.confidenceLevel === 'low' || confScore < MIN_COORDINATION_CONFIDENCE))
      ) {
        this.totalRejected += 1;
        nonGrantOutcomes.push(
          this.buildRecommendation({
            platoon,
            currentSecond,
            targetAxis,
            windowEst,
            confidenceScore: confScore,
            status: 'rejected',
            reason: `Low confidence platoon (${Math.round(confScore * 100)}% < ${Math.round(MIN_COORDINATION_CONFIDENCE * 100)}%)`,
          })
        );
        continue;
      }

      // Gate 2: Lookahead timing horizon
      if (windowEst.remainingTravelTimeSec > lookaheadSec) {
        nonGrantOutcomes.push(
          this.buildRecommendation({
            platoon,
            currentSecond,
            targetAxis,
            windowEst,
            confidenceScore: confScore,
            status: 'pending',
            reason: `Awaiting arrival lookahead (${windowEst.remainingTravelTimeSec}s > ${lookaheadSec}s window)`,
          })
        );
        continue;
      }

      // Gate 3: Downstream safety, fairness, strategy, and Stage 5.4 spillback/recovery gates
      const rejection = this.checkSafetyAndFairnessGates(
        platoon,
        target,
        opposingAxis,
        greenWaveConfig,
        enableSpillbackProtection ? spillbackAssessments?.get(platoon.linkId) : undefined,
        enableSpillbackProtection
      );
      if (rejection) {
        this.invalidateActiveForTarget(target.intersectionId, rejection.reason);
        if (rejection.status === 'pending_recovery') {
          this.totalPendingRecovery += 1;
        } else if (rejection.status === 'rejected_congestion') {
          this.totalRejectedCongestion += 1;
          this.totalRejected += 1;
        } else {
          this.totalRejected += 1;
        }
        nonGrantOutcomes.push(
          this.buildRecommendation({
            platoon,
            currentSecond,
            targetAxis,
            windowEst,
            confidenceScore: confScore,
            status: rejection.status,
            reason: rejection.reason,
          })
        );
        continue;
      }

      const spillbackAssess = enableSpillbackProtection ? spillbackAssessments?.get(platoon.linkId) : undefined;
      const grantReason =
        platoon.hasEmergency && spillbackAssess?.spillbackPredicted
          ? `Emergency platoon priority overrides spillback hold; downstream flush queued (${spillbackAssess.currentOccupancyPct ?? '?'}% occupancy)`
          : 'Eligible for downstream controller safety verification';

      const grantRec = this.buildRecommendation({
        platoon,
        currentSecond,
        targetAxis,
        windowEst,
        confidenceScore: confScore,
        status: 'pending',
        reason: grantReason,
      });

      const list = candidatesByTarget.get(target.intersectionId) ?? [];
      list.push({
        priorityKey: [
          platoon.hasEmergency ? 1 : 0,
          -windowEst.remainingTravelTimeSec,
          platoon.estimatedVehicleCount * confScore,
        ],
        rec: grantRec,
      });
      candidatesByTarget.set(target.intersectionId, list);
    }

    // Resolve conflicts deterministically: at most ONE active phase grant per destination intersection
    const grants: GreenWaveRecommendation[] = [];
    for (const [, list] of candidatesByTarget.entries()) {
      list.sort((a, b) => {
        if (b.priorityKey[0] !== a.priorityKey[0]) return b.priorityKey[0] - a.priorityKey[0];
        if (b.priorityKey[1] !== a.priorityKey[1]) return b.priorityKey[1] - a.priorityKey[1];
        if (b.priorityKey[2] !== a.priorityKey[2]) return b.priorityKey[2] - a.priorityKey[2];
        return a.rec.platoonId.localeCompare(b.rec.platoonId);
      });

      const winner = list[0].rec;
      // Replace any older active grant for this target intersection cleanly before issuing the new winner
      this.invalidateActiveForTarget(winner.targetIntersectionId, `Superseded by ${winner.recommendationId}`);
      grants.push(winner);

      for (let i = 1; i < list.length; i++) {
        const suppressed = list[i].rec;
        suppressed.status = 'rejected';
        suppressed.appliedToController = false;
        suppressed.statusReason = `Conflict resolved in favor of ${winner.platoonId} (${winner.direction.toUpperCase()}, ETA T+${winner.expectedArrivalSecond}s)`;
        this.totalRejected += 1;
        nonGrantOutcomes.push(suppressed);
      }
    }

    const allEvaluated = [...grants, ...nonGrantOutcomes];
    if (grants.length > 0) {
      this.lastSyncSimSec = currentSecond;
    }

    allEvaluated.forEach((rec) => {
      this.totalGenerated += 1;
      this.recordHistory(rec);
    });

    return { grants, allEvaluated };
  }

  private checkSafetyAndFairnessGates(
    platoon: TrackedPlatoon,
    target: DestinationCoordinationContext,
    opposingAxis: 'NORTH_SOUTH' | 'EAST_WEST',
    greenWaveConfig: GreenWaveConfig,
    spillbackAssessment?: DownstreamLinkCapacityEstimate,
    enableSpillbackProtection: boolean = true
  ): { status: 'rejected' | 'rejected_congestion' | 'pending_recovery'; reason: string } | null {
    if (target.strategy === 'fixed') {
      return {
        status: 'rejected',
        reason: `Fixed strategy locks ${target.intersectionId} to deterministic cycle timings`,
      };
    }
    if (target.emergencyActive) {
      return {
        status: 'rejected',
        reason: `Emergency vehicle preemption active on ${target.intersectionId}`,
      };
    }

    const opposingWait = target.maxWaitByAxis[opposingAxis];
    const preemptionMarginThreshold = Math.max(10, target.config.starvationThreshold - 4);
    if (opposingWait >= preemptionMarginThreshold) {
      return {
        status: 'rejected',
        reason: `Fairness & anti-starvation guard: opposing ${opposingAxis} wait (${opposingWait}s) near threshold (${target.config.starvationThreshold}s)`,
      };
    }

    if (enableSpillbackProtection && !platoon.hasEmergency) {
      if (spillbackAssessment) {
        if (spillbackAssessment.capacityStatus === 'UNAVAILABLE') {
          return { status: 'rejected', reason: spillbackAssessment.decisionReason };
        }
        if (spillbackAssessment.capacityStatus === 'RECOVERING') {
          return { status: 'pending_recovery', reason: spillbackAssessment.decisionReason };
        }
        if (spillbackAssessment.spillbackPredicted) {
          return { status: 'rejected_congestion', reason: spillbackAssessment.decisionReason };
        }
      } else {
        const approachDensity = target.densityByDirection[platoon.direction] ?? 0;
        const minCapDensityLimit = 100 - Math.max(0, greenWaveConfig.minDownstreamCapacityPct);

        if (
          approachDensity >= greenWaveConfig.spillbackDensityThreshold ||
          approachDensity > minCapDensityLimit
        ) {
          return {
            status: 'rejected_congestion',
            reason: `Spillback protection: ${target.intersectionId} ${platoon.direction} density ${approachDensity}% at capacity limit`,
          };
        }
      }
    }

    return null;
  }

  private buildRecommendation(params: {
    platoon: TrackedPlatoon;
    currentSecond: number;
    targetAxis: 'NORTH_SOUTH' | 'EAST_WEST';
    windowEst: NonNullable<ReturnType<typeof computePlatoonGreenWindow>>;
    confidenceScore: number;
    status: GreenWaveRecommendation['status'];
    reason: string;
  }): GreenWaveRecommendation {
    this.ordinal += 1;
    const { platoon, currentSecond, targetAxis, windowEst, confidenceScore, status, reason } = params;
    const recommendationId = `gw-${platoon.destinationIntersectionId}-${platoon.platoonId}-t${currentSecond}-r${this.ordinal}`;
    const explanation = `Platoon ${platoon.estimatedVehicleCount} veh (${platoon.direction.toUpperCase()}) ETA T+${windowEst.expectedArrivalSecond}s -> ${targetAxis} green window [T+${windowEst.recommendedGreenStartSec}s..T+${windowEst.recommendedGreenEndSec}s] (${windowEst.recommendedGreenDurationSec}s)`;

    return {
      recommendationId,
      platoonId: platoon.platoonId,
      originIntersectionId: platoon.originIntersectionId,
      targetIntersectionId: platoon.destinationIntersectionId,
      direction: platoon.direction,
      targetPhase: targetAxis,
      generatedAtSimSec: currentSecond,
      expiresAtSimSec: windowEst.expiresAtSimSec,
      expectedArrivalSecond: windowEst.expectedArrivalSecond,
      remainingTravelTimeSec: windowEst.remainingTravelTimeSec,
      recommendedGreenStartSec: windowEst.recommendedGreenStartSec,
      recommendedGreenEndSec: windowEst.recommendedGreenEndSec,
      recommendedGreenDurationSec: windowEst.recommendedGreenDurationSec,
      confidenceScore,
      confidenceLevel: platoon.confidenceLevel,
      status,
      appliedToController: false,
      statusReason: reason,
      explanation,
    };
  }

  private invalidateActiveRecommendations(reason: string): void {
    this.recommendations.forEach((rec) => {
      if (rec.status === 'pending' || rec.status === 'applied') {
        rec.status = 'rejected';
        rec.appliedToController = false;
        rec.statusReason = reason;
      }
    });
  }

  private invalidateActiveForTarget(targetId: string, reason: string): void {
    this.recommendations.forEach((rec) => {
      if (rec.targetIntersectionId === targetId && (rec.status === 'pending' || rec.status === 'applied')) {
        rec.status = 'rejected';
        rec.appliedToController = false;
        rec.statusReason = reason;
      }
    });
  }

  /**
   * Updates recommendation status solely from authoritative destination controller confirmation.
   */
  public recordControllerOutcome(recommendationId: string, applied: boolean, reason: string): void {
    const rec = this.recommendations.find((r) => r.recommendationId === recommendationId);
    if (!rec) return;

    if (applied) {
      rec.status = 'applied';
      rec.appliedToController = true;
      rec.statusReason = reason;
      this.totalApplied += 1;
    } else {
      rec.status = 'rejected';
      rec.appliedToController = false;
      rec.statusReason = reason;
      this.totalRejected += 1;
    }
  }

  private recordHistory(rec: GreenWaveRecommendation): void {
    this.recommendations.unshift({ ...rec });
    if (this.recommendations.length > MAX_RETAINED_RECOMMENDATIONS) {
      this.recommendations.pop();
    }
  }

  public getStats(currentSecond: number): {
    activeRecommendations: GreenWaveRecommendation[];
    recentRecommendations: GreenWaveRecommendation[];
    totalGenerated: number;
    totalApplied: number;
    totalRejected: number;
    totalRejectedCongestion: number;
    totalPendingRecovery: number;
    totalExpired: number;
    lastSyncSimSec: number | null;
  } {
    const recent = this.recommendations.map((r) => ({ ...r }));
    const active = recent.filter(
      (r) =>
        (r.status === 'pending' || r.status === 'applied') &&
        currentSecond <= r.expiresAtSimSec
    );

    return {
      activeRecommendations: active,
      recentRecommendations: recent,
      totalGenerated: this.totalGenerated,
      totalApplied: this.totalApplied,
      totalRejected: this.totalRejected,
      totalRejectedCongestion: this.totalRejectedCongestion,
      totalPendingRecovery: this.totalPendingRecovery,
      totalExpired: this.totalExpired,
      lastSyncSimSec: this.lastSyncSimSec,
    };
  }

  public reset(): void {
    this.ordinal = 0;
    this.recommendations = [];
    this.totalGenerated = 0;
    this.totalApplied = 0;
    this.totalRejected = 0;
    this.totalRejectedCongestion = 0;
    this.totalPendingRecovery = 0;
    this.totalExpired = 0;
    this.lastSyncSimSec = null;
  }
}

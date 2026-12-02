import {
  CorridorEmergencyPrioritySnapshot,
  Direction,
  EmergencyPreemptionConfig,
  EmergencyPriorityLifecycleStatus,
  EmergencyPriorityRequest,
  EmergencyVehicleCategory,
  SignalState,
  SimulationConfig,
  TrackedEmergencyVehicle,
} from '../types/traffic';

export const DEFAULT_EMERGENCY_PREEMPTION_CONFIG: EmergencyPreemptionConfig = {
  preparationLookaheadSec: 12,
  servingGraceAfterPassSec: 2,
  maxPreemptionHoldSec: 32,
  staleTelemetryAgeSec: 5,
};

const CATEGORY_WEIGHT: Record<EmergencyVehicleCategory, number> = {
  ambulance: 300,
  fire_truck: 200,
  police: 100,
};

const VALID_DIRECTIONS = new Set<Direction>(['north', 'south', 'east', 'west']);
const MAX_RETAINED_REQUESTS = 32;

export interface EmergencyIntersectionContext {
  intersectionId: string;
  currentPhase: SignalState;
  phaseTimeElapsed: number;
  manualEmergencyActive: boolean;
  queuesByDirection: Record<Direction, number>;
  maxWaitByAxis: Record<'NORTH_SOUTH' | 'EAST_WEST', number>;
  config: SimulationConfig;
}

export interface EmergencyPriorityGrant {
  requestId: string;
  vehicleId: string;
  category: EmergencyVehicleCategory;
  targetIntersectionId: string;
  targetAxis: 'NORTH_SOUTH' | 'EAST_WEST';
  etaSecond: number | null;
  expiresAtSimSec: number;
  status: EmergencyPriorityLifecycleStatus;
  reason: string;
}

function getAxisForDirection(direction: Direction): 'NORTH_SOUTH' | 'EAST_WEST' {
  return direction === 'north' || direction === 'south' ? 'NORTH_SOUTH' : 'EAST_WEST';
}

function isAxisGreen(phase: SignalState, axis: 'NORTH_SOUTH' | 'EAST_WEST'): boolean {
  return axis === 'NORTH_SOUTH' ? phase === 'NORTH_SOUTH_GREEN' : phase === 'EAST_WEST_GREEN';
}

interface CandidateRequest {
  requestKey: string;
  vehicle: TrackedEmergencyVehicle;
  targetIntersectionId: string;
  requestedAxis: 'NORTH_SOUTH' | 'EAST_WEST';
  urgencyTier: number;
  etaSecond: number | null;
  remainingEtaSec: number;
  priorityScore: number;
  reason: string;
}

/**
 * Deterministic Stage 6.2 Corridor Emergency Priority Manager.
 * Evaluates validated emergency tracking records, assigns conflict-free directional
 * priority per intersection, prevents multi-emergency oscillation & ordinary-traffic starvation,
 * tracks passage through 'passed' -> 'completed', and releases cleanly on timeout/recovery.
 */
export class CorridorEmergencyPriorityManager {
  private readonly config: EmergencyPreemptionConfig;
  private ordinal: number = 0;
  private requestsByKey: Map<string, EmergencyPriorityRequest> = new Map();
  private committedKeyByIntersection: Map<string, string> = new Map();
  private cooldownUntilByKey: Map<string, number> = new Map();
  private history: EmergencyPriorityRequest[] = [];
  private latestTargetAxes: Record<string, 'NORTH_SOUTH' | 'EAST_WEST' | null> = {};

  private totalRequestsCreated: number = 0;
  private totalServedCount: number = 0;
  private totalCompletedCount: number = 0;
  private totalTimedOutCount: number = 0;
  private totalRejectedCount: number = 0;
  private countedServedRequestIds: Set<string> = new Set();

  constructor(config?: Partial<EmergencyPreemptionConfig>) {
    this.config = {
      preparationLookaheadSec: Math.max(
        4,
        Math.round(config?.preparationLookaheadSec ?? DEFAULT_EMERGENCY_PREEMPTION_CONFIG.preparationLookaheadSec)
      ),
      servingGraceAfterPassSec: Math.max(
        0,
        Math.round(config?.servingGraceAfterPassSec ?? DEFAULT_EMERGENCY_PREEMPTION_CONFIG.servingGraceAfterPassSec)
      ),
      maxPreemptionHoldSec: Math.max(
        10,
        Math.round(config?.maxPreemptionHoldSec ?? DEFAULT_EMERGENCY_PREEMPTION_CONFIG.maxPreemptionHoldSec)
      ),
      staleTelemetryAgeSec: Math.max(
        1,
        Math.round(config?.staleTelemetryAgeSec ?? DEFAULT_EMERGENCY_PREEMPTION_CONFIG.staleTelemetryAgeSec)
      ),
    };
  }

  public getConfig(): EmergencyPreemptionConfig {
    return { ...this.config };
  }

  public reset(): void {
    this.ordinal = 0;
    this.requestsByKey.clear();
    this.committedKeyByIntersection.clear();
    this.cooldownUntilByKey.clear();
    this.history = [];
    this.latestTargetAxes = {};
    this.totalRequestsCreated = 0;
    this.totalServedCount = 0;
    this.totalCompletedCount = 0;
    this.totalTimedOutCount = 0;
    this.totalRejectedCount = 0;
    this.countedServedRequestIds.clear();
  }

  private pushHistory(req: EmergencyPriorityRequest): void {
    const idx = this.history.findIndex((h) => h.requestId === req.requestId);
    if (idx >= 0) {
      this.history.splice(idx, 1);
    }
    this.history.unshift({ ...req });
    if (this.history.length > MAX_RETAINED_REQUESTS) {
      this.history.length = MAX_RETAINED_REQUESTS;
    }
  }

  private recordRejectedCandidate(
    v: TrackedEmergencyVehicle,
    targetIntersectionId: string,
    simSec: number,
    reason: string
  ): void {
    this.totalRejectedCount += 1;
    const req: EmergencyPriorityRequest = {
      requestId: `ep-rej-${targetIntersectionId}-${v.vehicleId}-t${simSec}-r${++this.ordinal}`,
      vehicleId: v.vehicleId,
      category: v.category,
      categorySource: v.categorySource,
      originIntersectionId: v.currentIntersectionId,
      targetIntersectionId,
      travelDirection: VALID_DIRECTIONS.has(v.travelDirection) ? v.travelDirection : 'south',
      requestedAxis: getAxisForDirection(VALID_DIRECTIONS.has(v.travelDirection) ? v.travelDirection : 'south'),
      priorityScore: 0,
      etaSecond: v.estimatedArrivalSecond,
      remainingEtaSec: v.remainingTravelTimeSec,
      status: 'rejected',
      createdAtSecond: simSec,
      updatedAtSecond: simSec,
      servingStartedSecond: null,
      passedAtSecond: null,
      reason,
    };
    this.pushHistory(req);
  }

  /**
   * Evaluates current active & recently cleared emergency vehicles across corridor nodes,
   * issuing safe conflict-free intersection priority grants while releasing passed/timed-out requests.
   */
  public evaluateCorridor(params: {
    currentSecond: number;
    trackedVehicles: TrackedEmergencyVehicle[];
    recentVehicles?: TrackedEmergencyVehicle[];
    intersections: Map<string, EmergencyIntersectionContext>;
  }): { grants: EmergencyPriorityGrant[]; snapshot: CorridorEmergencyPrioritySnapshot } {
    const { currentSecond, trackedVehicles, recentVehicles = [], intersections } = params;
    const allKnownVehicles = new Map<string, TrackedEmergencyVehicle>();
    recentVehicles.forEach((v) => allKnownVehicles.set(v.vehicleId, v));
    trackedVehicles.forEach((v) => allKnownVehicles.set(v.vehicleId, v));

    const candidatesByTarget = new Map<string, CandidateRequest[]>();

    // 1. Validate active tracked vehicles & generate intersection priority candidates
    trackedVehicles.forEach((v) => {
      if (v.status === 'cleared' || v.status === 'expired') {
        return;
      }
      if (!VALID_DIRECTIONS.has(v.travelDirection)) {
        this.recordRejectedCandidate(v, v.currentIntersectionId, currentSecond, 'Rejected: invalid travel direction');
        return;
      }
      const age = currentSecond - v.lastUpdatedSecond;
      if (!Number.isFinite(age) || age < 0 || age > this.config.staleTelemetryAgeSec) {
        this.recordRejectedCandidate(
          v,
          v.currentIntersectionId,
          currentSecond,
          `Rejected: stale/invalid emergency telemetry (age=${age}s > ${this.config.staleTelemetryAgeSec}s)`
        );
        return;
      }

      const axis = getAxisForDirection(v.travelDirection);
      const catWeight = CATEGORY_WEIGHT[v.category] ?? 100;

      // Candidate A: Current intersection where emergency vehicle is present (detected / arrived)
      if ((v.status === 'detected' || v.status === 'arrived') && intersections.has(v.currentIntersectionId)) {
        const urgencyTier = 3;
        const priorityScore = urgencyTier * 1000 + catWeight;
        const list = candidatesByTarget.get(v.currentIntersectionId) ?? [];
        list.push({
          requestKey: `${v.vehicleId}@${v.currentIntersectionId}`,
          vehicle: v,
          targetIntersectionId: v.currentIntersectionId,
          requestedAxis: axis,
          urgencyTier,
          etaSecond: currentSecond,
          remainingEtaSec: 0,
          priorityScore,
          reason: `${v.category.toUpperCase()} (${v.vehicleId}) on ${v.currentIntersectionId} ${v.travelDirection.toUpperCase()} approach`,
        });
        candidatesByTarget.set(v.currentIntersectionId, list);
      }

      // Candidate B: Downstream intersection preparation when approaching / in_transit within preparation window
      if (
        v.intendedNextIntersectionId &&
        intersections.has(v.intendedNextIntersectionId) &&
        (v.status === 'in_transit' || v.status === 'approaching')
      ) {
        const rem =
          v.estimatedArrivalSecond !== null
            ? Math.max(0, Math.round(v.estimatedArrivalSecond - currentSecond))
            : v.remainingTravelTimeSec ?? 999;

        if (rem <= this.config.preparationLookaheadSec) {
          const urgencyTier = v.status === 'approaching' ? 2 : 1;
          const priorityScore = urgencyTier * 1000 + catWeight - Math.min(99, rem * 5);
          const list = candidatesByTarget.get(v.intendedNextIntersectionId) ?? [];
          list.push({
            requestKey: `${v.vehicleId}@${v.intendedNextIntersectionId}`,
            vehicle: v,
            targetIntersectionId: v.intendedNextIntersectionId,
            requestedAxis: axis,
            urgencyTier,
            etaSecond: v.estimatedArrivalSecond,
            remainingEtaSec: rem,
            priorityScore,
            reason: `Downstream preparation at ${v.intendedNextIntersectionId} for ${v.category.toUpperCase()} (${v.vehicleId}, ETA T+${v.estimatedArrivalSecond ?? '?'}s)`,
          });
          candidatesByTarget.set(v.intendedNextIntersectionId, list);
        }
      }
    });

    // 2. Reconcile previously active requests (passage detection, completion, or timeout recovery)
    Array.from(this.requestsByKey.entries()).forEach(([key, req]) => {
      if (req.status === 'completed' || req.status === 'released_timeout' || req.status === 'rejected') {
        return;
      }

      const vehicle = allKnownVehicles.get(req.vehicleId);
      const targetCtx = intersections.get(req.targetIntersectionId);
      const hasCandidateThisTick = (candidatesByTarget.get(req.targetIntersectionId) ?? []).some(
        (c) => c.requestKey === key
      );

      // Check hard hold timeout ceiling on active intersection
      const holdElapsed =
        req.servingStartedSecond !== null ? currentSecond - req.servingStartedSecond : 0;

      if (
        (req.status === 'serving' || req.status === 'preparing') &&
        holdElapsed >= this.config.maxPreemptionHoldSec
      ) {
        req.status = 'released_timeout';
        req.updatedAtSecond = currentSecond;
        req.reason = `Released after max hold limit (${this.config.maxPreemptionHoldSec}s); fairness recovery window started`;
        this.totalTimedOutCount += 1;
        // Enforce bounded cooldown so the same request cannot immediately re-arm on the exact same tick
        this.cooldownUntilByKey.set(key, currentSecond + 8);
        if (this.committedKeyByIntersection.get(req.targetIntersectionId) === key) {
          this.committedKeyByIntersection.delete(req.targetIntersectionId);
        }
        this.pushHistory(req);
        this.requestsByKey.delete(key);
        return;
      }

      if (req.status === 'passed') {
        const passedElapsed = req.passedAtSecond !== null ? currentSecond - req.passedAtSecond : 0;
        const confirmedCleared = vehicle?.status === 'cleared';
        if (confirmedCleared || passedElapsed >= this.config.servingGraceAfterPassSec) {
          req.status = 'completed';
          req.updatedAtSecond = currentSecond;
          req.reason = `Emergency passage at ${req.targetIntersectionId} verified & normal optimization restored`;
          this.totalCompletedCount += 1;
          if (this.committedKeyByIntersection.get(req.targetIntersectionId) === key) {
            this.committedKeyByIntersection.delete(req.targetIntersectionId);
          }
          this.pushHistory(req);
          this.requestsByKey.delete(key);
        }
        return;
      }

      // Transition to 'passed' ONLY when verified that the vehicle has left/cleared targetIntersectionId
      if (!hasCandidateThisTick) {
        const vehicleMovedPastTarget =
          vehicle &&
          (vehicle.status === 'cleared' ||
            (vehicle.currentIntersectionId === req.targetIntersectionId && vehicle.status === 'in_transit') ||
            (vehicle.currentIntersectionId !== req.targetIntersectionId &&
              vehicle.intendedNextIntersectionId !== req.targetIntersectionId &&
              vehicle.status !== 'expired'));

        if (vehicleMovedPastTarget) {
          req.status = 'passed';
          req.passedAtSecond = currentSecond;
          req.updatedAtSecond = currentSecond;
          req.reason = `Emergency unit passed ${req.targetIntersectionId}; completing safe recovery window`;
          this.pushHistory(req);
          if (this.config.servingGraceAfterPassSec === 0 || vehicle?.status === 'cleared') {
            req.status = 'completed';
            this.totalCompletedCount += 1;
            if (this.committedKeyByIntersection.get(req.targetIntersectionId) === key) {
              this.committedKeyByIntersection.delete(req.targetIntersectionId);
            }
            this.pushHistory(req);
            this.requestsByKey.delete(key);
          }
          return;
        }

        // Vehicle vanished or expired without verified passage -> safe timeout reconciliation
        const staleDuration = currentSecond - req.updatedAtSecond;
        if (vehicle?.status === 'expired' || staleDuration > this.config.staleTelemetryAgeSec) {
          req.status = 'released_timeout';
          req.updatedAtSecond = currentSecond;
          req.reason = `Released cleanly after telemetry loss/expiration on ${req.targetIntersectionId}`;
          this.totalTimedOutCount += 1;
          if (this.committedKeyByIntersection.get(req.targetIntersectionId) === key) {
            this.committedKeyByIntersection.delete(req.targetIntersectionId);
          }
          this.pushHistory(req);
          this.requestsByKey.delete(key);
        }
      }
    });

    // 3. Arbitrate competing emergencies per intersection deterministically without oscillation
    const grants: EmergencyPriorityGrant[] = [];
    this.latestTargetAxes = {};

    intersections.forEach((ctx, intersectionId) => {
      this.latestTargetAxes[intersectionId] = null;

      if (ctx.manualEmergencyActive) {
        this.committedKeyByIntersection.delete(intersectionId);
        return;
      }

      const candidates = candidatesByTarget.get(intersectionId) ?? [];
      const existingPassed = Array.from(this.requestsByKey.values()).find(
        (r) => r.targetIntersectionId === intersectionId && r.status === 'passed'
      );

      // Keep brief discharge grace if an emergency just passed and no urgent queued emergency needs immediate takeover
      if (existingPassed && candidates.length === 0) {
        this.latestTargetAxes[intersectionId] = existingPassed.requestedAxis;
        grants.push({
          requestId: existingPassed.requestId,
          vehicleId: existingPassed.vehicleId,
          category: existingPassed.category,
          targetIntersectionId: intersectionId,
          targetAxis: existingPassed.requestedAxis,
          etaSecond: existingPassed.etaSecond,
          expiresAtSimSec: currentSecond + 2,
          status: 'passed',
          reason: existingPassed.reason,
        });
        return;
      }

      if (candidates.length === 0) {
        return;
      }

      // Filter out requests temporarily in post-max-hold recovery cooldown unless no non-cooldown emergency exists & cooldown expired
      const eligibleCandidates = candidates.filter((c) => {
        const until = this.cooldownUntilByKey.get(c.requestKey);
        if (until !== undefined && currentSecond < until) {
          return false;
        }
        if (until !== undefined && currentSecond >= until) {
          this.cooldownUntilByKey.delete(c.requestKey);
        }
        return true;
      });
      if (eligibleCandidates.length === 0) {
        this.committedKeyByIntersection.delete(intersectionId);
        return;
      }

      // Deterministic sort: highest priorityScore -> earliest remainingEta -> earliest detected -> lexicographic vehicleId
      eligibleCandidates.sort((a, b) => {
        if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
        if (a.remainingEtaSec !== b.remainingEtaSec) return a.remainingEtaSec - b.remainingEtaSec;
        if (a.vehicle.detectedAtSecond !== b.vehicle.detectedAtSecond) {
          return a.vehicle.detectedAtSecond - b.vehicle.detectedAtSecond;
        }
        return a.vehicle.vehicleId.localeCompare(b.vehicle.vehicleId);
      });

      // Anti-oscillation commitment check: honor existing committed request on same intersection
      // unless it finished/timed out or a strictly higher urgency tier (e.g., unit now arrived on approach vs distant transit) preempts
      let winner = eligibleCandidates[0];
      const committedKey = this.committedKeyByIntersection.get(intersectionId);
      if (committedKey && committedKey !== winner.requestKey) {
        const committedCandidate = eligibleCandidates.find((c) => c.requestKey === committedKey);
        if (committedCandidate && committedCandidate.urgencyTier >= winner.urgencyTier) {
          winner = committedCandidate;
        }
      }

      // Check opposing traffic starvation fairness limit: pause winner cleanly (or switch if an opposing emergency is on the starving axis)
      const opposingAxisForWinner = winner.requestedAxis === 'NORTH_SOUTH' ? 'EAST_WEST' : 'NORTH_SOUTH';
      const opposingWaitForWinner = ctx.maxWaitByAxis[opposingAxisForWinner];
      const starvationGuardLimit = Math.max(12, ctx.config.starvationThreshold - 4);
      if (opposingWaitForWinner >= starvationGuardLimit) {
        const wReq = this.requestsByKey.get(winner.requestKey);
        if (wReq) {
          wReq.status = 'active';
          wReq.updatedAtSecond = currentSecond;
          wReq.servingStartedSecond = null;
          wReq.reason = `Paused cleanly for opposing starvation fairness (${opposingWaitForWinner}s >= ${starvationGuardLimit}s)`;
          this.pushHistory(wReq);
        }
        this.committedKeyByIntersection.delete(intersectionId);
        // If another emergency vehicle sits directly on the starving axis itself, allow it to serve cleanly
        const starvingAxisEmergency = eligibleCandidates.find((c) => c.requestedAxis === opposingAxisForWinner);
        if (!starvingAxisEmergency) {
          return;
        }
        winner = starvingAxisEmergency;
      }

      // Finalize any leftover 'passed' request on this intersection before granting a new winner so no conflicts persist
      Array.from(this.requestsByKey.entries()).forEach(([oldKey, oldReq]) => {
        if (
          oldReq.targetIntersectionId === intersectionId &&
          oldReq.status === 'passed' &&
          oldKey !== winner.requestKey
        ) {
          oldReq.status = 'completed';
          oldReq.updatedAtSecond = currentSecond;
          oldReq.reason = `Completed before handing priority to ${winner.vehicle.vehicleId}`;
          this.totalCompletedCount += 1;
          this.pushHistory(oldReq);
          this.requestsByKey.delete(oldKey);
        }
      });

      this.committedKeyByIntersection.set(intersectionId, winner.requestKey);

      let req = this.requestsByKey.get(winner.requestKey);
      const axisIsGreen = isAxisGreen(ctx.currentPhase, winner.requestedAxis);
      const nextStatus: EmergencyPriorityLifecycleStatus = axisIsGreen ? 'serving' : 'preparing';

      if (!req) {
        req = {
          requestId: `ep-${intersectionId}-${winner.vehicle.vehicleId}-t${currentSecond}-r${++this.ordinal}`,
          vehicleId: winner.vehicle.vehicleId,
          category: winner.vehicle.category,
          categorySource: winner.vehicle.categorySource,
          originIntersectionId: winner.vehicle.currentIntersectionId,
          targetIntersectionId: intersectionId,
          travelDirection: winner.vehicle.travelDirection,
          requestedAxis: winner.requestedAxis,
          priorityScore: winner.priorityScore,
          etaSecond: winner.etaSecond,
          remainingEtaSec: winner.remainingEtaSec,
          status: nextStatus,
          createdAtSecond: currentSecond,
          updatedAtSecond: currentSecond,
          servingStartedSecond: axisIsGreen ? currentSecond : null,
          passedAtSecond: null,
          reason: winner.reason,
        };
        this.totalRequestsCreated += 1;
        this.requestsByKey.set(winner.requestKey, req);
      } else {
        req.priorityScore = winner.priorityScore;
        req.etaSecond = winner.etaSecond;
        req.remainingEtaSec = winner.remainingEtaSec;
        req.status = nextStatus;
        req.updatedAtSecond = currentSecond;
        req.reason = winner.reason;
        if (axisIsGreen && req.servingStartedSecond === null) {
          req.servingStartedSecond = currentSecond;
        }
      }

      if (req.status === 'serving' && !this.countedServedRequestIds.has(req.requestId)) {
        this.countedServedRequestIds.add(req.requestId);
        this.totalServedCount += 1;
      }

      this.pushHistory(req);
      this.latestTargetAxes[intersectionId] = req.requestedAxis;

      grants.push({
        requestId: req.requestId,
        vehicleId: req.vehicleId,
        category: req.category,
        targetIntersectionId: intersectionId,
        targetAxis: req.requestedAxis,
        etaSecond: req.etaSecond,
        expiresAtSimSec: currentSecond + 3,
        status: req.status,
        reason: req.reason,
      });

      // Keep competing candidates as queued 'active' requests without overriding signal axis
      for (let i = 0; i < eligibleCandidates.length; i++) {
        const queued = eligibleCandidates[i];
        if (queued.requestKey === winner.requestKey) continue;
        let qReq = this.requestsByKey.get(queued.requestKey);
        if (!qReq) {
          qReq = {
            requestId: `ep-${intersectionId}-${queued.vehicle.vehicleId}-t${currentSecond}-r${++this.ordinal}`,
            vehicleId: queued.vehicle.vehicleId,
            category: queued.vehicle.category,
            categorySource: queued.vehicle.categorySource,
            originIntersectionId: queued.vehicle.currentIntersectionId,
            targetIntersectionId: intersectionId,
            travelDirection: queued.vehicle.travelDirection,
            requestedAxis: queued.requestedAxis,
            priorityScore: queued.priorityScore,
            etaSecond: queued.etaSecond,
            remainingEtaSec: queued.remainingEtaSec,
            status: 'active',
            createdAtSecond: currentSecond,
            updatedAtSecond: currentSecond,
            servingStartedSecond: null,
            passedAtSecond: null,
            reason: `Queued behind higher-priority ${winner.vehicle.vehicleId} (${winner.requestedAxis})`,
          };
          this.totalRequestsCreated += 1;
          this.requestsByKey.set(queued.requestKey, qReq);
        } else {
          qReq.status = 'active';
          qReq.priorityScore = queued.priorityScore;
          qReq.etaSecond = queued.etaSecond;
          qReq.remainingEtaSec = queued.remainingEtaSec;
          qReq.updatedAtSecond = currentSecond;
          qReq.reason = `Queued behind higher-priority ${winner.vehicle.vehicleId} (${winner.requestedAxis})`;
        }
        this.pushHistory(qReq);
      }
    });

    return {
      grants,
      snapshot: this.getSnapshot(currentSecond),
    };
  }

  public getSnapshot(simulationSecond: number): CorridorEmergencyPrioritySnapshot {
    const activeRequests = Array.from(this.requestsByKey.values())
      .map((r) => ({ ...r }))
      .sort((a, b) => b.priorityScore - a.priorityScore || a.vehicleId.localeCompare(b.vehicleId));

    return {
      config: { ...this.config },
      simulationSecond,
      activeRequests,
      recentRequests: this.history.map((r) => ({ ...r })),
      activeTargetAxesByIntersection: { ...this.latestTargetAxes },
      totalRequestsCreated: this.totalRequestsCreated,
      totalServedCount: this.totalServedCount,
      totalCompletedCount: this.totalCompletedCount,
      totalTimedOutCount: this.totalTimedOutCount,
      totalRejectedCount: this.totalRejectedCount,
    };
  }
}

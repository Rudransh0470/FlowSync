import {
  CorridorEmergencyTrackingSnapshot,
  CorridorTransitRecord,
  Direction,
  EmergencyTrackingConfig,
  EmergencyTrackingStatus,
  EmergencyVehicleCategory,
  InternalVehicleRecord,
  TrackedEmergencyVehicle,
} from '../types/traffic';

export const DEFAULT_EMERGENCY_TRACKING_CONFIG: EmergencyTrackingConfig = {
  maxTrackedVehicles: 24,
  maxHistoryRetained: 32,
  approachingThresholdSec: 5,
  expirationGraceSec: 8,
  staleUpdateAgeSec: 6,
};

const VALID_CATEGORIES = new Set<EmergencyVehicleCategory>(['ambulance', 'fire_truck', 'police']);
const VALID_DIRECTIONS = new Set<Direction>(['north', 'south', 'east', 'west']);
const VALID_STATUSES = new Set<EmergencyTrackingStatus>([
  'detected',
  'approaching',
  'in_transit',
  'arrived',
  'cleared',
  'expired',
]);

const TERMINAL_STATUSES = new Set<EmergencyTrackingStatus>(['cleared', 'expired']);

const STATUS_PRIORITY_ORDER: Record<EmergencyTrackingStatus, number> = {
  approaching: 0,
  in_transit: 1,
  detected: 2,
  arrived: 3,
  cleared: 4,
  expired: 5,
};

const LIFECYCLE_PROGRESSION_ORDER: Record<EmergencyTrackingStatus, number> = {
  detected: 0,
  in_transit: 1,
  approaching: 2,
  arrived: 3,
  cleared: 4,
  expired: 4,
};

export interface EmergencyRouteEdge {
  linkId: string;
  fromIntersectionId: string;
  toIntersectionId: string;
  direction: Direction;
}

export interface EmergencyDetectionObservation {
  vehicleId: string;
  category?: EmergencyVehicleCategory;
  currentIntersectionId: string;
  travelDirection: Direction;
  intendedNextIntersectionId: string | null;
  timestampSec: number;
  detectionTimestampSec?: number;
  estimatedArrivalSecond?: number | null;
  status?: EmergencyTrackingStatus;
  sourceType?: 'queue' | 'transit' | 'telemetry';
  sequenceNumber?: number;
  statusReason?: string;
}

export interface EmergencyUpdateResult {
  accepted: boolean;
  rejectionReason: string | null;
  vehicle: TrackedEmergencyVehicle | null;
  statusChanged: boolean;
}

export interface CorridorEmergencySyncInput {
  simulationSecond: number;
  queuesByIntersection: Array<{
    intersectionId: string;
    direction: Direction;
    records: InternalVehicleRecord[];
    intendedNextIntersectionId: string | null;
    linkId: string | null;
  }>;
  inTransitByLink: Array<{
    linkId: string;
    fromIntersectionId: string;
    toIntersectionId: string;
    direction: Direction;
    records: CorridorTransitRecord[];
    deliveredIds: ReadonlySet<string>;
  }>;
}

/**
 * Deterministic fallback category selector when an internal vehicle record is marked
 * type='emergency' without an explicit emergency sub-category.
 */
export function deriveEmergencyCategory(vehicleId: string): EmergencyVehicleCategory {
  const categories: EmergencyVehicleCategory[] = ['ambulance', 'fire_truck', 'police'];
  let hash = 2166136261;
  for (let i = 0; i < vehicleId.length; i++) {
    hash ^= vehicleId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return categories[(hash >>> 0) % categories.length];
}

function compareTrackedVehicles(a: TrackedEmergencyVehicle, b: TrackedEmergencyVehicle): number {
  const rankDiff = STATUS_PRIORITY_ORDER[a.status] - STATUS_PRIORITY_ORDER[b.status];
  if (rankDiff !== 0) return rankDiff;

  const etaA = a.estimatedArrivalSecond ?? Number.POSITIVE_INFINITY;
  const etaB = b.estimatedArrivalSecond ?? Number.POSITIVE_INFINITY;
  if (etaA !== etaB) return etaA - etaB;

  if (a.detectedAtSecond !== b.detectedAtSecond) {
    return a.detectedAtSecond - b.detectedAtSecond;
  }

  return a.vehicleId.localeCompare(b.vehicleId);
}

function cloneTracked(v: TrackedEmergencyVehicle): TrackedEmergencyVehicle {
  return { ...v };
}

/**
 * Deterministic Stage 6.1 Observational Emergency Vehicle Detector & Tracker.
 * Strictly read-only relative to signal phases, preemption timers, and safety locks.
 */
export class CorridorEmergencyTracker {
  private readonly config: EmergencyTrackingConfig;
  private readonly intersectionIds: Set<string>;
  private readonly edgeByRouteKey: Map<string, EmergencyRouteEdge> = new Map();

  private activeById: Map<string, TrackedEmergencyVehicle> = new Map();
  private history: TrackedEmergencyVehicle[] = [];
  private sequenceCounter: number = 0;
  private totalDetectedCount: number = 0;
  private totalArrivedCount: number = 0;
  private totalClearedCount: number = 0;
  private totalExpiredCount: number = 0;
  private rejectedUpdateCount: number = 0;
  private lastDetectionSecond: number | null = null;
  private lastSyncedSecond: number = 0;

  constructor(params: {
    intersectionIds: string[];
    routeEdges?: EmergencyRouteEdge[];
    config?: Partial<EmergencyTrackingConfig>;
  }) {
    this.intersectionIds = new Set(params.intersectionIds);
    (params.routeEdges ?? []).forEach((edge) => {
      this.edgeByRouteKey.set(`${edge.fromIntersectionId}:${edge.direction}`, { ...edge });
    });

    this.config = {
      maxTrackedVehicles: Math.max(4, Math.round(params.config?.maxTrackedVehicles ?? DEFAULT_EMERGENCY_TRACKING_CONFIG.maxTrackedVehicles)),
      maxHistoryRetained: Math.max(4, Math.round(params.config?.maxHistoryRetained ?? DEFAULT_EMERGENCY_TRACKING_CONFIG.maxHistoryRetained)),
      approachingThresholdSec: Math.max(
        1,
        Math.round(params.config?.approachingThresholdSec ?? DEFAULT_EMERGENCY_TRACKING_CONFIG.approachingThresholdSec)
      ),
      expirationGraceSec: Math.max(
        1,
        Math.round(params.config?.expirationGraceSec ?? DEFAULT_EMERGENCY_TRACKING_CONFIG.expirationGraceSec)
      ),
      staleUpdateAgeSec: Math.max(
        1,
        Math.round(params.config?.staleUpdateAgeSec ?? DEFAULT_EMERGENCY_TRACKING_CONFIG.staleUpdateAgeSec)
      ),
    };
  }

  public getConfig(): EmergencyTrackingConfig {
    return { ...this.config };
  }

  public reset(): void {
    this.activeById.clear();
    this.history = [];
    this.sequenceCounter = 0;
    this.totalDetectedCount = 0;
    this.totalArrivedCount = 0;
    this.totalClearedCount = 0;
    this.totalExpiredCount = 0;
    this.rejectedUpdateCount = 0;
    this.lastDetectionSecond = null;
    this.lastSyncedSecond = 0;
  }

  private reject(reason: string): EmergencyUpdateResult {
    this.rejectedUpdateCount += 1;
    return {
      accepted: false,
      rejectionReason: reason,
      vehicle: null,
      statusChanged: false,
    };
  }

  private pushHistory(entry: TrackedEmergencyVehicle): void {
    const existingIdx = this.history.findIndex((h) => h.vehicleId === entry.vehicleId);
    if (existingIdx >= 0) {
      this.history.splice(existingIdx, 1);
    }
    this.history.unshift(cloneTracked(entry));
    if (this.history.length > this.config.maxHistoryRetained) {
      this.history.length = this.config.maxHistoryRetained;
    }
  }

  private enforceBoundedActiveCapacity(): void {
    if (this.activeById.size <= this.config.maxTrackedVehicles) {
      return;
    }
    const sorted = Array.from(this.activeById.values()).sort((a, b) => {
      const aArrived = a.status === 'arrived' ? 0 : 1;
      const bArrived = b.status === 'arrived' ? 0 : 1;
      if (aArrived !== bArrived) return aArrived - bArrived;
      if (a.lastUpdatedSecond !== b.lastUpdatedSecond) return a.lastUpdatedSecond - b.lastUpdatedSecond;
      return a.vehicleId.localeCompare(b.vehicleId);
    });
    while (this.activeById.size > this.config.maxTrackedVehicles && sorted.length > 0) {
      const evict = sorted.shift()!;
      this.activeById.delete(evict.vehicleId);
    }
  }

  private resolveValidatedEdge(
    currentIntersectionId: string,
    travelDirection: Direction,
    intendedNextIntersectionId: string | null
  ): { valid: boolean; linkId: string | null; reason?: string } {
    if (!this.intersectionIds.has(currentIntersectionId)) {
      return { valid: false, linkId: null, reason: `UNKNOWN_INTERSECTION:${currentIntersectionId}` };
    }
    if (!VALID_DIRECTIONS.has(travelDirection)) {
      return { valid: false, linkId: null, reason: `INVALID_DIRECTION:${String(travelDirection)}` };
    }

    const mappedEdge = this.edgeByRouteKey.get(`${currentIntersectionId}:${travelDirection}`);

    if (intendedNextIntersectionId === null) {
      return { valid: true, linkId: mappedEdge?.linkId ?? null };
    }

    if (
      typeof intendedNextIntersectionId !== 'string' ||
      intendedNextIntersectionId.trim().length === 0 ||
      intendedNextIntersectionId === currentIntersectionId
    ) {
      return { valid: false, linkId: null, reason: `INVALID_NEXT_INTERSECTION:${String(intendedNextIntersectionId)}` };
    }

    if (!this.intersectionIds.has(intendedNextIntersectionId)) {
      return { valid: false, linkId: null, reason: `UNKNOWN_NEXT_INTERSECTION:${intendedNextIntersectionId}` };
    }

    if (!mappedEdge || mappedEdge.toIntersectionId !== intendedNextIntersectionId) {
      return {
        valid: false,
        linkId: null,
        reason: `INVALID_ROUTE:${currentIntersectionId}:${travelDirection}->${intendedNextIntersectionId}`,
      };
    }

    return { valid: true, linkId: mappedEdge.linkId };
  }

  /**
   * Validates and ingests an external or simulated emergency telemetry update.
   */
  public registerObservation(
    obs: EmergencyDetectionObservation,
    currentSecond: number
  ): EmergencyUpdateResult {
    if (!obs || typeof obs !== 'object') {
      return this.reject('MALFORMED_OBSERVATION');
    }
    if (typeof obs.vehicleId !== 'string' || obs.vehicleId.trim().length === 0) {
      return this.reject('INVALID_VEHICLE_ID');
    }
    const vehicleId = obs.vehicleId.trim();

    const categoryExplicit = obs.category !== undefined;
    const categorySource: 'explicit' | 'inferred' = categoryExplicit ? 'explicit' : 'inferred';
    const category: EmergencyVehicleCategory = obs.category ?? deriveEmergencyCategory(vehicleId);
    if (!VALID_CATEGORIES.has(category)) {
      return this.reject(`INVALID_CATEGORY:${String(obs.category)}`);
    }

    if (!Number.isFinite(obs.timestampSec) || obs.timestampSec < 0 || !Number.isFinite(currentSecond)) {
      return this.reject('INVALID_TIMESTAMP');
    }
    if (obs.timestampSec > currentSecond) {
      return this.reject(`FUTURE_TIMESTAMP:${obs.timestampSec}>${currentSecond}`);
    }
    if (currentSecond - obs.timestampSec > this.config.staleUpdateAgeSec) {
      return this.reject(`STALE_TIMESTAMP:age=${currentSecond - obs.timestampSec}`);
    }

    const routeCheck = this.resolveValidatedEdge(
      obs.currentIntersectionId,
      obs.travelDirection,
      obs.intendedNextIntersectionId
    );
    if (!routeCheck.valid) {
      return this.reject(routeCheck.reason ?? 'INVALID_ROUTE');
    }

    if (
      obs.estimatedArrivalSecond !== undefined &&
      obs.estimatedArrivalSecond !== null &&
      (!Number.isFinite(obs.estimatedArrivalSecond) || obs.estimatedArrivalSecond < 0)
    ) {
      return this.reject('INVALID_ETA');
    }

    if (obs.status !== undefined && !VALID_STATUSES.has(obs.status)) {
      return this.reject(`INVALID_STATUS:${String(obs.status)}`);
    }

    const existingActive = this.activeById.get(vehicleId);
    const existingHistory = this.history.find((h) => h.vehicleId === vehicleId);
    const prior = existingActive ?? existingHistory;

    if (prior) {
      if (obs.timestampSec < prior.lastUpdatedSecond) {
        return this.reject(`OUT_OF_ORDER_TIMESTAMP:${obs.timestampSec}<${prior.lastUpdatedSecond}`);
      }
      if (obs.sequenceNumber !== undefined && obs.sequenceNumber <= prior.sequenceNumber) {
        return this.reject(`OUT_OF_ORDER_SEQUENCE:${obs.sequenceNumber}<=${prior.sequenceNumber}`);
      }
      if (TERMINAL_STATUSES.has(prior.status)) {
        return this.reject(`TERMINAL_VEHICLE_CANNOT_RESUME:${prior.status}`);
      }

      const nextStatusCandidate = obs.status ?? prior.status;
      // Reject same-intersection backward lifecycle regressions cleanly (new downstream leg may transition arrived -> in_transit/approaching)
      if (
        obs.currentIntersectionId === prior.currentIntersectionId &&
        obs.intendedNextIntersectionId === prior.intendedNextIntersectionId &&
        LIFECYCLE_PROGRESSION_ORDER[nextStatusCandidate] < LIFECYCLE_PROGRESSION_ORDER[prior.status]
      ) {
        return this.reject(`INVALID_LIFECYCLE_REGRESSION:${prior.status}->${nextStatusCandidate}`);
      }
      if (prior.status === 'arrived' && nextStatusCandidate === 'detected' && obs.currentIntersectionId === prior.currentIntersectionId) {
        return this.reject(`INVALID_LIFECYCLE_REGRESSION:${prior.status}->${nextStatusCandidate}`);
      }

      if (
        obs.timestampSec === prior.lastUpdatedSecond &&
        obs.currentIntersectionId === prior.currentIntersectionId &&
        obs.travelDirection === prior.travelDirection &&
        obs.intendedNextIntersectionId === prior.intendedNextIntersectionId &&
        nextStatusCandidate === prior.status
      ) {
        return this.reject(`DUPLICATE_UPDATE:${vehicleId}@t${obs.timestampSec}`);
      }
    }

    const detectedAt =
      obs.detectionTimestampSec !== undefined &&
      Number.isFinite(obs.detectionTimestampSec) &&
      obs.detectionTimestampSec >= 0 &&
      obs.detectionTimestampSec <= obs.timestampSec
        ? obs.detectionTimestampSec
        : prior?.detectedAtSecond ?? obs.timestampSec;

    const eta =
      obs.estimatedArrivalSecond !== undefined
        ? obs.estimatedArrivalSecond
        : prior?.estimatedArrivalSecond ?? null;

    if (eta !== null && eta < detectedAt) {
      return this.reject(`INVALID_ETA_BEFORE_DETECTION:${eta}<${detectedAt}`);
    }

    const remainingTravelTimeSec =
      eta !== null ? Math.max(0, Math.round(eta - obs.timestampSec)) : null;

    let resolvedStatus: EmergencyTrackingStatus = obs.status ?? (prior ? prior.status : 'detected');
    if (resolvedStatus === 'in_transit' && remainingTravelTimeSec !== null && remainingTravelTimeSec <= this.config.approachingThresholdSec) {
      resolvedStatus = 'approaching';
    }

    const seq = obs.sequenceNumber !== undefined ? obs.sequenceNumber : ++this.sequenceCounter;
    if (seq > this.sequenceCounter) {
      this.sequenceCounter = seq;
    }

    const reason =
      obs.statusReason ??
      `${category.toUpperCase()} at ${obs.currentIntersectionId} heading ${obs.travelDirection.toUpperCase()}${
        obs.intendedNextIntersectionId ? ` -> ${obs.intendedNextIntersectionId}` : ''
      }`;

    const preservedCategory =
      categoryExplicit
        ? category
        : prior?.categorySource === 'explicit'
        ? prior.category
        : category;
    const resolvedCategorySource: 'explicit' | 'inferred' =
      categoryExplicit || prior?.categorySource === 'explicit' ? 'explicit' : categorySource;

    const record: TrackedEmergencyVehicle = {
      vehicleId,
      category: preservedCategory,
      categorySource: resolvedCategorySource,
      currentIntersectionId: obs.currentIntersectionId,
      travelDirection: obs.travelDirection,
      intendedNextIntersectionId: obs.intendedNextIntersectionId,
      linkId: routeCheck.linkId,
      detectedAtSecond: detectedAt,
      lastUpdatedSecond: obs.timestampSec,
      estimatedArrivalSecond: eta,
      remainingTravelTimeSec,
      status: resolvedStatus,
      sourceType: obs.sourceType ?? 'telemetry',
      sequenceNumber: seq,
      statusReason: reason,
    };

    const statusChanged = !prior || prior.status !== record.status || prior.currentIntersectionId !== record.currentIntersectionId;

    if (!prior) {
      this.totalDetectedCount += 1;
      this.lastDetectionSecond = obs.timestampSec;
    }
    if (prior?.status !== 'arrived' && record.status === 'arrived') {
      this.totalArrivedCount += 1;
    }
    if (prior?.status !== 'cleared' && record.status === 'cleared') {
      this.totalClearedCount += 1;
    }
    if (prior?.status !== 'expired' && record.status === 'expired') {
      this.totalExpiredCount += 1;
    }

    if (TERMINAL_STATUSES.has(record.status)) {
      this.activeById.delete(vehicleId);
    } else {
      this.activeById.set(vehicleId, record);
      this.enforceBoundedActiveCapacity();
    }
    this.pushHistory(record);

    return {
      accepted: true,
      rejectionReason: null,
      vehicle: cloneTracked(record),
      statusChanged,
    };
  }

  /**
   * Purely observational tick synchronization across live simulation queues and link transit buffers.
   * Returns newly created or transitioned emergency tracking records for versioned corridor broadcast.
   */
  public syncFromCorridorState(input: CorridorEmergencySyncInput): TrackedEmergencyVehicle[] {
    const simSec = input.simulationSecond;
    if (!Number.isFinite(simSec) || simSec <= this.lastSyncedSecond) {
      return [];
    }
    this.lastSyncedSecond = simSec;

    const transitioned: TrackedEmergencyVehicle[] = [];
    const seenLiveIds = new Set<string>();

    // 1. Observe emergency vehicles currently on active corridor transit links
    input.inTransitByLink.forEach((lnk) => {
      lnk.records.forEach((rec) => {
        if (!rec.isEmergency && rec.vehicle.type !== 'emergency') return;
        seenLiveIds.add(rec.vehicleId);
        const rem = Math.max(0, Math.round(rec.expectedArrivalSecond - simSec));
        const nextStatus: EmergencyTrackingStatus =
          rem <= this.config.approachingThresholdSec ? 'approaching' : 'in_transit';

        const prior = this.activeById.get(rec.vehicleId);
        if (prior && prior.lastUpdatedSecond === simSec && prior.status === nextStatus) {
          return;
        }

        const res = this.registerObservation(
          {
            vehicleId: rec.vehicleId,
            category: rec.vehicle.emergencyCategory,
            currentIntersectionId: rec.originIntersectionId,
            travelDirection: rec.departureDirection,
            intendedNextIntersectionId: rec.destinationIntersectionId,
            timestampSec: simSec,
            detectionTimestampSec: rec.vehicle.corridorEntrySecond ?? rec.entrySecond,
            estimatedArrivalSecond: rec.expectedArrivalSecond,
            status: nextStatus,
            sourceType: 'transit',
            statusReason:
              nextStatus === 'approaching'
                ? `Approaching ${rec.destinationIntersectionId} (${rem}s ETA)`
                : `In transit ${rec.originIntersectionId} -> ${rec.destinationIntersectionId}`,
          },
          simSec
        );
        if (res.accepted && res.vehicle && res.statusChanged) {
          transitioned.push(res.vehicle);
        }
      });
    });

    // 2. Observe emergency vehicles in intersection queues (origin detected or newly arrived at destination)
    input.queuesByIntersection.forEach((qEntry) => {
      qEntry.records.forEach((rec) => {
        if (rec.type !== 'emergency') return;
        seenLiveIds.add(rec.id);

        const prior = this.activeById.get(rec.id);
        const arrivedViaLink = input.inTransitByLink.some(
          (l) => l.toIntersectionId === qEntry.intersectionId && l.deliveredIds.has(rec.id)
        );
        const status: EmergencyTrackingStatus = arrivedViaLink ? 'arrived' : 'detected';

        if (
          prior &&
          prior.currentIntersectionId === qEntry.intersectionId &&
          prior.travelDirection === qEntry.direction &&
          prior.status === status
        ) {
          // Keep timestamp fresh cleanly while stationary in queue without counting duplicate updates
          prior.lastUpdatedSecond = simSec;
          return;
        }

        const res = this.registerObservation(
          {
            vehicleId: rec.id,
            category: rec.emergencyCategory,
            currentIntersectionId: qEntry.intersectionId,
            travelDirection: qEntry.direction,
            intendedNextIntersectionId: qEntry.intendedNextIntersectionId,
            timestampSec: simSec,
            detectionTimestampSec: rec.corridorEntrySecond ?? rec.entrySecond,
            estimatedArrivalSecond: arrivedViaLink ? simSec : null,
            status,
            sourceType: 'queue',
            statusReason: arrivedViaLink
              ? `Arrived at ${qEntry.intersectionId} (${qEntry.direction.toUpperCase()} approach)`
              : `Detected at ${qEntry.intersectionId} (${qEntry.direction.toUpperCase()})`,
          },
          simSec
        );
        if (res.accepted && res.vehicle && res.statusChanged) {
          transitioned.push(res.vehicle);
        }
      });
    });

    // 3. Transition missing active emergency vehicles safely:
    //    - Only confirm 'cleared' immediately when exiting via a terminal/cross-street (intendedNextIntersectionId === null)
    //      OR after having already arrived downstream at intendedNextIntersectionId without further corridor leg.
    //    - Mid-corridor disappearances (intendedNextIntersectionId !== null before 'arrived') NEVER prematurely mark
    //      'cleared'; they remain tracked until expirationGraceSec passes, allowing seamless recovery on reappearance.
    Array.from(this.activeById.values()).forEach((tracked) => {
      if (seenLiveIds.has(tracked.vehicleId)) {
        return;
      }

      const confirmedExitEligibility =
        (tracked.sourceType === 'queue' || tracked.sourceType === 'transit') &&
        (tracked.intendedNextIntersectionId === null || tracked.status === 'arrived');

      if (confirmedExitEligibility) {
        const res = this.registerObservation(
          {
            vehicleId: tracked.vehicleId,
            category: tracked.categorySource === 'explicit' ? tracked.category : undefined,
            currentIntersectionId: tracked.currentIntersectionId,
            travelDirection: tracked.travelDirection,
            intendedNextIntersectionId: tracked.intendedNextIntersectionId,
            timestampSec: simSec,
            detectionTimestampSec: tracked.detectedAtSecond,
            estimatedArrivalSecond: tracked.estimatedArrivalSecond,
            status: 'cleared',
            sourceType: tracked.sourceType,
            statusReason: `Cleared ${tracked.currentIntersectionId} corridor zone safely at T+${simSec}s`,
          },
          simSec
        );
        if (res.accepted && res.vehicle) {
          transitioned.push(res.vehicle);
        }
        return;
      }

      // Mid-corridor disappearance or silent telemetry: expire cleanly only after expirationGraceSec
      const deadline =
        tracked.estimatedArrivalSecond !== null
          ? Math.max(tracked.lastUpdatedSecond, tracked.estimatedArrivalSecond) + this.config.expirationGraceSec
          : tracked.lastUpdatedSecond + this.config.expirationGraceSec;
      if (simSec > deadline) {
        const res = this.registerObservation(
          {
            vehicleId: tracked.vehicleId,
            category: tracked.categorySource === 'explicit' ? tracked.category : undefined,
            currentIntersectionId: tracked.currentIntersectionId,
            travelDirection: tracked.travelDirection,
            intendedNextIntersectionId: tracked.intendedNextIntersectionId,
            timestampSec: simSec,
            detectionTimestampSec: tracked.detectedAtSecond,
            estimatedArrivalSecond: tracked.estimatedArrivalSecond,
            status: 'expired',
            sourceType: tracked.sourceType,
            statusReason:
              tracked.intendedNextIntersectionId !== null && tracked.status !== 'arrived'
                ? `Emergency signal lost mid-corridor before ${tracked.intendedNextIntersectionId}; expired at T+${simSec}s`
                : `Emergency tracking window expired at T+${simSec}s without confirmation`,
          },
          simSec
        );
        if (res.accepted && res.vehicle) {
          transitioned.push(res.vehicle);
        }
      }
    });

    return transitioned;
  }

  public getSnapshot(simulationSecond: number): CorridorEmergencyTrackingSnapshot {
    const activeVehicles = Array.from(this.activeById.values())
      .map(cloneTracked)
      .sort(compareTrackedVehicles);
    const recentVehicles = this.history.map(cloneTracked).sort(compareTrackedVehicles);

    return {
      config: { ...this.config },
      simulationSecond,
      activeVehicles,
      recentVehicles,
      totalDetectedCount: this.totalDetectedCount,
      totalArrivedCount: this.totalArrivedCount,
      totalClearedCount: this.totalClearedCount,
      totalExpiredCount: this.totalExpiredCount,
      rejectedUpdateCount: this.rejectedUpdateCount,
      lastDetectionSecond: this.lastDetectionSecond,
    };
  }
}

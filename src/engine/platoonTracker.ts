import {
  CorridorPlatoonSnapshot,
  CorridorTransitRecord,
  Direction,
  PlatoonConfidenceLevel,
  PlatoonDetectionConfig,
  PlatoonStatus,
  TrackedPlatoon,
} from '../types/traffic';

export const DEFAULT_PLATOON_DETECTION_CONFIG: PlatoonDetectionConfig = {
  minPlatoonSize: 2,
  departureWindowSec: 4,
  maxGapSec: 2,
  approachingThresholdSec: 5,
  expirationGraceSec: 6,
  maxTrackedPlatoons: 24,
};

export interface PlatoonLinkInput {
  linkId: string;
  originIntersectionId: string;
  destinationIntersectionId: string;
  direction: Direction;
  currentTravelTimeSec: number;
  activeRecords: CorridorTransitRecord[];
  deliveredVehicleIds: ReadonlySet<string>;
}

interface PendingCluster {
  linkId: string;
  originIntersectionId: string;
  destinationIntersectionId: string;
  direction: Direction;
  firstDepartureSecond: number;
  lastDepartureSecond: number;
  records: CorridorTransitRecord[];
}

interface InternalTrackedPlatoon extends TrackedPlatoon {
  arrivedAtSecond: number | null;
  expiredAtSecond: number | null;
  lastObservedRecordByVehicleId: Map<string, CorridorTransitRecord>;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundTwoDecimals(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Deterministic, purely observational vehicle platoon detector and tracker.
 * Clusters departing link transit records within configured departure/gap windows,
 * estimates arrival times accounting for heterogeneous per-vehicle travel times,
 * prevents duplicate counting, and tracks platoon lifecycles cleanly across ticks.
 */
export class CorridorPlatoonTracker {
  private readonly config: PlatoonDetectionConfig;
  private platoonOrdinal: number = 0;
  private platoons: InternalTrackedPlatoon[] = [];
  private assignedVehicleIds: Map<string, Set<string>> = new Map();
  private pendingByKey: Map<string, PendingCluster> = new Map();
  private totalDetectedCount: number = 0;
  private totalArrivedCount: number = 0;
  private totalExpiredCount: number = 0;
  private lastDetectionSecond: number | null = null;

  constructor(config?: Partial<PlatoonDetectionConfig>) {
    this.config = {
      minPlatoonSize: Math.max(2, Math.round(config?.minPlatoonSize ?? DEFAULT_PLATOON_DETECTION_CONFIG.minPlatoonSize)),
      departureWindowSec: Math.max(
        1,
        Math.round(config?.departureWindowSec ?? DEFAULT_PLATOON_DETECTION_CONFIG.departureWindowSec)
      ),
      maxGapSec: Math.max(0, Math.round(config?.maxGapSec ?? DEFAULT_PLATOON_DETECTION_CONFIG.maxGapSec)),
      approachingThresholdSec: Math.max(
        1,
        Math.round(config?.approachingThresholdSec ?? DEFAULT_PLATOON_DETECTION_CONFIG.approachingThresholdSec)
      ),
      expirationGraceSec: Math.max(
        1,
        Math.round(config?.expirationGraceSec ?? DEFAULT_PLATOON_DETECTION_CONFIG.expirationGraceSec)
      ),
      maxTrackedPlatoons: Math.max(
        4,
        Math.round(config?.maxTrackedPlatoons ?? DEFAULT_PLATOON_DETECTION_CONFIG.maxTrackedPlatoons)
      ),
    };
  }

  public getConfig(): PlatoonDetectionConfig {
    return { ...this.config };
  }

  private getAssignedSet(linkId: string): Set<string> {
    let set = this.assignedVehicleIds.get(linkId);
    if (!set) {
      set = new Set();
      this.assignedVehicleIds.set(linkId, set);
    }
    return set;
  }

  private makePendingKey(linkId: string, direction: Direction): string {
    return `${linkId}:${direction}`;
  }

  private computeConfidenceAndEstimates(
    platoon: InternalTrackedPlatoon,
    activeById: Map<string, CorridorTransitRecord>,
    deliveredIds: ReadonlySet<string>,
    currentTravelTimeSec: number,
    currentSecond: number
  ): {
    expectedArrivalSecond: number | null;
    minExpectedArrivalSecond: number | null;
    maxExpectedArrivalSecond: number | null;
    estimatedTravelTimeSec: number | null;
    remainingTravelTimeSec: number | null;
    arrivedCount: number;
    activeCount: number;
    confidenceLevel: PlatoonConfidenceLevel;
    confidenceScore: number | null;
  } {
    let arrivedCount = 0;
    let activeCount = 0;
    const etas: number[] = [];
    const durations: number[] = [];

    platoon.vehicleIds.forEach((vid) => {
      const liveRec = activeById.get(vid);
      if (liveRec) {
        activeCount += 1;
        platoon.lastObservedRecordByVehicleId.set(vid, {
          ...liveRec,
          vehicle: { ...liveRec.vehicle },
        });
      }
      if (deliveredIds.has(vid)) {
        arrivedCount += 1;
      }

      const ref = liveRec ?? platoon.lastObservedRecordByVehicleId.get(vid);
      if (
        ref &&
        Number.isFinite(ref.expectedArrivalSecond) &&
        Number.isFinite(ref.entrySecond) &&
        ref.expectedArrivalSecond >= ref.entrySecond
      ) {
        etas.push(ref.expectedArrivalSecond);
        durations.push(ref.expectedArrivalSecond - ref.entrySecond);
      }
    });

    if (etas.length === 0) {
      return {
        expectedArrivalSecond: null,
        minExpectedArrivalSecond: null,
        maxExpectedArrivalSecond: null,
        estimatedTravelTimeSec:
          Number.isFinite(currentTravelTimeSec) && currentTravelTimeSec > 0 ? currentTravelTimeSec : null,
        remainingTravelTimeSec: null,
        arrivedCount,
        activeCount,
        confidenceLevel: 'unavailable',
        confidenceScore: null,
      };
    }

    const minEta = Math.min(...etas);
    const maxEta = Math.max(...etas);
    const meanEta = Math.round(etas.reduce((acc, v) => acc + v, 0) / etas.length);
    const meanTravel = Math.max(
      1,
      Math.round(durations.reduce((acc, v) => acc + v, 0) / durations.length)
    );
    const observedFraction = (activeCount + arrivedCount) / Math.max(1, platoon.vehicleIds.length);
    const spreadSec = maxEta - minEta;

    const remainingTravelTimeSec =
      arrivedCount >= platoon.estimatedVehicleCount ? 0 : Math.max(0, meanEta - currentSecond);

    // If neither currently in buffer nor delivered yet, or observed records drained mysteriously mid-flight:
    if (activeCount === 0 && arrivedCount === 0) {
      return {
        expectedArrivalSecond: meanEta,
        minExpectedArrivalSecond: minEta,
        maxExpectedArrivalSecond: maxEta,
        estimatedTravelTimeSec: meanTravel,
        remainingTravelTimeSec,
        arrivedCount,
        activeCount,
        confidenceLevel: 'low',
        confidenceScore: 0.25,
      };
    }

    // Honest deterministic confidence grounded strictly in size, speed dispersion, and buffer completeness
    const sizeFactor = clamp(platoon.estimatedVehicleCount / 5, 0.35, 1.0);
    const consistencyFactor = clamp(1 - spreadSec * 0.08, 0.25, 1.0);
    const completenessFactor = clamp(observedFraction, 0.2, 1.0);
    const score = roundTwoDecimals(
      clamp(0.4 * sizeFactor + 0.35 * consistencyFactor + 0.25 * completenessFactor, 0.15, 0.95)
    );

    let confidenceLevel: PlatoonConfidenceLevel = 'low';
    if (score >= 0.7) {
      confidenceLevel = 'high';
    } else if (score >= 0.48) {
      confidenceLevel = 'medium';
    }

    return {
      expectedArrivalSecond: meanEta,
      minExpectedArrivalSecond: minEta,
      maxExpectedArrivalSecond: maxEta,
      estimatedTravelTimeSec: meanTravel,
      remainingTravelTimeSec,
      arrivedCount,
      activeCount,
      confidenceLevel,
      confidenceScore: score,
    };
  }

  private createTrackedPlatoon(
    cluster: PendingCluster,
    currentTravelTimeSec: number,
    deliveredIds: ReadonlySet<string>,
    currentSecond: number
  ): InternalTrackedPlatoon {
    this.platoonOrdinal += 1;
    const vehicleIds = cluster.records.map((r) => r.vehicleId);
    const recordMap = new Map<string, CorridorTransitRecord>();
    let hasEmergency = false;

    cluster.records.forEach((rec) => {
      if (rec.isEmergency) hasEmergency = true;
      recordMap.set(rec.vehicleId, { ...rec, vehicle: { ...rec.vehicle } });
    });

    const platoon: InternalTrackedPlatoon = {
      platoonId: `plt-${cluster.originIntersectionId}-to-${cluster.destinationIntersectionId}-${cluster.direction}-t${cluster.firstDepartureSecond}-p${this.platoonOrdinal}`,
      originIntersectionId: cluster.originIntersectionId,
      destinationIntersectionId: cluster.destinationIntersectionId,
      linkId: cluster.linkId,
      direction: cluster.direction,
      vehicleIds,
      estimatedVehicleCount: vehicleIds.length,
      arrivedVehicleCount: 0,
      firstDepartureSecond: cluster.firstDepartureSecond,
      lastDepartureSecond: cluster.lastDepartureSecond,
      expectedArrivalSecond: null,
      minExpectedArrivalSecond: null,
      maxExpectedArrivalSecond: null,
      estimatedTravelTimeSec: null,
      remainingTravelTimeSec: null,
      status: 'detected',
      confidenceLevel: 'unavailable',
      confidenceScore: null,
      hasEmergency,
      lastUpdatedSecond: currentSecond,
      arrivedAtSecond: null,
      expiredAtSecond: null,
      lastObservedRecordByVehicleId: recordMap,
    };

    const est = this.computeConfidenceAndEstimates(
      platoon,
      recordMap,
      deliveredIds,
      currentTravelTimeSec,
      currentSecond
    );
    platoon.expectedArrivalSecond = est.expectedArrivalSecond;
    platoon.minExpectedArrivalSecond = est.minExpectedArrivalSecond;
    platoon.maxExpectedArrivalSecond = est.maxExpectedArrivalSecond;
    platoon.estimatedTravelTimeSec = est.estimatedTravelTimeSec;
    platoon.remainingTravelTimeSec = est.remainingTravelTimeSec;
    platoon.arrivedVehicleCount = est.arrivedCount;
    platoon.confidenceLevel = est.confidenceLevel;
    platoon.confidenceScore = est.confidenceScore;

    if (est.arrivedCount >= platoon.estimatedVehicleCount) {
      platoon.status = 'arrived';
      platoon.arrivedAtSecond = currentSecond;
      this.totalArrivedCount += 1;
    } else if (
      est.remainingTravelTimeSec !== null &&
      est.remainingTravelTimeSec <= this.config.approachingThresholdSec
    ) {
      platoon.status = 'approaching';
    } else {
      platoon.status = 'detected';
    }

    return platoon;
  }

  /**
   * Processes one simulation tick across corridor links, returning ONLY the newly formed
   * platoons detected on this tick (preventing duplicate detections and alerts).
   */
  public updateFromLinks(currentSecond: number, links: PlatoonLinkInput[]): TrackedPlatoon[] {
    const newlyDetected: TrackedPlatoon[] = [];
    const linkByKey = new Map<string, PlatoonLinkInput>();

    links.forEach((lnk) => {
      if (!lnk.originIntersectionId || !lnk.destinationIntersectionId || lnk.originIntersectionId === lnk.destinationIntersectionId) {
        return;
      }
      linkByKey.set(this.makePendingKey(lnk.linkId, lnk.direction), lnk);
      const assigned = this.getAssignedSet(lnk.linkId);

      // 1. Sort & deduplicate unassigned active transit records matching this exact link & direction
      const seenBatchIds = new Set<string>();
      const unassigned: CorridorTransitRecord[] = [];
      lnk.activeRecords
        .slice()
        .sort((a, b) => a.entrySecond - b.entrySecond || a.vehicleId.localeCompare(b.vehicleId))
        .forEach((rec) => {
          const matchesLink =
            rec.originIntersectionId === lnk.originIntersectionId &&
            rec.destinationIntersectionId === lnk.destinationIntersectionId &&
            rec.departureDirection === lnk.direction;
          if (matchesLink && !assigned.has(rec.vehicleId) && !seenBatchIds.has(rec.vehicleId)) {
            seenBatchIds.add(rec.vehicleId);
            unassigned.push(rec);
          }
        });

      // 2. Absorb new contiguous departures into an existing open platoon on this link/direction if within window/gap
      const stillUnassigned: CorridorTransitRecord[] = [];
      for (const rec of unassigned) {
        const openPlatoon = this.platoons.find(
          (p) =>
            p.linkId === lnk.linkId &&
            p.direction === lnk.direction &&
            (p.status === 'detected' || p.status === 'in_transit') &&
            rec.entrySecond >= p.firstDepartureSecond &&
            rec.entrySecond - p.lastDepartureSecond <= this.config.maxGapSec &&
            rec.entrySecond - p.firstDepartureSecond <= this.config.departureWindowSec
        );

        if (openPlatoon) {
          openPlatoon.vehicleIds.push(rec.vehicleId);
          openPlatoon.estimatedVehicleCount = openPlatoon.vehicleIds.length;
          openPlatoon.lastDepartureSecond = Math.max(openPlatoon.lastDepartureSecond, rec.entrySecond);
          if (rec.isEmergency) openPlatoon.hasEmergency = true;
          openPlatoon.lastObservedRecordByVehicleId.set(rec.vehicleId, {
            ...rec,
            vehicle: { ...rec.vehicle },
          });
          assigned.add(rec.vehicleId);
        } else {
          stillUnassigned.push(rec);
        }
      }

      // 3. Cluster remaining unassigned records into pending directional bursts
      const key = this.makePendingKey(lnk.linkId, lnk.direction);
      let pending = this.pendingByKey.get(key);

      // Retire stale isolated pending vehicle if window/gap already expired before current tick
      if (pending) {
        const expiredGap = currentSecond - pending.lastDepartureSecond > this.config.maxGapSec;
        const expiredWindow = currentSecond - pending.firstDepartureSecond > this.config.departureWindowSec;
        if (expiredGap || expiredWindow) {
          pending.records.forEach((r) => assigned.add(r.vehicleId));
          this.pendingByKey.delete(key);
          pending = undefined;
        }
      }

      for (const rec of stillUnassigned) {
        if (pending && pending.records.some((r) => r.vehicleId === rec.vehicleId)) {
          continue;
        }
        if (!pending) {
          pending = {
            linkId: lnk.linkId,
            originIntersectionId: lnk.originIntersectionId,
            destinationIntersectionId: lnk.destinationIntersectionId,
            direction: lnk.direction,
            firstDepartureSecond: rec.entrySecond,
            lastDepartureSecond: rec.entrySecond,
            records: [rec],
          };
          this.pendingByKey.set(key, pending);
          continue;
        }

        const withinGap = rec.entrySecond - pending.lastDepartureSecond <= this.config.maxGapSec;
        const withinWindow = rec.entrySecond - pending.firstDepartureSecond <= this.config.departureWindowSec;

        if (withinGap && withinWindow) {
          pending.records.push(rec);
          pending.lastDepartureSecond = Math.max(pending.lastDepartureSecond, rec.entrySecond);
        } else {
          // Old pending didn't reach minPlatoonSize before new separated vehicle arrived -> discard old single/sparse cluster cleanly
          pending.records.forEach((r) => assigned.add(r.vehicleId));
          pending = {
            linkId: lnk.linkId,
            originIntersectionId: lnk.originIntersectionId,
            destinationIntersectionId: lnk.destinationIntersectionId,
            direction: lnk.direction,
            firstDepartureSecond: rec.entrySecond,
            lastDepartureSecond: rec.entrySecond,
            records: [rec],
          };
          this.pendingByKey.set(key, pending);
        }
      }

      // 4. Promote pending cluster once it meets configured minPlatoonSize
      if (pending && pending.records.length >= this.config.minPlatoonSize) {
        const formed = this.createTrackedPlatoon(
          pending,
          lnk.currentTravelTimeSec,
          lnk.deliveredVehicleIds,
          currentSecond
        );
        formed.vehicleIds.forEach((vid) => assigned.add(vid));
        this.pendingByKey.delete(key);
        this.platoons.push(formed);
        this.totalDetectedCount += 1;
        this.lastDetectionSecond = currentSecond;
        newlyDetected.push(this.clonePlatoon(formed));
      }
    });

    // 5. Update lifecycle state & ETA tracking for all tracked platoons on this tick
    const newlyFormedSet = new Set(newlyDetected.map((p) => p.platoonId));

    this.platoons.forEach((platoon) => {
      if (platoon.status === 'arrived' || platoon.status === 'expired') {
        return;
      }

      const lnk = linkByKey.get(this.makePendingKey(platoon.linkId, platoon.direction));
      const activeById = new Map<string, CorridorTransitRecord>();
      if (lnk) {
        lnk.activeRecords.forEach((r) => activeById.set(r.vehicleId, r));
      }
      const deliveredIds = lnk?.deliveredVehicleIds ?? new Set<string>();
      const curTravel = lnk?.currentTravelTimeSec ?? platoon.estimatedTravelTimeSec ?? 1;

      const est = this.computeConfidenceAndEstimates(
        platoon,
        activeById,
        deliveredIds,
        curTravel,
        currentSecond
      );
      platoon.expectedArrivalSecond = est.expectedArrivalSecond;
      platoon.minExpectedArrivalSecond = est.minExpectedArrivalSecond;
      platoon.maxExpectedArrivalSecond = est.maxExpectedArrivalSecond;
      platoon.estimatedTravelTimeSec = est.estimatedTravelTimeSec;
      platoon.remainingTravelTimeSec = est.remainingTravelTimeSec;
      platoon.arrivedVehicleCount = est.arrivedCount;
      platoon.confidenceLevel = est.confidenceLevel;
      platoon.confidenceScore = est.confidenceScore;
      platoon.lastUpdatedSecond = currentSecond;

      const etaDeadline =
        platoon.maxExpectedArrivalSecond ?? platoon.expectedArrivalSecond ?? platoon.lastDepartureSecond;

      const requiredSurvivingCount = Math.min(
        platoon.estimatedVehicleCount,
        Math.max(this.config.minPlatoonSize, Math.floor(platoon.estimatedVehicleCount / 2) + 1)
      );

      if (est.arrivedCount >= platoon.estimatedVehicleCount) {
        platoon.status = 'arrived';
        platoon.arrivedAtSecond = currentSecond;
        platoon.remainingTravelTimeSec = 0;
        this.totalArrivedCount += 1;
      } else if (est.activeCount === 0 && est.arrivedCount >= requiredSurvivingCount) {
        // Surviving strict majority arrived cleanly while minority exited elsewhere
        platoon.status = 'arrived';
        platoon.arrivedAtSecond = currentSecond;
        platoon.remainingTravelTimeSec = 0;
        this.totalArrivedCount += 1;
      } else if (currentSecond > etaDeadline + this.config.expirationGraceSec) {
        platoon.status = 'expired';
        platoon.expiredAtSecond = currentSecond;
        this.totalExpiredCount += 1;
      } else if (
        est.remainingTravelTimeSec !== null &&
        est.remainingTravelTimeSec <= this.config.approachingThresholdSec
      ) {
        platoon.status = 'approaching';
      } else if (!newlyFormedSet.has(platoon.platoonId)) {
        platoon.status = 'in_transit';
      }
    });

    // 6. Enforce bounded storage for tracked platoons, pending clusters, and assigned vehicle IDs
    if (this.platoons.length > this.config.maxTrackedPlatoons) {
      // Drop oldest terminal (expired/arrived) records first to retain live active platoons cleanly
      const active = this.platoons.filter(
        (p) => p.status === 'detected' || p.status === 'in_transit' || p.status === 'approaching'
      );
      const terminal = this.platoons.filter((p) => p.status === 'arrived' || p.status === 'expired');
      const keepTerminal = Math.max(0, this.config.maxTrackedPlatoons - active.length);
      this.platoons = [...terminal.slice(-keepTerminal), ...active].slice(-this.config.maxTrackedPlatoons);
    }

    // Prune any orphaned or expired pending clusters safely
    for (const [pendingKey, pending] of this.pendingByKey.entries()) {
      const staleGap = currentSecond - pending.lastDepartureSecond > this.config.maxGapSec;
      const staleWin = currentSecond - pending.firstDepartureSecond > this.config.departureWindowSec;
      if (staleGap || staleWin) {
        const assigned = this.getAssignedSet(pending.linkId);
        pending.records.forEach((r) => assigned.add(r.vehicleId));
        this.pendingByKey.delete(pendingKey);
      }
    }

    // Bound assignedVehicleIds per link while always preserving IDs still pinned in live buffers/clusters/platoons
    const maxAssignedPerLink = Math.max(64, this.config.maxTrackedPlatoons * 6);
    for (const [linkId, assigned] of this.assignedVehicleIds.entries()) {
      if (assigned.size <= maxAssignedPerLink) {
        continue;
      }
      const pinned = new Set<string>();
      links.forEach((lnk) => {
        if (lnk.linkId === linkId) {
          lnk.activeRecords.forEach((r) => pinned.add(r.vehicleId));
        }
      });
      this.pendingByKey.forEach((p) => {
        if (p.linkId === linkId) {
          p.records.forEach((r) => pinned.add(r.vehicleId));
        }
      });
      this.platoons.forEach((p) => {
        if (p.linkId === linkId) {
          p.vehicleIds.forEach((vid) => pinned.add(vid));
        }
      });

      for (const vid of assigned) {
        if (assigned.size <= maxAssignedPerLink) break;
        if (!pinned.has(vid)) {
          assigned.delete(vid);
        }
      }
    }

    return newlyDetected;
  }

  private clonePlatoon(p: InternalTrackedPlatoon): TrackedPlatoon {
    return {
      platoonId: p.platoonId,
      originIntersectionId: p.originIntersectionId,
      destinationIntersectionId: p.destinationIntersectionId,
      linkId: p.linkId,
      direction: p.direction,
      vehicleIds: [...p.vehicleIds],
      estimatedVehicleCount: p.estimatedVehicleCount,
      arrivedVehicleCount: p.arrivedVehicleCount,
      firstDepartureSecond: p.firstDepartureSecond,
      lastDepartureSecond: p.lastDepartureSecond,
      expectedArrivalSecond: p.expectedArrivalSecond,
      minExpectedArrivalSecond: p.minExpectedArrivalSecond,
      maxExpectedArrivalSecond: p.maxExpectedArrivalSecond,
      estimatedTravelTimeSec: p.estimatedTravelTimeSec,
      remainingTravelTimeSec: p.remainingTravelTimeSec,
      status: p.status,
      confidenceLevel: p.confidenceLevel,
      confidenceScore: p.confidenceScore,
      hasEmergency: p.hasEmergency,
      lastUpdatedSecond: p.lastUpdatedSecond,
    };
  }

  public isTrackedVehicle(vehicleId: string): boolean {
    return this.platoons.some((p) => p.vehicleIds.includes(vehicleId));
  }

  public getSnapshot(currentSecond: number): CorridorPlatoonSnapshot {
    const activeStatuses: ReadonlySet<PlatoonStatus> = new Set(['detected', 'in_transit', 'approaching']);
    const activePlatoons = this.platoons
      .filter((p) => activeStatuses.has(p.status))
      .map((p) => this.clonePlatoon(p));

    const recentPlatoons = [...this.platoons]
      .reverse()
      .slice(0, this.config.maxTrackedPlatoons)
      .map((p) => this.clonePlatoon(p));

    return {
      config: { ...this.config },
      simulationSecond: currentSecond,
      activePlatoons,
      recentPlatoons,
      totalDetectedCount: this.totalDetectedCount,
      totalArrivedCount: this.totalArrivedCount,
      totalExpiredCount: this.totalExpiredCount,
      lastDetectionSecond: this.lastDetectionSecond,
    };
  }

  public reset(): void {
    this.platoonOrdinal = 0;
    this.platoons = [];
    this.assignedVehicleIds.clear();
    this.pendingByKey.clear();
    this.totalDetectedCount = 0;
    this.totalArrivedCount = 0;
    this.totalExpiredCount = 0;
    this.lastDetectionSecond = null;
  }
}

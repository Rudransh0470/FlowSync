import {
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  HistoricalAnalyticsSnapshot,
  HistoricalEventTimelineEntry,
  HistoricalQueryFilter,
  HistoricalRecord,
  HistoricalSummaryReport,
  HistoricalTimeWindowSec,
  HistoricalTrendBucket,
  IntersectionHistoricalComparison,
  OptimizationStrategy,
  PeakTrafficAnalysis,
  StrategyHistoricalComparison,
} from '../types/traffic';

export const DEFAULT_HISTORY_COLLECTION_INTERVAL_SEC = 5;
export const MAX_EPOCHS_RETAINED = 4;
export const MAX_RECORDS_PER_EPOCH = 540;
export const MAX_EVENTS_PER_EPOCH = 48;
export const CORRIDOR_NODE_ORDER = ['int-01', 'int-02', 'int-03'] as const;

function roundTo(v: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r;
}

function isCongestedRecord(rec: HistoricalRecord): boolean {
  return rec.congestionLevel === 'HIGH' || rec.congestionLevel === 'CRITICAL';
}

function formatWindowLabel(startSec: number, endSec: number): string {
  return `T+${startSec}s..${endSec}s`;
}

/**
 * Pure deterministic Stage 7.3 historical aggregation across time windows,
 * intersections, peak intervals, strategy observations, and human-readable summaries.
 */
export function computeHistoricalAnalytics(params: {
  records: HistoricalRecord[];
  events: HistoricalEventTimelineEntry[];
  filter?: HistoricalQueryFilter;
  epoch: number;
  currentSecond: number;
  retainedEpochs: number[];
  collectionIntervalSec: number;
}): HistoricalAnalyticsSnapshot {
  const {
    records,
    events,
    filter = {},
    epoch,
    currentSecond,
    retainedEpochs,
    collectionIntervalSec,
  } = params;

  const targetEpoch = filter.simulationEpoch ?? epoch;
  const nodeFilter = filter.intersectionId ?? 'all';
  const windowSec: HistoricalTimeWindowSec =
    filter.windowSec === 300 || filter.windowSec === 900 ? filter.windowSec : 60;

  const epochRecords = records.filter((r) => r.simulationEpoch === targetEpoch);
  const epochEvents = events.filter((e) => e.simulationEpoch === targetEpoch);

  const filtered = epochRecords.filter((r) => {
    if (nodeFilter !== 'all' && r.intersectionId !== nodeFilter) return false;
    if (filter.startSimSec !== undefined && filter.startSimSec !== null && r.simulationSecond < filter.startSimSec) {
      return false;
    }
    if (filter.endSimSec !== undefined && filter.endSimSec !== null && r.simulationSecond > filter.endSimSec) {
      return false;
    }
    return true;
  });

  const filteredEvents = epochEvents
    .filter((e) => {
      if (nodeFilter !== 'all' && e.intersectionId !== nodeFilter) return false;
      if (filter.startSimSec !== undefined && filter.startSimSec !== null && e.simulationSecond < filter.startSimSec) {
        return false;
      }
      if (filter.endSimSec !== undefined && filter.endSimSec !== null && e.simulationSecond > filter.endSimSec) {
        return false;
      }
      return true;
    })
    .slice()
    .sort((a, b) => b.simulationSecond - a.simulationSecond || a.eventId.localeCompare(b.eventId));

  // A. Time-based bucket aggregation
  const bucketMap = new Map<number, HistoricalRecord[]>();
  filtered.forEach((rec) => {
    const idx = Math.floor(Math.max(0, rec.simulationSecond - 1) / windowSec);
    const list = bucketMap.get(idx) ?? [];
    list.push(rec);
    bucketMap.set(idx, list);
  });

  const trends: HistoricalTrendBucket[] = Array.from(bucketMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([bucketIndex, list]) => {
      const count = list.length;
      const startSec = bucketIndex * windowSec;
      const endSec = (bucketIndex + 1) * windowSec;
      const sumQ = list.reduce((s, r) => s + r.totalQueueLength, 0);
      const sumW = list.reduce((s, r) => s + r.averageWaitTimeSec, 0);
      const sumD = list.reduce((s, r) => s + r.trafficDensityPct, 0);
      const sumTp = list.reduce((s, r) => s + r.vehicleThroughputInterval, 0);
      const congCount = list.filter(isCongestedRecord).length;
      const peakQ = list.reduce((mx, r) => Math.max(mx, r.totalQueueLength), 0);
      const emg = list.reduce((s, r) => s + r.emergencyEventCount, 0);
      const spill = list.reduce((s, r) => s + r.spillbackEventCount, 0);
      const anom = list.reduce((s, r) => s + r.anomalyCount, 0);

      return {
        bucketIndex,
        windowSec,
        windowStartSimSec: startSec,
        windowEndSimSec: endSec,
        label: formatWindowLabel(startSec, endSec),
        sampleCount: count,
        avgQueueLength: roundTo(sumQ / count, 1),
        avgWaitTimeSec: roundTo(sumW / count, 1),
        avgDensityPct: roundTo(sumD / count, 1),
        totalThroughput: sumTp,
        congestionFrequencyPct: roundTo((congCount / count) * 100, 1),
        peakQueueLength: peakQ,
        emergencyEvents: emg,
        spillbackEvents: spill,
        anomalyEvents: anom,
      };
    });

  // B. Intersection comparison (always over the epoch's three corridor intersections)
  const comparisons: IntersectionHistoricalComparison[] = CORRIDOR_NODE_ORDER.map((nodeId) => {
    const nodeRecs = epochRecords.filter((r) => {
      if (r.intersectionId !== nodeId) return false;
      if (filter.startSimSec !== undefined && filter.startSimSec !== null && r.simulationSecond < filter.startSimSec) {
        return false;
      }
      if (filter.endSimSec !== undefined && filter.endSimSec !== null && r.simulationSecond > filter.endSimSec) {
        return false;
      }
      return true;
    });
    const cnt = nodeRecs.length;
    if (cnt === 0) {
      return {
        intersectionId: nodeId,
        recordCount: 0,
        avgWaitTimeSec: 0,
        avgQueueLength: 0,
        totalThroughput: 0,
        congestionFrequencyPct: 0,
        emergencyEventCount: 0,
        spillbackEventCount: 0,
        anomalyEventCount: 0,
        maxDensityPct: 0,
      };
    }
    const congCnt = nodeRecs.filter(isCongestedRecord).length;
    return {
      intersectionId: nodeId,
      recordCount: cnt,
      avgWaitTimeSec: roundTo(nodeRecs.reduce((s, r) => s + r.averageWaitTimeSec, 0) / cnt, 1),
      avgQueueLength: roundTo(nodeRecs.reduce((s, r) => s + r.totalQueueLength, 0) / cnt, 1),
      totalThroughput: nodeRecs.reduce((s, r) => s + r.vehicleThroughputInterval, 0),
      congestionFrequencyPct: roundTo((congCnt / cnt) * 100, 1),
      emergencyEventCount: nodeRecs.reduce((s, r) => s + r.emergencyEventCount, 0),
      spillbackEventCount: nodeRecs.reduce((s, r) => s + r.spillbackEventCount, 0),
      anomalyEventCount: nodeRecs.reduce((s, r) => s + r.anomalyCount, 0),
      maxDensityPct: nodeRecs.reduce((mx, r) => Math.max(mx, r.trafficDensityPct), 0),
    };
  });

  // C. Peak traffic analysis
  let highestCongestionWindow: string | null = null;
  let highestCongestionPct = 0;
  let highestAvgQueueWindow: string | null = null;
  let highestAvgQueueLength = 0;
  let highestWaitWindow: string | null = null;
  let highestAvgWaitSec = 0;
  const unusualIncreaseWindows: string[] = [];

  trends.forEach((b, i) => {
    if (highestCongestionWindow === null || b.congestionFrequencyPct > highestCongestionPct) {
      highestCongestionWindow = b.label;
      highestCongestionPct = b.congestionFrequencyPct;
    }
    if (highestAvgQueueWindow === null || b.avgQueueLength > highestAvgQueueLength) {
      highestAvgQueueWindow = b.label;
      highestAvgQueueLength = b.avgQueueLength;
    }
    if (highestWaitWindow === null || b.avgWaitTimeSec > highestAvgWaitSec) {
      highestWaitWindow = b.label;
      highestAvgWaitSec = b.avgWaitTimeSec;
    }
    if (i > 0) {
      const prev = trends[i - 1];
      const deltaQ = b.avgQueueLength - prev.avgQueueLength;
      if (deltaQ >= 6 && b.avgQueueLength >= prev.avgQueueLength * 1.4) {
        unusualIncreaseWindows.push(b.label);
      }
    }
  });

  let peakTrafficIntersectionId: string | null = null;
  let bestPeakScore = -1;
  for (const comp of comparisons) {
    if (comp.recordCount > 0) {
      const score = comp.congestionFrequencyPct * 100 + comp.avgQueueLength;
      if (score > bestPeakScore) {
        bestPeakScore = score;
        peakTrafficIntersectionId = comp.intersectionId;
      }
    }
  }

  const peakAnalysis: PeakTrafficAnalysis = {
    highestCongestionWindow,
    highestCongestionPct,
    highestAvgQueueWindow,
    highestAvgQueueLength,
    highestWaitWindow,
    highestAvgWaitSec,
    peakTrafficIntersectionId,
    unusualIncreaseWindows,
  };

  // D. Strategy performance history (only reported when sufficient observations exist)
  const strategies: OptimizationStrategy[] = ['fixed', 'webster', 'predictive'];
  const strategyHistory: StrategyHistoricalComparison[] = strategies.map((strat) => {
    const sRecs = filtered.filter((r) => r.optimizationStrategy === strat);
    const distinctSec = new Set(sRecs.map((r) => r.simulationSecond)).size;
    const sufficientData = distinctSec >= 3 && sRecs.length >= 3;
    if (!sufficientData) {
      return {
        strategy: strat,
        recordCount: sRecs.length,
        distinctSimSeconds: distinctSec,
        sufficientData: false,
        avgQueueLength: null,
        avgWaitTimeSec: null,
        totalThroughput: sRecs.reduce((s, r) => s + r.vehicleThroughputInterval, 0),
        congestionFrequencyPct: null,
      };
    }
    const congCnt = sRecs.filter(isCongestedRecord).length;
    return {
      strategy: strat,
      recordCount: sRecs.length,
      distinctSimSeconds: distinctSec,
      sufficientData: true,
      avgQueueLength: roundTo(sRecs.reduce((s, r) => s + r.totalQueueLength, 0) / sRecs.length, 1),
      avgWaitTimeSec: roundTo(sRecs.reduce((s, r) => s + r.averageWaitTimeSec, 0) / sRecs.length, 1),
      totalThroughput: sRecs.reduce((s, r) => s + r.vehicleThroughputInterval, 0),
      congestionFrequencyPct: roundTo((congCnt / sRecs.length) * 100, 1),
    };
  });

  const comparableStrategiesCount = strategyHistory.filter((s) => s.sufficientData).length;
  const strategyComparisonNote =
    comparableStrategiesCount >= 2
      ? 'Observational intervals across strategies reflect different simulation windows and loads; use matched seeds for causal benchmarking.'
      : 'Collect at least 3 distinct intervals across 2+ strategies to compare strategy history.';

  // E. Historical summary report
  const recordsPerIntersection: Record<string, number> = {
    'int-01': 0,
    'int-02': 0,
    'int-03': 0,
  };
  epochRecords.forEach((r) => {
    recordsPerIntersection[r.intersectionId] = (recordsPerIntersection[r.intersectionId] ?? 0) + 1;
  });

  const totalVehiclesServed = filtered.reduce((s, r) => s + r.vehicleThroughputInterval, 0);
  const overallAvgWaitSec =
    filtered.length > 0
      ? roundTo(filtered.reduce((s, r) => s + r.averageWaitTimeSec, 0) / filtered.length, 1)
      : 0;
  const overallAvgQueueLength =
    filtered.length > 0
      ? roundTo(filtered.reduce((s, r) => s + r.totalQueueLength, 0) / filtered.length, 1)
      : 0;
  const totalCongestionIncidents = filtered.filter(isCongestedRecord).length;

  let highestThroughputIntersectionId: string | null = null;
  let bestTp = -1;
  for (const c of comparisons) {
    if (c.recordCount > 0 && c.totalThroughput > bestTp) {
      bestTp = c.totalThroughput;
      highestThroughputIntersectionId = c.intersectionId;
    }
  }

  let congestionDirection: HistoricalSummaryReport['congestionDirection'] = 'insufficient_data';
  if (filtered.length >= 4) {
    const mid = Math.floor(filtered.length / 2);
    const ordered = filtered.slice().sort((a, b) => a.simulationSecond - b.simulationSecond);
    const firstHalf = ordered.slice(0, mid);
    const secondHalf = ordered.slice(mid);
    const firstAvgQ = firstHalf.reduce((s, r) => s + r.totalQueueLength, 0) / firstHalf.length;
    const secondAvgQ = secondHalf.reduce((s, r) => s + r.totalQueueLength, 0) / secondHalf.length;
    const deltaQ = secondAvgQ - firstAvgQ;
    if (deltaQ >= 3) congestionDirection = 'increasing';
    else if (deltaQ <= -3) congestionDirection = 'decreasing';
    else congestionDirection = 'stable';
  }

  const summarySentences: string[] = [];
  if (filtered.length === 0) {
    summarySentences.push('No historical intervals recorded for the current filter selection yet.');
  } else {
    if (peakTrafficIntersectionId) {
      summarySentences.push(
        `Most congested intersection: ${peakTrafficIntersectionId.toUpperCase()} (${roundTo(
          comparisons.find((c) => c.intersectionId === peakTrafficIntersectionId)?.congestionFrequencyPct ?? 0,
          1
        )}% high/critical intervals).`
      );
    }
    if (highestWaitWindow) {
      summarySentences.push(
        `Longest average waiting window: ${highestWaitWindow} (${highestAvgWaitSec}s avg wait).`
      );
    }
    if (highestThroughputIntersectionId) {
      summarySentences.push(
        `Highest vehicle throughput: ${highestThroughputIntersectionId.toUpperCase()} (${bestTp} vehicles processed across retained intervals).`
      );
    }
    if (congestionDirection !== 'insufficient_data') {
      summarySentences.push(`Overall queue congestion trend across selection: ${congestionDirection}.`);
    }
  }

  return {
    schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
    simulationEpoch: targetEpoch,
    simulationSecond: currentSecond,
    authoritativeAuthority: 'analytics_read_only',
    source: 'local',
    syncStatus: 'fallback_local',
    lastBackendSyncSimSec: null,
    lastAcceptedRequestId: null,
    staleRejections: 0,
    duplicateRejections: 0,
    retainedRecordsCount: epochRecords.length,
    retainedEpochs,
    collectionIntervalSec,
    filteredRecordsCount: filtered.length,
    trends,
    comparisons,
    peakAnalysis,
    strategyHistory,
    eventTimeline: filteredEvents,
    summary: {
      simulationEpoch: targetEpoch,
      windowSec,
      intersectionFilter: nodeFilter,
      totalRecordsCollected: epochRecords.length,
      recordsPerIntersection,
      totalVehiclesServed,
      overallAvgWaitSec,
      overallAvgQueueLength,
      totalCongestionIncidents,
      mostCongestedIntersectionId: peakTrafficIntersectionId,
      longestWaitWindowLabel: highestWaitWindow,
      highestThroughputIntersectionId,
      congestionDirection,
      comparableStrategiesCount,
      strategyComparisonNote,
      summarySentences,
    },
    lastError: null,
  };
}

/**
 * Bounded, epoch-isolated local historical traffic repository & aggregator.
 * Ties strictly to simulation seconds (never UI render cycles) and never alters signals.
 */
export class HistoricalTrafficService {
  private readonly collectionIntervalSec: number;
  private recordsByEpoch: Map<number, HistoricalRecord[]> = new Map();
  private eventsByEpoch: Map<number, HistoricalEventTimelineEntry[]> = new Map();
  private seenKeysByEpoch: Map<number, Set<string>> = new Map();
  private lastSimSecondByEpochNode: Map<string, number> = new Map();
  private lastServedByEpochNode: Map<string, number> = new Map();
  private lastSpillbackActiveByEpochNode: Map<string, boolean> = new Map();
  private lastEmergencyActiveByEpochNode: Map<string, boolean> = new Map();
  private activeEpoch: number = 0;
  private activeSecond: number = 0;

  constructor(collectionIntervalSec: number = DEFAULT_HISTORY_COLLECTION_INTERVAL_SEC) {
    this.collectionIntervalSec = Math.max(1, Math.round(collectionIntervalSec));
  }

  public getCollectionIntervalSec(): number {
    return this.collectionIntervalSec;
  }

  private ensureEpochStorage(epoch: number): void {
    if (!this.recordsByEpoch.has(epoch)) {
      this.recordsByEpoch.set(epoch, []);
      this.eventsByEpoch.set(epoch, []);
      this.seenKeysByEpoch.set(epoch, new Set());
      if (this.recordsByEpoch.size > MAX_EPOCHS_RETAINED) {
        const oldestEpoch = Math.min(...Array.from(this.recordsByEpoch.keys()));
        if (oldestEpoch !== epoch) {
          this.recordsByEpoch.delete(oldestEpoch);
          this.eventsByEpoch.delete(oldestEpoch);
          this.seenKeysByEpoch.delete(oldestEpoch);
        }
      }
    }
  }

  public shouldCollectAtSecond(simSec: number): boolean {
    return simSec > 0 && simSec % this.collectionIntervalSec === 0;
  }

  public resetForEpoch(nextEpoch: number): void {
    this.activeEpoch = Math.max(0, nextEpoch);
    this.activeSecond = 0;
    this.ensureEpochStorage(this.activeEpoch);
  }

  public clearAll(): void {
    this.recordsByEpoch.clear();
    this.eventsByEpoch.clear();
    this.seenKeysByEpoch.clear();
    this.lastSimSecondByEpochNode.clear();
    this.lastServedByEpochNode.clear();
    this.lastSpillbackActiveByEpochNode.clear();
    this.lastEmergencyActiveByEpochNode.clear();
    this.activeEpoch = 0;
    this.activeSecond = 0;
  }

  public ingestBatch(
    records: HistoricalRecord[],
    events: HistoricalEventTimelineEntry[] = []
  ): { accepted: number; duplicateRejected: number; staleRejected: number } {
    let accepted = 0;
    let duplicateRejected = 0;
    let staleRejected = 0;

    for (const rec of records) {
      if (rec.simulationEpoch < this.activeEpoch) {
        staleRejected += 1;
        continue;
      }
      if (rec.simulationEpoch > this.activeEpoch) {
        this.activeEpoch = rec.simulationEpoch;
      }
      this.ensureEpochStorage(rec.simulationEpoch);
      const seen = this.seenKeysByEpoch.get(rec.simulationEpoch)!;
      const key = `${rec.simulationSecond}::${rec.intersectionId}`;
      if (seen.has(key)) {
        duplicateRejected += 1;
        continue;
      }
      const epochNodeKey = `${rec.simulationEpoch}::${rec.intersectionId}`;
      const prevSec = this.lastSimSecondByEpochNode.get(epochNodeKey) ?? -1;
      if (rec.simulationSecond < prevSec) {
        staleRejected += 1;
        continue;
      }

      seen.add(key);
      this.lastSimSecondByEpochNode.set(epochNodeKey, rec.simulationSecond);
      this.activeSecond = Math.max(this.activeSecond, rec.simulationSecond);

      const list = this.recordsByEpoch.get(rec.simulationEpoch)!;
      list.push(rec);
      if (list.length > MAX_RECORDS_PER_EPOCH) {
        const evicted = list.shift();
        if (evicted) {
          seen.delete(`${evicted.simulationSecond}::${evicted.intersectionId}`);
        }
      }
      accepted += 1;
    }

    for (const evt of events) {
      if (evt.simulationEpoch < this.activeEpoch) continue;
      this.ensureEpochStorage(evt.simulationEpoch);
      const evList = this.eventsByEpoch.get(evt.simulationEpoch)!;
      if (!evList.some((e) => e.eventId === evt.eventId)) {
        evList.unshift(evt);
        if (evList.length > MAX_EVENTS_PER_EPOCH) {
          evList.length = MAX_EVENTS_PER_EPOCH;
        }
      }
    }

    return { accepted, duplicateRejected, staleRejected };
  }

  /**
   * Computes delta throughput and interval events from live intersection snapshots cleanly.
   */
  public recordCorridorInterval(params: {
    epoch: number;
    simulationSecond: number;
    wallTimestampMs?: number;
    nodes: Array<{
      intersectionId: string;
      nsVehicles: number;
      ewVehicles: number;
      totalQueueLength: number;
      averageWaitTimeSec: number;
      trafficDensityPct: number;
      cumulativeVehiclesServed: number;
      congestionLevel: HistoricalRecord['congestionLevel'];
      signalPhase: HistoricalRecord['signalPhase'];
      phaseTimeElapsed: number;
      greenDurationScheduled: number;
      emergencyActive: boolean;
      spillbackActive: boolean;
      anomalyCount: number;
      strategy: OptimizationStrategy;
    }>;
  }): { records: HistoricalRecord[]; events: HistoricalEventTimelineEntry[] } {
    const { epoch, simulationSecond, wallTimestampMs = Date.now(), nodes } = params;
    const records: HistoricalRecord[] = [];
    const events: HistoricalEventTimelineEntry[] = [];

    for (const node of nodes) {
      const enKey = `${epoch}::${node.intersectionId}`;
      const prevServed = this.lastServedByEpochNode.get(enKey) ?? 0;
      const intervalThroughput = Math.max(0, node.cumulativeVehiclesServed - prevServed);
      this.lastServedByEpochNode.set(enKey, node.cumulativeVehiclesServed);

      const prevEmg = this.lastEmergencyActiveByEpochNode.get(enKey) ?? false;
      const prevSpill = this.lastSpillbackActiveByEpochNode.get(enKey) ?? false;
      const emgTriggered = node.emergencyActive && !prevEmg ? 1 : 0;
      const spillTriggered = node.spillbackActive && !prevSpill ? 1 : 0;
      this.lastEmergencyActiveByEpochNode.set(enKey, node.emergencyActive);
      this.lastSpillbackActiveByEpochNode.set(enKey, node.spillbackActive);

      if (emgTriggered > 0) {
        events.push({
          eventId: `hevt-emg-e${epoch}-${node.intersectionId}-t${simulationSecond}`,
          simulationEpoch: epoch,
          simulationSecond,
          intersectionId: node.intersectionId,
          eventType: 'EMERGENCY',
          severity: 'HIGH',
          title: `Emergency Event at ${node.intersectionId.toUpperCase()}`,
          detail: `Active emergency priority preemption observed during historical interval T+${simulationSecond}s.`,
        });
      }
      if (spillTriggered > 0) {
        events.push({
          eventId: `hevt-spill-e${epoch}-${node.intersectionId}-t${simulationSecond}`,
          simulationEpoch: epoch,
          simulationSecond,
          intersectionId: node.intersectionId,
          eventType: 'SPILLBACK',
          severity: 'HIGH',
          title: `Spillback Condition at ${node.intersectionId.toUpperCase()}`,
          detail: `Downstream saturation / spillback protection hold observed at T+${simulationSecond}s.`,
        });
      }
      if (node.anomalyCount > 0) {
        events.push({
          eventId: `hevt-anom-e${epoch}-${node.intersectionId}-t${simulationSecond}`,
          simulationEpoch: epoch,
          simulationSecond,
          intersectionId: node.intersectionId,
          eventType: 'ANOMALY',
          severity: 'MEDIUM',
          title: `${node.anomalyCount} Traffic Anomal${node.anomalyCount === 1 ? 'y' : 'ies'} at ${node.intersectionId.toUpperCase()}`,
          detail: `Stage 7.2 anomaly detection flagged ${node.anomalyCount} active issue(s) at T+${simulationSecond}s.`,
        });
      }

      records.push({
        recordId: `hrec-e${epoch}-${node.intersectionId}-t${simulationSecond}`,
        schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
        simulationEpoch: epoch,
        simulationSecond,
        wallTimestampMs,
        intersectionId: node.intersectionId,
        nsVehicles: node.nsVehicles,
        ewVehicles: node.ewVehicles,
        totalQueueLength: node.totalQueueLength,
        averageWaitTimeSec: node.averageWaitTimeSec,
        trafficDensityPct: node.trafficDensityPct,
        vehicleThroughputInterval: intervalThroughput,
        cumulativeVehiclesServed: node.cumulativeVehiclesServed,
        congestionLevel: node.congestionLevel,
        signalPhase: node.signalPhase,
        phaseTimeElapsed: node.phaseTimeElapsed,
        greenDurationScheduled: node.greenDurationScheduled,
        emergencyEventCount: emgTriggered,
        spillbackEventCount: spillTriggered,
        anomalyCount: node.anomalyCount,
        optimizationStrategy: node.strategy,
      });
    }

    this.ingestBatch(records, events);
    return { records, events };
  }

  public getRetainedEpochs(): number[] {
    return Array.from(this.recordsByEpoch.keys()).sort((a, b) => a - b);
  }

  public getRecordsForEpoch(epoch: number = this.activeEpoch): HistoricalRecord[] {
    return [...(this.recordsByEpoch.get(epoch) ?? [])];
  }

  public query(filter: HistoricalQueryFilter = {}): HistoricalAnalyticsSnapshot {
    const targetEpoch = filter.simulationEpoch ?? this.activeEpoch;
    const records = this.recordsByEpoch.get(targetEpoch) ?? [];
    const events = this.eventsByEpoch.get(targetEpoch) ?? [];
    return computeHistoricalAnalytics({
      records,
      events,
      filter: { ...filter, simulationEpoch: targetEpoch },
      epoch: targetEpoch,
      currentSecond: this.activeSecond,
      retainedEpochs: this.getRetainedEpochs(),
      collectionIntervalSec: this.collectionIntervalSec,
    });
  }
}

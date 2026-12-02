import {
  AnomalyCategory,
  AnomalyEvaluationRequest,
  AnomalyNodeEvaluationInput,
  AnomalySeverity,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  CorridorAnomalySnapshot,
  CorridorCorrelatedAnomaly,
  DetectedTrafficAnomaly,
  SimulationConfig,
} from '../types/traffic';

const EMA_ALPHA = 0.25;
const RESOLVE_HYSTERESIS_TICKS = 3;
const COOLDOWN_SEC = 10;
const STALE_EVENT_EXPIRY_SEC = 15;
const MAX_RECENT_HISTORY = 32;
const MAX_CORRIDOR_EVENTS = 16;
const MAX_COOLDOWN_ENTRIES = 64;
const CORRIDOR_ADJACENCY: Array<[string, string]> = [
  ['int-01', 'int-02'],
  ['int-02', 'int-03'],
];

const SEVERITY_ORDER: Record<AnomalySeverity, number> = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
  CRITICAL: 3,
};

interface ProfileBaselines {
  arrivalRateSec: number;
  waitBoostSec: number;
  densityBoostPct: number;
  minQueueGrowthTrigger: number;
}

const PROFILE_BASELINES: Record<SimulationConfig['arrivalRateLevel'], ProfileBaselines> = {
  light: { arrivalRateSec: 0.35, waitBoostSec: 0, densityBoostPct: 0, minQueueGrowthTrigger: 10 },
  moderate: { arrivalRateSec: 0.65, waitBoostSec: 4, densityBoostPct: 5, minQueueGrowthTrigger: 10 },
  rush_hour: { arrivalRateSec: 1.15, waitBoostSec: 16, densityBoostPct: 18, minQueueGrowthTrigger: 18 },
  incident: { arrivalRateSec: 1.35, waitBoostSec: 18, densityBoostPct: 20, minQueueGrowthTrigger: 18 },
};

interface CandidateAnomalySignal {
  intersectionId: string;
  category: AnomalyCategory;
  severity: AnomalySeverity;
  measuredValue: number;
  expectedValue: number;
  deviationMagnitude: number;
  unit: string;
  confidence: number;
  explanation: string;
}

interface NodeEvaluationOutcome {
  signals: CandidateAnomalySignal[];
  suppressedCount: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundTo(v: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r;
}

function computeEma(values: number[], alpha: number): number {
  if (values.length === 0) return 0;
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = alpha * values[i] + (1 - alpha) * ema;
  }
  return ema;
}

function computeOlsSlope(values: number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  const my = values.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - mx;
    num += dx * (values[i] - my);
    den += dx * dx;
  }
  return den > 0 ? num / den : 0;
}

function maxSeverity(levels: AnomalySeverity[]): AnomalySeverity {
  let highest: AnomalySeverity = 'LOW';
  for (const lvl of levels) {
    if (SEVERITY_ORDER[lvl] > SEVERITY_ORDER[highest]) {
      highest = lvl;
    }
  }
  return highest;
}

function mapRatioToSeverity(deviation: number, scale: number): AnomalySeverity {
  const ratio = deviation / Math.max(0.01, scale);
  if (ratio >= 2.0) return 'CRITICAL';
  if (ratio >= 1.35) return 'HIGH';
  if (ratio >= 0.85) return 'MEDIUM';
  return 'LOW';
}

function computeStatConfidence(sampleCount: number, ratio: number): number {
  const coverage = clamp(sampleCount / 20, 0, 1);
  const strength = clamp(ratio / 2.2, 0.15, 1);
  return clamp(roundTo(0.35 + 0.35 * coverage + 0.25 * strength, 2), 0.3, 0.96);
}

/**
 * Evaluates a single intersection deterministically across all 9 anomaly categories,
 * applying strict context-aware false-positive suppression for cold starts, rush-hour
 * baselines, emergency preemption, green-wave platoons, and controlled spillback holds.
 */
export function evaluateNodeAnomalySignals(
  entry: AnomalyNodeEvaluationInput
): NodeEvaluationOutcome {
  const inp = entry.nodeInput;
  const profile = PROFILE_BASELINES[entry.arrivalRateLevel] ?? PROFILE_BASELINES.moderate;
  const history = inp.history ?? [];
  const n = history.length;
  const simSec = inp.simulationSecond;
  const signals: CandidateAnomalySignal[] = [];
  let suppressedCount = 0;

  const platoonExempt = inp.greenWaveActiveForNode && inp.inboundPlatoonVehicles >= 3;
  const spillbackManaged = inp.spillbackHoldActive && inp.downstreamOccupancyPct < 88;
  const rawAge =
    inp.nodeTelemetryAgeSec !== null
      ? inp.nodeTelemetryAgeSec
      : inp.lastTelemetrySecond !== null
      ? Math.max(0, simSec - inp.lastTelemetrySecond)
      : null;

  // 1. COMMUNICATION_FAILURE (operational fault after initialization grace)
  if (!inp.commAvailable && simSec >= 3) {
    signals.push({
      intersectionId: inp.intersectionId,
      category: 'COMMUNICATION_FAILURE',
      severity: !inp.nodeTelemetryFresh ? 'CRITICAL' : 'HIGH',
      measuredValue: 0,
      expectedValue: 1,
      deviationMagnitude: 1,
      unit: 'link',
      confidence: 0.95,
      explanation: `Corridor communication link unavailable at ${inp.intersectionId.toUpperCase()} (T+${simSec}s).`,
    });
  }

  // 2. TELEMETRY_STALE (stale or missing telemetry beyond 5s freshness limit)
  if (simSec >= 6 && (inp.lastTelemetrySecond === null || (rawAge !== null && rawAge > 5))) {
    const measuredAge = rawAge ?? simSec;
    const sev: AnomalySeverity = measuredAge >= 15 || inp.lastTelemetrySecond === null ? 'CRITICAL' : measuredAge >= 10 ? 'HIGH' : 'MEDIUM';
    signals.push({
      intersectionId: inp.intersectionId,
      category: 'TELEMETRY_STALE',
      severity: sev,
      measuredValue: measuredAge,
      expectedValue: 5,
      deviationMagnitude: Math.max(1, measuredAge - 5),
      unit: 's age',
      confidence: 0.92,
      explanation:
        inp.lastTelemetrySecond === null
          ? `No rolling telemetry recorded for ${inp.intersectionId.toUpperCase()} by T+${simSec}s.`
          : `Telemetry sample age (${measuredAge}s) exceeds 5s freshness limit.`,
    });
  }

  // Cold-start protection suppresses statistical baseline alerts until >= 6 samples exist
  if (n < 6) {
    return { signals, suppressedCount };
  }

  const splitIdx = Math.max(2, n - 4);
  const priorHist = history.slice(0, splitIdx);
  const recentHist = history.slice(-Math.min(4, n));

  const baselineArr = Math.max(
    profile.arrivalRateSec,
    computeEma(
      priorHist.map((s) => s.arrivals),
      EMA_ALPHA
    )
  );
  const recentArr =
    recentHist.reduce((s, r) => s + r.arrivals, 0) / recentHist.length;

  const baselineDep = computeEma(
    priorHist.map((s) => s.departures),
    EMA_ALPHA
  );
  const recentDep =
    recentHist.reduce((s, r) => s + r.departures, 0) / recentHist.length;

  const priorQueueEma = computeEma(
    priorHist.map((s) => s.totalQueued),
    EMA_ALPHA
  );
  const recentQueueSlope = computeOlsSlope(history.slice(-Math.min(6, n)).map((s) => s.totalQueued));
  const baselineDensity = Math.max(
    25 + profile.densityBoostPct,
    computeEma(
      priorHist.map((s) => s.maxDensity),
      EMA_ALPHA
    )
  );

  // 3. TRAFFIC_SURGE
  const surgeThreshold = Math.max(1.1, baselineArr * 1.85 + 0.35);
  if (recentArr > surgeThreshold) {
    if (inp.emergencyActive || (platoonExempt && recentArr <= baselineArr * 2.4 + 0.8)) {
      suppressedCount += 1;
    } else {
      const dev = roundTo(recentArr - baselineArr, 2);
      const sev = mapRatioToSeverity(recentArr - surgeThreshold, Math.max(0.4, baselineArr * 0.6));
      signals.push({
        intersectionId: inp.intersectionId,
        category: 'TRAFFIC_SURGE',
        severity: sev,
        measuredValue: roundTo(recentArr * 60, 1),
        expectedValue: roundTo(baselineArr * 60, 1),
        deviationMagnitude: roundTo(dev * 60, 1),
        unit: 'veh/min',
        confidence: computeStatConfidence(n, recentArr / Math.max(0.2, surgeThreshold)),
        explanation: `Recent arrival rate (${roundTo(recentArr * 60, 1)} veh/min) spiked above ${entry.arrivalRateLevel} baseline (${roundTo(baselineArr * 60, 1)} veh/min).`,
      });
    }
  }

  // 4. ABNORMAL_QUEUE_GROWTH
  const queueDeltaFromBase = inp.currentQueue - priorQueueEma;
  if (
    (recentQueueSlope >= 0.75 || queueDeltaFromBase >= 8) &&
    inp.currentQueue >= profile.minQueueGrowthTrigger
  ) {
    if (
      inp.emergencyActive ||
      inp.spillbackHoldActive ||
      (platoonExempt && inp.currentQueue < 22)
    ) {
      suppressedCount += 1;
    } else {
      const dev = roundTo(Math.max(recentQueueSlope * 10, queueDeltaFromBase), 1);
      const sev = mapRatioToSeverity(Math.max(recentQueueSlope - 0.5, queueDeltaFromBase / 10), 0.75);
      signals.push({
        intersectionId: inp.intersectionId,
        category: 'ABNORMAL_QUEUE_GROWTH',
        severity: sev,
        measuredValue: inp.currentQueue,
        expectedValue: Math.round(priorQueueEma),
        deviationMagnitude: Math.max(1, Math.round(queueDeltaFromBase)),
        unit: 'veh',
        confidence: computeStatConfidence(n, dev / 8),
        explanation: `Queue grew abnormally to ${inp.currentQueue} veh (baseline ${Math.round(priorQueueEma)} veh, slope +${roundTo(recentQueueSlope, 2)} veh/s).`,
      });
    }
  }

  // 5. LOW_DISCHARGE_RATE
  if (
    inp.currentQueue >= 12 &&
    baselineDep >= 0.4 &&
    recentDep <= baselineDep * 0.35 &&
    recentDep < 0.25
  ) {
    if (inp.emergencyActive || inp.spillbackHoldActive) {
      suppressedCount += 1;
    } else {
      const devMin = roundTo((baselineDep - recentDep) * 60, 1);
      const sev = mapRatioToSeverity(baselineDep - recentDep, Math.max(0.25, baselineDep * 0.45));
      signals.push({
        intersectionId: inp.intersectionId,
        category: 'LOW_DISCHARGE_RATE',
        severity: sev,
        measuredValue: roundTo(recentDep * 60, 1),
        expectedValue: roundTo(baselineDep * 60, 1),
        deviationMagnitude: devMin,
        unit: 'veh/min',
        confidence: computeStatConfidence(n, (baselineDep - recentDep) / Math.max(0.2, baselineDep)),
        explanation: `Discharge dropped to ${roundTo(recentDep * 60, 1)} veh/min despite ${inp.currentQueue} queued vehicles (expected ${roundTo(baselineDep * 60, 1)} veh/min).`,
      });
    }
  }

  // 6. UNEXPECTED_WAIT_TIME
  const expectedWait = Math.max(18, 20 + profile.waitBoostSec);
  if (inp.maxWaitTime >= expectedWait + 16 || (inp.averageWaitTime >= expectedWait && inp.currentQueue >= 10)) {
    if (inp.emergencyActive || inp.spillbackHoldActive) {
      suppressedCount += 1;
    } else {
      const measuredW = Math.max(inp.maxWaitTime, inp.averageWaitTime);
      const sev = mapRatioToSeverity(measuredW - expectedWait, 18);
      signals.push({
        intersectionId: inp.intersectionId,
        category: 'UNEXPECTED_WAIT_TIME',
        severity: sev,
        measuredValue: measuredW,
        expectedValue: expectedWait,
        deviationMagnitude: Math.max(1, measuredW - expectedWait),
        unit: 's',
        confidence: computeStatConfidence(n, (measuredW - expectedWait) / 15),
        explanation: `Peak waiting time (${measuredW}s) exceeded ${entry.arrivalRateLevel} threshold (${expectedWait}s).`,
      });
    }
  }

  // 7. DENSITY_SPIKE
  const minDensTrigger = entry.arrivalRateLevel === 'rush_hour' || entry.arrivalRateLevel === 'incident' ? 78 : 60;
  const densDev = inp.maxDensity - baselineDensity;
  if (densDev >= 24 && inp.maxDensity >= minDensTrigger) {
    if ((platoonExempt && inp.maxDensity < 85) || (inp.emergencyActive && inp.maxDensity < 88)) {
      suppressedCount += 1;
    } else {
      const sev = mapRatioToSeverity(densDev, 22);
      signals.push({
        intersectionId: inp.intersectionId,
        category: 'DENSITY_SPIKE',
        severity: sev,
        measuredValue: inp.maxDensity,
        expectedValue: Math.round(baselineDensity),
        deviationMagnitude: Math.round(densDev),
        unit: '%',
        confidence: computeStatConfidence(n, densDev / 25),
        explanation: `Approach density spiked to ${inp.maxDensity}% above expected ${Math.round(baselineDensity)}% baseline.`,
      });
    }
  }

  // 8. SPILLBACK_RISK
  const spillbackTriggered =
    inp.downstreamCapacityStatus === 'SATURATED' ||
    inp.downstreamSpillbackRisk === 'CRITICAL' ||
    inp.downstreamOccupancyPct >= 82 ||
    (entry.predictedSpillbackRisk === 'CRITICAL' && inp.downstreamOccupancyPct >= 75);
  if (spillbackTriggered) {
    if (spillbackManaged || (inp.emergencyActive && inp.downstreamOccupancyPct < 90)) {
      suppressedCount += 1;
    } else {
      const sev: AnomalySeverity =
        inp.downstreamOccupancyPct >= 90 || inp.downstreamSpillbackRisk === 'CRITICAL'
          ? 'CRITICAL'
          : 'HIGH';
      signals.push({
        intersectionId: inp.intersectionId,
        category: 'SPILLBACK_RISK',
        severity: sev,
        measuredValue: inp.downstreamOccupancyPct,
        expectedValue: 75,
        deviationMagnitude: Math.max(1, inp.downstreamOccupancyPct - 75),
        unit: '% occ',
        confidence: 0.9,
        explanation: `Downstream link occupancy at ${inp.downstreamOccupancyPct}% (${inp.downstreamCapacityStatus}) poses spillback blockage risk.`,
      });
    }
  }

  // 9. UNEXPECTED_FLOW_DROP
  if (
    entry.arrivalRateLevel !== 'light' &&
    baselineArr >= 0.45 &&
    recentArr <= baselineArr * 0.25 &&
    recentArr <= 0.15 &&
    recentDep <= 0.25 &&
    inp.currentQueue >= 6
  ) {
    if (inp.emergencyActive || inp.spillbackHoldActive) {
      suppressedCount += 1;
    } else {
      const sev = mapRatioToSeverity(baselineArr - recentArr, Math.max(0.3, baselineArr * 0.5));
      signals.push({
        intersectionId: inp.intersectionId,
        category: 'UNEXPECTED_FLOW_DROP',
        severity: sev,
        measuredValue: roundTo((recentArr + recentDep) * 30, 1),
        expectedValue: roundTo((baselineArr + baselineDep) * 30, 1),
        deviationMagnitude: roundTo(((baselineArr + baselineDep) - (recentArr + recentDep)) * 30, 1),
        unit: 'veh/min',
        confidence: computeStatConfidence(n, (baselineArr - recentArr) / Math.max(0.2, baselineArr)),
        explanation: `Corridor flow collapsed unexpectedly (inflow ${roundTo(recentArr * 60, 1)}, outflow ${roundTo(recentDep * 60, 1)} veh/min) despite queued demand.`,
      });
    }
  }

  return { signals, suppressedCount };
}

/**
 * Correlates adjacent or multi-node open anomalies into corridor-level events,
 * distinguishing systemic corridor propagation from isolated node glitches.
 */
export function detectCorrelatedCorridorEvents(
  activeAnomalies: DetectedTrafficAnomaly[],
  simSec: number
): CorridorCorrelatedAnomaly[] {
  const byNode = new Map<string, DetectedTrafficAnomaly[]>();
  activeAnomalies.forEach((a) => {
    const list = byNode.get(a.intersectionId) ?? [];
    list.push(a);
    byNode.set(a.intersectionId, list);
  });

  const events: CorridorCorrelatedAnomaly[] = [];
  const findCat = (nodeId: string, cats: AnomalyCategory[]) =>
    (byNode.get(nodeId) ?? []).find((a) => cats.includes(a.category));

  // 1. Adjacent directional corridor propagations
  for (const [upId, downId] of CORRIDOR_ADJACENCY) {
    const upSurge = findCat(upId, ['TRAFFIC_SURGE', 'ABNORMAL_QUEUE_GROWTH']);
    const downGrowth = findCat(downId, ['ABNORMAL_QUEUE_GROWTH', 'DENSITY_SPIKE', 'SPILLBACK_RISK']);
    if (upSurge && downGrowth) {
      events.push({
        corridorEventId: `cevt-cascade-${upId}-${downId}-${upSurge.detectedAtSimSec}`,
        pattern: 'CASCADE_SURGE_PROPAGATION',
        severity: maxSeverity([upSurge.severity, downGrowth.severity]),
        affectedIntersectionIds: [upId, downId],
        relatedAnomalyIds: [upSurge.anomalyId, downGrowth.anomalyId],
        detectedAtSimSec: Math.min(upSurge.detectedAtSimSec, downGrowth.detectedAtSimSec),
        confidence: roundTo(Math.min(upSurge.confidence, downGrowth.confidence), 2),
        explanation: `Upstream ${upSurge.category} at ${upId.toUpperCase()} correlates with downstream ${downGrowth.category} at ${downId.toUpperCase()}.`,
      });
    }

    const downSpill = findCat(downId, ['SPILLBACK_RISK', 'LOW_DISCHARGE_RATE']);
    const upBackpressure = findCat(upId, ['ABNORMAL_QUEUE_GROWTH', 'UNEXPECTED_WAIT_TIME', 'LOW_DISCHARGE_RATE']);
    if (downSpill && upBackpressure) {
      events.push({
        corridorEventId: `cevt-backpressure-${upId}-${downId}-${downSpill.detectedAtSimSec}`,
        pattern: 'UPSTREAM_SPILLBACK_BACKPRESSURE',
        severity: maxSeverity([downSpill.severity, upBackpressure.severity]),
        affectedIntersectionIds: [downId, upId],
        relatedAnomalyIds: [downSpill.anomalyId, upBackpressure.anomalyId],
        detectedAtSimSec: Math.min(downSpill.detectedAtSimSec, upBackpressure.detectedAtSimSec),
        confidence: roundTo((downSpill.confidence + upBackpressure.confidence) / 2, 2),
        explanation: `Downstream ${downSpill.category} at ${downId.toUpperCase()} is propagating congestion back into ${upId.toUpperCase()}.`,
      });
    }
  }

  // 2. Multi-intersection flow collapse
  const flowDrops = activeAnomalies.filter(
    (a) => a.category === 'UNEXPECTED_FLOW_DROP' || a.category === 'LOW_DISCHARGE_RATE'
  );
  const flowNodes = Array.from(new Set(flowDrops.map((a) => a.intersectionId))).sort();
  if (flowNodes.length >= 2) {
    events.push({
      corridorEventId: `cevt-flow-collapse-${flowDrops[0].detectedAtSimSec}`,
      pattern: 'CORRIDOR_FLOW_COLLAPSE',
      severity: maxSeverity(flowDrops.map((a) => a.severity)),
      affectedIntersectionIds: flowNodes,
      relatedAnomalyIds: flowDrops.map((a) => a.anomalyId),
      detectedAtSimSec: Math.min(...flowDrops.map((a) => a.detectedAtSimSec)),
      confidence: roundTo(
        flowDrops.reduce((s, a) => s + a.confidence, 0) / flowDrops.length,
        2
      ),
      explanation: `Synchronized throughput collapse detected across ${flowNodes.length} intersections (${flowNodes.join(', ')}).`,
    });
  }

  // 3. Corridor-wide telemetry / communication outage
  const outageAnoms = activeAnomalies.filter(
    (a) => a.category === 'COMMUNICATION_FAILURE' || a.category === 'TELEMETRY_STALE'
  );
  const outageNodes = Array.from(new Set(outageAnoms.map((a) => a.intersectionId))).sort();
  if (outageNodes.length >= 2) {
    events.push({
      corridorEventId: `cevt-telemetry-outage-${outageAnoms[0].detectedAtSimSec}`,
      pattern: 'CORRIDOR_TELEMETRY_OUTAGE',
      severity: maxSeverity(outageAnoms.map((a) => a.severity)),
      affectedIntersectionIds: outageNodes,
      relatedAnomalyIds: outageAnoms.map((a) => a.anomalyId),
      detectedAtSimSec: Math.min(...outageAnoms.map((a) => a.detectedAtSimSec)),
      confidence: 0.92,
      explanation: `Corridor visibility degraded at ${outageNodes.join(', ')} (T+${simSec}s).`,
    });
  }

  return events
    .sort((a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity] || a.corridorEventId.localeCompare(b.corridorEventId))
    .slice(0, MAX_CORRIDOR_EVENTS);
}

/**
 * Deterministic stateful manager maintaining lifecycle, hysteresis, cooldowns,
 * duplicate suppression, and bounded history across corridor simulation steps.
 */
export class TrafficAnomalyManager {
  private epoch: number = 0;
  private lastSimSecond: number = -1;
  private activeByKey: Map<string, DetectedTrafficAnomaly> = new Map();
  private recentHistory: DetectedTrafficAnomaly[] = [];
  private cooldownUntilByKey: Map<string, number> = new Map();
  private occurrenceCounterByKey: Map<string, number> = new Map();
  private suppressedFalsePositivesCount: number = 0;

  private makeKey(intersectionId: string, category: AnomalyCategory): string {
    return `${intersectionId}::${category}`;
  }

  public reset(nextEpoch: number = 0): void {
    this.epoch = Math.max(0, nextEpoch);
    this.lastSimSecond = -1;
    this.activeByKey.clear();
    this.recentHistory = [];
    this.cooldownUntilByKey.clear();
    this.occurrenceCounterByKey.clear();
    this.suppressedFalsePositivesCount = 0;
  }

  private archiveResolved(item: DetectedTrafficAnomaly, simSec: number, reasonSuffix?: string): void {
    const resolved: DetectedTrafficAnomaly = {
      ...item,
      lifecycleStatus: 'RESOLVED',
      resolvedAtSimSec: simSec,
      lastUpdatedSimSec: simSec,
      explanation: reasonSuffix ? `${item.explanation} [${reasonSuffix}]` : item.explanation,
    };
    this.recentHistory.unshift(resolved);
    if (this.recentHistory.length > MAX_RECENT_HISTORY) {
      this.recentHistory = this.recentHistory.slice(0, MAX_RECENT_HISTORY);
    }
    const key = this.makeKey(item.intersectionId, item.category);
    this.cooldownUntilByKey.set(key, simSec + COOLDOWN_SEC);
    if (this.cooldownUntilByKey.size > MAX_COOLDOWN_ENTRIES) {
      for (const [k, exp] of this.cooldownUntilByKey.entries()) {
        if (exp <= simSec || this.cooldownUntilByKey.size > MAX_COOLDOWN_ENTRIES) {
          this.cooldownUntilByKey.delete(k);
        }
      }
    }
  }

  public evaluate(req: AnomalyEvaluationRequest): CorridorAnomalySnapshot {
    if (req.simulationEpoch > this.epoch) {
      this.reset(req.simulationEpoch);
    }
    const simSec = req.simulationSecond;
    const triggeredByKey = new Map<string, CandidateAnomalySignal>();
    const rejectedReasons: string[] = [];

    for (const entry of req.nodes) {
      const outcome = evaluateNodeAnomalySignals(entry);
      this.suppressedFalsePositivesCount += outcome.suppressedCount;
      for (const sig of outcome.signals) {
        const key = this.makeKey(sig.intersectionId, sig.category);
        triggeredByKey.set(key, sig);
      }
    }

    // Expire stale open anomalies if simulation jumped ahead without refresh
    for (const [key, open] of Array.from(this.activeByKey.entries())) {
      if (simSec - open.lastUpdatedSimSec > STALE_EVENT_EXPIRY_SEC) {
        this.activeByKey.delete(key);
        this.archiveResolved(open, simSec, 'Expired stale');
        rejectedReasons.push(`EXPIRED_STALE_ANOMALY:${open.anomalyId}`);
      }
    }

    // Update or resolve existing open anomalies
    for (const [key, existing] of Array.from(this.activeByKey.entries())) {
      const sig = triggeredByKey.get(key);
      if (sig) {
        triggeredByKey.delete(key);
        const nextConsec = existing.consecutiveTicks + 1;
        this.activeByKey.set(key, {
          ...existing,
          severity: maxSeverity([existing.severity, sig.severity]),
          lastUpdatedSimSec: simSec,
          measuredValue: sig.measuredValue,
          expectedValue: sig.expectedValue,
          deviationMagnitude: sig.deviationMagnitude,
          confidence: sig.confidence,
          explanation: sig.explanation,
          lifecycleStatus: nextConsec >= 2 ? 'ACTIVE' : existing.lifecycleStatus,
          consecutiveTicks: nextConsec,
          cleanTicks: 0,
          suppressedDuplicates: existing.suppressedDuplicates + 1,
        });
      } else {
        const nextClean = existing.cleanTicks + 1;
        if (nextClean >= RESOLVE_HYSTERESIS_TICKS) {
          this.activeByKey.delete(key);
          this.archiveResolved(existing, simSec);
        } else {
          this.activeByKey.set(key, {
            ...existing,
            lastUpdatedSimSec: simSec,
            lifecycleStatus: 'RESOLVING',
            cleanTicks: nextClean,
          });
        }
      }
    }

    // Admit newly detected anomalies respecting cooldown periods
    for (const [key, sig] of triggeredByKey.entries()) {
      const cooldownUntil = this.cooldownUntilByKey.get(key) ?? -1;
      if (simSec < cooldownUntil) {
        this.suppressedFalsePositivesCount += 1;
        continue;
      }
      const occ = (this.occurrenceCounterByKey.get(key) ?? 0) + 1;
      this.occurrenceCounterByKey.set(key, occ);
      const anomalyId = `anom-e${this.epoch}-${sig.intersectionId}-${sig.category.toLowerCase()}-c${occ}`;
      this.activeByKey.set(key, {
        anomalyId,
        intersectionId: sig.intersectionId,
        category: sig.category,
        severity: sig.severity,
        detectedAtSimSec: simSec,
        lastUpdatedSimSec: simSec,
        resolvedAtSimSec: null,
        measuredValue: sig.measuredValue,
        expectedValue: sig.expectedValue,
        deviationMagnitude: sig.deviationMagnitude,
        unit: sig.unit,
        confidence: sig.confidence,
        explanation: sig.explanation,
        lifecycleStatus: 'DETECTED',
        consecutiveTicks: 1,
        cleanTicks: 0,
        suppressedDuplicates: 0,
      });
    }

    this.lastSimSecond = Math.max(this.lastSimSecond, simSec);

    const activeList = Array.from(this.activeByKey.values()).sort(
      (a, b) =>
        SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity] ||
        a.detectedAtSimSec - b.detectedAtSimSec ||
        a.anomalyId.localeCompare(b.anomalyId)
    );

    const severityDistribution: Record<AnomalySeverity, number> = {
      LOW: 0,
      MEDIUM: 0,
      HIGH: 0,
      CRITICAL: 0,
    };
    activeList.forEach((a) => {
      severityDistribution[a.severity] += 1;
    });

    const corridorEvents = detectCorrelatedCorridorEvents(activeList, simSec);

    return {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: this.epoch,
      simulationSecond: simSec,
      strategyVersion: req.strategyVersion,
      requestId: req.requestId,
      authoritativeAuthority: 'advisory_only',
      source: 'local',
      syncStatus: 'fallback_local',
      lastBackendSyncSimSec: null,
      lastAcceptedRequestId: null,
      staleRejections: 0,
      duplicateRejections: 0,
      suppressedFalsePositivesCount: this.suppressedFalsePositivesCount,
      activeCount: activeList.length,
      severityDistribution,
      activeAnomalies: activeList,
      recentHistory: this.recentHistory.map((r) => ({ ...r })),
      corridorEvents,
      rejectedReasons,
      lastError: null,
    };
  }
}

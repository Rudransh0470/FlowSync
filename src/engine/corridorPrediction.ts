import {
  AdvancedCorridorHorizonForecast,
  AdvancedCorridorPredictionNodeInput,
  AdvancedCorridorPredictionRequest,
  AdvancedCorridorPredictionResponse,
  AdvancedIntersectionPrediction,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  CorridorCongestionTrend,
  ForecastRiskLevel,
  PredictionFactor,
  SpillbackRiskLevel,
  TelemetryFreshnessStatus,
} from '../types/traffic';
import { classifyForecastRisk, maxRiskLevel } from './predictionEngine';

const MAX_QUEUE_CAPACITY = 120;
const NOMINAL_CORRIDOR_QUEUE_SCALE = 80;
const DAMPING_DECAY_K = 0.008;
const EMA_ALPHA = 0.25;
export const MAX_TELEMETRY_STALE_AGE_SEC = 5;

export const STAGE_7_1_ALGORITHM =
  'Deterministic Corridor Telemetry + Platoon + Spillback Multi-Horizon Predictor (No ML)';

const SPILLBACK_SEVERITY_ORDER: Record<SpillbackRiskLevel, number> = {
  NONE: 0,
  UNKNOWN: 1,
  ELEVATED: 2,
  HIGH: 3,
  CRITICAL: 4,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

function roundHalfUpInt(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const r = Math.round(value);
  return r === 0 ? 0 : r;
}

function computeOlsSlope(values: number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - meanX;
    num += dx * (values[i] - meanY);
    den += dx * dx;
  }
  return den > 0 ? num / den : 0;
}

function computeEma(values: number[], alpha: number): number {
  if (values.length === 0) return 0;
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = alpha * values[i] + (1 - alpha) * ema;
  }
  return ema;
}

function horizonDamping(horizonSec: number): number {
  const kh = DAMPING_DECAY_K * horizonSec;
  return kh > 0 ? (1 - Math.exp(-kh)) / kh : 1;
}

export function maxSpillbackRisk(levels: SpillbackRiskLevel[]): SpillbackRiskLevel {
  let highest: SpillbackRiskLevel = 'NONE';
  for (const level of levels) {
    if (SPILLBACK_SEVERITY_ORDER[level] > SPILLBACK_SEVERITY_ORDER[highest]) {
      highest = level;
    }
  }
  return highest;
}

function escalateCongestionForSpillback(
  baseRisk: ForecastRiskLevel,
  spillbackRisk: SpillbackRiskLevel
): ForecastRiskLevel {
  if (spillbackRisk === 'CRITICAL') {
    return maxRiskLevel([baseRisk, 'HIGH']);
  }
  if (spillbackRisk === 'HIGH') {
    return maxRiskLevel([baseRisk, 'MEDIUM']);
  }
  return baseRisk;
}

export function classifyHorizonSpillbackRisk(
  predictedDensityPct: number,
  predictedQueue: number,
  downstreamOccupancyPct: number,
  effectiveInboundQueue: number
): SpillbackRiskLevel {
  if (
    predictedDensityPct >= 85 ||
    predictedQueue >= 68 ||
    (downstreamOccupancyPct >= 85 && predictedQueue >= 30)
  ) {
    return 'CRITICAL';
  }
  if (
    predictedDensityPct >= 65 ||
    predictedQueue >= 48 ||
    downstreamOccupancyPct >= 75
  ) {
    return 'HIGH';
  }
  if (
    predictedDensityPct >= 45 ||
    predictedQueue >= 26 ||
    (effectiveInboundQueue >= 4 && predictedQueue >= 18)
  ) {
    return 'ELEVATED';
  }
  return 'NONE';
}

/**
 * Pure deterministic Stage 7.1 single-intersection advanced corridor prediction.
 * Integrates rolling telemetry, Stage 5.1 comm freshness, Stage 5.2 platoons & transit,
 * Stage 5.3 green-wave coordination, Stage 5.4 spillback/capacity throttling, and
 * Stage 6 emergency preemption status. Strictly advisory (never alters signals).
 */
export function computeAdvancedIntersectionPrediction(
  input: AdvancedCorridorPredictionNodeInput
): AdvancedIntersectionPrediction {
  const history = input.history ?? [];
  const n = history.length;

  const rawAge =
    input.lastTelemetrySecond !== null && Number.isFinite(input.lastTelemetrySecond)
      ? Math.max(0, input.simulationSecond - input.lastTelemetrySecond)
      : null;

  const effectiveCommAge =
    input.nodeTelemetryAgeSec !== null && Number.isFinite(input.nodeTelemetryAgeSec)
      ? Math.max(0, input.nodeTelemetryAgeSec)
      : rawAge;

  const telemetryAgeSec = effectiveCommAge !== null ? effectiveCommAge : rawAge;

  const telemetryMissing = n === 0 || input.lastTelemetrySecond === null;
  const telemetryStale =
    !telemetryMissing &&
    ((telemetryAgeSec !== null && telemetryAgeSec > MAX_TELEMETRY_STALE_AGE_SEC) ||
      !input.commAvailable ||
      !input.nodeTelemetryFresh);

  const telemetryStatus: TelemetryFreshnessStatus = telemetryMissing
    ? 'missing'
    : telemetryStale
    ? 'stale'
    : 'fresh';

  const freshnessWeight = telemetryMissing
    ? 0.35
    : telemetryStale
    ? clamp(1 - Math.max(0, (telemetryAgeSec ?? MAX_TELEMETRY_STALE_AGE_SEC) - MAX_TELEMETRY_STALE_AGE_SEC) / 20, 0.35, 0.85)
    : 1.0;

  const arrivalSeries = history.map((s) => s.arrivals);
  const departureSeries = history.map((s) => s.departures);
  const queueSeries = history.map((s) => s.totalQueued);

  const avgArrPerSec = n > 0 ? arrivalSeries.reduce((a, b) => a + b, 0) / n : 0;
  const avgDepPerSec = n > 0 ? departureSeries.reduce((a, b) => a + b, 0) / n : 0;

  const emaArrPerSec = n > 0 ? computeEma(arrivalSeries, EMA_ALPHA) : 0;
  const emaDepPerSec = n > 0 ? computeEma(departureSeries, EMA_ALPHA) : 0;
  const emaNetPerSec = emaArrPerSec - emaDepPerSec;

  const queueSlopePerSec = computeOlsSlope(queueSeries);

  const recentWindow = history.slice(-Math.min(6, n));
  const recentArrPerSec =
    recentWindow.length > 0
      ? recentWindow.reduce((sum, s) => sum + s.arrivals, 0) / recentWindow.length
      : 0;
  const baselineArr =
    n > 6 ? computeEma(arrivalSeries.slice(0, -6), EMA_ALPHA) : avgArrPerSec;
  const surgeExcessPerSec =
    recentWindow.length >= 3 && recentArrPerSec > baselineArr * 1.25
      ? Math.max(0, recentArrPerSec - emaArrPerSec)
      : 0;

  // Empirical service discharge capacity adjusted for downstream spillback, green wave, and preemption
  const observedServiceSec =
    n >= 4 && (emaDepPerSec > 0.05 || input.currentQueue >= 4)
      ? Math.max(0.25, emaDepPerSec)
      : 0.50;

  const downstreamThrottle =
    input.spillbackHoldActive ||
    input.downstreamCapacityStatus === 'SATURATED' ||
    input.downstreamSpillbackRisk === 'CRITICAL' ||
    input.downstreamOccupancyPct >= 85
      ? 0.62
      : input.downstreamCapacityStatus === 'RECOVERING' ||
        input.downstreamCapacityStatus === 'CONSTRAINED' ||
        input.downstreamSpillbackRisk === 'HIGH' ||
        input.downstreamOccupancyPct >= 65
      ? 0.78
      : 1.0;

  const greenWaveBoost =
    input.greenWaveActiveForNode && downstreamThrottle === 1.0 ? 1.08 : 1.0;
  const emergencyFactor = input.emergencyActive ? 0.92 : 1.0;

  const effectiveDischargeSec = clamp(
    observedServiceSec * downstreamThrottle * greenWaveBoost * emergencyFactor,
    0.15,
    1.25
  );

  // Corridor vehicle demand combining local inflows, short-window surges, and tracked platoon transit
  const effectiveInboundQueue = Math.max(
    0,
    Math.max(input.inboundPlatoonVehicles, input.inboundTransitVehicles)
  );

  const localDemandSec =
    n >= 4
      ? emaArrPerSec + 0.35 * surgeExcessPerSec * freshnessWeight
      : n > 0
      ? avgArrPerSec
      : 0.25;

  const warmupFactor = n >= 4 ? 1.0 : n / 4;
  let rawNetRateSec =
    (0.60 * (localDemandSec - effectiveDischargeSec) + 0.40 * queueSlopePerSec) *
    warmupFactor;

  if (downstreamThrottle <= 0.62 && rawNetRateSec < 0.05) {
    rawNetRateSec += 0.12;
  }
  const effectiveNetRateSec = clamp(rawNetRateSec, -1.5, 2.2);

  const upstreamSpillSlope = Math.max(0, input.upstreamQueueSlopePerSec);
  const backlogPenalty =
    downstreamThrottle < 0.85 ? roundHalfUpInt((1 - downstreamThrottle) * 28) : 0;

  const buildHorizon = (horizonSec: 30 | 60 | 120): AdvancedCorridorHorizonForecast => {
    const damping = horizonDamping(horizonSec);
    const platoonWeight = horizonSec === 30 ? 0.55 : horizonSec === 60 ? 0.35 : 0.15;
    const inboundDemandWeight = horizonSec === 30 ? 0.85 : 1.0;
    const upstreamSpillWeight = horizonSec === 30 ? 0.05 : horizonSec === 60 ? 0.15 : 0.25;

    const rawProjectedQueue =
      input.currentQueue +
      effectiveNetRateSec * horizonSec * damping +
      effectiveInboundQueue * platoonWeight +
      upstreamSpillSlope * horizonSec * upstreamSpillWeight;

    const predictedQueueLength = clamp(roundHalfUpInt(rawProjectedQueue), 0, MAX_QUEUE_CAPACITY);
    const queueChangeFromCurrent = predictedQueueLength - input.currentQueue;
    const predictedDensityPct = clamp(
      roundHalfUpInt((predictedQueueLength / NOMINAL_CORRIDOR_QUEUE_SCALE) * 100),
      0,
      100
    );

    const estimatedVehicleDemand = Math.max(
      0,
      roundHalfUpInt(
        localDemandSec * horizonSec * damping +
          effectiveInboundQueue * inboundDemandWeight +
          upstreamSpillSlope * 0.20 * horizonSec
      )
    );
    const estimatedDischargeCapacity = Math.max(
      1,
      roundHalfUpInt(effectiveDischargeSec * horizonSec * damping)
    );

    const queueWaitDelta =
      queueChangeFromCurrent >= 0
        ? queueChangeFromCurrent * 0.95
        : queueChangeFromCurrent * 0.45;
    const predictedWaitTimeSec = clamp(
      roundHalfUpInt(
        input.averageWaitTime + queueWaitDelta * 0.75 + backlogPenalty * (horizonSec / 120)
      ),
      0,
      240
    );

    const predictedSpillbackRisk = classifyHorizonSpillbackRisk(
      predictedDensityPct,
      predictedQueueLength,
      input.downstreamOccupancyPct,
      effectiveInboundQueue
    );

    const rawRisk = classifyForecastRisk(
      predictedQueueLength,
      Math.max(input.maxDensity, predictedDensityPct),
      Math.max(input.maxWaitTime, predictedWaitTimeSec),
      effectiveNetRateSec,
      horizonSec
    );
    const predictedCongestionLevel = escalateCongestionForSpillback(
      rawRisk,
      predictedSpillbackRisk
    );

    return {
      horizonSec,
      predictedQueueLength,
      queueChangeFromCurrent,
      predictedDensityPct,
      predictedCongestionLevel,
      estimatedVehicleDemand,
      estimatedDischargeCapacity,
      predictedSpillbackRisk,
      predictedWaitTimeSec,
    };
  };

  const h30 = buildHorizon(30);
  const h60 = buildHorizon(60);
  const h120 = buildHorizon(120);

  const delta120 = h120.predictedQueueLength - input.currentQueue;
  let congestionTrend: CorridorCongestionTrend = 'stable';
  if (effectiveNetRateSec >= 0.04 || delta120 >= 3) {
    congestionTrend = 'increasing';
  } else if (effectiveNetRateSec <= -0.04 || delta120 <= -3) {
    congestionTrend = 'decreasing';
  }

  // Deterministic flow residual confidence modulated by telemetry freshness and sample depth
  let residualSqSum = 0;
  let residualCount = 0;
  for (let i = 1; i < n; i++) {
    const stepDelta = history[i].totalQueued - history[i - 1].totalQueued;
    const diff = stepDelta - emaNetPerSec;
    residualSqSum += diff * diff;
    residualCount += 1;
  }
  const residualStd = residualCount > 0 ? Math.sqrt(residualSqSum / residualCount) : 1.0;
  const historyCoverage = clamp(n / 20, 0, 1);
  const stabilityScore = 1 / (1 + residualStd / 1.5);
  const rawConfidence =
    (0.28 + 0.42 * historyCoverage + 0.25 * stabilityScore) * freshnessWeight;
  const confidence = telemetryMissing ? 0.2 : clamp(roundTo(rawConfidence, 2), 0.15, 0.95);

  const currentBaseRisk = classifyForecastRisk(
    input.currentQueue,
    input.maxDensity,
    input.maxWaitTime,
    effectiveNetRateSec
  );
  const predictedCongestionLevel = maxRiskLevel([
    currentBaseRisk,
    h30.predictedCongestionLevel,
    h60.predictedCongestionLevel,
    h120.predictedCongestionLevel,
  ]);
  const predictedSpillbackRisk = maxSpillbackRisk([
    h30.predictedSpillbackRisk,
    h60.predictedSpillbackRisk,
    h120.predictedSpillbackRisk,
  ]);

  const estimatedDemandPerMin = roundTo(
    (localDemandSec + (effectiveInboundQueue > 0 ? (effectiveInboundQueue / 30) * 0.55 : 0)) * 60,
    1
  );
  const estimatedDischargeCapacityPerMin = roundTo(effectiveDischargeSec * 60, 1);

  const factors: PredictionFactor[] = [];
  if (telemetryMissing) {
    factors.push({
      code: 'TELEMETRY_MISSING',
      label: 'Telemetry Missing — Cold-Start Baseline',
      impact: 'neutral',
      detail: 'No historical telemetry samples available; conservative fallback forecast active.',
    });
  } else if (telemetryStale) {
    factors.push({
      code: 'TELEMETRY_STALE',
      label: 'Stale Corridor Telemetry',
      impact: 'neutral',
      detail: `Latest sample age (${telemetryAgeSec ?? '?'}s) or comm link degradation lowered confidence to ${Math.round(confidence * 100)}%.`,
    });
  }

  if (n > 0 && n < 5) {
    factors.push({
      code: 'WARMUP_WINDOW',
      label: 'Telemetry Window Warming Up',
      impact: 'neutral',
      detail: `Collected ${n}s of rolling telemetry (target >= 20s for steady baseline).`,
    });
  }

  if (downstreamThrottle < 1.0) {
    factors.push({
      code: 'DOWNSTREAM_SPILLBACK_THROTTLE',
      label: 'Downstream Spillback Resistance',
      impact: 'increasing',
      detail: `Downstream status ${input.downstreamCapacityStatus} (${input.downstreamOccupancyPct}% occupancy) reduces effective discharge to ${estimatedDischargeCapacityPerMin} veh/min.`,
    });
  }

  if (effectiveInboundQueue >= 2) {
    factors.push({
      code: 'PLATOON_INBOUND_DEMAND',
      label: 'Inbound Corridor Platoons / Transit',
      impact: 'increasing',
      detail: `${effectiveInboundQueue} tracked corridor vehicles approaching within downstream horizon.`,
    });
  }

  if (surgeExcessPerSec >= 0.08) {
    factors.push({
      code: 'DEMAND_SPIKE',
      label: 'Short-Window Arrival Surge',
      impact: 'increasing',
      detail: `Recent 6s arrival spike raises demand to ${estimatedDemandPerMin} veh/min.`,
    });
  }

  if (input.greenWaveActiveForNode && downstreamThrottle === 1.0) {
    factors.push({
      code: 'GREEN_WAVE_PROGRESSION',
      label: 'Green-Wave Progression Active',
      impact: 'decreasing',
      detail: `Coordinated green-wave window supports ${estimatedDischargeCapacityPerMin} veh/min discharge.`,
    });
  }

  if (input.emergencyActive) {
    factors.push({
      code: 'EMERGENCY_PREEMPTION',
      label: 'Emergency Preemption Active',
      impact: 'neutral',
      detail: 'Stage 6 emergency priority shifts clearance capacity to the emergency axis.',
    });
  }

  if (factors.length === 0) {
    factors.push({
      code: 'STEADY_CORRIDOR_FLOW',
      label: 'Balanced Corridor Demand & Capacity',
      impact: congestionTrend === 'decreasing' ? 'decreasing' : congestionTrend === 'increasing' ? 'increasing' : 'neutral',
      detail: `Demand ${estimatedDemandPerMin} veh/min vs capacity ${estimatedDischargeCapacityPerMin} veh/min.`,
    });
  }

  const summary = `${input.intersectionId.toUpperCase()} ${predictedCongestionLevel} (${congestionTrend}): Q ${input.currentQueue} -> ${h30.predictedQueueLength} (30s), ${h60.predictedQueueLength} (60s), ${h120.predictedQueueLength} (120s) | Spillback ${predictedSpillbackRisk} | Conf ${Math.round(confidence * 100)}%`;

  return {
    intersectionId: input.intersectionId,
    generatedAtSimSec: input.simulationSecond,
    source: 'local',
    telemetryStatus,
    telemetryAgeSec,
    windowSamples: n,
    currentQueueLength: input.currentQueue,
    currentDensityPct: input.maxDensity,
    currentAverageWaitSec: input.averageWaitTime,
    estimatedDemandPerMin,
    estimatedDischargeCapacityPerMin,
    congestionTrend,
    predictedCongestionLevel,
    predictedSpillbackRisk,
    predictedWaitTimeSec: h60.predictedWaitTimeSec,
    confidence,
    inboundPlatoonVehicles: effectiveInboundQueue,
    downstreamOccupancyPct: input.downstreamOccupancyPct,
    greenWaveBoostActive: input.greenWaveActiveForNode && downstreamThrottle === 1.0,
    spillbackThrottleActive: downstreamThrottle < 1.0,
    emergencyPreemptionActive: input.emergencyActive,
    horizons: {
      30: h30,
      60: h60,
      120: h120,
    },
    factors,
    summary,
  };
}

/**
 * Pure deterministic Stage 7.1 corridor-wide multi-intersection prediction aggregator.
 */
export function computeAdvancedCorridorPrediction(
  req: AdvancedCorridorPredictionRequest
): AdvancedCorridorPredictionResponse {
  const nodePredictions: Record<string, AdvancedIntersectionPrediction> = {};
  const staleNodeIds: string[] = [];
  const missingNodeIds: string[] = [];
  const rejectedReasons: string[] = [];

  for (const nodeInput of req.intersections) {
    const pred = computeAdvancedIntersectionPrediction(nodeInput);
    nodePredictions[nodeInput.intersectionId] = pred;
    if (pred.telemetryStatus === 'stale') {
      staleNodeIds.push(nodeInput.intersectionId);
      rejectedReasons.push(`STALE_TELEMETRY:${nodeInput.intersectionId}`);
    } else if (pred.telemetryStatus === 'missing') {
      missingNodeIds.push(nodeInput.intersectionId);
      rejectedReasons.push(`MISSING_TELEMETRY:${nodeInput.intersectionId}`);
    }
  }

  const allPreds = Object.values(nodePredictions);
  const totalCurrentQueue = allPreds.reduce((s, p) => s + p.currentQueueLength, 0);
  const predictedTotalQueue30s = allPreds.reduce((s, p) => s + p.horizons[30].predictedQueueLength, 0);
  const predictedTotalQueue60s = allPreds.reduce((s, p) => s + p.horizons[60].predictedQueueLength, 0);
  const predictedTotalQueue120s = allPreds.reduce((s, p) => s + p.horizons[120].predictedQueueLength, 0);

  const corridorCongestionLevel = maxRiskLevel(
    allPreds.map((p) => p.predictedCongestionLevel)
  );
  const corridorSpillbackRisk = maxSpillbackRisk(
    allPreds.map((p) => p.predictedSpillbackRisk)
  );

  const avgConf =
    allPreds.length > 0
      ? roundTo(allPreds.reduce((s, p) => s + p.confidence, 0) / allPreds.length, 2)
      : 0.2;

  const netDelta120 = predictedTotalQueue120s - totalCurrentQueue;
  const corridorTrend: CorridorCongestionTrend =
    netDelta120 >= 6 ? 'increasing' : netDelta120 <= -6 ? 'decreasing' : 'stable';

  const riskRank: Record<ForecastRiskLevel, number> = {
    LOW: 0,
    MEDIUM: 1,
    HIGH: 2,
    CRITICAL: 3,
  };
  let highestRiskIntersectionId: string | null = null;
  let bestScore = -1;
  for (const pred of allPreds) {
    const score = riskRank[pred.predictedCongestionLevel] * 1000 + pred.horizons[60].predictedQueueLength;
    if (score > bestScore) {
      bestScore = score;
      highestRiskIntersectionId = pred.intersectionId;
    }
  }

  return {
    schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
    simulationEpoch: req.simulationEpoch,
    simulationSecond: req.simulationSecond,
    strategyVersion: req.strategyVersion,
    requestId: req.requestId,
    authoritativeAuthority: 'advisory_only',
    source: 'local',
    algorithm: STAGE_7_1_ALGORITHM,
    staleNodeIds,
    missingNodeIds,
    rejectedReasons,
    totalCurrentQueue,
    predictedTotalQueue30s,
    predictedTotalQueue60s,
    predictedTotalQueue120s,
    corridorCongestionLevel,
    corridorSpillbackRisk,
    corridorTrend,
    averageConfidence: avgConf,
    highestRiskIntersectionId,
    nodePredictions,
  };
}

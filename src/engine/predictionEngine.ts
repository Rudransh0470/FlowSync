import {
  CongestionForecast,
  ForecastRiskLevel,
  HorizonPrediction,
  PredictionFactor,
  QueueTrend,
  TrafficTelemetrySample,
} from '../types/traffic';

const MAX_QUEUE_CAPACITY = 120;
const DAMPING_DECAY_K = 0.008;
const EMA_ALPHA = 0.25;

export interface PredictionInputs {
  intersectionId: string;
  simulationSecond: number;
  currentQueue: number;
  maxDensity: number;
  averageWaitTime: number;
  maxWaitTime: number;
  history: TrafficTelemetrySample[];
  upstreamArrivingSoon?: number;
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function computeOlsSlope(values: number[]): number {
  const n = values.length;
  if (n < 2) return 0;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += values[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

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

export function classifyForecastRisk(
  queueCount: number,
  densityPct: number,
  maxWaitSec: number,
  netGrowthPerSec: number,
  horizonSec?: number
): ForecastRiskLevel {
  if (queueCount >= 36 || densityPct >= 85 || maxWaitSec >= 55) {
    return 'CRITICAL';
  }
  if (
    queueCount >= 22 ||
    densityPct >= 62 ||
    maxWaitSec >= 38 ||
    (netGrowthPerSec >= 0.2 && queueCount >= (horizonSec && horizonSec >= 60 ? 18 : 16))
  ) {
    return 'HIGH';
  }
  if (
    queueCount >= 10 ||
    densityPct >= 35 ||
    maxWaitSec >= 22 ||
    (netGrowthPerSec >= 0.08 && queueCount >= 8)
  ) {
    return 'MEDIUM';
  }
  return 'LOW';
}

const RISK_SEVERITY_ORDER: Record<ForecastRiskLevel, number> = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
  CRITICAL: 3,
};

export function maxRiskLevel(levels: ForecastRiskLevel[]): ForecastRiskLevel {
  let highest: ForecastRiskLevel = 'LOW';
  for (const level of levels) {
    if (RISK_SEVERITY_ORDER[level] > RISK_SEVERITY_ORDER[highest]) {
      highest = level;
    }
  }
  return highest;
}

/**
 * Pure deterministic, explainable predictive congestion computation.
 * Uses rolling EMA arrival/departure rates, OLS queue slope, surge detection,
 * and damped multi-horizon projection for 30s, 60s, and 120s.
 * Never mutates signal states or uses unseeded randomness.
 */
export function computeDeterministicForecast(inputs: PredictionInputs): CongestionForecast {
  const {
    intersectionId,
    simulationSecond,
    currentQueue,
    maxDensity,
    averageWaitTime,
    maxWaitTime,
    history,
    upstreamArrivingSoon = 0,
  } = inputs;

  const n = history.length;
  const arrivalSeries = history.map((s) => s.arrivals);
  const departureSeries = history.map((s) => s.departures);
  const queueSeries = history.map((s) => s.totalQueued);

  const avgArrPerSec = n > 0 ? arrivalSeries.reduce((a, b) => a + b, 0) / n : 0;
  const avgDepPerSec = n > 0 ? departureSeries.reduce((a, b) => a + b, 0) / n : 0;

  const emaArrPerSec = n > 0 ? computeEma(arrivalSeries, EMA_ALPHA) : 0;
  const emaDepPerSec = n > 0 ? computeEma(departureSeries, EMA_ALPHA) : 0;
  const emaNetPerSec = emaArrPerSec - emaDepPerSec;

  const queueSlopePerSec = computeOlsSlope(queueSeries);

  // Recent 6s surge window compared against baseline EMA arrival rate
  const recentWindow = history.slice(-Math.min(6, n));
  const recentArrPerSec =
    recentWindow.length > 0
      ? recentWindow.reduce((sum, s) => sum + s.arrivals, 0) / recentWindow.length
      : 0;
  const baselineArr = n > 6 ? computeEma(history.slice(0, -6).map((s) => s.arrivals), EMA_ALPHA) : avgArrPerSec;
  const surgeExcessPerSec = recentWindow.length >= 3 && recentArrPerSec > baselineArr * 1.25
    ? Math.max(0, recentArrPerSec - emaArrPerSec)
    : 0;

  // Cold-start weighting prevents noisy swings before rolling baseline establishes
  let blendedRatePerSec: number;
  if (n >= 4) {
    blendedRatePerSec = 0.55 * emaNetPerSec + 0.45 * queueSlopePerSec + 0.35 * surgeExcessPerSec;
  } else if (n > 0) {
    const warmupWeight = n / 4;
    blendedRatePerSec = (0.5 * (avgArrPerSec - avgDepPerSec) + 0.5 * queueSlopePerSec) * warmupWeight;
  } else {
    blendedRatePerSec = 0;
  }

  // Clamp extreme synthetic spikes to physically plausible net per-second intersection buildup/drain
  blendedRatePerSec = clamp(blendedRatePerSec, -1.5, 2.0);

  const buildHorizon = (horizonSec: 30 | 60 | 120): HorizonPrediction => {
    const damping = horizonDamping(horizonSec);
    // Immediate upstream corridor platoons predominantly affect the 30s horizon
    const corridorHint = horizonSec === 30 ? upstreamArrivingSoon * 0.5 : horizonSec === 60 ? upstreamArrivingSoon * 0.25 : 0;
    const rawProjected = currentQueue + blendedRatePerSec * horizonSec * damping + corridorHint;
    const predictedQueue = clamp(Math.round(rawProjected), 0, MAX_QUEUE_CAPACITY);
    const deltaFromCurrent = predictedQueue - currentQueue;
    const predictedDensity = clamp(Math.round((predictedQueue / 80) * 100), 0, 100);
    const projectedWait = Math.max(0, Math.round(maxWaitTime + (deltaFromCurrent > 0 ? deltaFromCurrent * 0.8 : deltaFromCurrent * 0.4)));
    const riskLevel = classifyForecastRisk(predictedQueue, Math.max(maxDensity, predictedDensity), projectedWait, blendedRatePerSec, horizonSec);

    return {
      horizonSec,
      predictedQueue,
      deltaFromCurrent,
      predictedDensity,
      riskLevel,
    };
  };

  const h30 = buildHorizon(30);
  const h60 = buildHorizon(60);
  const h120 = buildHorizon(120);

  // Determine overall trend
  const delta120 = h120.predictedQueue - currentQueue;
  let trend: QueueTrend = 'STABLE';
  if (blendedRatePerSec >= 0.04 || delta120 >= 3) {
    trend = 'GROWING';
  } else if (blendedRatePerSec <= -0.04 || delta120 <= -3) {
    trend = 'DECREASING';
  }

  // Compute flow residual stability for deterministic confidence scoring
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
  const confidence = clamp(roundTo(0.3 + 0.4 * historyCoverage + 0.25 * stabilityScore, 2), 0.25, 0.95);

  // Overall intersection forecast risk across current & near/mid horizons
  const currentRisk = classifyForecastRisk(currentQueue, maxDensity, maxWaitTime, blendedRatePerSec);
  const riskLevel = maxRiskLevel([currentRisk, h30.riskLevel, h60.riskLevel, h120.riskLevel]);

  // Explainable factor breakdown
  const arrivalRatePerMin = roundTo(emaArrPerSec * 60, 1);
  const departureRatePerMin = roundTo(emaDepPerSec * 60, 1);
  const netFlowPerMin = roundTo(emaNetPerSec * 60, 1);
  const queueSlopePerMin = roundTo(queueSlopePerSec * 60, 1);

  const factors: PredictionFactor[] = [];

  if (n < 5) {
    factors.push({
      code: 'WARMUP_WINDOW',
      label: 'Telemetry Window Warming Up',
      impact: 'neutral',
      detail: `Collected ${n}s of rolling samples (target >= 20s for steady baseline).`,
    });
  }

  if (netFlowPerMin >= 1.5) {
    factors.push({
      code: 'ARRIVAL_SURPLUS',
      label: 'Arrivals Exceed Departures',
      impact: 'increasing',
      detail: `Inflow (${arrivalRatePerMin} veh/min) exceeds discharge (${departureRatePerMin} veh/min) by +${netFlowPerMin} veh/min.`,
    });
  } else if (netFlowPerMin <= -1.5) {
    factors.push({
      code: 'QUEUE_DRAINAGE',
      label: 'Discharge Exceeds Arrivals',
      impact: 'decreasing',
      detail: `Outflow (${departureRatePerMin} veh/min) outpaces inflow (${arrivalRatePerMin} veh/min) by ${Math.abs(netFlowPerMin)} veh/min.`,
    });
  } else {
    factors.push({
      code: 'FLOW_BALANCED',
      label: 'Balanced Arrival & Departure Flow',
      impact: 'neutral',
      detail: `Inflow (${arrivalRatePerMin} veh/min) closely matches discharge (${departureRatePerMin} veh/min).`,
    });
  }

  if (surgeExcessPerSec >= 0.08) {
    factors.push({
      code: 'RECENT_SURGE',
      label: 'Short-Window Arrival Surge',
      impact: 'increasing',
      detail: `Recent 6s arrival rate (${roundTo(recentArrPerSec * 60, 1)} veh/min) is spiking above rolling baseline.`,
    });
  }

  if (Math.abs(queueSlopePerMin) >= 1.8) {
    factors.push({
      code: 'QUEUE_TREND_SLOPE',
      label: queueSlopePerMin > 0 ? 'Sustained Queue Buildup' : 'Sustained Queue Relief',
      impact: queueSlopePerMin > 0 ? 'increasing' : 'decreasing',
      detail: `Rolling queue regression trend at ${queueSlopePerMin > 0 ? '+' : ''}${queueSlopePerMin} veh/min.`,
    });
  }

  if (upstreamArrivingSoon >= 2) {
    factors.push({
      code: 'UPSTREAM_PLATOON',
      label: 'Upstream Corridor Platoon Inbound',
      impact: 'increasing',
      detail: `${upstreamArrivingSoon} corridor vehicles arriving within the detection window.`,
    });
  }

  if (maxDensity >= 65 || maxWaitTime >= 35) {
    factors.push({
      code: 'SATURATION_PRESSURE',
      label: 'High Approach Density / Wait Pressure',
      impact: 'increasing',
      detail: `Peak approach density ${maxDensity}% and max wait ${maxWaitTime}s amplify congestion risk.`,
    });
  }

  const summary = `${riskLevel} congestion risk (${trend.toLowerCase()} trend): ${currentQueue} queued now -> ${h30.predictedQueue} (30s), ${h60.predictedQueue} (60s), ${h120.predictedQueue} (120s) at ${Math.round(confidence * 100)}% confidence.`;

  return {
    intersectionId,
    generatedAtSimSec: simulationSecond,
    source: 'local',
    algorithm: 'Deterministic Rolling EMA + OLS Linear Queue Projection (No ML)',
    windowSamples: n,
    currentQueue,
    arrivalRatePerMin,
    departureRatePerMin,
    netFlowPerMin,
    queueSlopePerMin,
    averageWaitTime,
    trend,
    riskLevel,
    confidence,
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
 * Reusable stateful telemetry tracker + deterministic predictor bound to one intersection clock.
 */
export class PredictiveCongestionEngine {
  private readonly intersectionId: string;
  private readonly windowSize: number;
  private rollingHistory: TrafficTelemetrySample[] = [];
  private latestForecast: CongestionForecast | null = null;

  constructor(intersectionId: string, windowSize: number = 30) {
    this.intersectionId = intersectionId;
    this.windowSize = Math.max(5, windowSize);
  }

  public recordTelemetrySample(
    sample: TrafficTelemetrySample,
    upstreamArrivingSoon: number = 0
  ): CongestionForecast {
    this.rollingHistory.push({ ...sample });
    if (this.rollingHistory.length > this.windowSize) {
      this.rollingHistory.shift();
    }

    this.latestForecast = computeDeterministicForecast({
      intersectionId: this.intersectionId,
      simulationSecond: sample.second,
      currentQueue: sample.totalQueued,
      maxDensity: sample.maxDensity,
      averageWaitTime: sample.avgWaitTime,
      maxWaitTime: sample.maxWaitTime,
      history: this.rollingHistory,
      upstreamArrivingSoon,
    });

    return this.latestForecast;
  }

  public applyBackendForecastIfFresher(backendForecast: CongestionForecast): boolean {
    if (backendForecast.intersectionId !== this.intersectionId) {
      return false;
    }
    if (
      this.latestForecast &&
      backendForecast.generatedAtSimSec < this.latestForecast.generatedAtSimSec
    ) {
      return false;
    }
    this.latestForecast = {
      ...backendForecast,
      source: 'backend',
    };
    return true;
  }

  public getRollingHistory(): TrafficTelemetrySample[] {
    return this.rollingHistory.map((s) => ({ ...s }));
  }

  public getLatestForecast(): CongestionForecast | null {
    return this.latestForecast ? { ...this.latestForecast } : null;
  }

  public reset(): void {
    this.rollingHistory = [];
    this.latestForecast = null;
  }
}

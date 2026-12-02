import {
  CongestionForecast,
  CongestionStatus,
  Direction,
  DirectionMetrics,
  ForecastRiskLevel,
  OptimizationDecision,
  OptimizationStrategy,
  PredictiveOptimizationContext,
  SignalState,
  SimulationConfig,
  TrafficTelemetrySample,
} from '../types/traffic';
import { OptimizerInputs, runAdaptiveOptimization } from './adaptiveOptimizer';
import { hashSeededUnit } from './seededRandom';

export const DEFAULT_FIXED_NS_GREEN = 38;
export const DEFAULT_FIXED_EW_GREEN = 28;
export const MAX_OPTIMIZER_FORECAST_AGE_SEC = 6;
export const MIN_OPTIMIZER_FORECAST_SAMPLES = 4;
export const MIN_OPTIMIZER_FORECAST_CONFIDENCE = 0.4;
export const MAX_PREDICTIVE_SCORE_BONUS = 25;
export const MIN_PREDICTIVE_GREEN_ADJUSTMENT = -3;
export const MAX_PREDICTIVE_GREEN_ADJUSTMENT = 10;

const RISK_GREEN_BONUS: Record<ForecastRiskLevel, number> = {
  LOW: 0,
  MEDIUM: 2,
  HIGH: 5,
  CRITICAL: 8,
};

export interface FixedProposalInputs extends OptimizerInputs {
  intersectionId?: string;
  targetPhase?: SignalState;
  nsFixedGreen?: number;
  ewFixedGreen?: number;
}

export interface PredictiveOptimizationInputs extends OptimizerInputs {
  intersectionId?: string;
  simulationSecond: number;
  forecast?: CongestionForecast | null;
  history?: TrafficTelemetrySample[];
  nsAxisSlopePerSec?: number;
  ewAxisSlopePerSec?: number;
}

export interface StrategyOptimizationInputs extends PredictiveOptimizationInputs {
  targetPhase?: SignalState;
  nsFixedGreen?: number;
  ewFixedGreen?: number;
}

export interface ForecastValidityResult {
  valid: boolean;
  confidenceWeight: number;
  forecastAgeSec: number | null;
  reason: string | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  const res = Math.round(value * factor) / factor;
  return res === 0 ? 0 : res;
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

export function computeDirectionalQueueSlopes(history: TrafficTelemetrySample[] = []): {
  nsAxisSlopePerSec: number;
  ewAxisSlopePerSec: number;
} {
  if (!history || history.length < 2) {
    return { nsAxisSlopePerSec: 0, ewAxisSlopePerSec: 0 };
  }
  const nsSeries = history.map((s) => s.nsQueued);
  const ewSeries = history.map((s) => s.ewQueued);
  return {
    nsAxisSlopePerSec: roundTo(computeOlsSlope(nsSeries), 4),
    ewAxisSlopePerSec: roundTo(computeOlsSlope(ewSeries), 4),
  };
}

function classifyCongestionStatus(
  nsVehicles: number,
  ewVehicles: number,
  nsDensity: number,
  ewDensity: number
): CongestionStatus {
  const totalVehicles = nsVehicles + ewVehicles;
  const maxDensity = Math.max(nsDensity, ewDensity);
  if (totalVehicles >= 36 || maxDensity >= 85) return 'CRITICAL';
  if (totalVehicles >= 22 || maxDensity >= 60) return 'HIGH';
  if (totalVehicles >= 10 || maxDensity >= 35) return 'MODERATE';
  return 'LOW';
}

function extractAggregateInputs(
  approaches: Record<Direction, DirectionMetrics>
): {
  nsVehicles: number;
  ewVehicles: number;
  nsDensity: number;
  ewDensity: number;
  nsMaxWaitTime: number;
  ewMaxWaitTime: number;
} {
  const nsVehicles = approaches.north.vehicleCount + approaches.south.vehicleCount;
  const ewVehicles = approaches.east.vehicleCount + approaches.west.vehicleCount;
  const nsDensity = Math.round((approaches.north.trafficDensity + approaches.south.trafficDensity) / 2);
  const ewDensity = Math.round((approaches.east.trafficDensity + approaches.west.trafficDensity) / 2);
  const nsMaxWaitTime = Math.max(approaches.north.currentWaitTime, approaches.south.currentWaitTime);
  const ewMaxWaitTime = Math.max(approaches.east.currentWaitTime, approaches.west.currentWaitTime);
  return { nsVehicles, ewVehicles, nsDensity, ewDensity, nsMaxWaitTime, ewMaxWaitTime };
}

/**
 * Approved Stage 4A.1 forecast freshness & confidence gate.
 * Rejects missing, future-timestamped, stale (> 6s), under-warmed (< 4 samples),
 * and low-confidence (< 0.40) forecasts.
 */
export function validateForecastForOptimization(
  forecast: CongestionForecast | null | undefined,
  simulationSecond: number
): ForecastValidityResult {
  if (!forecast) {
    return {
      valid: false,
      confidenceWeight: 0,
      forecastAgeSec: null,
      reason: 'Forecast unavailable (null)',
    };
  }

  const forecastAgeSec = simulationSecond - forecast.generatedAtSimSec;
  if (!Number.isFinite(forecastAgeSec) || forecastAgeSec < 0) {
    return {
      valid: false,
      confidenceWeight: 0,
      forecastAgeSec: Number.isFinite(forecastAgeSec) ? forecastAgeSec : null,
      reason: 'Forecast rejected: future-generated timestamp',
    };
  }

  if (forecastAgeSec > MAX_OPTIMIZER_FORECAST_AGE_SEC) {
    return {
      valid: false,
      confidenceWeight: 0,
      forecastAgeSec,
      reason: `Forecast rejected: stale (${forecastAgeSec}s > ${MAX_OPTIMIZER_FORECAST_AGE_SEC}s)`,
    };
  }

  if (forecast.windowSamples < MIN_OPTIMIZER_FORECAST_SAMPLES) {
    return {
      valid: false,
      confidenceWeight: 0,
      forecastAgeSec,
      reason: `Forecast rejected: insufficient samples (${forecast.windowSamples} < ${MIN_OPTIMIZER_FORECAST_SAMPLES})`,
    };
  }

  if (forecast.confidence < MIN_OPTIMIZER_FORECAST_CONFIDENCE) {
    return {
      valid: false,
      confidenceWeight: 0,
      forecastAgeSec,
      reason: `Forecast rejected: low confidence (${forecast.confidence} < ${MIN_OPTIMIZER_FORECAST_CONFIDENCE})`,
    };
  }

  const weight = clamp((forecast.confidence - 0.35) / 0.6, 0, 1);
  return {
    valid: true,
    confidenceWeight: roundTo(weight, 4),
    forecastAgeSec,
    reason: null,
  };
}

/**
 * Pure deterministic primary Fixed-Time signal proposal generator.
 * Preserves emergency preemption and anti-starvation safety priorities while executing
 * fixed cycle timings (38s NS / 28s EW clamped to config bounds) through the validated pipeline.
 */
export function runFixedProposal(inputs: FixedProposalInputs): OptimizationDecision {
  const {
    approaches,
    currentPhase,
    targetPhase,
    phaseElapsed,
    config,
    emergencyDirection,
    intersectionId,
    nsFixedGreen = DEFAULT_FIXED_NS_GREEN,
    ewFixedGreen = DEFAULT_FIXED_EW_GREEN,
  } = inputs;

  const minGreen = Math.max(1, config.minGreenTime);
  const maxGreen = Math.max(minGreen, config.maxGreenTime);
  const nsTarget = clamp(Math.round(nsFixedGreen), minGreen, maxGreen);
  const ewTarget = clamp(Math.round(ewFixedGreen), minGreen, maxGreen);

  const { nsVehicles, ewVehicles, nsDensity, ewDensity, nsMaxWaitTime, ewMaxWaitTime } =
    extractAggregateInputs(approaches);

  const nsScore = Math.round(nsVehicles * 2.0 + nsDensity * 0.5 + nsMaxWaitTime * 1.5);
  const ewScore = Math.round(ewVehicles * 2.0 + ewDensity * 0.5 + ewMaxWaitTime * 1.5);
  const congestionStatus = classifyCongestionStatus(nsVehicles, ewVehicles, nsDensity, ewDensity);

  let starvationDetected = false;
  let starvingDirection: Direction | null = null;
  if (ewMaxWaitTime >= config.starvationThreshold) {
    starvationDetected = true;
    starvingDirection = approaches.east.currentWaitTime >= approaches.west.currentWaitTime ? 'east' : 'west';
  } else if (nsMaxWaitTime >= config.starvationThreshold) {
    starvationDetected = true;
    starvingDirection = approaches.north.currentWaitTime >= approaches.south.currentWaitTime ? 'north' : 'south';
  }

  let selectedPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  let targetState: SignalState;
  let recommendedGreenDuration: number;
  let reason: string;

  if (emergencyDirection) {
    if (emergencyDirection === 'north' || emergencyDirection === 'south') {
      selectedPhase = 'NORTH_SOUTH';
      targetState = 'NORTH_SOUTH_GREEN';
      recommendedGreenDuration = clamp(45, minGreen, maxGreen);
      reason = `FIXED-TIME EMERGENCY PREEMPTION: Priority vehicle on ${emergencyDirection.toUpperCase()} approach. Granting North-South clearance.`;
    } else {
      selectedPhase = 'EAST_WEST';
      targetState = 'EAST_WEST_GREEN';
      recommendedGreenDuration = clamp(45, minGreen, maxGreen);
      reason = `FIXED-TIME EMERGENCY PREEMPTION: Priority vehicle on ${emergencyDirection.toUpperCase()} approach. Granting East-West clearance.`;
    }
  } else if (starvationDetected && starvingDirection) {
    if (starvingDirection === 'east' || starvingDirection === 'west') {
      selectedPhase = 'EAST_WEST';
      targetState = 'EAST_WEST_GREEN';
      recommendedGreenDuration = ewTarget;
      reason = `FIXED-TIME ANTI-STARVATION: ${starvingDirection.toUpperCase()} wait reached ${ewMaxWaitTime}s (threshold: ${config.starvationThreshold}s). Yielding to East-West.`;
    } else {
      selectedPhase = 'NORTH_SOUTH';
      targetState = 'NORTH_SOUTH_GREEN';
      recommendedGreenDuration = nsTarget;
      reason = `FIXED-TIME ANTI-STARVATION: ${starvingDirection.toUpperCase()} wait reached ${nsMaxWaitTime}s (threshold: ${config.starvationThreshold}s). Yielding to North-South.`;
    }
  } else if (currentPhase === 'NORTH_SOUTH_GREEN') {
    if (phaseElapsed < nsTarget) {
      selectedPhase = 'NORTH_SOUTH';
      targetState = 'NORTH_SOUTH_GREEN';
      recommendedGreenDuration = nsTarget;
      reason = `FIXED-TIME CYCLE: Maintaining North-South green (${phaseElapsed}/${nsTarget}s elapsed).`;
    } else {
      selectedPhase = 'EAST_WEST';
      targetState = 'EAST_WEST_GREEN';
      recommendedGreenDuration = ewTarget;
      reason = `FIXED-TIME CYCLE: North-South fixed green completed (${nsTarget}s). Switching cleanly to East-West (${ewTarget}s).`;
    }
  } else if (currentPhase === 'EAST_WEST_GREEN') {
    if (phaseElapsed < ewTarget) {
      selectedPhase = 'EAST_WEST';
      targetState = 'EAST_WEST_GREEN';
      recommendedGreenDuration = ewTarget;
      reason = `FIXED-TIME CYCLE: Maintaining East-West green (${phaseElapsed}/${ewTarget}s elapsed).`;
    } else {
      selectedPhase = 'NORTH_SOUTH';
      targetState = 'NORTH_SOUTH_GREEN';
      recommendedGreenDuration = nsTarget;
      reason = `FIXED-TIME CYCLE: East-West fixed green completed (${ewTarget}s). Switching cleanly to North-South (${nsTarget}s).`;
    }
  } else if (currentPhase === 'NORTH_SOUTH_YELLOW') {
    selectedPhase = 'EAST_WEST';
    targetState = 'EAST_WEST_GREEN';
    recommendedGreenDuration = ewTarget;
    reason = `FIXED-TIME CLEARANCE: Yellow clearance advancing toward East-West fixed green (${ewTarget}s).`;
  } else if (currentPhase === 'EAST_WEST_YELLOW') {
    selectedPhase = 'NORTH_SOUTH';
    targetState = 'NORTH_SOUTH_GREEN';
    recommendedGreenDuration = nsTarget;
    reason = `FIXED-TIME CLEARANCE: Yellow clearance advancing toward North-South fixed green (${nsTarget}s).`;
  } else {
    if (targetPhase === 'EAST_WEST_GREEN') {
      selectedPhase = 'EAST_WEST';
      targetState = 'EAST_WEST_GREEN';
      recommendedGreenDuration = ewTarget;
      reason = `FIXED-TIME CLEARANCE RESOLUTION: Activating East-West fixed cycle (${ewTarget}s).`;
    } else {
      selectedPhase = 'NORTH_SOUTH';
      targetState = 'NORTH_SOUTH_GREEN';
      recommendedGreenDuration = nsTarget;
      reason = `FIXED-TIME CLEARANCE RESOLUTION: Activating North-South fixed cycle (${nsTarget}s).`;
    }
  }

  const suffix = Math.floor(
    hashSeededUnit(1337, 'fixed', nsTarget, ewTarget, currentPhase, phaseElapsed) * 1e6
  ).toString(36);

  return {
    id: `opt-fixed-${suffix}`,
    ...(intersectionId ? { intersectionId } : {}),
    timestamp: new Date().toLocaleTimeString(),
    strategy: 'fixed',
    selectedPhase,
    targetState,
    recommendedGreenDuration,
    congestionStatus,
    reason,
    inputs: {
      nsVehicles,
      ewVehicles,
      nsDensity,
      ewDensity,
      nsMaxWaitTime,
      ewMaxWaitTime,
      currentPhase,
    },
    metrics: {
      nsScore,
      ewScore,
      starvationDetected,
      starvingDirection,
    },
  };
}

/**
 * Pure deterministic Predictive Adaptive Optimizer.
 * Incorporates Stage 3 congestion forecasts cleanly with strict freshness, sample-count,
 * confidence gating, bounded bonuses, and guaranteed fallback to exact Webster logic.
 */
export function runPredictiveOptimization(inputs: PredictiveOptimizationInputs): OptimizationDecision {
  const {
    approaches,
    currentPhase,
    phaseElapsed,
    config,
    emergencyDirection,
    intersectionId,
    simulationSecond,
    forecast = null,
    history = [],
  } = inputs;

  // Baseline Webster calculation used identically on any invalid-forecast fallback
  const websterDecision = runAdaptiveOptimization({
    approaches,
    currentPhase,
    phaseElapsed,
    config,
    emergencyDirection,
  });

  const computedSlopes = computeDirectionalQueueSlopes(history);
  const nsAxisSlopePerSec =
    inputs.nsAxisSlopePerSec !== undefined ? roundTo(inputs.nsAxisSlopePerSec, 4) : computedSlopes.nsAxisSlopePerSec;
  const ewAxisSlopePerSec =
    inputs.ewAxisSlopePerSec !== undefined ? roundTo(inputs.ewAxisSlopePerSec, 4) : computedSlopes.ewAxisSlopePerSec;

  const validity = validateForecastForOptimization(forecast, simulationSecond);
  if (!validity.valid || !forecast) {
    return {
      ...websterDecision,
      ...(intersectionId ? { intersectionId } : {}),
      strategy: 'predictive',
      predictiveContext: {
        forecastUsed: false,
        forecastAgeSec: validity.forecastAgeSec,
        confidenceWeight: 0,
        nsPredictiveBonus: 0,
        ewPredictiveBonus: 0,
        greenAdjustmentSec: 0,
        nsAxisSlopePerSec,
        ewAxisSlopePerSec,
        fallbackReason: validity.reason,
      },
    };
  }

  const minGreen = Math.max(1, config.minGreenTime);
  const maxGreen = Math.max(minGreen, config.maxGreenTime);
  const { nsVehicles, ewVehicles, nsDensity, ewDensity, nsMaxWaitTime, ewMaxWaitTime } =
    extractAggregateInputs(approaches);

  const nsBase = Math.round(nsVehicles * 2.0 + nsDensity * 0.5 + nsMaxWaitTime * 1.5);
  const ewBase = Math.round(ewVehicles * 2.0 + ewDensity * 0.5 + ewMaxWaitTime * 1.5);

  const w = clamp((forecast.confidence - 0.35) / 0.6, 0, 1);

  const delta30 = forecast.horizons[30].deltaFromCurrent;
  const delta60 = forecast.horizons[60].deltaFromCurrent;
  const horizonDelta = Math.max(0, 0.6 * delta30 + 0.4 * delta60);

  const rawNS = Math.max(0, nsAxisSlopePerSec) + 0.1 * nsVehicles;
  const rawEW = Math.max(0, ewAxisSlopePerSec) + 0.1 * ewVehicles;
  const rawSum = rawNS + rawEW;
  const nsShare = rawSum > 0 ? rawNS / rawSum : 0.5;
  const ewShare = rawSum > 0 ? rawEW / rawSum : 0.5;

  const nsPredRaw = nsShare * horizonDelta * 1.8 + Math.max(0, nsAxisSlopePerSec) * 12.0;
  const ewPredRaw = ewShare * horizonDelta * 1.8 + Math.max(0, ewAxisSlopePerSec) * 12.0;

  const nsPredictiveBonus = clamp(
    Math.round(w * clamp(nsPredRaw, 0, MAX_PREDICTIVE_SCORE_BONUS)),
    0,
    MAX_PREDICTIVE_SCORE_BONUS
  );
  const ewPredictiveBonus = clamp(
    Math.round(w * clamp(ewPredRaw, 0, MAX_PREDICTIVE_SCORE_BONUS)),
    0,
    MAX_PREDICTIVE_SCORE_BONUS
  );

  const nsScore = nsBase + nsPredictiveBonus;
  const ewScore = ewBase + ewPredictiveBonus;

  let starvationDetected = websterDecision.metrics.starvationDetected;
  let starvingDirection = websterDecision.metrics.starvingDirection;
  const congestionStatus = websterDecision.congestionStatus;

  // Priority 1 & 2: Emergency Preemption & Anti-Starvation cannot be delayed or shrunk by predictions
  if (emergencyDirection || (starvationDetected && starvingDirection)) {
    return {
      ...websterDecision,
      ...(intersectionId ? { intersectionId } : {}),
      strategy: 'predictive',
      metrics: {
        nsScore,
        ewScore,
        starvationDetected,
        starvingDirection,
      },
      predictiveContext: {
        forecastUsed: true,
        forecastAgeSec: validity.forecastAgeSec,
        confidenceWeight: validity.confidenceWeight,
        nsPredictiveBonus,
        ewPredictiveBonus,
        greenAdjustmentSec: 0,
        nsAxisSlopePerSec,
        ewAxisSlopePerSec,
        fallbackReason: emergencyDirection
          ? 'Emergency preemption active; timing lock preserved'
          : 'Anti-starvation override active; safety duration preserved',
      },
    };
  }

  // Priority 3: Demand comparison with 25% hysteresis using predictive-augmented axis scores
  const isCurrentlyNS = currentPhase === 'NORTH_SOUTH_GREEN' || currentPhase === 'NORTH_SOUTH_YELLOW';
  const isCurrentlyEW = currentPhase === 'EAST_WEST_GREEN' || currentPhase === 'EAST_WEST_YELLOW';

  let selectedPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  let targetState: SignalState;
  let modeLabel: string;

  if (isCurrentlyNS) {
    if (ewScore > nsScore * 1.25 && phaseElapsed >= minGreen) {
      selectedPhase = 'EAST_WEST';
      targetState = 'EAST_WEST_GREEN';
      modeLabel = 'PREDICTIVE TRANSITION';
    } else {
      selectedPhase = 'NORTH_SOUTH';
      targetState = 'NORTH_SOUTH_GREEN';
      modeLabel = 'PREDICTIVE RETENTION';
    }
  } else if (isCurrentlyEW) {
    if (nsScore > ewScore * 1.25 && phaseElapsed >= minGreen) {
      selectedPhase = 'NORTH_SOUTH';
      targetState = 'NORTH_SOUTH_GREEN';
      modeLabel = 'PREDICTIVE TRANSITION';
    } else {
      selectedPhase = 'EAST_WEST';
      targetState = 'EAST_WEST_GREEN';
      modeLabel = 'PREDICTIVE RETENTION';
    }
  } else {
    if (ewScore > nsScore) {
      selectedPhase = 'EAST_WEST';
      targetState = 'EAST_WEST_GREEN';
      modeLabel = 'PREDICTIVE CLEARANCE';
    } else {
      selectedPhase = 'NORTH_SOUTH';
      targetState = 'NORTH_SOUTH_GREEN';
      modeLabel = 'PREDICTIVE CLEARANCE';
    }
  }

  const selectedVehicles = selectedPhase === 'NORTH_SOUTH' ? nsVehicles : ewVehicles;
  const selectedDensity = selectedPhase === 'NORTH_SOUTH' ? nsDensity : ewDensity;
  const selectedAxisSlope = selectedPhase === 'NORTH_SOUTH' ? nsAxisSlopePerSec : ewAxisSlopePerSec;
  const selectedAxisShare = selectedPhase === 'NORTH_SOUTH' ? nsShare : ewShare;

  let rawGreenDelta = 0;
  if (selectedAxisSlope > 0 || forecast.trend === 'GROWING') {
    const riskBonus = RISK_GREEN_BONUS[forecast.riskLevel];
    rawGreenDelta = clamp(
      riskBonus + Math.round(selectedAxisShare * horizonDelta * 0.5),
      0,
      MAX_PREDICTIVE_GREEN_ADJUSTMENT
    );
  } else if (forecast.trend === 'DECREASING' && forecast.riskLevel === 'LOW' && selectedAxisSlope <= 0) {
    rawGreenDelta = MIN_PREDICTIVE_GREEN_ADJUSTMENT;
  }

  const weightedAdj = Math.round(w * clamp(rawGreenDelta, MIN_PREDICTIVE_GREEN_ADJUSTMENT, MAX_PREDICTIVE_GREEN_ADJUSTMENT));
  const greenAdjustmentSec = clamp(
    weightedAdj === 0 ? 0 : weightedAdj,
    MIN_PREDICTIVE_GREEN_ADJUSTMENT,
    MAX_PREDICTIVE_GREEN_ADJUSTMENT
  );

  const baseExtraGreen = Math.round(selectedVehicles * 2.0 + selectedDensity * 0.2);
  const recommendedGreenDuration = clamp(minGreen + baseExtraGreen + greenAdjustmentSec, minGreen, maxGreen);

  const confPct = Math.round(forecast.confidence * 100);
  const adjSign = greenAdjustmentSec >= 0 ? `+${greenAdjustmentSec}` : `${greenAdjustmentSec}`;
  const axisLabel = selectedPhase === 'NORTH_SOUTH' ? 'North-South' : 'East-West';
  const reason =
    `${modeLabel}: Selected ${axisLabel} (NS ${nsScore} vs EW ${ewScore}; forecast bonuses +${nsPredictiveBonus}/+${ewPredictiveBonus} pts, ` +
    `${forecast.riskLevel} risk @ ${confPct}% confidence, ${adjSign}s green adj -> ${recommendedGreenDuration}s).`;

  const suffix = Math.floor(
    hashSeededUnit(
      1337,
      'predictive',
      nsScore,
      ewScore,
      greenAdjustmentSec,
      currentPhase,
      phaseElapsed
    ) * 1e6
  ).toString(36);

  return {
    id: `opt-pred-${suffix}`,
    ...(intersectionId ? { intersectionId } : {}),
    timestamp: new Date().toLocaleTimeString(),
    strategy: 'predictive',
    selectedPhase,
    targetState,
    recommendedGreenDuration,
    congestionStatus,
    reason,
    inputs: {
      nsVehicles,
      ewVehicles,
      nsDensity,
      ewDensity,
      nsMaxWaitTime,
      ewMaxWaitTime,
      currentPhase,
    },
    metrics: {
      nsScore,
      ewScore,
      starvationDetected,
      starvingDirection,
    },
    predictiveContext: {
      forecastUsed: true,
      forecastAgeSec: validity.forecastAgeSec,
      confidenceWeight: validity.confidenceWeight,
      nsPredictiveBonus,
      ewPredictiveBonus,
      greenAdjustmentSec,
      nsAxisSlopePerSec,
      ewAxisSlopePerSec,
      fallbackReason: null,
    },
  };
}

/**
 * Pure strategy router selecting Fixed-Time, Webster Adaptive (default), or Predictive Adaptive.
 */
export function evaluateStrategyOptimization(
  strategy: OptimizationStrategy = 'webster',
  inputs: StrategyOptimizationInputs
): OptimizationDecision {
  if (strategy === 'fixed') {
    return runFixedProposal(inputs);
  }
  if (strategy === 'predictive') {
    return runPredictiveOptimization(inputs);
  }
  const webster = runAdaptiveOptimization(inputs);
  return {
    ...webster,
    ...(inputs.intersectionId ? { intersectionId: inputs.intersectionId } : {}),
    strategy: 'webster',
  };
}

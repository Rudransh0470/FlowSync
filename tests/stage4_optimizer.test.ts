import { runAdaptiveOptimization } from '../src/engine/adaptiveOptimizer';
import { computeDeterministicForecast } from '../src/engine/predictionEngine';
import {
  evaluateStrategyOptimization,
  runFixedProposal,
  runPredictiveOptimization,
  validateForecastForOptimization,
} from '../src/engine/predictiveOptimizer';
import { validateOptimizationDecision } from '../src/engine/safetyValidator';
import {
  CongestionForecast,
  Direction,
  DirectionMetrics,
  SimulationConfig,
  TrafficTelemetrySample,
} from '../src/types/traffic';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`ASSERTION FAILED: ${message} (expected=${String(expected)}, actual=${String(actual)})`);
  }
}

const defaultConfig: SimulationConfig = {
  minGreenTime: 10,
  maxGreenTime: 60,
  yellowTime: 4,
  allRedTime: 2,
  starvationThreshold: 50,
  arrivalRateLevel: 'moderate',
  simulationSpeed: 1,
  pedestrianCall: false,
};

function makeApproaches(
  nCount: number,
  sCount: number,
  eCount: number,
  wCount: number,
  nWait = 8,
  sWait = 8,
  eWait = 10,
  wWait = 10
): Record<Direction, DirectionMetrics> {
  const mk = (dir: Direction, count: number, wait: number): DirectionMetrics => ({
    direction: dir,
    label: dir,
    vehicleCount: count,
    trafficDensity: Math.min(100, count * 5),
    currentWaitTime: wait,
    avgWaitTime: Math.round(wait * 0.6),
    totalDeparted: 5,
    signalLight: dir === 'north' || dir === 'south' ? 'GREEN' : 'RED',
    flowRate: 12,
    maxQueueSeen: count,
  });
  return {
    north: mk('north', nCount, nWait),
    south: mk('south', sCount, sWait),
    east: mk('east', eCount, eWait),
    west: mk('west', wCount, wWait),
  };
}

function makeGrowingHistory(): TrafficTelemetrySample[] {
  const hist: TrafficTelemetrySample[] = [];
  for (let i = 1; i <= 20; i++) {
    hist.push({
      second: i,
      arrivals: 2,
      departures: 1,
      totalQueued: 4 + i,
      nsQueued: 2 + Math.floor(i * 0.7),
      ewQueued: 2 + Math.ceil(i * 0.3),
      avgWaitTime: 8 + Math.floor(i / 2),
      maxWaitTime: 12 + i,
      maxDensity: Math.min(100, (4 + i) * 3),
    });
  }
  return hist;
}

function makeDrainingHistory(): TrafficTelemetrySample[] {
  const hist: TrafficTelemetrySample[] = [];
  for (let i = 1; i <= 20; i++) {
    const q = Math.max(2, 22 - i);
    hist.push({
      second: i,
      arrivals: 0,
      departures: 1,
      totalQueued: q,
      nsQueued: Math.floor(q / 2),
      ewQueued: q - Math.floor(q / 2),
      avgWaitTime: 6,
      maxWaitTime: 8,
      maxDensity: Math.min(100, q * 3),
    });
  }
  return hist;
}

function assertExactWebsterFallback(
  decision: ReturnType<typeof runPredictiveOptimization>,
  baseline: ReturnType<typeof runAdaptiveOptimization>,
  label: string
): void {
  assertEqual(decision.selectedPhase, baseline.selectedPhase, `${label}: selectedPhase matches Webster`);
  assertEqual(decision.targetState, baseline.targetState, `${label}: targetState matches Webster`);
  assertEqual(
    decision.recommendedGreenDuration,
    baseline.recommendedGreenDuration,
    `${label}: recommendedGreenDuration matches Webster`
  );
  assertEqual(decision.congestionStatus, baseline.congestionStatus, `${label}: congestionStatus matches Webster`);
  assertEqual(decision.metrics.nsScore, baseline.metrics.nsScore, `${label}: nsScore matches Webster`);
  assertEqual(decision.metrics.ewScore, baseline.metrics.ewScore, `${label}: ewScore matches Webster`);
  assertEqual(decision.reason, baseline.reason, `${label}: reason matches Webster`);
  assertEqual(decision.predictiveContext?.forecastUsed, false, `${label}: forecastUsed must be false`);
  assertEqual(decision.predictiveContext?.confidenceWeight, 0, `${label}: confidenceWeight must be 0`);
  assertEqual(decision.predictiveContext?.greenAdjustmentSec, 0, `${label}: greenAdjustmentSec must be 0`);
}

let passed = 0;

function runTest(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. Fixed-Time proposal bounds & cycle targets (38s NS / 28s EW clamped)
runTest('Fixed-Time proposal maintains 38s/28s targets clamped cleanly inside config bounds', () => {
  const approaches = makeApproaches(4, 4, 3, 3);
  const holdNS = runFixedProposal({
    intersectionId: 'int-01',
    approaches,
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseElapsed: 20,
    config: defaultConfig,
    emergencyDirection: null,
  });
  assertEqual(holdNS.strategy, 'fixed', 'Strategy tagged fixed');
  assertEqual(holdNS.selectedPhase, 'NORTH_SOUTH', 'Hold NS before 38s');
  assertEqual(holdNS.recommendedGreenDuration, 38, 'NS target 38s');

  const switchToEW = runFixedProposal({
    intersectionId: 'int-01',
    approaches,
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseElapsed: 38,
    config: defaultConfig,
    emergencyDirection: null,
  });
  assertEqual(switchToEW.selectedPhase, 'EAST_WEST', 'Switch at 38s to EW');
  assertEqual(switchToEW.recommendedGreenDuration, 28, 'EW target 28s');

  // Tight bounds clamping
  const clamped = runFixedProposal({
    approaches,
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseElapsed: 10,
    config: { ...defaultConfig, minGreenTime: 15, maxGreenTime: 25 },
    emergencyDirection: null,
  });
  assertEqual(clamped.recommendedGreenDuration, 25, 'NS 38s clamped to maxGreenTime=25');
});

// 2. Webster compatibility via evaluateStrategyOptimization default
runTest('Default strategy preserves exact Webster adaptive optimization output', () => {
  const approaches = makeApproaches(5, 4, 8, 7, 12, 10, 18, 15);
  const direct = runAdaptiveOptimization({
    approaches,
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseElapsed: 14,
    config: defaultConfig,
    emergencyDirection: null,
  });
  const routed = evaluateStrategyOptimization('webster', {
    intersectionId: 'int-01',
    approaches,
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseElapsed: 14,
    config: defaultConfig,
    emergencyDirection: null,
    simulationSecond: 14,
  });
  assertEqual(routed.strategy, 'webster', 'Tagged webster');
  assertEqual(routed.selectedPhase, direct.selectedPhase, 'Exact selectedPhase match');
  assertEqual(routed.recommendedGreenDuration, direct.recommendedGreenDuration, 'Exact duration match');
  assertEqual(routed.metrics.nsScore, direct.metrics.nsScore, 'Exact nsScore match');
  assertEqual(routed.metrics.ewScore, direct.metrics.ewScore, 'Exact ewScore match');
});

// 3 & 4. Predictive growing-demand vs draining-demand behavior
runTest('Predictive adaptive boosts growing congestion and gently tapers draining low-risk flow', () => {
  const growingHist = makeGrowingHistory();
  const growForecast = computeDeterministicForecast({
    intersectionId: 'int-02',
    simulationSecond: 20,
    currentQueue: 24,
    maxDensity: 72,
    averageWaitTime: 18,
    maxWaitTime: 32,
    history: growingHist,
  });
  const growApproaches = makeApproaches(8, 7, 4, 3, 12, 10, 8, 8);
  const websterGrow = runAdaptiveOptimization({
    approaches: growApproaches,
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseElapsed: 12,
    config: { ...defaultConfig, maxGreenTime: 80 },
    emergencyDirection: null,
  });
  const predGrow = runPredictiveOptimization({
    intersectionId: 'int-02',
    approaches: growApproaches,
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseElapsed: 12,
    config: { ...defaultConfig, maxGreenTime: 80 },
    emergencyDirection: null,
    simulationSecond: 20,
    forecast: growForecast,
    history: growingHist,
  });

  assertEqual(predGrow.predictiveContext?.forecastUsed, true, 'Growing forecast accepted');
  assert((predGrow.predictiveContext?.nsPredictiveBonus ?? 0) > 0, 'Growing NS gets positive score bonus');
  assert((predGrow.predictiveContext?.greenAdjustmentSec ?? 0) > 0, 'Growing demand increases green duration');
  assert(
    predGrow.recommendedGreenDuration >= websterGrow.recommendedGreenDuration,
    'Predictive duration >= Webster under growing congestion'
  );

  // Draining low-risk scenario
  const drainHist = makeDrainingHistory();
  const drainForecast = computeDeterministicForecast({
    intersectionId: 'int-02',
    simulationSecond: 20,
    currentQueue: 2,
    maxDensity: 10,
    averageWaitTime: 6,
    maxWaitTime: 8,
    history: drainHist,
  });
  const drainApproaches = makeApproaches(3, 2, 1, 1, 5, 5, 4, 4);
  const predDrain = runPredictiveOptimization({
    intersectionId: 'int-02',
    approaches: drainApproaches,
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseElapsed: 12,
    config: defaultConfig,
    emergencyDirection: null,
    simulationSecond: 20,
    forecast: drainForecast,
    history: drainHist,
  });

  assertEqual(predDrain.predictiveContext?.forecastUsed, true, 'Draining forecast accepted');
  assert((predDrain.predictiveContext?.greenAdjustmentSec ?? 0) <= 0, 'Draining flow produces non-positive green adjustment');
  assert(
    (predDrain.predictiveContext?.greenAdjustmentSec ?? 0) >= -3,
    'Green taper bounded >= -3s'
  );
});

// 5–10. Confidence weighting & ALL invalid-forecast exact Webster fallback cases
runTest('Null, future, stale, under-warmed, and low-confidence forecasts fall back identically to Webster', () => {
  const hist = makeGrowingHistory();
  const validForecast: CongestionForecast = computeDeterministicForecast({
    intersectionId: 'int-01',
    simulationSecond: 20,
    currentQueue: 24,
    maxDensity: 72,
    averageWaitTime: 18,
    maxWaitTime: 32,
    history: hist,
  });

  // Weight formula check
  const checkHigh = validateForecastForOptimization({ ...validForecast, confidence: 0.95 }, 20);
  assertEqual(checkHigh.valid, true, '0.95 confidence valid');
  assertEqual(checkHigh.confidenceWeight, 1, 'Weight saturates at 1.0 when confidence=0.95');

  const checkMid = validateForecastForOptimization({ ...validForecast, confidence: 0.65 }, 20);
  assertEqual(checkMid.valid, true, '0.65 confidence valid');
  assertEqual(checkMid.confidenceWeight, 0.5, '(0.65-0.35)/0.60 == 0.5');

  const approaches = makeApproaches(7, 6, 4, 4, 14, 10, 9, 8);
  const commonInputs = {
    approaches,
    currentPhase: 'NORTH_SOUTH_GREEN' as const,
    phaseElapsed: 12,
    config: defaultConfig,
    emergencyDirection: null,
  };
  const websterBase = runAdaptiveOptimization(commonInputs);

  // Null forecast
  assertExactWebsterFallback(
    runPredictiveOptimization({ ...commonInputs, simulationSecond: 20, forecast: null, history: hist }),
    websterBase,
    'Null forecast'
  );

  // Future forecast (generatedAtSimSec > simulationSecond)
  assertExactWebsterFallback(
    runPredictiveOptimization({
      ...commonInputs,
      simulationSecond: 20,
      forecast: { ...validForecast, generatedAtSimSec: 21 },
      history: hist,
    }),
    websterBase,
    'Future forecast'
  );

  // Stale forecast (age > 6)
  assertExactWebsterFallback(
    runPredictiveOptimization({
      ...commonInputs,
      simulationSecond: 27,
      forecast: { ...validForecast, generatedAtSimSec: 20 },
      history: hist,
    }),
    websterBase,
    'Stale forecast (7s)'
  );

  // Boundary age == 6 must STILL be accepted
  const ageSixCheck = validateForecastForOptimization({ ...validForecast, generatedAtSimSec: 20 }, 26);
  assertEqual(ageSixCheck.valid, true, 'Exact age=6s must be accepted');

  // Insufficient samples (< 4)
  assertExactWebsterFallback(
    runPredictiveOptimization({
      ...commonInputs,
      simulationSecond: 20,
      forecast: { ...validForecast, windowSamples: 3 },
      history: hist,
    }),
    websterBase,
    'Insufficient samples (< 4)'
  );

  // Low confidence (< 0.40)
  assertExactWebsterFallback(
    runPredictiveOptimization({
      ...commonInputs,
      simulationSecond: 20,
      forecast: { ...validForecast, confidence: 0.39 },
      history: hist,
    }),
    websterBase,
    'Low confidence (0.39)'
  );
});

// 11–13. Hard predictive bounds [0,25], [-3,+10], and [minGreen, maxGreen]
runTest('Predictive score bonuses, green adjustments, and final green duration remain strictly bounded', () => {
  const extremeHist: TrafficTelemetrySample[] = [];
  for (let i = 1; i <= 30; i++) {
    extremeHist.push({
      second: i,
      arrivals: 8,
      departures: 0,
      totalQueued: i * 4,
      nsQueued: i * 4,
      ewQueued: 0,
      avgWaitTime: 35,
      maxWaitTime: 40,
      maxDensity: 100,
    });
  }
  const extremeForecast = computeDeterministicForecast({
    intersectionId: 'int-02',
    simulationSecond: 30,
    currentQueue: 90,
    maxDensity: 100,
    averageWaitTime: 35,
    maxWaitTime: 40,
    history: extremeHist,
  });

  const tightConfig: SimulationConfig = { ...defaultConfig, minGreenTime: 12, maxGreenTime: 42 };
  const decision = runPredictiveOptimization({
    intersectionId: 'int-02',
    approaches: makeApproaches(25, 20, 2, 2, 15, 12, 8, 8),
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseElapsed: 15,
    config: tightConfig,
    emergencyDirection: null,
    simulationSecond: 30,
    forecast: { ...extremeForecast, confidence: 0.95 },
    history: extremeHist,
  });

  const ctx = decision.predictiveContext!;
  assert(ctx.nsPredictiveBonus >= 0 && ctx.nsPredictiveBonus <= 25, 'NS bonus within [0,25]');
  assert(ctx.ewPredictiveBonus >= 0 && ctx.ewPredictiveBonus <= 25, 'EW bonus within [0,25]');
  assert(ctx.greenAdjustmentSec >= -3 && ctx.greenAdjustmentSec <= 10, 'Green adjustment within [-3,+10]');
  assert(
    decision.recommendedGreenDuration >= tightConfig.minGreenTime &&
      decision.recommendedGreenDuration <= tightConfig.maxGreenTime,
    'Final green duration clamped inside [minGreenTime, maxGreenTime]'
  );
});

// 14 & 15. Emergency priority & anti-starvation priority preserved across strategies + passes safetyValidator
runTest('Emergency preemption and anti-starvation override predictive and fixed proposals cleanly', () => {
  const hist = makeGrowingHistory();
  const forecast = computeDeterministicForecast({
    intersectionId: 'int-01',
    simulationSecond: 20,
    currentQueue: 24,
    maxDensity: 72,
    averageWaitTime: 25,
    maxWaitTime: 55,
    history: hist,
  });

  // Heavy NS volume, but emergency is on EAST
  const emgApproaches = makeApproaches(20, 20, 2, 2, 25, 25, 5, 5);
  for (const strategy of ['fixed', 'webster', 'predictive'] as const) {
    const res = evaluateStrategyOptimization(strategy, {
      intersectionId: 'int-01',
      approaches: emgApproaches,
      currentPhase: 'NORTH_SOUTH_GREEN',
      phaseElapsed: 15,
      config: defaultConfig,
      emergencyDirection: 'east',
      simulationSecond: 20,
      forecast,
      history: hist,
    });
    assertEqual(res.selectedPhase, 'EAST_WEST', `${strategy}: emergency on east forces EAST_WEST`);
    const safety = validateOptimizationDecision({
      decision: res,
      source: 'local',
      intersectionId: 'int-01',
      currentPhase: 'NORTH_SOUTH_GREEN',
      phaseTimeElapsed: 15,
      config: defaultConfig,
      approaches: emgApproaches,
      emergencyActive: true,
      emergencyDirection: 'east',
      checkedAtSimSec: 20,
    });
    assertEqual(safety.valid, true, `${strategy} emergency decision passes safetyValidator`);
  }

  // Heavy NS volume, but EW starving at 55s (>= 50s threshold)
  const stvApproaches = makeApproaches(18, 16, 3, 2, 10, 10, 55, 20);
  for (const strategy of ['fixed', 'webster', 'predictive'] as const) {
    const res = evaluateStrategyOptimization(strategy, {
      intersectionId: 'int-01',
      approaches: stvApproaches,
      currentPhase: 'NORTH_SOUTH_GREEN',
      phaseElapsed: 15,
      config: defaultConfig,
      emergencyDirection: null,
      simulationSecond: 20,
      forecast,
      history: hist,
    });
    assertEqual(res.selectedPhase, 'EAST_WEST', `${strategy}: anti-starvation forces EAST_WEST`);
    const safety = validateOptimizationDecision({
      decision: res,
      source: 'local',
      intersectionId: 'int-01',
      currentPhase: 'NORTH_SOUTH_GREEN',
      phaseTimeElapsed: 15,
      config: defaultConfig,
      approaches: stvApproaches,
      emergencyActive: false,
      emergencyDirection: null,
      checkedAtSimSec: 20,
    });
    assertEqual(safety.valid, true, `${strategy} anti-starvation decision passes safetyValidator`);
  }
});

// 16. Deterministic repeatability
runTest('All strategy optimizers produce identical repeatable outputs for identical inputs', () => {
  const hist = makeGrowingHistory();
  const forecast = computeDeterministicForecast({
    intersectionId: 'int-02',
    simulationSecond: 20,
    currentQueue: 24,
    maxDensity: 72,
    averageWaitTime: 18,
    maxWaitTime: 32,
    history: hist,
  });
  const approaches = makeApproaches(9, 8, 6, 5, 14, 12, 15, 11);

  for (const strategy of ['fixed', 'webster', 'predictive'] as const) {
    const runA = evaluateStrategyOptimization(strategy, {
      intersectionId: 'int-02',
      approaches,
      currentPhase: 'NORTH_SOUTH_GREEN',
      phaseElapsed: 16,
      config: defaultConfig,
      emergencyDirection: null,
      simulationSecond: 20,
      forecast,
      history: hist,
    });
    const runB = evaluateStrategyOptimization(strategy, {
      intersectionId: 'int-02',
      approaches,
      currentPhase: 'NORTH_SOUTH_GREEN',
      phaseElapsed: 16,
      config: defaultConfig,
      emergencyDirection: null,
      simulationSecond: 20,
      forecast,
      history: hist,
    });
    assertEqual(runA.id, runB.id, `${strategy} ID deterministic`);
    assertEqual(runA.selectedPhase, runB.selectedPhase, `${strategy} phase deterministic`);
    assertEqual(runA.recommendedGreenDuration, runB.recommendedGreenDuration, `${strategy} green deterministic`);
    assertEqual(runA.reason, runB.reason, `${strategy} reason deterministic`);
    assertEqual(
      JSON.stringify(runA.predictiveContext),
      JSON.stringify(runB.predictiveContext),
      `${strategy} predictiveContext deterministic`
    );
  }
});

console.log(`All ${passed} Stage 4 optimizer tests passed.`);

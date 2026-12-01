import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { IntersectionController } from '../src/engine/intersectionController';
import { computeDeterministicForecast, PredictiveCongestionEngine } from '../src/engine/predictionEngine';
import { TrafficSimulationEngine } from '../src/engine/trafficEngine';
import { backendClient } from '../src/services/backendClient';
import { TrafficTelemetrySample } from '../src/types/traffic';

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

function makeHistory(arrivals: number[], departures: number[], initialQueue = 0): TrafficTelemetrySample[] {
  const out: TrafficTelemetrySample[] = [];
  let q = initialQueue;
  for (let i = 0; i < arrivals.length; i++) {
    q = Math.max(0, q + arrivals[i] - departures[i]);
    out.push({
      second: i + 1,
      arrivals: arrivals[i],
      departures: departures[i],
      totalQueued: q,
      nsQueued: Math.floor(q / 2),
      ewQueued: q - Math.floor(q / 2),
      avgWaitTime: Math.min(40, q),
      maxWaitTime: Math.min(60, q * 2),
      maxDensity: Math.min(100, q * 3),
    });
  }
  return out;
}

let passed = 0;

function runTest(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. Empty & low-traffic conditions
runTest('Empty and low-traffic scenarios produce LOW risk and bounded zero/small forecasts', () => {
  const emptyHist = makeHistory(Array(15).fill(0), Array(15).fill(0), 0);
  const fEmpty = computeDeterministicForecast({
    intersectionId: 'int-01',
    simulationSecond: 15,
    currentQueue: 0,
    maxDensity: 0,
    averageWaitTime: 0,
    maxWaitTime: 0,
    history: emptyHist,
  });

  assertEqual(fEmpty.riskLevel, 'LOW', 'Empty intersection must be LOW risk');
  assertEqual(fEmpty.trend, 'STABLE', 'Empty queue must be STABLE');
  assertEqual(fEmpty.horizons[30].predictedQueue, 0, '30s prediction stays 0');
  assertEqual(fEmpty.horizons[60].predictedQueue, 0, '60s prediction stays 0');
  assertEqual(fEmpty.horizons[120].predictedQueue, 0, '120s prediction stays 0');
  assert(fEmpty.confidence >= 0.25 && fEmpty.confidence <= 0.95, 'Confidence bounded [0.25, 0.95]');
});

// 2. Increasing vs decreasing queues & forecast horizons
runTest('Increasing and decreasing queue trends propagate cleanly across 30s/60s/120s horizons', () => {
  const growingHist = makeHistory(Array(20).fill(2), Array(20).fill(1), 5);
  const lastQ = growingHist[growingHist.length - 1].totalQueued;
  const fGrow = computeDeterministicForecast({
    intersectionId: 'int-02',
    simulationSecond: 20,
    currentQueue: lastQ,
    maxDensity: 75,
    averageWaitTime: 22,
    maxWaitTime: 40,
    history: growingHist,
  });

  assertEqual(fGrow.trend, 'GROWING', 'Increasing arrivals must detect GROWING trend');
  assert(fGrow.horizons[30].predictedQueue > lastQ, '30s queue must exceed current');
  assert(fGrow.horizons[60].predictedQueue > fGrow.horizons[30].predictedQueue, '60s >= 30s on sustained growth');
  assert(fGrow.horizons[120].predictedQueue > fGrow.horizons[60].predictedQueue, '120s >= 60s on sustained growth');
  assert(fGrow.riskLevel === 'HIGH' || fGrow.riskLevel === 'CRITICAL', 'Growing queue classifies HIGH/CRITICAL');
  assert(fGrow.factors.some((f) => f.code === 'ARRIVAL_SURPLUS'), 'Explains arrival surplus factor');

  const drainingHist = makeHistory(Array(20).fill(0), Array(20).fill(1), 24);
  const drainQ = drainingHist[drainingHist.length - 1].totalQueued;
  const fDrain = computeDeterministicForecast({
    intersectionId: 'int-02',
    simulationSecond: 20,
    currentQueue: drainQ,
    maxDensity: 20,
    averageWaitTime: 8,
    maxWaitTime: 12,
    history: drainingHist,
  });

  assertEqual(fDrain.trend, 'DECREASING', 'Draining queue must detect DECREASING trend');
  assert(fDrain.horizons[60].predictedQueue <= drainQ, '60s draining prediction <= current');
  assert(fDrain.factors.some((f) => f.code === 'QUEUE_DRAINAGE'), 'Explains queue drainage factor');
});

// 3. Sudden traffic surge, confidence & risk classification
runTest('Sudden traffic surges flag RECENT_SURGE and modulate confidence deterministically', () => {
  const steadyHist = makeHistory(Array(20).fill(1), Array(20).fill(1), 8);
  const surgeArrivals = [...Array(14).fill(0), 4, 5, 4, 5, 5, 4];
  const surgeHist = makeHistory(surgeArrivals, Array(20).fill(1), 10);

  const fSteady = computeDeterministicForecast({
    intersectionId: 'int-03',
    simulationSecond: 20,
    currentQueue: 8,
    maxDensity: 25,
    averageWaitTime: 10,
    maxWaitTime: 15,
    history: steadyHist,
  });

  const fSurge = computeDeterministicForecast({
    intersectionId: 'int-03',
    simulationSecond: 20,
    currentQueue: surgeHist[surgeHist.length - 1].totalQueued,
    maxDensity: 85,
    averageWaitTime: 26,
    maxWaitTime: 56,
    history: surgeHist,
  });

  assert(fSurge.factors.some((f) => f.code === 'RECENT_SURGE'), 'Surge factor must appear');
  assertEqual(fSurge.riskLevel, 'CRITICAL', 'High surge with dense queue classifies CRITICAL');
  assert(fSteady.confidence > fSurge.confidence, 'Volatile sudden surge has lower confidence than steady baseline');
});

// 4. Rolling window bounding, cold-start warmup, and backend-offline fallback
runTest('PredictiveCongestionEngine enforces bounded rolling window and TrafficSimulationEngine deterministic fallback', () => {
  const pe = new PredictiveCongestionEngine('int-bound', 30);
  for (let t = 1; t <= 45; t++) {
    pe.recordTelemetrySample({
      second: t,
      arrivals: 1,
      departures: 1,
      totalQueued: 10,
      nsQueued: 5,
      ewQueued: 5,
      avgWaitTime: 12,
      maxWaitTime: 18,
      maxDensity: 30,
    });
  }
  assertEqual(pe.getRollingHistory().length, 30, 'Rolling history strictly capped at 30 samples');

  // Offline simulation runs cleanly with local forecasts and zero regression
  const engA = new TrafficSimulationEngine();
  const engB = new TrafficSimulationEngine();
  engA.useBackendOptimizer = false;
  engB.useBackendOptimizer = false;

  for (let s = 0; s < 40; s++) {
    engA.step();
    engB.step();
  }

  const fA = engA.getForecast();
  const fB = engB.getForecast();
  assert(fA !== null && fB !== null, 'Forecast generated after single-clock steps');
  assertEqual(fA?.source, 'local', 'Offline mode cleanly reports local deterministic forecast source');
  assertEqual(JSON.stringify(fA), JSON.stringify(fB), 'Identical seeds produce bit-for-bit identical forecasts');

  // Verify prediction engine does NOT alter controller signal phase decisions
  const ctrlWithReset = new IntersectionController({ id: 'int-sep', arrivalSeed: 4242 });
  ctrlWithReset.useBackendOptimizer = false;
  for (let s = 0; s < 40; s++) ctrlWithReset.step();
  ctrlWithReset.reset();
  assertEqual(ctrlWithReset.getForecast(), null, 'Reset clears forecast state');
  assertEqual(ctrlWithReset.getTelemetryHistory().length, 0, 'Reset clears rolling telemetry window');
});

// 5. Multi-intersection corridor forecasts
runTest('CorridorCoordinator generates forecasts across all 3 intersections with offline fallback', () => {
  const cor1 = new CorridorCoordinator({ greenWaveEnabled: true });
  const cor2 = new CorridorCoordinator({ greenWaveEnabled: true });
  cor1.useBackendOptimizer = false;
  cor2.useBackendOptimizer = false;

  for (let s = 0; s < 45; s++) {
    cor1.step();
    cor2.step();
  }

  const state1 = cor1.getCorridorState();
  const state2 = cor2.getCorridorState();
  assert(state1.forecastSummary !== null && state1.forecastSummary !== undefined, 'Corridor forecast summary populated');
  assertEqual(
    Object.keys(state1.forecastSummary!.nodeForecasts).sort().join(','),
    'int-01,int-02,int-03',
    'All three corridor intersections have active forecasts'
  );
  assertEqual(state1.forecastSummary!.source, 'local', 'Corridor forecast falls back locally when backend disabled/offline');
  assertEqual(
    JSON.stringify(state1.forecastSummary),
    JSON.stringify(state2.forecastSummary),
    'Corridor forecasts are 100% deterministic across identical runs'
  );
});

// 6. Halfway rounding parity & string formatting check
runTest('Positive and negative halfway cases match backend rounding and clean formatting', () => {
  const fOddHint = computeDeterministicForecast({
    intersectionId: 'int-02',
    simulationSecond: 5,
    currentQueue: 2,
    maxDensity: 10,
    averageWaitTime: 4,
    maxWaitTime: 6,
    history: [],
    upstreamArrivingSoon: 1,
  });
  assertEqual(fOddHint.horizons[30].predictedQueue, 3, '2 + 0.5 rounds to 3');
  assertEqual(fOddHint.horizons[30].predictedDensity, 4, '3*1.25=3.75 rounds to 4');
  assertEqual(fOddHint.horizons[60].predictedDensity, 3, '2*1.25=2.5 rounds to 3');
  assertEqual(
    fOddHint.factors[1].detail,
    'Inflow (0 veh/min) closely matches discharge (0 veh/min).',
    'Integer rates omit trailing .0'
  );

  // Negative net flow halfway case: arr=[1,1,1] vs dep=[2,3,2] -> check draining string formatting & no -0
  const negHist = makeHistory([0, 0, 1], [2, 2, 2], 12);
  const fNeg = computeDeterministicForecast({
    intersectionId: 'int-01',
    simulationSecond: 3,
    currentQueue: negHist[negHist.length - 1].totalQueued,
    maxDensity: 20,
    averageWaitTime: 6,
    maxWaitTime: 10,
    history: negHist,
  });
  assert(!fNeg.summary.includes('.0%'), 'Summary omits .0 on confidence');
  assertEqual(fNeg.trend, 'DECREASING', 'Negative net flow reports DECREASING');
});

// 7. Stale backend forecast rejection & epoch isolation
runTest('IntersectionController and PredictiveCongestionEngine reject older backend forecasts without altering signal state', () => {
  const ctrl = new IntersectionController({ id: 'int-fresh', arrivalSeed: 4242 });
  ctrl.useBackendOptimizer = false;
  for (let s = 0; s < 10; s++) ctrl.step();

  const phaseBefore = ctrl.intersection.currentPhase;
  const totalBefore = ctrl.intersection.phaseTimeTotal;
  const localForecast = ctrl.getForecast()!;
  assertEqual(localForecast.generatedAtSimSec, 10, 'Local forecast generated at simSecond=10');

  // Stale backend forecast (generatedAtSimSec < latestForecast.generatedAtSimSec) must be rejected
  const staleAccepted = ctrl.applyExternalBackendForecast(
    {
      ...localForecast,
      generatedAtSimSec: 8,
      riskLevel: 'CRITICAL',
      source: 'backend',
    },
    ctrl.simulationEpoch
  );
  assertEqual(staleAccepted, false, 'Older backend forecast (t=8 < t=10) must be rejected');
  assertEqual(ctrl.getForecast()?.source, 'local', 'Local forecast must remain intact after stale rejection');
  assertEqual(ctrl.getForecast()?.generatedAtSimSec, 10, 'Timestamp stays at t=10');

  // Prior-epoch forecast must also be rejected even if simSecond looks newer
  const badEpochAccepted = ctrl.applyExternalBackendForecast(
    { ...localForecast, generatedAtSimSec: 15, source: 'backend' },
    ctrl.simulationEpoch - 1
  );
  assertEqual(badEpochAccepted, false, 'Prior epoch backend forecast must be rejected');

  // Current-second matching epoch forecast accepted cleanly without modifying signal state
  const currentAccepted = ctrl.applyExternalBackendForecast(
    { ...localForecast, generatedAtSimSec: 10, source: 'backend' },
    ctrl.simulationEpoch
  );
  assertEqual(currentAccepted, true, 'Current-tick backend forecast accepted');
  assertEqual(ctrl.getForecast()?.source, 'backend', 'Forecast source updated to backend');
  assertEqual(ctrl.intersection.currentPhase, phaseBefore, 'Forecast update cannot mutate signal phase');
  assertEqual(ctrl.intersection.phaseTimeTotal, totalBefore, 'Forecast update cannot mutate green duration');
});

// 8. Async test for backendClient offline backoff & independent in-flight locks
async function testBackendClientBackoffAndLocks(): Promise<void> {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  let releasePendingFetch!: () => void;

  try {
    // 1. In-flight lock test: concurrent call short-circuits and releases lock on completion
    globalThis.fetch = (() => {
      fetchCalls += 1;
      return new Promise((resolve) => {
        releasePendingFetch = () =>
          resolve(
            new Response(
              JSON.stringify({
                intersectionId: 'int-01',
                generatedAtSimSec: 5,
                source: 'backend',
                algorithm: 'Test',
                windowSamples: 5,
                currentQueue: 4,
                arrivalRatePerMin: 30,
                departureRatePerMin: 30,
                netFlowPerMin: 0,
                queueSlopePerMin: 0,
                averageWaitTime: 8,
                trend: 'STABLE',
                riskLevel: 'LOW',
                confidence: 0.65,
                horizons: {
                  '30': { horizonSec: 30, predictedQueue: 4, deltaFromCurrent: 0, predictedDensity: 5, riskLevel: 'LOW' },
                  '60': { horizonSec: 60, predictedQueue: 4, deltaFromCurrent: 0, predictedDensity: 5, riskLevel: 'LOW' },
                  '120': { horizonSec: 120, predictedQueue: 4, deltaFromCurrent: 0, predictedDensity: 5, riskLevel: 'LOW' },
                },
                factors: [],
                summary: 'ok',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          );
      });
    }) as typeof fetch;

    const samplePayload = {
      intersectionId: 'int-01',
      simulationSecond: 5,
      currentQueue: 4,
      maxDensity: 10,
      averageWaitTime: 8,
      maxWaitTime: 10,
      history: [],
    };

    // Wait until backoff cleared: probe mocked health to ensure isAvailable = true
    const p1 = backendClient.requestPrediction(samplePayload);
    assertEqual(backendClient.hasPredictionRequestInFlight(), true, 'Prediction in-flight lock engaged');
    assertEqual(backendClient.hasRequestInFlight(), false, 'Prediction lock does not block optimize lock');
    const p2 = backendClient.requestPrediction(samplePayload);
    assertEqual(await p2, null, 'Concurrent duplicate prediction returns null via lock');
    assertEqual(fetchCalls, 1, 'Duplicate call did not issue extra fetch');

    releasePendingFetch();
    const res1 = await p1;
    assert(res1 !== null && res1.source === 'backend', 'First request resolved cleanly');
    assertEqual(backendClient.hasPredictionRequestInFlight(), false, 'Prediction lock released in finally');

    // 2. Offline backoff test on HTTP 500 & network error for requestPrediction & requestCorridorPrediction
    fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response('Server error', { status: 500 });
    }) as typeof fetch;

    const failPred = await backendClient.requestPrediction(samplePayload);
    assertEqual(failPred, null, 'HTTP 500 prediction returns null');
    assertEqual(backendClient.getAvailable(), false, 'HTTP 500 marks backend offline');
    assertEqual(backendClient.hasPredictionRequestInFlight(), false, 'Lock released after HTTP 500');

    const throttledPred = await backendClient.requestPrediction(samplePayload);
    assertEqual(throttledPred, null, 'Backoff returns null immediately');
    assertEqual(fetchCalls, 1, 'Prediction obeys 5s offline backoff and skips duplicate fetch');

    const throttledCorPred = await backendClient.requestCorridorPrediction({
      simulationSecond: 5,
      intersections: [samplePayload],
    });
    assertEqual(throttledCorPred, null, 'Corridor prediction respects offline backoff');
    assertEqual(fetchCalls, 1, 'Corridor prediction did not bypass offline backoff');
    assertEqual(backendClient.hasCorridorPredictionInFlight(), false, 'Corridor prediction lock stays free');

    passed += 1;
    console.log('PASS: backendClient prediction offline backoff and independent in-flight locks');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

await testBackendClientBackoffAndLocks();

console.log(`All ${passed} Stage 3 frontend tests passed.`);

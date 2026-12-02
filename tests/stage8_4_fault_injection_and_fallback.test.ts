import { performance } from 'perf_hooks';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { verifySignalSafety } from '../src/engine/safetyStateMachine';
import { backendClient } from '../src/services/backendClient';
import {
  AdvancedCorridorPredictionResponse,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  CorridorAnomalySnapshot,
  HistoricalAnalyticsSnapshot,
  PerformanceAnalyticsSnapshot,
} from '../src/types/traffic';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `ASSERTION FAILED: ${message} (expected=${String(expected)}, actual=${String(actual)})`
    );
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function roundTo(v: number, d: number = 3): number {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

function checkCorridorSafety(coord: CorridorCoordinator, label: string): void {
  coord.getCorridorState().intersections.forEach((n) => {
    const s = verifySignalSafety({
      north: n.intersection.approaches.north.signalLight,
      south: n.intersection.approaches.south.signalLight,
      east: n.intersection.approaches.east.signalLight,
      west: n.intersection.approaches.west.signalLight,
    });
    assert(s.isSafe && !n.intersection.safetyViolationDetected, `${label}: signal safe at ${n.id}`);
  });
}

// =========================================================================
// PART 3: Network, HTTP Error, Malformed Payload & Timeout Fault Injection
// =========================================================================
async function testPart3NetworkAndTimeoutFaults(): Promise<Record<string, unknown>> {
  const originalFetch = globalThis.fetch;
  let unhandledCount = 0;
  const onUnhandled = () => {
    unhandledCount += 1;
  };
  process.on('unhandledRejection', onUnhandled);

  let mode:
    | 'ok'
    | 'econnrefused'
    | 'econnreset'
    | 'timeout_hang'
    | 'truncated_json'
    | 'status_code'
    | 'malformed_schema' = 'ok';
  let injectedStatus = 500;
  let observedTimeoutAborts = 0;

  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/health')) {
      return Promise.resolve(
        new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }
    if (mode === 'econnrefused') {
      return Promise.reject(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8000'), { code: 'ECONNREFUSED' }));
    }
    if (mode === 'econnreset') {
      return Promise.reject(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
    }
    if (mode === 'truncated_json') {
      return Promise.resolve(
        new Response('{"selectedPhase":"NORTH_SOUTH","broken":', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }
    if (mode === 'status_code') {
      return Promise.resolve(new Response(JSON.stringify({ detail: 'fault' }), { status: injectedStatus }));
    }
    if (mode === 'malformed_schema') {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            selectedPhase: 'DIAG_GREEN', // invalid!
            recommendedGreenDuration: 9999,
            wrongField: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    }
    if (mode === 'timeout_hang') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            observedTimeoutAborts += 1;
            reject(new DOMException('The operation was aborted due to timeout', 'AbortError'));
          },
          { once: true }
        );
      });
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  }) as typeof fetch;

  try {
    const clientAny = backendClient as unknown as {
      isAvailable: boolean;
      lastChecked: number;
    };
    const sampleOptReq = {
      nsVehicles: 8,
      ewVehicles: 4,
      nsDensity: 40,
      ewDensity: 20,
      nsMaxWaitTime: 10,
      ewMaxWaitTime: 5,
      currentPhase: 'NORTH_SOUTH_GREEN' as const,
      minGreen: 10,
      maxGreen: 60,
      starvationThreshold: 50,
      strategy: 'webster' as const,
    };

    const resetAvail = () => {
      clientAny.isAvailable = true;
      clientAny.lastChecked = Date.now();
    };

    // 1. ECONNREFUSED, ECONNRESET, truncated JSON
    for (const m of ['econnrefused', 'econnreset', 'truncated_json'] as const) {
      resetAvail();
      mode = m;
      const out = await backendClient.requestOptimization(sampleOptReq);
      assertEqual(out, null, `Fault mode ${m} cleanly returns null`);
      assertEqual(backendClient.hasRequestInFlight(), false, `In-flight lock cleared after ${m}`);
    }

    // 2. HTTP status codes: 400, 404, 409, 422, 429, 500
    const testedCodes: number[] = [];
    for (const code of [400, 404, 409, 422, 429, 500]) {
      resetAvail();
      mode = 'status_code';
      injectedStatus = code;
      const out = await backendClient.requestOptimization(sampleOptReq);
      assertEqual(out, null, `HTTP ${code} cleanly returns null`);
      assertEqual(backendClient.hasRequestInFlight(), false, `In-flight lock cleared after HTTP ${code}`);
      testedCodes.push(code);
    }

    // 3. Malformed 200 schema rejected
    resetAvail();
    mode = 'malformed_schema';
    const malformedOut = await backendClient.requestOptimization(sampleOptReq);
    assertEqual(malformedOut, null, 'Malformed optimization schema rejected cleanly');
    assertEqual(backendClient.hasRequestInFlight(), false, 'In-flight lock cleared after malformed schema');

    // 4. Request timeout (backendClient timeout abort fires after ~1500ms)
    resetAvail();
    mode = 'timeout_hang';
    const t0 = performance.now();
    const timedOutRes = await backendClient.requestOptimization(sampleOptReq);
    const elapsedTimeoutMs = roundTo(performance.now() - t0, 1);
    assertEqual(timedOutRes, null, 'Timeout hang cleanly resolves null via AbortController');
    assert(observedTimeoutAborts >= 1, 'AbortController triggered timeout abort');
    assertEqual(backendClient.hasRequestInFlight(), false, 'Lock released cleanly after timeout');

    // 5. Delayed response arriving AFTER a newer invalidation/strategy switch is ignored cleanly
    resetAvail();
    let resolveDelayed!: (r: Response) => void;
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolveDelayed = resolve;
      })) as typeof fetch;

    const delayedPromise = backendClient.requestCorridorOptimization({
      simulationSecond: 10,
      greenWaveEnabled: true,
      corridorOrder: ['int-01'],
      intersections: [],
      links: [],
    });
    assertEqual(backendClient.hasCorridorRequestInFlight(), true, 'Corridor request in-flight');
    backendClient.invalidateCorridorOptimizationRequest();
    assertEqual(backendClient.hasCorridorRequestInFlight(), false, 'Invalidation cleared corridor lock');
    resolveDelayed(
      new Response(
        JSON.stringify({
          simulationSecond: 10,
          algorithm: 'Stale Delayed',
          corridorMetrics: {
            targetProgressionOffsetSec: 12,
            nodeOffsetsSec: {},
            greenWaveActive: false,
            coordinatedNodes: [],
            bottleneckIntersectionId: null,
            totalInTransitAdaptive: 0,
            totalInTransitFixed: 0,
          },
          decisions: {},
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const lateResult = await delayedPromise;
    assertEqual(lateResult, null, 'Delayed response resolving after invalidation returns null safely');
    assertEqual(unhandledCount, 0, 'Zero unhandled promise rejections across all injected faults');

    console.log(
      `PASS [Part 3]: Fault injection passed (HTTP codes=${testedCodes.join(',')}, timeoutAbortMs=${elapsedTimeoutMs}, unhandled=0)`
    );
    return { testedCodes, timeoutAbortMs: elapsedTimeoutMs, unhandledCount };
  } finally {
    process.off('unhandledRejection', onUnhandled);
    backendClient.invalidateOptimizationRequest();
    backendClient.invalidateCorridorOptimizationRequest();
    globalThis.fetch = originalFetch;
  }
}

// =========================================================================
// PART 4 & PART 7: Concurrent Multi-Service Requests, Reset & Epoch Isolation
// =========================================================================
async function testPart4And7ConcurrencyAndEpochIsolation(): Promise<void> {
  const originalFetch = globalThis.fetch;
  const deferredByPath = new Map<string, Array<(val: unknown) => void>>();

  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/health')) {
      return Promise.resolve(
        new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      );
    }
    return new Promise<Response>((resolve, reject) => {
      const list = deferredByPath.get(url) ?? [];
      list.push((payload: unknown) =>
        resolve(new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      );
      deferredByPath.set(url, list);
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
  }) as typeof fetch;

  try {
    await backendClient.checkHealth();
    const coord = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: 8401,
      historyCollectionIntervalSec: 5,
      config: { arrivalRateLevel: 'moderate' },
    });
    coord.setUseBackendOptimizer(true);

    // Step 5 ticks -> dispatches optimization, prediction, anomaly, history, emergency concurrently
    for (let t = 1; t <= 5; t++) {
      coord.step();
    }
    assert(backendClient.hasCorridorRequestInFlight() || backendClient.hasAdvancedPredictionInFlight(), 'Concurrent async backend requests dispatched');

    const recordsAtEpoch0 = coord.getHistoricalService().getRecordsForEpoch(0).length;
    assert(recordsAtEpoch0 >= 3, 'Historical records gathered before concurrent reset');

    // Trigger reset() WHILE requests are pending in-flight -> epoch rolls 0 -> 1, pending aborted!
    coord.reset();
    assertEqual(coord.corridorEpoch, 1, 'Epoch incremented cleanly to 1 on concurrent reset');
    assertEqual(coord.getCorridorState().simulationSecond, 0, 'Clock reset cleanly to 0');

    // Resolve all deferred Epoch-0 callbacks out-of-order AFTER rollover to Epoch-1
    deferredByPath.forEach((cbs) => {
      cbs.forEach((resFn) =>
        resFn({
          schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
          simulationEpoch: 0,
          simulationSecond: 5,
          strategyVersion: 0,
          requestId: 'stale-epoch0-cross-reset',
        })
      );
    });
    await sleep(20);

    // Verify Epoch-0 payloads never polluted Epoch-1 or switched Epoch-1 to backend/synced falsely
    const postResetState = coord.getCorridorState();
    assertEqual(postResetState.corridorEpoch, 1, 'Epoch stays 1');
    assertEqual(postResetState.activeOptimizerSource, 'local', 'Stale Epoch-0 did not activate backend source in Epoch-1');
    assert(postResetState.historicalAnalytics.lastAcceptedRequestId !== 'stale-epoch0-cross-reset', 'Epoch isolation blocks stale historical accept');

    // Sequential resets (epoch 1 -> 2 -> 3) & older epoch payload rejections across Stages 7.1-7.4
    coord.reset();
    coord.reset();
    assertEqual(coord.corridorEpoch, 3, 'Multiple sequential resets advance epoch monotonically to 3');

    const staleAdv: AdvancedCorridorPredictionResponse = {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 1,
      simulationSecond: 0,
      strategyVersion: 0,
      requestId: 'stale-ep1-adv',
      staleNodeIds: [],
      missingNodeIds: [],
      totalCurrentQueue: 0,
      predictedTotalQueue30s: 0,
      predictedTotalQueue60s: 0,
      predictedTotalQueue120s: 0,
      corridorCongestionLevel: 'LOW',
      corridorSpillbackRisk: 'NONE',
      bottleneckIntersectionId: null,
      modelConfidence: 0.8,
      nodePredictions: {},
    };
    assertEqual(coord.applyValidatedBackendAdvancedPrediction(staleAdv, 0, 1, 0, 'stale-ep1-adv'), false, 'Rejects stale epoch 1 prediction at epoch 3');

    const staleAnom: CorridorAnomalySnapshot = {
      ...coord.getAnomalySnapshot(),
      simulationEpoch: 2,
      requestId: 'stale-ep2-anom',
    };
    assertEqual(coord.applyValidatedBackendAnomalyResponse(staleAnom, 0, 2, 0, 'stale-ep2-anom'), false, 'Rejects stale epoch 2 anomaly at epoch 3');

    const staleHist: HistoricalAnalyticsSnapshot = {
      ...coord.getHistoricalAnalyticsSnapshot(),
      simulationEpoch: 0,
      lastAcceptedRequestId: 'stale-ep0-hist',
    };
    assertEqual(coord.applyValidatedBackendHistoryResponse(staleHist, 0, 0, 'stale-ep0-hist', 0), false, 'Rejects stale epoch 0 history at epoch 3');

    const stalePerf: PerformanceAnalyticsSnapshot = {
      ...coord.getPerformanceAnalyticsSnapshot(),
      simulationEpoch: 2,
      lastAcceptedRequestId: 'stale-ep2-perf',
    };
    assertEqual(coord.applyValidatedBackendPerformanceResponse(stalePerf, 0, 2, 'stale-ep2-perf', 0), false, 'Rejects stale epoch 2 performance at epoch 3');

    console.log('PASS [Parts 4 & 7]: Concurrent requests, in-flight reset, sequential epochs, and cross-service isolation verified');
  } finally {
    backendClient.invalidateCorridorOptimizationRequest();
    backendClient.invalidateEmergencyRequests();
    backendClient.invalidateAdvancedPredictionRequests();
    backendClient.invalidateAnomalyRequests();
    backendClient.invalidateHistoricalRequests();
    backendClient.invalidatePerformanceRequests();
    globalThis.fetch = originalFetch;
  }
}

// =========================================================================
// PART 5: 1,200-Tick Offline Local Fallback Endurance
// =========================================================================
async function testPart5LocalFallback1200Ticks(): Promise<Record<string, unknown>> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new Error('ECONNREFUSED'))) as typeof fetch;

  try {
    const offlineHealth = await backendClient.checkHealth();
    assertEqual(offlineHealth, false, 'Part 5: Backend offline');

    const coord = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: 8405,
      enableReverseLinks: true,
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      historyCollectionIntervalSec: 5,
      config: { arrivalRateLevel: 'moderate' },
    });
    coord.setUseBackendOptimizer(true);
    coord.syncBackendConnectivity(false);

    let inj = 0;
    const t0 = performance.now();

    for (let t = 1; t <= 1200; t++) {
      if (t === 30) {
        assert(coord.submitOperatorEmergencyRequest({ category: 'ambulance', intersectionId: 'int-01', travelDirection: 'south', vehicleId: 'p5-off-amb1' }).accepted, 'P5 offline emergency 1');
        inj += 1;
      }
      if (t === 450) {
        assert(coord.submitOperatorEmergencyRequest({ category: 'fire_truck', intersectionId: 'int-02', travelDirection: 'south', vehicleId: 'p5-off-fire2' }).accepted, 'P5 offline emergency 2');
        inj += 1;
      }
      if (t === 600) {
        coord.setStrategy('predictive');
      }
      coord.step();
      checkCorridorSafety(coord, `P5@t${t}`);

      if (t % 200 === 0) {
        const alive = await backendClient.checkHealth();
        coord.syncBackendConnectivity(alive);
        const st = coord.getCorridorState();
        assert(st.historicalAnalytics.syncStatus !== 'synced', `Never falsely synced offline at t=${t}`);
        assert(st.advancedPrediction.syncStatus !== 'synced', `Prediction never falsely synced offline at t=${t}`);
        assert(st.anomalySnapshot.syncStatus !== 'synced', `Anomaly never falsely synced offline at t=${t}`);
      }
    }
    const elapsedMs = roundTo(performance.now() - t0, 2);

    await sleep(15);
    const fin = coord.getCorridorState();

    // Vehicle conservation
    let gen = 0, ex = 0, q = 0;
    fin.intersections.forEach((n) => {
      gen += n.trafficBreakdown.adaptive.localGenerated;
      ex += n.trafficBreakdown.adaptive.corridorExited;
      q += n.intersection.totalVehiclesQueued;
    });
    assertEqual(3 * 26 + gen + inj, ex + q + fin.adaptiveVehiclesInTransit.length, 'Part 5: 1,200-tick offline vehicle conservation');

    // Both offline emergencies cleared
    const cleared = fin.emergencyTracking.recentVehicles.filter((v) => v.status === 'cleared').map((v) => v.vehicleId);
    assert(cleared.includes('p5-off-amb1') && cleared.includes('p5-off-fire2'), 'Both offline emergencies cleared cleanly');

    // Stage 7.1-7.4 local engines remained operational
    assert(fin.historicalAnalytics.retainedRecordsCount > 0, 'Local historical records preserved across strategy switch & offline ticks');
    assert(fin.advancedPrediction.predictedTotalQueue60s >= 0, 'Local advanced prediction operational');
    assert(fin.anomalySnapshot.simulationSecond === 1200, 'Local anomaly detector operational');
    assert(fin.performanceAnalytics.liveObservation.efficiency.intersectionPassesServed > 0, 'Local performance analytics operational');

    // Simulate reconnection restore without losing local history
    const preHistCount = coord.getHistoricalService().getRecordsForEpoch(0).length;
    coord.syncBackendConnectivity(true);
    assertEqual(coord.getHistoricalService().getRecordsForEpoch(0).length, preHistCount, 'All local historical records survive reconnection');

    console.log(
      `PASS [Part 5]: 1,200-tick offline local fallback passed in ${elapsedMs}ms (served=${fin.totalVehiclesServed}, histRecords=${preHistCount}, safetyViolations=0)`
    );
    return { elapsedMs, served: fin.totalVehiclesServed, histRecords: preHistCount };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function main(): Promise<void> {
  await testPart3NetworkAndTimeoutFaults();
  await testPart4And7ConcurrencyAndEpochIsolation();
  await testPart5LocalFallback1200Ticks();
  console.log('ALL STAGE 8.4 FAULT INJECTION, CONCURRENCY & OFFLINE FALLBACK TESTS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import { ChildProcess, spawn } from 'child_process';
import { performance } from 'perf_hooks';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { verifySignalSafety } from '../src/engine/safetyStateMachine';
import { backendClient } from '../src/services/backendClient';
import { CORRIDOR_MESSAGE_SCHEMA_VERSION } from '../src/types/traffic';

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

function roundTo(v: number, d: number = 2): number {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  fn: () => boolean | Promise<boolean>,
  timeoutMs: number,
  stepMs: number = 30,
  label: string = 'condition'
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(stepMs);
  }
  throw new Error(`TIMEOUT waiting for ${label} after ${timeoutMs}ms`);
}

function startUvicorn(port: number): ChildProcess {
  return spawn(
    'python',
    ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(port), '--log-level', 'warning'],
    { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }
  );
}

async function stopUvicorn(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    proc.kill();
  });
}

async function waitHealthy(baseUrl: string): Promise<number> {
  const t0 = performance.now();
  await waitUntil(
    async () => {
      try {
        const res = await fetch(`${baseUrl}/api/health`);
        return res.ok;
      } catch {
        return false;
      }
    },
    12000,
    80,
    `uvicorn health on ${baseUrl}`
  );
  return roundTo(performance.now() - t0, 2);
}

function checkCorridorSafe(coord: CorridorCoordinator, label: string): void {
  coord.getCorridorState().intersections.forEach((n) => {
    const s = verifySignalSafety({
      north: n.intersection.approaches.north.signalLight,
      south: n.intersection.approaches.south.signalLight,
      east: n.intersection.approaches.east.signalLight,
      west: n.intersection.approaches.west.signalLight,
    });
    assert(s.isSafe && !n.intersection.safetyViolationDetected, `${label}: signal invariant safe on ${n.id}`);
  });
}

async function postJsonRaw(
  url: string,
  body: string | Record<string, unknown>
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = (await res.json()) as Record<string, unknown>;
  } catch {
    parsed = null;
  }
  return { status: res.status, json: parsed };
}

async function main(): Promise<void> {
  const PORT = 8793;
  const BASE_URL = `http://127.0.0.1:${PORT}`;
  const clientAny = backendClient as unknown as {
    baseUrl: string;
    isAvailable: boolean;
    lastChecked: number;
  };
  const originalBaseUrl = clientAny.baseUrl;
  let serverProc: ChildProcess | null = null;

  let unhandledErrors = 0;
  const onUnhandled = () => {
    unhandledErrors += 1;
  };
  process.on('unhandledRejection', onUnhandled);

  try {
    clientAny.baseUrl = BASE_URL;
    clientAny.isAvailable = false;
    clientAny.lastChecked = 0;

    // =========================================================================
    // PART 1: Backend Lifecycle Scenarios (Start After Frontend, Crashes, Restarts, HTTP 503 Health)
    // =========================================================================
    // Scenario 1.3: Backend unavailable at frontend startup
    assertEqual(await backendClient.checkHealth(), false, 'Part 1.3: Backend down on initial startup');

    const coord = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: 8408,
      enableReverseLinks: true,
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      historyCollectionIntervalSec: 5,
      config: { arrivalRateLevel: 'moderate' },
    });
    coord.setUseBackendOptimizer(true);
    coord.syncBackendConnectivity(false);

    // Run ticks 1..15 offline -> local fallback active without error
    for (let t = 1; t <= 15; t++) {
      coord.step();
      checkCorridorSafe(coord, `OfflineStartup@t${t}`);
    }
    await sleep(5);
    assertEqual(coord.getCorridorState().historicalAnalytics.syncStatus, 'offline', 'Part 1.3: Immediate offline status');
    const offlineRecordsBeforeConnect = coord.getHistoricalService().getRecordsForEpoch(0).length;
    assert(offlineRecordsBeforeConnect >= 9, 'Offline local history records accumulated');

    // Scenario 1.2: Backend starts AFTER frontend
    const startupWaitMs = await (async () => {
      serverProc = startUvicorn(PORT);
      return waitHealthy(BASE_URL);
    })();
    assertEqual(await backendClient.checkHealth(), true, 'Part 1.2: Frontend detects late-started backend');
    coord.syncBackendConnectivity(true);

    // Advance with real HTTP round-trips so optimization & Stage 7.1-7.3 sync cleanly
    for (let t = 16; t <= 25; t++) {
      coord.step();
      await sleep(30);
      checkCorridorSafe(coord, `Connected@t${t}`);
    }
    await waitUntil(
      () => {
        const st = coord.getCorridorState();
        return (
          st.activeOptimizerSource === 'backend' &&
          st.advancedPrediction.syncStatus === 'synced' &&
          st.anomalySnapshot.syncStatus === 'synced' &&
          st.historicalAnalytics.syncStatus === 'synced'
        );
      },
      5000,
      40,
      'Part 1.2 recovery to full synced state'
    );

    // Trigger Stage 7.4 benchmark sync while online
    coord.runMatchedPerformanceBenchmark({ durationSec: 10, strategies: ['fixed', 'webster'], seed: 8411 });
    await waitUntil(
      () => coord.getCorridorState().performanceAnalytics.syncStatus === 'synced',
      4000,
      40,
      'Part 1.2 performance benchmark sync'
    );

    // =========================================================================
    // PART 2: API Protocol Testing Across Every FastAPI Endpoint Family
    // =========================================================================
    const protocolMatrix: Array<{ endpoint: string; caseName: string; status: number }> = [];
    const coordInternal = coord as unknown as {
      buildAdvancedCorridorPredictionRequest: (t: number) => Record<string, unknown>;
      buildAnomalyEvaluationRequest: (adv?: unknown) => Record<string, unknown>;
    };

    // /api/health
    const hRes = await fetch(`${BASE_URL}/api/health`);
    assertEqual(hRes.status, 200, 'Protocol: GET /api/health -> 200');
    protocolMatrix.push({ endpoint: '/api/health', caseName: 'valid GET', status: hRes.status });

    // /api/optimize: valid + missing + malformed JSON + invalid enum + empty {}
    const optValid = await postJsonRaw(`${BASE_URL}/api/optimize`, {
      nsVehicles: 10, ewVehicles: 4, nsDensity: 50, ewDensity: 20,
      nsMaxWaitTime: 12, ewMaxWaitTime: 5, currentPhase: 'NORTH_SOUTH_GREEN', strategy: 'webster',
    });
    assertEqual(optValid.status, 200, '/api/optimize valid -> 200');
    const optMissing = await postJsonRaw(`${BASE_URL}/api/optimize`, { nsVehicles: 5 });
    assertEqual(optMissing.status, 422, '/api/optimize missing fields -> 422');
    const optBadJson = await postJsonRaw(`${BASE_URL}/api/optimize`, '{"nsVehicles":');
    assertEqual(optBadJson.status, 422, '/api/optimize malformed JSON -> 422');
    const optBadEnum = await postJsonRaw(`${BASE_URL}/api/optimize`, {
      nsVehicles: 5, ewVehicles: 5, nsDensity: 25, ewDensity: 25,
      nsMaxWaitTime: 5, ewMaxWaitTime: 5, currentPhase: 'BAD_PHASE', strategy: 'webster',
    });
    assertEqual(optBadEnum.status, 422, '/api/optimize invalid phase -> 422');
    const optEmpty = await postJsonRaw(`${BASE_URL}/api/optimize`, {});
    assertEqual(optEmpty.status, 422, '/api/optimize empty {} -> 422');
    protocolMatrix.push(
      { endpoint: '/api/optimize', caseName: 'valid', status: optValid.status },
      { endpoint: '/api/optimize', caseName: 'missing_fields', status: optMissing.status },
      { endpoint: '/api/optimize', caseName: 'malformed_json', status: optBadJson.status },
      { endpoint: '/api/optimize', caseName: 'invalid_enum', status: optBadEnum.status },
      { endpoint: '/api/optimize', caseName: 'empty', status: optEmpty.status }
    );

    // /api/predict & /api/corridor/predict
    const predNodePayload = (id: string) => {
      const st = coord.getIntersectionState(id)!.intersection;
      return {
        intersectionId: id,
        simulationSecond: coord.corridorSecond,
        currentQueue: st.totalVehiclesQueued,
        maxDensity: 40,
        averageWaitTime: st.averageWaitTimeOverall,
        maxWaitTime: 18,
        history: coord.getController(id)!.getTelemetryHistory(),
        upstreamArrivingSoon: 0,
      };
    };
    const predValid = await postJsonRaw(`${BASE_URL}/api/predict`, predNodePayload('int-01'));
    assertEqual(predValid.status, 200, '/api/predict valid -> 200');
    const predEmpty = await postJsonRaw(`${BASE_URL}/api/predict`, {});
    assertEqual(predEmpty.status, 422, '/api/predict empty -> 422');
    const corPredValid = await postJsonRaw(`${BASE_URL}/api/corridor/predict`, {
      simulationSecond: coord.corridorSecond,
      intersections: ['int-01', 'int-02', 'int-03'].map(predNodePayload),
    });
    assertEqual(corPredValid.status, 200, '/api/corridor/predict valid -> 200');
    const corPredEmpty = await postJsonRaw(`${BASE_URL}/api/corridor/predict`, {});
    assertEqual(corPredEmpty.status, 422, '/api/corridor/predict empty -> 422');
    protocolMatrix.push(
      { endpoint: '/api/predict', caseName: 'valid', status: predValid.status },
      { endpoint: '/api/predict', caseName: 'empty', status: predEmpty.status },
      { endpoint: '/api/corridor/predict', caseName: 'valid', status: corPredValid.status },
      { endpoint: '/api/corridor/predict', caseName: 'empty', status: corPredEmpty.status }
    );

    // /api/corridor/predict/advanced (valid, dup requestId, stale epoch)
    const advPayload = coordInternal.buildAdvancedCorridorPredictionRequest(coord.corridorSecond);
    const advValid = await postJsonRaw(`${BASE_URL}/api/corridor/predict/advanced`, {
      ...advPayload,
      requestId: 'proto-adv-1',
    });
    assertEqual(advValid.status, 200, '/api/corridor/predict/advanced valid -> 200');
    const advDup = await postJsonRaw(`${BASE_URL}/api/corridor/predict/advanced`, {
      ...advPayload,
      requestId: 'proto-adv-1',
    });
    assertEqual(advDup.status, 200, '/api/corridor/predict/advanced dup requestId handled cleanly -> 200');
    await postJsonRaw(`${BASE_URL}/api/corridor/predict/advanced/reset?simulationEpoch=3`, {});
    const advStaleEpoch = await postJsonRaw(`${BASE_URL}/api/corridor/predict/advanced`, {
      ...advPayload,
      simulationEpoch: 0,
      requestId: 'proto-adv-stale-ep0',
    });
    assertEqual(advStaleEpoch.status, 409, '/api/corridor/predict/advanced stale epoch -> 409');
    protocolMatrix.push(
      { endpoint: '/api/corridor/predict/advanced', caseName: 'valid', status: advValid.status },
      { endpoint: '/api/corridor/predict/advanced', caseName: 'duplicate_reqId', status: advDup.status },
      { endpoint: '/api/corridor/predict/advanced', caseName: 'stale_epoch', status: advStaleEpoch.status }
    );

    // /api/anomalies/evaluate (valid, stale epoch, bad schema)
    const anomPayload = coordInternal.buildAnomalyEvaluationRequest(advPayload);
    const anomValid = await postJsonRaw(`${BASE_URL}/api/anomalies/evaluate`, {
      ...anomPayload,
      requestId: 'proto-anom-1',
    });
    assertEqual(anomValid.status, 200, '/api/anomalies/evaluate valid -> 200');
    await postJsonRaw(`${BASE_URL}/api/anomalies/reset?simulationEpoch=3`, {});
    const anomStale = await postJsonRaw(`${BASE_URL}/api/anomalies/evaluate`, {
      ...anomPayload,
      simulationEpoch: 0,
      requestId: 'proto-anom-stale',
    });
    assertEqual(anomStale.status, 409, '/api/anomalies/evaluate stale epoch -> 409');
    const anomBad = await postJsonRaw(`${BASE_URL}/api/anomalies/evaluate`, {});
    assertEqual(anomBad.status, 422, '/api/anomalies/evaluate empty -> 422');
    protocolMatrix.push(
      { endpoint: '/api/anomalies/evaluate', caseName: 'valid', status: anomValid.status },
      { endpoint: '/api/anomalies/evaluate', caseName: 'stale_epoch', status: anomStale.status },
      { endpoint: '/api/anomalies/evaluate', caseName: 'empty', status: anomBad.status }
    );

    // /api/history/* (record, query, summary, trends, comparison, invalid window, oversized >36 records, stale epoch)
    const ep0Recs = coord.getHistoricalService().getRecordsForEpoch(0);
    const histRecValid = await postJsonRaw(`${BASE_URL}/api/history/record`, {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 0,
      simulationSecond: ep0Recs[ep0Recs.length - 1].simulationSecond,
      requestId: 'proto-hist-1',
      records: ep0Recs.slice(0, 3),
      events: [],
    });
    assertEqual(histRecValid.status, 200, '/api/history/record valid -> 200');
    const oversizedRecs = Array.from({ length: 40 }, (_, i) => ({
      ...ep0Recs[0],
      recordId: `over-${i}`,
    }));
    const histOversized = await postJsonRaw(`${BASE_URL}/api/history/record`, {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 0,
      simulationSecond: 5,
      requestId: 'proto-hist-over',
      records: oversizedRecs,
      events: [],
    });
    assertEqual(histOversized.status, 422, '/api/history/record >36 records -> 422');
    const histQuery = await postJsonRaw(`${BASE_URL}/api/history/query`, { windowSec: 60 });
    assertEqual(histQuery.status, 200, '/api/history/query -> 200');
    const histSum = await fetch(`${BASE_URL}/api/history/summary?windowSec=60`);
    assertEqual(histSum.status, 200, '/api/history/summary -> 200');
    const histBadWin = await fetch(`${BASE_URL}/api/history/trends?windowSec=99`);
    assertEqual(histBadWin.status, 422, '/api/history/trends invalid windowSec=99 -> 422');
    const histComp = await fetch(`${BASE_URL}/api/history/comparison?windowSec=60`);
    assertEqual(histComp.status, 200, '/api/history/comparison -> 200');
    await postJsonRaw(`${BASE_URL}/api/history/reset?simulationEpoch=3`, {});
    const histStale = await postJsonRaw(`${BASE_URL}/api/history/record`, {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 0,
      simulationSecond: 5,
      requestId: 'proto-hist-stale',
      records: ep0Recs.slice(0, 1),
      events: [],
    });
    assertEqual(histStale.status, 409, '/api/history/record stale epoch -> 409');
    protocolMatrix.push(
      { endpoint: '/api/history/record', caseName: 'valid', status: histRecValid.status },
      { endpoint: '/api/history/record', caseName: 'oversized_batch(>36)', status: histOversized.status },
      { endpoint: '/api/history/record', caseName: 'stale_epoch', status: histStale.status },
      { endpoint: '/api/history/query', caseName: 'valid', status: histQuery.status },
      { endpoint: '/api/history/summary', caseName: 'valid', status: histSum.status },
      { endpoint: '/api/history/trends', caseName: 'invalid_windowSec', status: histBadWin.status },
      { endpoint: '/api/history/comparison', caseName: 'valid', status: histComp.status }
    );

    // /api/performance/*
    const latestBench = coord.getPerformanceAnalyticsSnapshot().latestBenchmark!;
    const perfBenchValid = await postJsonRaw(`${BASE_URL}/api/performance/benchmark`, {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 0,
      simulationSecond: coord.corridorSecond,
      requestId: 'proto-perf-1',
      benchmark: latestBench,
      liveTelemetry: coord.getLivePerformanceTelemetry(),
    });
    assertEqual(perfBenchValid.status, 200, '/api/performance/benchmark valid -> 200');
    const perfComp = await postJsonRaw(`${BASE_URL}/api/performance/compare`, {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 0,
      strategies: ['fixed', 'webster', 'predictive'],
    });
    assertEqual(perfComp.status, 200, '/api/performance/compare -> 200');
    const perfSum = await fetch(`${BASE_URL}/api/performance/summary`);
    assertEqual(perfSum.status, 200, '/api/performance/summary -> 200');
    await postJsonRaw(`${BASE_URL}/api/performance/reset?simulationEpoch=3`, {});
    const perfStale = await postJsonRaw(`${BASE_URL}/api/performance/benchmark`, {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 0,
      simulationSecond: coord.corridorSecond,
      requestId: 'proto-perf-stale',
      benchmark: latestBench,
    });
    assertEqual(perfStale.status, 409, '/api/performance/benchmark stale epoch -> 409');
    protocolMatrix.push(
      { endpoint: '/api/performance/benchmark', caseName: 'valid', status: perfBenchValid.status },
      { endpoint: '/api/performance/benchmark', caseName: 'stale_epoch', status: perfStale.status },
      { endpoint: '/api/performance/compare', caseName: 'valid', status: perfComp.status },
      { endpoint: '/api/performance/summary', caseName: 'valid', status: perfSum.status }
    );

    // =========================================================================
    // PART 6: Explicitly Verify Backend In-Memory Boundary Across Process Restart
    // =========================================================================
    // Reset backend endpoints back to epoch 0 cleanly before endurance
    await Promise.all([
      postJsonRaw(`${BASE_URL}/api/corridor/predict/advanced/reset?simulationEpoch=0`, {}),
      postJsonRaw(`${BASE_URL}/api/anomalies/reset?simulationEpoch=0`, {}),
      postJsonRaw(`${BASE_URL}/api/history/reset?simulationEpoch=0`, {}),
      postJsonRaw(`${BASE_URL}/api/performance/reset?simulationEpoch=0`, {}),
      postJsonRaw(`${BASE_URL}/api/emergency/reset?simulationEpoch=0`, {}),
    ]);

    // Kill backend process & restart -> inspect backend summary BEFORE any client re-sync
    await stopUvicorn(serverProc);
    serverProc = null;
    serverProc = startUvicorn(PORT);
    const restartWaitMs = await waitHealthy(BASE_URL);

    const postRestartHist = await fetch(`${BASE_URL}/api/history/summary`).then((r) => r.json()) as {
      retainedRecordsCount: number;
      simulationEpoch: number;
    };
    const postRestartPerf = await fetch(`${BASE_URL}/api/performance/summary`).then((r) => r.json()) as {
      latestBenchmark: unknown;
    };
    assertEqual(postRestartHist.retainedRecordsCount, 0, 'Part 6: Server history resets to 0 on restart (in-memory storage)');
    assertEqual(postRestartPerf.latestBenchmark, null, 'Part 6: Server benchmark resets to null on restart (in-memory storage)');

    // =========================================================================
    // PART 8: 1,000-Tick Resilience Endurance With 3 Repeated Live Server Kills & Recoveries
    // =========================================================================
    const resCoord = new CorridorCoordinator({
      strategy: 'predictive',
      baseSeed: 8480,
      enableReverseLinks: true,
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      historyCollectionIntervalSec: 5,
      config: { arrivalRateLevel: 'moderate' },
    });
    resCoord.setUseBackendOptimizer(true);
    assertEqual(await backendClient.checkHealth(), true, 'Part 8: Live FastAPI healthy before 1000-tick endurance');

    let totalTickMs = 0;
    let injected = 0;
    let offlineDisconnects = 0;
    let reconnectRecoveries = 0;
    let failedHealthProbes = 0;
    const recoveryTimesMs: number[] = [];

    for (let t = 1; t <= 1000; t++) {
      if (t === 50 || t === 550) {
        const r = resCoord.submitOperatorEmergencyRequest({
          category: t === 50 ? 'ambulance' : 'fire_truck',
          intersectionId: 'int-01',
          travelDirection: 'south',
          vehicleId: `res-emg-${t}`,
        });
        if (r.accepted) injected += 1;
      }

      // Kill backend abruptly at t=200, t=500, t=800
      if (t === 200 || t === 500 || t === 800) {
        await stopUvicorn(serverProc);
        serverProc = null;
        const ok = await backendClient.checkHealth();
        assertEqual(ok, false, `Part 8: Health false after crash at t=${t}`);
        failedHealthProbes += 1;
        offlineDisconnects += 1;
        resCoord.syncBackendConnectivity(false);
        assertEqual(resCoord.getCorridorState().historicalAnalytics.syncStatus, 'offline', `Part 8: Immediate offline at t=${t}`);
      }

      // Restart backend at t=300, t=620, t=900
      if (t === 300 || t === 620 || t === 900) {
        const r0 = performance.now();
        serverProc = startUvicorn(PORT);
        await waitHealthy(BASE_URL);
        const alive = await backendClient.checkHealth();
        assertEqual(alive, true, `Part 8: Recovered healthy at t=${t}`);
        resCoord.syncBackendConnectivity(true);
        recoveryTimesMs.push(roundTo(performance.now() - r0, 1));
        reconnectRecoveries += 1;
      }

      const tickT0 = performance.now();
      resCoord.step();
      totalTickMs += performance.now() - tickT0;
      checkCorridorSafe(resCoord, `Part8@t${t}`);

      if (serverProc !== null && (t >= 900 ? t % 5 === 0 : t % 20 === 0)) {
        await sleep(12);
      }
    }

    // Final sync settle (step one interval boundary with HTTP yield if needed)
    for (let k = 0; k < 5 && resCoord.getCorridorState().historicalAnalytics.syncStatus !== 'synced'; k++) {
      resCoord.step();
      await sleep(35);
    }
    await waitUntil(
      () => resCoord.getCorridorState().historicalAnalytics.syncStatus === 'synced',
      5000,
      40,
      'Part 8 final post-recovery sync'
    );

    const fin8 = resCoord.getCorridorState();
    let gen8 = 0, ex8 = 0, q8 = 0;
    fin8.intersections.forEach((n) => {
      gen8 += n.trafficBreakdown.adaptive.localGenerated;
      ex8 += n.trafficBreakdown.adaptive.corridorExited;
      q8 += n.intersection.totalVehiclesQueued;
    });
    assertEqual(3 * 26 + gen8 + injected, ex8 + q8 + fin8.adaptiveVehiclesInTransit.length, 'Part 8: 1000-tick vehicle conservation');
    assertEqual(unhandledErrors, 0, 'Zero unhandled promise rejections across all Stage 8.4 tests');

    const memEnd = process.memoryUsage();
    console.log('PROTOCOL_MATRIX_JSON:', JSON.stringify(protocolMatrix));
    console.log(
      'LIFECYCLE_AND_ENDURANCE_JSON:',
      JSON.stringify({
        startupWaitMs,
        postRestartClearTimeMs: restartWaitMs,
        offlineDisconnects,
        reconnectRecoveries,
        failedHealthProbes,
        recoveryTimesMs,
        avgTickMs1000: roundTo(totalTickMs / 1000, 4),
        totalServed1000: fin8.totalVehiclesServed,
        finalSyncStatus: fin8.historicalAnalytics.syncStatus,
        heapUsedMB: roundTo(memEnd.heapUsed / (1024 * 1024), 2),
        rssMB: roundTo(memEnd.rss / (1024 * 1024), 2),
        unhandledErrors,
      })
    );
    console.log('ALL STAGE 8.4 BACKEND LIFECYCLE, PROTOCOL & RESILIENCE TESTS PASSED');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    clientAny.baseUrl = originalBaseUrl;
    clientAny.isAvailable = false;
    clientAny.lastChecked = 0;
    backendClient.invalidateCorridorOptimizationRequest();
    backendClient.invalidateEmergencyRequests();
    backendClient.invalidateAdvancedPredictionRequests();
    backendClient.invalidateAnomalyRequests();
    backendClient.invalidateHistoricalRequests();
    backendClient.invalidatePerformanceRequests();
    await stopUvicorn(serverProc);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

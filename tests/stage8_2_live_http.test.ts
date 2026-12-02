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
    throw new Error(`ASSERTION FAILED: ${message} (expected=${String(expected)}, actual=${String(actual)})`);
  }
}

function roundTo(val: number, decimals: number = 2): number {
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  fn: () => boolean | Promise<boolean>,
  timeoutMs: number,
  stepMs: number = 25,
  label: string = 'condition'
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(stepMs);
  }
  throw new Error(`TIMEOUT waiting for ${label} after ${timeoutMs}ms`);
}

function startUvicornServer(port: number): ChildProcess {
  const proc = spawn(
    'python',
    ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(port), '--log-level', 'warning'],
    {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  return proc;
}

async function stopUvicornServer(proc: ChildProcess | null): Promise<void> {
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

async function waitForHttpHealth(baseUrl: string, timeoutMs: number = 12000): Promise<void> {
  await waitUntil(
    async () => {
      try {
        const res = await fetch(`${baseUrl}/api/health`);
        return res.ok;
      } catch {
        return false;
      }
    },
    timeoutMs,
    100,
    `uvicorn health on ${baseUrl}`
  );
}

async function measureEndpointLatency(url: string, init?: RequestInit): Promise<number> {
  const t0 = performance.now();
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${url}`);
  }
  await res.json();
  return roundTo(performance.now() - t0, 2);
}

async function main(): Promise<void> {
  const PORT = 8789;
  const TEST_BASE_URL = `http://127.0.0.1:${PORT}`;
  const clientAny = backendClient as unknown as {
    baseUrl: string;
    isAvailable: boolean;
    lastChecked: number;
  };
  const originalBaseUrl = clientAny.baseUrl;
  let serverProc: ChildProcess | null = null;

  try {
    // 1. Start live FastAPI server
    serverProc = startUvicornServer(PORT);
    await waitForHttpHealth(TEST_BASE_URL);
    clientAny.baseUrl = TEST_BASE_URL;
    clientAny.isAvailable = false;
    clientAny.lastChecked = 0;

    const healthAlive = await backendClient.checkHealth();
    assertEqual(healthAlive, true, 'Live FastAPI server reports healthy via backendClient.checkHealth()');

    // Measure live HTTP endpoint latencies directly
    const healthMs = await measureEndpointLatency(`${TEST_BASE_URL}/api/health`);
    const optMs = await measureEndpointLatency(`${TEST_BASE_URL}/api/optimize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nsVehicles: 8,
        ewVehicles: 4,
        nsDensity: 40,
        ewDensity: 20,
        nsMaxWaitTime: 12,
        ewMaxWaitTime: 6,
        currentPhase: 'NORTH_SOUTH_GREEN',
        strategy: 'webster',
      }),
    });

    // 2. Run CorridorCoordinator live against FastAPI server (Phase 1: Connected)
    const coord = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: 6060,
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      historyCollectionIntervalSec: 5,
      config: { arrivalRateLevel: 'moderate' },
    });
    coord.setUseBackendOptimizer(true);

    // Step ticks with brief event-loop yields so real background HTTP requests complete cleanly
    for (let t = 1; t <= 12; t++) {
      coord.step();
      await sleep(30);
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
      4000,
      40,
      'corridor stages synced against live FastAPI'
    );

    const connectedState = coord.getCorridorState();
    assertEqual(connectedState.activeOptimizerSource, 'backend', 'Phase 1: Backend optimizer active');
    assertEqual(connectedState.advancedPrediction.syncStatus, 'synced', 'Phase 1: Prediction synced');
    assertEqual(connectedState.anomalySnapshot.syncStatus, 'synced', 'Phase 1: Anomaly synced');
    assertEqual(connectedState.historicalAnalytics.syncStatus, 'synced', 'Phase 1: History synced');

    // Verify safety across all connected ticks
    connectedState.intersections.forEach((n) => {
      const s = verifySignalSafety({
        north: n.intersection.approaches.north.signalLight,
        south: n.intersection.approaches.south.signalLight,
        east: n.intersection.approaches.east.signalLight,
        west: n.intersection.approaches.west.signalLight,
      });
      assert(s.isSafe, `Phase 1 connected signal safe at ${n.id}`);
    });

    // 3. Kill live FastAPI server mid-simulation -> immediate offline propagation + seamless local fallback!
    await stopUvicornServer(serverProc);
    serverProc = null;

    const offlineProbe = await backendClient.checkHealth();
    assertEqual(offlineProbe, false, 'Phase 2: checkHealth() returns false immediately after server termination');
    coord.syncBackendConnectivity(offlineProbe);

    const immediateOffline = coord.getCorridorState();
    assertEqual(immediateOffline.activeOptimizerSource, 'local', 'Phase 2: Immediate fallback to local optimizer');
    assertEqual(immediateOffline.backendEmergencySync.syncStatus, 'offline', 'Phase 2: Emergency sync offline');
    assertEqual(immediateOffline.advancedPrediction.syncStatus, 'offline', 'Phase 2: Prediction offline');
    assertEqual(immediateOffline.anomalySnapshot.syncStatus, 'offline', 'Phase 2: Anomaly offline');
    assertEqual(immediateOffline.historicalAnalytics.syncStatus, 'offline', 'Phase 2: History offline');
    assertEqual(immediateOffline.performanceAnalytics.syncStatus, 'offline', 'Phase 2: Performance offline');

    const queuedBeforeOffline = immediateOffline.totalVehiclesQueued;
    const recordsBeforeOffline = coord.getHistoricalService().getRecordsForEpoch(0).length;

    // Step 15 more ticks while backend is DOWN
    for (let t = 13; t <= 27; t++) {
      const st = coord.step();
      st.intersections.forEach((n) => {
        const s = verifySignalSafety({
          north: n.intersection.approaches.north.signalLight,
          south: n.intersection.approaches.south.signalLight,
          east: n.intersection.approaches.east.signalLight,
          west: n.intersection.approaches.west.signalLight,
        });
        assert(s.isSafe && !n.intersection.safetyViolationDetected, `Phase 2 offline safety intact at tick ${t}`);
      });
    }

    assertEqual(coord.corridorSecond, 27, 'Simulation clock advances smoothly while backend is offline');
    assert(
      coord.getHistoricalService().getRecordsForEpoch(0).length > recordsBeforeOffline,
      'Local historical analytics continue recording while offline'
    );
    assert(queuedBeforeOffline >= 0, 'Pre-offline queue baseline captured');

    // 4. Restart live FastAPI server on same port -> verify recovery & re-sync without losing local data!
    serverProc = startUvicornServer(PORT);
    await waitForHttpHealth(TEST_BASE_URL);

    const reconnectProbe = await backendClient.checkHealth();
    assertEqual(reconnectProbe, true, 'Phase 3: Backend server recovered and healthy');
    coord.syncBackendConnectivity(reconnectProbe);

    const immediateRecovery = coord.getCorridorState();
    assertEqual(
      immediateRecovery.historicalAnalytics.syncStatus,
      'fallback_local',
      'Phase 3: Offline cleared to fallback_local without prematurely claiming synced'
    );

    // Step ticks so live HTTP sync re-establishes across backend services
    for (let t = 28; t <= 36; t++) {
      coord.step();
      await sleep(30);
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
      50,
      'post-restart full HTTP synchronization recovery'
    );

    const recoveredState = coord.getCorridorState();
    assertEqual(recoveredState.activeOptimizerSource, 'backend', 'Phase 3: Backend optimizer re-engaged');
    assertEqual(recoveredState.historicalAnalytics.syncStatus, 'synced', 'Phase 3: Historical sync re-established');

    // 5. Verify backend rejects stale epoch payload after reset (HTTP 409)
    const oldEpochHistRes = await fetch(`${TEST_BASE_URL}/api/history/reset?simulationEpoch=2`, {
      method: 'POST',
    });
    assertEqual(oldEpochHistRes.status, 200, 'Backend historical reset to epoch 2 succeeded');
    const sampleRec = coord.getHistoricalService().getRecordsForEpoch(0)[0];
    assert(Boolean(sampleRec), 'Have sample epoch=0 historical record to test stale-epoch rejection');
    const staleEpochPush = await fetch(`${TEST_BASE_URL}/api/history/record`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
        simulationEpoch: 0,
        simulationSecond: sampleRec.simulationSecond,
        requestId: 'stale-epoch-http-test',
        records: [sampleRec],
        events: [],
      }),
    });
    if (staleEpochPush.status !== 409) {
      const detail = await staleEpochPush.text();
      throw new Error(`Expected HTTP 409 on staleEpochPush, got ${staleEpochPush.status}: ${detail}`);
    }

    // Also measure live HTTP endpoint latencies for Stages 7.1, 7.2, 7.3, 6.3 before shutting down
    const predSample = recoveredState.advancedPrediction;
    const histLatencyMs = await measureEndpointLatency(
      `${TEST_BASE_URL}/api/history/summary?simulationEpoch=2&windowSec=60`
    );
    const emgLatencyMs = await measureEndpointLatency(`${TEST_BASE_URL}/api/emergency/status`);
    const anomLatencyMs = await measureEndpointLatency(`${TEST_BASE_URL}/api/anomalies/status`);

    console.log(
      'LIVE_HTTP_METRICS_JSON:',
      JSON.stringify({
        healthLatencyMs: healthMs,
        optimizeLatencyMs: optMs,
        historySummaryLatencyMs: histLatencyMs,
        emergencyStatusLatencyMs: emgLatencyMs,
        anomalyStatusLatencyMs: anomLatencyMs,
        connectedTick: 12,
        offlineTicks: 15,
        recoveredTick: recoveredState.corridorSecond,
        staleEpochStatus: staleEpochPush.status,
        predSyncSource: predSample.source,
      })
    );
    console.log('ALL STAGE 8.2 LIVE HTTP FAILURE & RECOVERY TESTS PASSED');
  } finally {
    clientAny.baseUrl = originalBaseUrl;
    clientAny.isAvailable = false;
    clientAny.lastChecked = 0;
    backendClient.invalidateCorridorOptimizationRequest();
    backendClient.invalidateEmergencyRequests();
    backendClient.invalidateAdvancedPredictionRequests();
    backendClient.invalidateAnomalyRequests();
    backendClient.invalidateHistoricalRequests();
    backendClient.invalidatePerformanceRequests();
    await stopUvicornServer(serverProc);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

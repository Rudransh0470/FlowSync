import { ChildProcess, spawn } from 'child_process';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { verifySignalSafety } from '../src/engine/safetyStateMachine';
import { backendClient } from '../src/services/backendClient';
import {
  BackendEmergencySyncResponse,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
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

async function waitHealthy(baseUrl: string): Promise<void> {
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
    100,
    `uvicorn health on ${baseUrl}`
  );
}

function checkAllSafe(coord: CorridorCoordinator, label: string): void {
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

async function main(): Promise<void> {
  const PORT = 8791;
  const BASE_URL = `http://127.0.0.1:${PORT}`;
  const clientAny = backendClient as unknown as {
    baseUrl: string;
    isAvailable: boolean;
    lastChecked: number;
  };
  const originalBaseUrl = clientAny.baseUrl;
  let serverProc: ChildProcess | null = null;

  try {
    clientAny.baseUrl = BASE_URL;
    clientAny.isAvailable = false;
    clientAny.lastChecked = 0;

    // ---------------------------------------------------------------------
    // Case A: Backend UNAVAILABLE before emergency dispatch -> local preemption completes safely
    // ---------------------------------------------------------------------
    assertEqual(await backendClient.checkHealth(), false, 'Case A: Backend initially down');
    const cOff = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: 8341,
      enableCorridorEmergencyPreemption: true,
      config: { arrivalRateLevel: 'moderate' },
    });
    cOff.setUseBackendOptimizer(true);
    cOff.syncBackendConnectivity(false);

    assert(
      cOff.submitOperatorEmergencyRequest({
        category: 'ambulance',
        intersectionId: 'int-02',
        travelDirection: 'south',
        vehicleId: 'p4-offline-amb',
      }).accepted,
      'Case A: Emergency accepted offline'
    );
    for (let t = 1; t <= 90; t++) {
      cOff.step();
      checkAllSafe(cOff, `CaseA@t${t}`);
    }
    const clearedOffline = cOff
      .getEmergencyTrackingSnapshot()
      .recentVehicles.find((v) => v.vehicleId === 'p4-offline-amb');
    assertEqual(clearedOffline?.status, 'cleared', 'Case A: Emergency cleared cleanly while backend offline');

    // ---------------------------------------------------------------------
    // Case B: Backend alive -> active preemption -> server KILLED mid-preemption -> restarted after clear!
    // ---------------------------------------------------------------------
    serverProc = startUvicorn(PORT);
    await waitHealthy(BASE_URL);
    assertEqual(await backendClient.checkHealth(), true, 'Case B: FastAPI live');

    const cLive = new CorridorCoordinator({
      strategy: 'predictive',
      baseSeed: 8342,
      enableCorridorEmergencyPreemption: true,
      config: { arrivalRateLevel: 'moderate' },
    });
    cLive.setUseBackendOptimizer(true);

    // Warm up synced state + dispatch ambulance at t=4
    for (let t = 1; t <= 6; t++) {
      if (t === 4) {
        assert(
          cLive.submitOperatorEmergencyRequest({
            category: 'ambulance',
            intersectionId: 'int-02',
            travelDirection: 'south',
            vehicleId: 'p4-live-kill-amb',
          }).accepted,
          'Case B: Emergency accepted while FastAPI live'
        );
      }
      cLive.step();
      await sleep(30);
    }

    await waitUntil(
      () => cLive.getCorridorState().backendEmergencySync.syncStatus === 'synced',
      4000,
      40,
      'Case B initial emergency sync'
    );

    // KILL server DURING active emergency preemption!
    await stopUvicorn(serverProc);
    serverProc = null;

    const deadHealth = await backendClient.checkHealth();
    assertEqual(deadHealth, false, 'Case B: Health false immediately after server kill');
    cLive.syncBackendConnectivity(false);
    assertEqual(
      cLive.getCorridorState().backendEmergencySync.syncStatus,
      'offline',
      'Case B: Emergency sync badge immediately offline on server death'
    );

    // Finish clearance safely offline
    for (let t = 7; t <= 120; t++) {
      cLive.step();
      checkAllSafe(cLive, `CaseB-Offline@t${t}`);
    }
    const recAfterKill = cLive
      .getEmergencyTrackingSnapshot()
      .recentVehicles.find((v) => v.vehicleId === 'p4-live-kill-amb');
    assertEqual(recAfterKill?.status, 'cleared', 'Case B: Emergency finished clearing locally after backend crash');

    // Restart server AFTER clearance -> recovery MUST NOT resurrect p4-live-kill-amb!
    serverProc = startUvicorn(PORT);
    await waitHealthy(BASE_URL);
    const revProbe = await backendClient.checkHealth();
    assertEqual(revProbe, true, 'Case B: Server restarted healthy');
    cLive.syncBackendConnectivity(true);

    for (let t = 121; t <= 128; t++) {
      cLive.step();
      await sleep(35);
    }

    await waitUntil(
      () => cLive.getCorridorState().backendEmergencySync.syncStatus === 'synced',
      5000,
      40,
      'Case B post-restart re-sync'
    );
    const activeAfterRestart = cLive.getEmergencyTrackingSnapshot().activeVehicles;
    assert(
      !activeAfterRestart.some((v) => v.vehicleId === 'p4-live-kill-amb'),
      'Case B: Restarted backend must NOT resurrect already-cleared p4-live-kill-amb'
    );

    // ---------------------------------------------------------------------
    // Case C: Real HTTP validation: out-of-order telemetry, stale epoch (409), concurrent syncs, delayed & duplicate responses, reset during in-flight
    // ---------------------------------------------------------------------
    // Out-of-order telemetry directly to /api/emergency/telemetry
    const t1Res = await fetch(`${BASE_URL}/api/emergency/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
        simulationEpoch: 0,
        simulationSecond: 50,
        requestId: 'tel-seq-2',
        vehicleId: 'p4-ooo-emg',
        category: 'police',
        categorySource: 'explicit',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        detectionTimestampSec: 50,
        lastUpdateTimestampSec: 50,
        trackingStatus: 'detected',
        sequenceNumber: 5,
      }),
    });
    assertEqual(t1Res.status, 200, 'Case C: Initial telemetry ingested');

    const tOooRes = await fetch(`${BASE_URL}/api/emergency/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
        simulationEpoch: 0,
        simulationSecond: 50,
        requestId: 'tel-seq-1',
        vehicleId: 'p4-ooo-emg',
        category: 'police',
        categorySource: 'explicit',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        detectionTimestampSec: 40,
        lastUpdateTimestampSec: 40,
        trackingStatus: 'detected',
        sequenceNumber: 3,
      }),
    });
    assertEqual(tOooRes.status, 200, 'Case C: Out-of-order telemetry handled without 500');
    const oooJson = (await tOooRes.json()) as { accepted: boolean; rejectionReason: string | null };
    assertEqual(oooJson.accepted, false, 'Case C: Backend rejects out-of-order telemetry cleanly');

    // Rollover backend emergency epoch to 4 and test stale simulationEpoch rejection (HTTP 409)
    await fetch(`${BASE_URL}/api/emergency/reset?simulationEpoch=4`, { method: 'POST' });
    const sampleIntersections = [
      {
        intersectionId: 'int-01',
        currentPhase: 'NORTH_SOUTH_GREEN',
        phaseTimeElapsed: 5,
        minGreen: 10,
        maxGreen: 60,
        starvationThreshold: 50,
        nsMaxWaitTime: 5,
        ewMaxWaitTime: 5,
        emergencyDirection: null,
        strategy: 'webster',
        strategyVersion: 0,
      },
    ];
    const staleSyncRes = await fetch(`${BASE_URL}/api/emergency/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
        simulationEpoch: 1,
        simulationSecond: 10,
        strategyVersion: 0,
        requestId: 'stale-epoch-sync-1',
        telemetry: [],
        intersections: sampleIntersections,
      }),
    });
    assertEqual(staleSyncRes.status, 409, 'Case C: Backend rejects stale simulationEpoch on /api/emergency/sync with HTTP 409');

    // Delayed, Duplicate, and Stale StrategyVersion checks on frontend applyValidatedBackendEmergencySyncResponse
    const fakeSyncPayload: BackendEmergencySyncResponse = {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: cLive.corridorEpoch,
      simulationSecond: cLive.corridorSecond,
      strategyVersion: 0,
      requestId: 'dup-check-req-1',
      authoritativeAuthority: 'frontend_coordinator_primary',
      acceptedTelemetryCount: 0,
      rejectedTelemetryCount: 0,
      activeVehicles: [],
      recentVehicles: [],
      advisoriesByIntersection: {},
      activeRequests: [],
      recentRequests: [],
      rejectedReasons: [],
    };
    const beforeDup = cLive.getCorridorState().backendEmergencySync.duplicateRejections;
    assertEqual(
      cLive.applyValidatedBackendEmergencySyncResponse(fakeSyncPayload, cLive.corridorSecond, cLive.corridorEpoch, 0, 'dup-check-req-1'),
      true,
      'Case C: Valid sync accepted first time'
    );
    assertEqual(
      cLive.applyValidatedBackendEmergencySyncResponse(fakeSyncPayload, cLive.corridorSecond, cLive.corridorEpoch, 0, 'dup-check-req-1'),
      false,
      'Case C: Duplicate HTTP response rejected cleanly'
    );
    assert(
      cLive.getCorridorState().backendEmergencySync.duplicateRejections > beforeDup,
      'Case C: duplicateRejections counter incremented'
    );

    // Delayed response (>5s staleness window) & stale strategyVersion
    const beforeStale = cLive.getCorridorState().backendEmergencySync.staleRejections;
    assertEqual(
      cLive.applyValidatedBackendEmergencySyncResponse(
        { ...fakeSyncPayload, requestId: 'delayed-req-2' },
        Math.max(0, cLive.corridorSecond - 12), // 12s old > 5s limit
        cLive.corridorEpoch,
        0,
        'delayed-req-2'
      ),
      false,
      'Case C: Delayed response (>5s) rejected safely'
    );
    assertEqual(
      cLive.applyValidatedBackendEmergencySyncResponse(
        { ...fakeSyncPayload, strategyVersion: 99, requestId: 'stale-strat-3' },
        cLive.corridorSecond,
        cLive.corridorEpoch,
        99,
        'stale-strat-3'
      ),
      false,
      'Case C: Stale strategyVersion rejected'
    );
    assert(
      cLive.getCorridorState().backendEmergencySync.staleRejections >= beforeStale + 2,
      'Case C: staleRejections incremented for delayed & stale-strategy responses'
    );

    // Concurrent HTTP sync requests to FastAPI & reset while requests could be in-flight
    const concurrentCalls = await Promise.all(
      [1, 2, 3, 4].map((idx) =>
        fetch(`${BASE_URL}/api/emergency/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
            simulationEpoch: 4,
            simulationSecond: 10 + idx,
            strategyVersion: 0,
            requestId: `conc-sync-${idx}`,
            telemetry: [],
            intersections: sampleIntersections,
          }),
        }).then((r) => r.status)
      )
    );
    concurrentCalls.forEach((status, idx) =>
      assertEqual(status, 200, `Case C: Concurrent sync call ${idx + 1} returned HTTP 200`)
    );

    // Reset coordinator mid-tick while sync could fire
    cLive.step();
    cLive.reset();
    assertEqual(cLive.getCorridorState().simulationSecond, 0, 'Case C: Clean reset while HTTP pipeline active');

    console.log('PASS [Part 4]: Live HTTP emergency failure, crash/recovery, anti-resurrection, OOO, stale, duplicate & concurrency checks passed');
    console.log('ALL STAGE 8.3 LIVE HTTP EMERGENCY FAILURE TESTS PASSED');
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
    await stopUvicorn(serverProc);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

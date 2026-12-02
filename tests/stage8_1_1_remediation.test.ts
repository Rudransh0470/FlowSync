import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TrafficProvider } from '../src/context/TrafficContext';
import {
  CorridorCoordinator,
  MAX_LINK_TRANSIT_DEDUP_IDS,
} from '../src/engine/corridorCoordinator';
import { verifySignalSafety } from '../src/engine/safetyStateMachine';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import { backendClient } from '../src/services/backendClient';
import {
  AdvancedCorridorPredictionResponse,
  BackendEmergencySyncResponse,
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
    throw new Error(`ASSERTION FAILED: ${message} (expected=${String(expected)}, actual=${String(actual)})`);
  }
}

interface DeferredFetchControl {
  url: string;
  aborted: boolean;
  resolveJson: (payload: unknown) => void;
}

async function testAud01StrategySwitchInvalidationAndPreservation(): Promise<void> {
  const originalFetch = globalThis.fetch;
  const controls: DeferredFetchControl[] = [];
  let abortedHistoryCount = 0;
  let abortedPerfCount = 0;

  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/history/record') || url.includes('/api/performance/benchmark')) {
      return new Promise<Response>((resolve, reject) => {
        const entry: DeferredFetchControl = {
          url,
          aborted: false,
          resolveJson: (payload: unknown) =>
            resolve(
              new Response(JSON.stringify(payload), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              })
            ),
        };
        controls.push(entry);
        const signal = init?.signal;
        if (signal) {
          signal.addEventListener(
            'abort',
            () => {
              entry.aborted = true;
              if (url.includes('/api/history/record')) abortedHistoryCount += 1;
              if (url.includes('/api/performance/benchmark')) abortedPerfCount += 1;
              reject(new DOMException('Aborted', 'AbortError'));
            },
            { once: true }
          );
        }
      });
    }
    return Promise.resolve(
      new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  }) as typeof fetch;

  try {
    await backendClient.checkHealth();
    const coordinator = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: 4242,
      historyCollectionIntervalSec: 5,
      config: { arrivalRateLevel: 'moderate' },
    });

    // Advance 5 ticks so collectionIntervalSec=5 triggers historical record + in-flight /api/history/record
    for (let t = 1; t <= 5; t++) {
      coordinator.step();
    }
    const recordsAtT5 = coordinator.getHistoricalService().getRecordsForEpoch(0).length;
    assert(recordsAtT5 >= 3, `Expected >= 3 historical records collected at T=5, got ${recordsAtT5}`);
    assertEqual(backendClient.hasHistoricalSyncInFlight(), true, 'Historical request should be in-flight at T=5');

    // No-op corridor strategy change must NOT invalidate requests or log diagnostics
    const diagCountBeforeNoOp = coordinator.getCorridorState().corridorDiagnostics.length;
    coordinator.setStrategy('webster');
    assertEqual(abortedHistoryCount, 0, 'No-op setStrategy("webster") must not abort in-flight historical request');
    assertEqual(backendClient.hasHistoricalSyncInFlight(), true, 'In-flight historical request remains active on no-op');
    assertEqual(
      coordinator.getCorridorState().corridorDiagnostics.length,
      diagCountBeforeNoOp,
      'No-op setStrategy must not emit duplicate diagnostic'
    );

    // No-op per-node strategy change must return false and preserve requests
    assertEqual(
      coordinator.setNodeStrategy('int-02', 'webster'),
      false,
      'No-op setNodeStrategy returns false'
    );
    assertEqual(abortedHistoryCount, 0, 'No-op setNodeStrategy must not abort historical request');

    // Real strategy change MUST abort/invalidate historical request while preserving collected records
    coordinator.setStrategy('predictive');
    assertEqual(abortedHistoryCount, 1, 'setStrategy("predictive") must abort in-flight historical request');
    assertEqual(backendClient.hasHistoricalSyncInFlight(), false, 'Historical request cleared after setStrategy');
    assertEqual(
      coordinator.getHistoricalService().getRecordsForEpoch(0).length,
      recordsAtT5,
      'Collected historical records must survive setStrategy() intact'
    );

    // Resolving deferred stale historical promise must NOT corrupt status or mark synced
    const staleHistCtrl = controls.find((c) => c.url.includes('/api/history/record'));
    assert(Boolean(staleHistCtrl && staleHistCtrl.aborted), 'Deferred history request marked aborted');
    staleHistCtrl?.resolveJson({
      acceptedRecords: 3,
      duplicateRejections: 0,
      staleRejections: 0,
      snapshot: {
        ...coordinator.getHistoricalAnalyticsSnapshot(),
        schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
        simulationEpoch: 0,
        simulationSecond: 5,
        source: 'backend',
        syncStatus: 'synced',
        lastAcceptedRequestId: 'stale-hist-req',
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    assert(
      coordinator.getHistoricalAnalyticsSnapshot().lastAcceptedRequestId !== 'stale-hist-req',
      'Stale historical response after setStrategy must never overwrite analytics'
    );

    // Direct strategyVersion guard on applyValidatedBackendHistoryResponse
    const beforeHistStale = coordinator.getHistoricalAnalyticsSnapshot().staleRejections;
    const staleHistoryApplied = coordinator.applyValidatedBackendHistoryResponse(
      {
        ...coordinator.getHistoricalAnalyticsSnapshot(),
        schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
        simulationEpoch: 0,
        simulationSecond: 5,
      } as HistoricalAnalyticsSnapshot,
      5,
      0,
      'manual-stale-hist',
      0 // prior strategyVersion
    );
    assertEqual(staleHistoryApplied, false, 'Rejects stale strategyVersion in applyValidatedBackendHistoryResponse');
    assert(
      coordinator.getHistoricalAnalyticsSnapshot().staleRejections > beforeHistStale,
      'Stale history rejection counter incremented'
    );

    // Benchmark triggers in-flight /api/performance/benchmark; setNodeStrategy must abort/invalidate it
    coordinator.runMatchedPerformanceBenchmark({
      durationSec: 15,
      strategies: ['fixed', 'predictive'],
      seed: 7101,
    });
    assertEqual(backendClient.hasPerformanceSyncInFlight(), true, 'Performance request should be in-flight');
    const changed = coordinator.setNodeStrategy('int-02', 'fixed');
    assertEqual(changed, true, 'Changing int-02 to fixed returns true');
    assertEqual(abortedPerfCount, 1, 'setNodeStrategy must abort in-flight performance request');
    assertEqual(backendClient.hasPerformanceSyncInFlight(), false, 'Performance in-flight lock cleared');
    assert(
      coordinator.getPerformanceAnalyticsSnapshot().latestBenchmark !== null,
      'Existing benchmark results survive node strategy change'
    );

    const beforePerfStale = coordinator.getPerformanceAnalyticsSnapshot().staleRejections;
    const stalePerfApplied = coordinator.applyValidatedBackendPerformanceResponse(
      coordinator.getPerformanceAnalyticsSnapshot(),
      coordinator.corridorSecond,
      0,
      'manual-stale-perf',
      1 // prior strategyVersion (now 2)
    );
    assertEqual(stalePerfApplied, false, 'Rejects stale strategyVersion in applyValidatedBackendPerformanceResponse');
    assert(
      coordinator.getPerformanceAnalyticsSnapshot().staleRejections > beforePerfStale,
      'Stale performance rejection counter incremented'
    );

    console.log('PASS [AUD-01]: Strategy switch invalidates historical & performance requests cleanly without losing records');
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

async function testAud02OfflineAndReconnectionPropagation(): Promise<void> {
  const originalFetch = globalThis.fetch;
  let backendAlive = true;

  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (!backendAlive) {
      return Promise.reject(new Error('ECONNREFUSED'));
    }
    if (url.includes('/api/health')) {
      return Promise.resolve(
        new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }
    return Promise.resolve(new Response('{}', { status: 503 }));
  }) as typeof fetch;

  try {
    const aliveInitial = await backendClient.checkHealth();
    assertEqual(aliveInitial, true, 'Mock backend initially alive');

    const coordinator = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: 5151,
      historyCollectionIntervalSec: 5,
      config: { arrivalRateLevel: 'moderate' },
    });

    for (let t = 1; t <= 10; t++) {
      coordinator.step();
    }

    // Seed valid synced backend statuses across Stages 6.3-7.4
    const emgResp: BackendEmergencySyncResponse = {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 0,
      simulationSecond: 10,
      strategyVersion: 0,
      requestId: 'esync-aud02-1',
      authoritativeAuthority: 'frontend_coordinator_primary',
      acceptedTelemetryCount: 1,
      rejectedTelemetryCount: 0,
      activeVehicles: [],
      recentVehicles: [],
      advisoriesByIntersection: {},
      activeRequests: [],
      recentRequests: [],
      rejectedReasons: [],
    };
    assertEqual(coordinator.applyValidatedBackendEmergencySyncResponse(emgResp, 10, 0, 0, 'esync-aud02-1'), true, 'Seeded synced emergency');

    const advLocal = coordinator.getAdvancedPredictionSnapshot();
    const advResp: AdvancedCorridorPredictionResponse = {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 0,
      simulationSecond: 10,
      strategyVersion: 0,
      requestId: 'adv-aud02-1',
      staleNodeIds: [],
      missingNodeIds: [],
      totalCurrentQueue: advLocal.totalCurrentQueue,
      predictedTotalQueue30s: advLocal.predictedTotalQueue30s,
      predictedTotalQueue60s: advLocal.predictedTotalQueue60s,
      predictedTotalQueue120s: advLocal.predictedTotalQueue120s,
      corridorCongestionLevel: advLocal.corridorCongestionLevel,
      corridorSpillbackRisk: advLocal.corridorSpillbackRisk,
      bottleneckIntersectionId: advLocal.bottleneckIntersectionId,
      modelConfidence: advLocal.modelConfidence,
      nodePredictions: advLocal.nodePredictions,
    };
    assertEqual(coordinator.applyValidatedBackendAdvancedPrediction(advResp, 10, 0, 0, 'adv-aud02-1'), true, 'Seeded synced prediction');

    const anomResp: CorridorAnomalySnapshot = {
      ...coordinator.getAnomalySnapshot(),
      requestId: 'anom-aud02-1',
      simulationEpoch: 0,
      simulationSecond: 10,
      strategyVersion: 0,
    };
    assertEqual(coordinator.applyValidatedBackendAnomalyResponse(anomResp, 10, 0, 0, 'anom-aud02-1'), true, 'Seeded synced anomaly');

    const histSnap: HistoricalAnalyticsSnapshot = {
      ...coordinator.getHistoricalAnalyticsSnapshot(),
      simulationEpoch: 0,
      simulationSecond: 10,
      lastAcceptedRequestId: 'hist-aud02-1',
    };
    assertEqual(coordinator.applyValidatedBackendHistoryResponse(histSnap, 10, 0, 'hist-aud02-1', 0), true, 'Seeded synced history');

    coordinator.runMatchedPerformanceBenchmark({ durationSec: 12, strategies: ['fixed', 'webster'], seed: 801 });
    const perfSnap: PerformanceAnalyticsSnapshot = {
      ...coordinator.getPerformanceAnalyticsSnapshot(),
      simulationEpoch: 0,
      simulationSecond: 10,
      lastAcceptedRequestId: 'perf-aud02-1',
    };
    assertEqual(coordinator.applyValidatedBackendPerformanceResponse(perfSnap, 10, 0, 'perf-aud02-1', 0), true, 'Seeded synced perf');

    const recordCountBeforeOffline = coordinator.getHistoricalService().getRecordsForEpoch(0).length;
    assert(recordCountBeforeOffline >= 6, 'Local historical records accumulated prior to offline');

    // Simulate health-check failure + connectivity propagation
    backendAlive = false;
    const probeOffline = await backendClient.checkHealth();
    assertEqual(probeOffline, false, 'Health probe detects backend offline');
    coordinator.syncBackendConnectivity(probeOffline);

    const offlineState = coordinator.getCorridorState();
    assertEqual(offlineState.activeOptimizerSource, 'local', 'Optimizer source switched to local when offline');
    assertEqual(offlineState.backendEmergencySync.syncStatus, 'offline', 'Stage 6.3 emergency sync immediately offline');
    assertEqual(offlineState.advancedPrediction.syncStatus, 'offline', 'Stage 7.1 prediction immediately offline');
    assertEqual(offlineState.advancedPrediction.source, 'local', 'Stage 7.1 prediction source switched to local');
    assertEqual(offlineState.anomalySnapshot.syncStatus, 'offline', 'Stage 7.2 anomaly detection immediately offline');
    assertEqual(offlineState.anomalySnapshot.source, 'local', 'Stage 7.2 anomaly source switched to local');
    assertEqual(offlineState.historicalAnalytics.syncStatus, 'offline', 'Stage 7.3 history immediately offline');
    assertEqual(offlineState.historicalAnalytics.source, 'local', 'Stage 7.3 history source switched to local');
    assertEqual(offlineState.performanceAnalytics.syncStatus, 'offline', 'Stage 7.4 performance immediately offline');
    assertEqual(offlineState.performanceAnalytics.source, 'local', 'Stage 7.4 performance source switched to local');

    // Local data must survive offline transition intact
    assertEqual(
      coordinator.getHistoricalService().getRecordsForEpoch(0).length,
      recordCountBeforeOffline,
      'Local historical records preserved when offline'
    );
    assert(
      offlineState.performanceAnalytics.latestBenchmark !== null,
      'Local benchmark results preserved when offline'
    );

    // Local simulation keeps advancing cleanly offline
    for (let t = 11; t <= 15; t++) {
      coordinator.step();
    }
    assert(
      coordinator.getHistoricalService().getRecordsForEpoch(0).length > recordCountBeforeOffline,
      'Local historical collection continues while backend is offline'
    );

    // Simulate backend recovery
    backendAlive = true;
    const probeOnline = await backendClient.checkHealth();
    assertEqual(probeOnline, true, 'Health probe detects backend recovery');
    coordinator.syncBackendConnectivity(probeOnline);

    const reconnectedState = coordinator.getCorridorState();
    assertEqual(
      reconnectedState.backendEmergencySync.syncStatus,
      'fallback_local',
      'Reconnection restores ready state without falsely claiming synced prior to payload'
    );
    assertEqual(reconnectedState.advancedPrediction.syncStatus, 'fallback_local', 'Prediction ready on reconnect');
    assertEqual(reconnectedState.anomalySnapshot.syncStatus, 'fallback_local', 'Anomaly ready on reconnect');
    assertEqual(reconnectedState.historicalAnalytics.syncStatus, 'fallback_local', 'History ready on reconnect');
    assertEqual(reconnectedState.performanceAnalytics.syncStatus, 'fallback_local', 'Performance ready on reconnect');

    // Verify re-sync works immediately after reconnect
    const emgResp2: BackendEmergencySyncResponse = {
      ...emgResp,
      simulationSecond: 15,
      requestId: 'esync-aud02-2',
    };
    assertEqual(
      coordinator.applyValidatedBackendEmergencySyncResponse(emgResp2, 15, 0, 0, 'esync-aud02-2'),
      true,
      'Backend sync resumes cleanly after reconnection'
    );
    assertEqual(
      coordinator.getCorridorState().backendEmergencySync.syncStatus,
      'synced',
      'Status returns to synced upon valid post-reconnect backend payload'
    );

    // Verify SSR rendering with TrafficProvider mounts cleanly
    const html = renderToStaticMarkup(
      React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
    );
    assert(html.length > 500, 'TrafficProvider + IntersectionMapPage renders cleanly');

    console.log('PASS [AUD-02]: Backend offline propagation & reconnection recovery verified across Stages 6.3-7.4');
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

function testAud03LongRunBoundedTransitDeduplicationAndDeterminism(): void {
  const runLongSimulation = () => {
    const coord = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: 4242,
      enableReverseLinks: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      greenWaveEnabled: true,
      config: { arrivalRateLevel: 'rush_hour' },
    });
    coord.setUseBackendOptimizer(false);

    let emergencyInjected = false;
    for (let t = 1; t <= 3000; t++) {
      if (t === 20 && !emergencyInjected) {
        const emg = coord.submitOperatorEmergencyRequest({
          category: 'ambulance',
          intersectionId: 'int-01',
          travelDirection: 'south',
          vehicleId: 'amb-stress-4242',
        });
        assertEqual(emg.accepted, true, 'Operator emergency vehicle accepted into stress test');
        emergencyInjected = true;
      }
      const st = coord.step();
      if (t % 250 === 0) {
        st.intersections.forEach((node) => {
          const safe = verifySignalSafety({
            north: node.intersection.approaches.north.signalLight,
            south: node.intersection.approaches.south.signalLight,
            east: node.intersection.approaches.east.signalLight,
            west: node.intersection.approaches.west.signalLight,
          });
          assert(safe.isSafe, `Signal invariant safe at tick ${t} for ${node.id}: ${safe.violationMessage ?? ''}`);
        });
      }
    }
    return coord;
  };

  const runA = runLongSimulation();
  const runB = runLongSimulation();
  const stateA = runA.getCorridorState();
  const stateB = runB.getCorridorState();

  const statsA = runA.getLinkDedupStats();
  const statsB = runB.getLinkDedupStats();

  // Verify total cumulative link traffic genuinely exceeded the cap across links so pruning exercised!
  const totalAdaptiveTransferred = stateA.intersections.reduce(
    (sum, n) => sum + n.trafficBreakdown.adaptive.transferredOut,
    0
  );
  const totalFixedTransferred = stateA.intersections.reduce(
    (sum, n) => sum + n.trafficBreakdown.fixed.transferredOut,
    0
  );
  assert(
    totalAdaptiveTransferred > MAX_LINK_TRANSIT_DEDUP_IDS * 4,
    `Expected > ${MAX_LINK_TRANSIT_DEDUP_IDS * 4} cumulative adaptive transfers in 3000 ticks, got ${totalAdaptiveTransferred}`
  );
  assert(
    totalFixedTransferred > MAX_LINK_TRANSIT_DEDUP_IDS * 4,
    `Expected > ${MAX_LINK_TRANSIT_DEDUP_IDS * 4} cumulative fixed transfers in 3000 ticks, got ${totalFixedTransferred}`
  );
  const sumRetainedRecordedAdaptive = statsA.reduce((s, st) => s + st.recordedAdaptiveCount, 0);
  assert(
    sumRetainedRecordedAdaptive < totalAdaptiveTransferred,
    `Eviction must bound retained IDs (${sumRetainedRecordedAdaptive}) well below cumulative transfers (${totalAdaptiveTransferred})`
  );

  // Verify every per-link dedup set stays strictly bounded and conservation holds!
  let sumInTransitAdaptive = 0;
  let sumInTransitFixed = 0;
  statsA.forEach((linkStat) => {
    sumInTransitAdaptive += linkStat.adaptiveInTransitCount;
    sumInTransitFixed += linkStat.fixedInTransitCount;

    const maxAllowedAdaptive = MAX_LINK_TRANSIT_DEDUP_IDS + linkStat.adaptiveInTransitCount + 64;
    const maxAllowedFixed = MAX_LINK_TRANSIT_DEDUP_IDS + linkStat.fixedInTransitCount + 16;

    assert(
      linkStat.recordedAdaptiveCount <= maxAllowedAdaptive,
      `recordedAdaptiveCount unbounded on ${linkStat.linkId}: ${linkStat.recordedAdaptiveCount}`
    );
    assert(
      linkStat.deliveredAdaptiveCount <= maxAllowedAdaptive,
      `deliveredAdaptiveCount unbounded on ${linkStat.linkId}: ${linkStat.deliveredAdaptiveCount}`
    );
    assert(
      linkStat.recordedFixedCount <= maxAllowedFixed,
      `recordedFixedCount unbounded on ${linkStat.linkId}: ${linkStat.recordedFixedCount}`
    );
    assert(
      linkStat.deliveredFixedCount <= maxAllowedFixed,
      `deliveredFixedCount unbounded on ${linkStat.linkId}: ${linkStat.deliveredFixedCount}`
    );
  });

  // Vehicle conservation: total transferredOut == total deliveredToNext + currently inTransit
  const totalAdaptiveTransferredIn = stateA.intersections.reduce(
    (sum, n) => sum + n.trafficBreakdown.adaptive.transferredIn,
    0
  );
  const totalFixedTransferredIn = stateA.intersections.reduce(
    (sum, n) => sum + n.trafficBreakdown.fixed.transferredIn,
    0
  );
  assertEqual(
    totalAdaptiveTransferredIn + sumInTransitAdaptive,
    totalAdaptiveTransferred + 1,
    'Adaptive corridor vehicle conservation: delivered + inTransit === transferredOut + 1 operator injection'
  );
  assertEqual(
    totalFixedTransferredIn + sumInTransitFixed,
    totalFixedTransferred,
    'Fixed corridor vehicle conservation: delivered + inTransit === transferredOut'
  );

  // Emergency vehicle must have cleared or not vanished in 3000 ticks
  const emgSnap = stateA.emergencyTracking;
  assert(
    emgSnap.recentVehicles.some((v) => v.vehicleId === 'amb-stress-4242' && v.status === 'cleared') ||
      emgSnap.activeVehicles.some((v) => v.vehicleId === 'amb-stress-4242'),
    'Emergency vehicle remained accounted for throughout 3000-tick run'
  );

  // Check active duplicate suppression STILL works after 3000-tick eviction!
  const sampleTransit = stateA.adaptiveVehiclesInTransit[0];
  if (sampleTransit) {
    const duplicateOutcome = (runA as unknown as {
      handleDepartureCandidate: (
        sourceId: string,
        mode: 'adaptive' | 'fixed',
        dir: 'north' | 'south' | 'east' | 'west',
        veh: typeof sampleTransit.vehicle,
        sec: number
      ) => string;
    }).handleDepartureCandidate(
      sampleTransit.originIntersectionId,
      'adaptive',
      sampleTransit.departureDirection,
      sampleTransit.vehicle,
      stateA.simulationSecond
    );
    assertEqual(
      duplicateOutcome,
      'reject',
      'Active in-transit vehicle ID cannot be evicted or duplicated even after 3000-tick pruning'
    );
  }

  // Deterministic parity between Run A and Run B over 3000 ticks
  assertEqual(stateA.corridorSecond, stateB.corridorSecond, '3000-tick simulationSecond deterministic');
  assertEqual(stateA.totalVehiclesServed, stateB.totalVehiclesServed, '3000-tick totalVehiclesServed deterministic');
  assertEqual(stateA.totalVehiclesQueued, stateB.totalVehiclesQueued, '3000-tick totalVehiclesQueued deterministic');
  assertEqual(
    JSON.stringify(stateA.perIntersectionQueueCounts),
    JSON.stringify(stateB.perIntersectionQueueCounts),
    '3000-tick perIntersectionQueueCounts deterministic'
  );
  assertEqual(
    JSON.stringify(statsA),
    JSON.stringify(statsB),
    '3000-tick bounded link dedup counts deterministic across seeded runs'
  );

  // Controlled burst check: confirm eviction protects active in-transit & active emergency IDs while blocking duplicates
  const burstCoord = new CorridorCoordinator({
    strategy: 'webster',
    baseSeed: 9191,
    continuationRate: 1.0,
    config: { arrivalRateLevel: 'light' },
  });
  burstCoord.setUseBackendOptimizer(false);
  const internalBurst = burstCoord as unknown as {
    links: Array<{
      config: { id: string; fromIntersectionId: string; toIntersectionId: string; fromDepartureDirection: 'south' };
      adaptiveInTransit: Array<{ vehicleId: string }>;
      recordedAdaptiveIds: Set<string>;
      deliveredAdaptiveIds: Set<string>;
    }>;
    handleDepartureCandidate: (
      sourceId: string,
      mode: 'adaptive' | 'fixed',
      dir: 'north' | 'south' | 'east' | 'west',
      veh: {
        id: string;
        direction: 'north' | 'south' | 'east' | 'west';
        entrySecond: number;
        type: 'car' | 'bus' | 'emergency';
      },
      sec: number
    ) => string;
  };
  const targetLink = internalBurst.links.find((l) => l.config.id === 'link-int-01-to-int-02-south')!;
  assert(Boolean(targetLink), 'Found primary link for controlled burst dedup test');

  // Record 1 protected emergency first, then 220 ordinary vehicles and advance until delivered
  const emgRecOutcome = internalBurst.handleDepartureCandidate(
    'int-01',
    'adaptive',
    'south',
    { id: 'burst-emg-protected', direction: 'south', entrySecond: 0, type: 'emergency' },
    0
  );
  assertEqual(emgRecOutcome, 'transfer', 'Protected burst emergency recorded onto link');
  for (let i = 1; i <= 220; i++) {
    const out = internalBurst.handleDepartureCandidate(
      'int-01',
      'adaptive',
      'south',
      { id: `burst-veh-${i}`, direction: 'south', entrySecond: 0, type: 'car' },
      0
    );
    assertEqual(out, 'transfer', `Burst vehicle ${i} recorded onto link`);
  }
  assertEqual(
    targetLink.recordedAdaptiveIds.has('burst-emg-protected'),
    true,
    'Active emergency still in transit remains in recordedAdaptiveIds'
  );

  for (let stepIdx = 0; stepIdx < 35; stepIdx++) {
    burstCoord.step();
  }
  assert(
    targetLink.deliveredAdaptiveIds.size <= MAX_LINK_TRANSIT_DEDUP_IDS + 64,
    `Delivered dedup set bounded after burst eviction (actual=${targetLink.deliveredAdaptiveIds.size})`
  );
  assertEqual(
    targetLink.recordedAdaptiveIds.has('burst-veh-220'),
    true,
    'Most recent burst vehicle retained in dedup set after eviction'
  );
  const dupRecent = internalBurst.handleDepartureCandidate(
    'int-01',
    'adaptive',
    'south',
    { id: 'burst-veh-220', direction: 'south', entrySecond: burstCoord.corridorSecond, type: 'car' },
    burstCoord.corridorSecond
  );
  assertEqual(dupRecent, 'reject', 'Duplicate prevention remains active for retained IDs post-eviction');

  // Verify no duplicate vehicle IDs exist inside any controller queue
  stateA.intersections.forEach((node) => {
    const ctrl = runA.getController(node.id)!;
    (['north', 'south', 'east', 'west'] as const).forEach((dir) => {
      const q = ctrl.getQueueSnapshot(dir, 'adaptive');
      const seen = new Set<string>();
      q.forEach((v) => {
        assert(!seen.has(v.id), `No duplicate vehicle ID ${v.id} in ${node.id}:${dir} adaptive queue`);
        seen.add(v.id);
      });
    });
  });

  console.log(
    `PASS [AUD-03]: 3000-tick stress test passed — transferred=${totalAdaptiveTransferred}, stats=${JSON.stringify(
      statsA.map((s) => `${s.linkId}:${s.recordedAdaptiveCount}/${s.deliveredAdaptiveCount}`)
    )}`
  );
}

async function main(): Promise<void> {
  await testAud01StrategySwitchInvalidationAndPreservation();
  await testAud02OfflineAndReconnectionPropagation();
  testAud03LongRunBoundedTransitDeduplicationAndDeterminism();
  console.log('ALL STAGE 8.1.1 REMEDIATION TESTS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

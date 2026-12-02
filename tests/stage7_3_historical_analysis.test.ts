import { execFileSync } from 'child_process';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CorridorHistoricalPanelView } from '../src/components/corridor/CorridorHistoricalPanel';
import { TrafficProvider } from '../src/context/TrafficContext';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { HistoricalTrafficService } from '../src/engine/historicalTrafficService';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import {
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  HistoricalAnalyticsSnapshot,
  HistoricalRecord,
} from '../src/types/traffic';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) {
    throw new Error(`ASSERTION FAILED: ${msg} (expected=${String(expected)}, actual=${String(actual)})`);
  }
}

function makeRecord(
  nodeId: 'int-01' | 'int-02' | 'int-03',
  epoch: number,
  simSec: number,
  q: number,
  wait: number,
  tp: number,
  served: number,
  strat: 'fixed' | 'webster' | 'predictive' = 'webster',
  cong: HistoricalRecord['congestionLevel'] = 'MODERATE'
): HistoricalRecord {
  return {
    recordId: `hrec-e${epoch}-${nodeId}-t${simSec}`,
    schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
    simulationEpoch: epoch,
    simulationSecond: simSec,
    wallTimestampMs: 1700000000000 + simSec * 1000,
    intersectionId: nodeId,
    nsVehicles: Math.floor(q / 2),
    ewVehicles: q - Math.floor(q / 2),
    totalQueueLength: q,
    averageWaitTimeSec: wait,
    trafficDensityPct: Math.min(100, q * 3),
    vehicleThroughputInterval: tp,
    cumulativeVehiclesServed: served,
    congestionLevel: cong,
    signalPhase: 'NORTH_SOUTH_GREEN',
    phaseTimeElapsed: 6,
    greenDurationScheduled: 28,
    emergencyEventCount: 0,
    spillbackEventCount: 0,
    anomalyCount: 0,
    optimizationStrategy: strat,
  };
}

function testIntervalCollectionDedupOooEpochIsolationAndRetention(): void {
  const svc = new HistoricalTrafficService(5);

  // Empty dataset handling
  const emptySnap = svc.query({ simulationEpoch: 0, windowSec: 60 });
  assertEqual(emptySnap.retainedRecordsCount, 0, 'Empty repository has 0 records');
  assertEqual(emptySnap.summary.congestionDirection, 'insufficient_data', 'Empty repository flags insufficient_data');

  // Record intervals
  const b1 = svc.ingestBatch([
    makeRecord('int-01', 0, 5, 10, 12, 4, 4),
    makeRecord('int-02', 0, 5, 16, 18, 6, 6),
    makeRecord('int-03', 0, 5, 8, 10, 5, 5),
  ]);
  assertEqual(b1.accepted, 3, 'Accepts initial interval records');

  // Duplicate rejected cleanly
  const dup = svc.ingestBatch([makeRecord('int-01', 0, 5, 99, 99, 99, 99)]);
  assertEqual(dup.accepted, 0, 'Duplicate record rejected');
  assertEqual(dup.duplicateRejected, 1, 'Duplicate counter incremented');

  // Out-of-order timestamp rejected
  const ooo = svc.ingestBatch([makeRecord('int-01', 0, 2, 10, 10, 1, 1)]);
  assertEqual(ooo.accepted, 0, 'Out-of-order record rejected');
  assertEqual(ooo.staleRejected, 1, 'Stale/out-of-order counter incremented');

  // Epoch isolation + bounded epochs
  svc.resetForEpoch(1);
  svc.ingestBatch([makeRecord('int-01', 1, 5, 22, 24, 3, 3, 'predictive', 'HIGH')]);
  assertEqual(svc.getRecordsForEpoch(0).length, 3, 'Epoch 0 records preserved cleanly');
  assertEqual(svc.getRecordsForEpoch(1).length, 1, 'Epoch 1 isolated from Epoch 0');

  // Stale epoch ingestion rejected when activeEpoch=1
  const staleEp = svc.ingestBatch([makeRecord('int-01', 0, 10, 12, 12, 2, 6)]);
  assertEqual(staleEp.staleRejected, 1, 'Stale epoch batch rejected cleanly');

  // Bounded retention (>190 intervals * 3 = 570 -> capped at 540)
  for (let i = 1; i <= 190; i++) {
    const t = i * 5 + 10;
    svc.ingestBatch([
      makeRecord('int-01', 1, t, 12, 14, 3, i * 3),
      makeRecord('int-02', 1, t, 14, 16, 4, i * 4),
      makeRecord('int-03', 1, t, 10, 11, 2, i * 2),
    ]);
  }
  assertEqual(svc.getRecordsForEpoch(1).length, 540, 'Bounded retention caps epoch at 540 records');
}

function testWindowsComparisonPeaksStrategyHistoryAndSafetyIsolation(): void {
  const svc = new HistoricalTrafficService(5);
  const recs: HistoricalRecord[] = [];
  // Bucket 0 (0..60): low load; Bucket 1 (60..120): sudden surge at int-02; Bucket 2 (300..360): easing
  const timePoints = [
    { t: 10, q: [8, 10, 6], w: [10, 12, 8], tp: [5, 4, 6], strat: 'fixed' as const, cong: ['LOW', 'LOW', 'LOW'] as const },
    { t: 20, q: [9, 11, 7], w: [10, 14, 9], tp: [5, 4, 6], strat: 'fixed' as const, cong: ['LOW', 'LOW', 'LOW'] as const },
    { t: 30, q: [10, 12, 8], w: [12, 15, 10], tp: [5, 5, 6], strat: 'fixed' as const, cong: ['LOW', 'MODERATE', 'LOW'] as const },
    { t: 70, q: [18, 28, 14], w: [22, 34, 16], tp: [6, 3, 5], strat: 'webster' as const, cong: ['MODERATE', 'HIGH', 'MODERATE'] as const },
    { t: 80, q: [20, 32, 16], w: [24, 38, 18], tp: [6, 3, 5], strat: 'webster' as const, cong: ['MODERATE', 'CRITICAL', 'MODERATE'] as const },
    { t: 90, q: [19, 30, 15], w: [20, 36, 17], tp: [7, 4, 6], strat: 'webster' as const, cong: ['MODERATE', 'CRITICAL', 'MODERATE'] as const },
    { t: 310, q: [11, 14, 9], w: [12, 16, 10], tp: [8, 7, 7], strat: 'predictive' as const, cong: ['LOW', 'MODERATE', 'LOW'] as const },
  ];

  const cum = [0, 0, 0];
  timePoints.forEach((pt) => {
    (['int-01', 'int-02', 'int-03'] as const).forEach((nid, ni) => {
      cum[ni] += pt.tp[ni];
      recs.push(makeRecord(nid, 0, pt.t, pt.q[ni], pt.w[ni], pt.tp[ni], cum[ni], pt.strat, pt.cong[ni]));
    });
  });
  svc.ingestBatch(recs);

  const s60 = svc.query({ simulationEpoch: 0, windowSec: 60 });
  const s300 = svc.query({ simulationEpoch: 0, windowSec: 300 });
  const s900 = svc.query({ simulationEpoch: 0, windowSec: 900 });

  assertEqual(s60.trends.length, 3, 'Three distinct 1-minute buckets');
  assertEqual(s300.trends.length, 2, 'Two 5-minute buckets');
  assertEqual(s900.trends.length, 1, 'One 15-minute bucket');

  assertEqual(s60.summary.mostCongestedIntersectionId, 'int-02', 'INT-02 identified as most congested');
  assertEqual(s60.summary.highestThroughputIntersectionId, 'int-01', 'INT-01 identified as highest throughput');
  assertEqual(s60.peakAnalysis.highestWaitWindow, 'T+60s..120s', 'Peak waiting window detected accurately');
  assert(
    s60.peakAnalysis.unusualIncreaseWindows.includes('T+60s..120s'),
    'Unusual increase window detected when queue jumped >40% and >=6 veh'
  );

  // Strategy comparisons: fixed & webster have >= 3 distinct intervals, predictive only has 1 -> flagged insufficient!
  const fixedHist = s60.strategyHistory.find((s) => s.strategy === 'fixed')!;
  const webHist = s60.strategyHistory.find((s) => s.strategy === 'webster')!;
  const predHist = s60.strategyHistory.find((s) => s.strategy === 'predictive')!;
  assertEqual(fixedHist.sufficientData, true, 'Fixed has sufficient observations');
  assertEqual(webHist.sufficientData, true, 'Webster has sufficient observations');
  assertEqual(predHist.sufficientData, false, 'Predictive flagged insufficient (<3 intervals)');
  assertEqual(predHist.avgQueueLength, null, 'Insufficient strategy avoids fabricating metrics');

  // Verify Coordinator read-only isolation + signal immutability + offline fallback + stale rejection
  const c1 = new CorridorCoordinator({ baseSeed: 4545, historyCollectionIntervalSec: 5, config: { arrivalRateLevel: 'moderate' } });
  const c2 = new CorridorCoordinator({ baseSeed: 4545, historyCollectionIntervalSec: 15, config: { arrivalRateLevel: 'moderate' } });
  c1.setUseBackendOptimizer(false);
  c2.setUseBackendOptimizer(false);
  for (let t = 1; t <= 40; t++) {
    const st1 = c1.step();
    const st2 = c2.step();
    assertEqual(
      JSON.stringify(st1.intersections.map((i) => i.intersection.currentPhase)),
      JSON.stringify(st2.intersections.map((i) => i.intersection.currentPhase)),
      `Collection interval never changes signal state at t=${t}`
    );
    assert(!st1.intersections.some((i) => i.intersection.safetyViolationDetected), `Zero safety faults at t=${t}`);
  }
  const snap1 = c1.getHistoricalAnalyticsSnapshot();
  assertEqual(snap1.retainedRecordsCount, 24, '8 intervals * 3 nodes = 24 records over 40s at 5s interval');
  assertEqual(snap1.syncStatus, 'fallback_local', 'Offline mode stays cleanly on fallback_local');

  // Reject stale epoch response on applyValidatedBackendHistoryResponse
  assertEqual(
    c1.applyValidatedBackendHistoryResponse({ ...snap1, simulationEpoch: 99 }, 40, 0),
    false,
    'Rejects mismatched epoch backend historical snapshot'
  );

  // UI SSR checks (populated + empty states)
  const emptyHtml = renderToStaticMarkup(
    React.createElement(CorridorHistoricalPanelView, {
      snapshot: new HistoricalTrafficService().query(),
      selectedIntersection: 'all',
      selectedWindowSec: 60,
      selectedEpoch: 0,
      selectedMetric: 'queue',
    })
  );
  assert(emptyHtml.includes('Insufficient historical intervals collected yet'), 'Renders clear empty state');

  const fullMapHtml = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(fullMapHtml.includes('Historical Traffic Analysis'), 'Mounted cleanly on IntersectionMapPage');
}

function testTypeScriptPythonExactParity(): void {
  const svc = new HistoricalTrafficService(5);
  const recs: HistoricalRecord[] = [];
  const cum = { 'int-01': 0, 'int-02': 0, 'int-03': 0 };
  [5, 15, 35, 70, 95].forEach((t, idx) => {
    (['int-01', 'int-02', 'int-03'] as const).forEach((nid) => {
      const tp = nid === 'int-01' ? 6 : 4;
      cum[nid] += tp;
      recs.push(
        makeRecord(
          nid,
          0,
          t,
          10 + idx * 3 + (nid === 'int-02' ? 5 : 0),
          12 + idx * 4,
          tp,
          cum[nid],
          t < 60 ? 'webster' : 'predictive',
          t >= 70 && nid === 'int-02' ? 'HIGH' : 'MODERATE'
        )
      );
    });
  });
  svc.ingestBatch(recs);
  const tsSnap = svc.query({ simulationEpoch: 0, windowSec: 60, intersectionId: 'all' });

  const pyScript = `
import json, sys
sys.path.insert(0, 'backend')
from services.history_service import BackendHistoricalTrafficService, HistoricalRecordBatchRequestModel, HistoricalQueryRequestModel
svc = BackendHistoricalTrafficService()
recs = json.loads(sys.stdin.read())
svc.ingest_batch(HistoricalRecordBatchRequestModel(
    schemaVersion='1.0.0', simulationEpoch=0, simulationSecond=95, requestId='parity-hist', records=recs
))
snap = svc.query(HistoricalQueryRequestModel(simulationEpoch=0, windowSec=60, intersectionId='all')).model_dump()
print(json.dumps(snap))
`;
  const rawPy = execFileSync('python', ['-c', pyScript], {
    input: JSON.stringify(recs),
    encoding: 'utf-8',
  });
  const pySnap = JSON.parse(rawPy) as HistoricalAnalyticsSnapshot;

  assertEqual(tsSnap.summary.totalVehiclesServed, pySnap.summary.totalVehiclesServed, 'Parity totalVehiclesServed');
  assertEqual(tsSnap.summary.overallAvgWaitSec, pySnap.summary.overallAvgWaitSec, 'Parity overallAvgWaitSec');
  assertEqual(tsSnap.summary.overallAvgQueueLength, pySnap.summary.overallAvgQueueLength, 'Parity overallAvgQueueLength');
  assertEqual(tsSnap.summary.mostCongestedIntersectionId, pySnap.summary.mostCongestedIntersectionId, 'Parity peak node');
  assertEqual(tsSnap.summary.congestionDirection, pySnap.summary.congestionDirection, 'Parity congestionDirection');
  assertEqual(tsSnap.trends.length, pySnap.trends.length, 'Parity trend buckets length');

  let compared = 5;
  tsSnap.trends.forEach((tb, i) => {
    const pb = pySnap.trends[i];
    assertEqual(tb.avgQueueLength, pb.avgQueueLength, `Bucket ${i} avgQueueLength`);
    assertEqual(tb.avgWaitTimeSec, pb.avgWaitTimeSec, `Bucket ${i} avgWaitTimeSec`);
    assertEqual(tb.avgDensityPct, pb.avgDensityPct, `Bucket ${i} avgDensityPct`);
    assertEqual(tb.totalThroughput, pb.totalThroughput, `Bucket ${i} totalThroughput`);
    assertEqual(tb.congestionFrequencyPct, pb.congestionFrequencyPct, `Bucket ${i} congestionPct`);
    compared += 5;
  });
  console.log(`PASS: TypeScript <-> Python Stage 7.3 parity verified across ${compared} historical metrics`);
}

function runMatchedStrategyAndPerformanceBenchmark(): void {
  // Matched-seed simulation benchmark across Fixed vs Webster vs Predictive (180s each)
  const runMatched = (strategy: 'fixed' | 'webster' | 'predictive') => {
    const c = new CorridorCoordinator({
      strategy,
      baseSeed: 8181,
      greenWaveEnabled: strategy !== 'fixed',
      enableSpillbackProtection: true,
      historyCollectionIntervalSec: 5,
      config: { arrivalRateLevel: 'moderate' },
    });
    c.setUseBackendOptimizer(false);

    const tSim0 = performance.now();
    for (let t = 1; t <= 180; t++) c.step();
    const simTotalMs = performance.now() - tSim0;

    const tQuery0 = performance.now();
    const snap = c.queryHistoricalAnalytics({ simulationEpoch: 0, windowSec: 60 });
    const queryMs = performance.now() - tQuery0;

    return { strategy, snap, simTotalMs, queryMs };
  };

  const results = (['fixed', 'webster', 'predictive'] as const).map(runMatched);
  const websterSnap = results[1].snap;

  // Verify exact data completeness (180s / 5s = 36 intervals * 3 nodes = 108 records)
  assertEqual(websterSnap.retainedRecordsCount, 108, '100% completeness: 108 records collected over 180s');
  assertEqual(websterSnap.summary.recordsPerIntersection['int-01'], 36, '36 records for int-01');
  assertEqual(websterSnap.summary.recordsPerIntersection['int-02'], 36, '36 records for int-02');
  assertEqual(websterSnap.summary.recordsPerIntersection['int-03'], 36, '36 records for int-03');

  // Verify exact arithmetic correctness against raw retained records
  const rawRecs = websterSnap.trends.reduce((s, b) => s + b.sampleCount, 0);
  assertEqual(rawRecs, 108, 'Bucket sample sum matches total retained records (108)');

  console.log('\n--- Stage 7.3 Matched Historical Analysis Benchmark (180s @ 5s interval) ---');
  console.log(
    JSON.stringify({
      completenessPct: 100,
      totalRecordsPerRun: websterSnap.retainedRecordsCount,
      recordsPerIntersection: websterSnap.summary.recordsPerIntersection,
      matchedStrategyRuns: results.map((r) => ({
        strategy: r.strategy,
        totalVehiclesServedInterval: r.snap.summary.totalVehiclesServed,
        avgQueueLength: r.snap.summary.overallAvgQueueLength,
        avgWaitTimeSec: r.snap.summary.overallAvgWaitSec,
        congestionIncidents: r.snap.summary.totalCongestionIncidents,
        queryAggregationMs: +r.queryMs.toFixed(3),
      })),
    })
  );
}

function main(): void {
  testIntervalCollectionDedupOooEpochIsolationAndRetention();
  testWindowsComparisonPeaksStrategyHistoryAndSafetyIsolation();
  testTypeScriptPythonExactParity();
  runMatchedStrategyAndPerformanceBenchmark();
  console.log('ALL STAGE 7.3 HISTORICAL TRAFFIC ANALYSIS TESTS PASSED');
}

main();

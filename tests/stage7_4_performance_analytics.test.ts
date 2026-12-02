import { execFileSync } from 'child_process';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CorridorPerformancePanelView } from '../src/components/corridor/CorridorPerformancePanel';
import { TrafficProvider } from '../src/context/TrafficContext';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import {
  buildIntersectionPerformanceReports,
  evaluateSingleRunPerformance,
} from '../src/engine/performanceAnalytics';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import {
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  HistoricalRecord,
  IntersectionPerformanceReport,
  LiveCorridorPerformanceTelemetry,
  StrategyPerformanceReport,
} from '../src/types/traffic';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) {
    throw new Error(`ASSERTION FAILED: ${msg} (expected=${String(expected)}, actual=${String(actual)})`);
  }
}

function makeTestRecord(
  nodeId: 'int-01' | 'int-02' | 'int-03',
  simSec: number,
  q: number,
  wait: number,
  served: number,
  cong: HistoricalRecord['congestionLevel'] = 'MODERATE',
  spill = 0,
  emg = 0
): HistoricalRecord {
  return {
    recordId: `rec-${nodeId}-${simSec}`,
    schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
    simulationEpoch: 0,
    simulationSecond: simSec,
    wallTimestampMs: 1700000000000 + simSec * 1000,
    intersectionId: nodeId,
    nsVehicles: Math.floor(q / 2),
    ewVehicles: q - Math.floor(q / 2),
    totalQueueLength: q,
    averageWaitTimeSec: wait,
    trafficDensityPct: Math.min(100, q * 3),
    vehicleThroughputInterval: 4,
    cumulativeVehiclesServed: served,
    congestionLevel: cong,
    signalPhase: 'NORTH_SOUTH_GREEN',
    phaseTimeElapsed: 5,
    greenDurationScheduled: 28,
    emergencyEventCount: emg,
    spillbackEventCount: spill,
    anomalyCount: 0,
    optimizationStrategy: 'webster',
  };
}

function testMissingDataNoDoubleCountingAndReproducibleBenchmarks(): void {
  // 1. Missing physical transit / emergency observations must return null (never fabricated!)
  const cEmpty = new CorridorCoordinator({ baseSeed: 3131 });
  cEmpty.setUseBackendOptimizer(false);
  const emptyPerf = cEmpty.getPerformanceAnalyticsSnapshot();
  assertEqual(emptyPerf.authoritativeAuthority, 'analytics_read_only', 'Strict read-only authority');
  assertEqual(emptyPerf.liveObservation.corridor.avgCorridorTravelTimeSec, null, 'Travel time null without transit');
  assertEqual(emptyPerf.liveObservation.corridor.stopsPerVehicle, null, 'Stops/veh null without transit');
  assertEqual(emptyPerf.liveObservation.emergency.emergencyCompletionRatePct, null, 'Completion rate null without emergencies');

  // 2. Live run: verify no double counting across corridor intersections
  const cLive = new CorridorCoordinator({
    strategy: 'predictive',
    baseSeed: 8400,
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: true,
    historyCollectionIntervalSec: 5,
    config: { arrivalRateLevel: 'moderate' },
  });
  cLive.setUseBackendOptimizer(false);
  for (let t = 1; t <= 60; t++) {
    cLive.step();
  }
  const snapLive = cLive.getPerformanceAnalyticsSnapshot();
  const eff = snapLive.liveObservation.efficiency;
  assert(
    eff.uniqueCorridorVehiclesServed <= eff.intersectionPassesServed,
    `Unique exits (${eff.uniqueCorridorVehiclesServed}) <= total intersection passes (${eff.intersectionPassesServed})`
  );
  assert(eff.uniqueCorridorVehiclesServed > 0, 'Measured unique corridor exits > 0');
  assert(
    snapLive.liveObservation.corridor.transitArrivalsCount > 0 &&
      snapLive.liveObservation.corridor.avgCorridorTravelTimeSec !== null,
    'Physical transit arrivals support measured travel time & stops/veh'
  );
  assertEqual(snapLive.liveObservation.emergency.safetyInvariantViolations, 0, 'Zero safety violations');

  // 3. Signal determinism invariance: running matched benchmark does NOT touch live coordinator clock/signals!
  const beforeClock = cLive.getCorridorState().simulationSecond;
  const beforePhases = JSON.stringify(cLive.getCorridorState().intersections.map((i) => i.intersection.currentPhase));

  const benchRun1 = cLive.runMatchedPerformanceBenchmark({
    scenario: 'moderate',
    durationSec: 140,
    baseSeed: 8400,
    repeatedRuns: 2,
  });

  const cReplay = new CorridorCoordinator({ baseSeed: 8400 });
  cReplay.setUseBackendOptimizer(false);
  const benchRun2 = cReplay.runMatchedPerformanceBenchmark({
    scenario: 'moderate',
    durationSec: 140,
    baseSeed: 8400,
    repeatedRuns: 2,
  });

  assertEqual(cLive.getCorridorState().simulationSecond, beforeClock, 'Live clock untouched after benchmark');
  assertEqual(
    JSON.stringify(cLive.getCorridorState().intersections.map((i) => i.intersection.currentPhase)),
    beforePhases,
    'Live phases untouched after benchmark'
  );
  assertEqual(benchRun1.safetyInvariantVerified, true, 'All benchmark & feature-impact runs preserve safety');
  assertEqual(benchRun1.strategyReports.length, 3, 'Covers Fixed, Webster, and Predictive');
  assertEqual(benchRun1.featureImpacts.length, 3, 'Covers Green-Wave, Spillback, Emergency impact comparisons');

  // Matched-seed reproducibility check
  assertEqual(
    JSON.stringify(benchRun1.strategyReports.map((r) => r.efficiency)),
    JSON.stringify(benchRun2.strategyReports.map((r) => r.efficiency)),
    'Identical baseSeed & repeatedRuns produce identical strategy efficiency results'
  );
  // Variability calculated across 2 runs
  const predRep = benchRun1.strategyReports.find((r) => r.strategy === 'predictive')!;
  assertEqual(predRep.runCount, 2, 'Repeated run count preserved');
  assert(predRep.variability !== null, 'Multi-run variability stats computed');

  // Epoch isolation & stale response rejection
  assertEqual(
    cLive.applyValidatedBackendPerformanceResponse(
      { ...cLive.getPerformanceAnalyticsSnapshot(), simulationEpoch: 99 },
      60,
      0
    ),
    false,
    'Rejects mismatched epoch backend performance snapshot'
  );
  cLive.reset();
  assertEqual(cLive.getPerformanceAnalyticsSnapshot().simulationEpoch, 1, 'Epoch reset clears epoch cleanly');
  assertEqual(cLive.getPerformanceAnalyticsSnapshot().benchmarkRuns.length, 0, 'Previous epoch benchmark isolated');

  // Print actual observed Stage 7.4 Benchmark Table for report
  console.log('\n--- Stage 7.4 Controlled Matched-Seed Benchmark (Moderate, 2x140s, Seed 8400/9400) ---');
  console.log(
    JSON.stringify({
      benchmarkId: benchRun1.benchmarkId,
      safetyInvariantVerified: benchRun1.safetyInvariantVerified,
      strategies: benchRun1.strategyReports.map((r) => ({
        strategy: r.strategy,
        uniqueServed: r.efficiency.uniqueCorridorVehiclesServed,
        avgQueue: r.efficiency.avgQueueLength,
        avgQueueStdDev: r.variability?.avgQueueStdDev ?? 0,
        avgWait: r.efficiency.avgWaitTimeSec,
        avgWaitStdDev: r.variability?.avgWaitStdDev ?? 0,
        congestionPct: r.congestion.congestionFrequencyPct,
        spillbackIncidents: r.congestion.spillbackIncidents,
        emergencyClearanceSec: r.emergency.avgEmergencyClearanceTimeSec,
        avgTravelTimeSec: r.corridor.avgCorridorTravelTimeSec,
        stopsPerVehicle: r.corridor.stopsPerVehicle,
      })),
      featureImpacts: benchRun1.featureImpacts.map((f) => ({
        feature: f.featureName,
        deltas: f.deltas,
        safetyViolationsOn: f.enabledSummary?.safetyViolations,
        safetyViolationsOff: f.disabledSummary?.safetyViolations,
      })),
    })
  );

  // Dashboard SSR checks (populated + empty)
  const panelHtml = renderToStaticMarkup(
    React.createElement(CorridorPerformancePanelView, {
      snapshot: { ...snapLive, benchmarkRuns: [benchRun1], latestBenchmark: benchRun1 },
    })
  );
  assert(panelHtml.includes('Performance Analytics &amp; Strategy Comparison'), 'Panel heading rendered');
  assert(panelHtml.includes('Controlled Matched-Seed Strategy'), 'Benchmark section rendered');

  const fullMapHtml = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(fullMapHtml.includes('Performance Analytics'), 'Mounted on IntersectionMapPage');
}

function testTypeScriptPythonFormulaParity(): void {
  const recs: HistoricalRecord[] = [];
  for (const t of [5, 10, 15, 20]) {
    recs.push(makeTestRecord('int-01', t, 10, 12, t * 2, 'MODERATE', 0, 0));
    recs.push(makeTestRecord('int-02', t, 26, 30, Math.round(t * 1.5), 'HIGH', t === 15 ? 1 : 0, t === 10 ? 1 : 0));
    recs.push(makeTestRecord('int-03', t, 8, 10, Math.round(t * 1.8), 'LOW', 0, 0));
  }

  const liveTelem: LiveCorridorPerformanceTelemetry = {
    simulationEpoch: 0,
    simulationSecond: 20,
    durationSec: 20,
    uniqueCorridorVehiclesServed: 42,
    intersectionPassesServed: 106,
    maxQueueByNode: { 'int-01': 14, 'int-02': 30, 'int-03': 10 },
    maxWaitByNode: { 'int-01': 16, 'int-02': 38, 'int-03': 12 },
    saturationSecondsTotal: 7,
    transitArrivalsCount: 28,
    transitTravelTimeSumSec: 392,
    transitStopsOnArrivalCount: 9,
    platoonDetectedCount: 4,
    platoonArrivedCount: 3,
    platoonVehiclesArrivedTotal: 14,
    platoonVehiclesArrivedOnGreen: 9,
    emergencyUnitsTotal: 1,
    emergencyUnitsCompleted: 1,
    emergencyResponseTimeSamplesSec: [2],
    emergencyClearanceTimeSamplesSec: [14],
    emergencyPreemptionActivations: 1,
    safetyInvariantViolations: 0,
    strategyPerNode: { 'int-01': 'webster', 'int-02': 'webster', 'int-03': 'webster' },
    globalStrategy: 'webster',
  };

  const tsStrategy = evaluateSingleRunPerformance({
    strategy: 'webster',
    epochRecords: recs,
    liveTelemetry: liveTelem,
    collectionIntervalSec: 5,
    dataOrigin: 'controlled_benchmark',
  });
  const tsIntersections = buildIntersectionPerformanceReports({
    records: recs,
    liveTelemetry: liveTelem,
  });

  const pyScript = `
import json, sys
sys.path.insert(0, 'backend')
from services.history_service import HistoricalRecordModel
from services.performance_service import (
    LiveCorridorPerformanceTelemetryModel,
    build_intersection_performance_reports,
    evaluate_single_run_performance,
)
payload = json.loads(sys.stdin.read())
recs = [HistoricalRecordModel(**r) for r in payload['records']]
live = LiveCorridorPerformanceTelemetryModel(**payload['liveTelemetry'])
srep = evaluate_single_run_performance('webster', recs, live, 5, 'controlled_benchmark').model_dump()
ireps = [r.model_dump() for r in build_intersection_performance_reports(recs, live)]
print(json.dumps({'strategy': srep, 'intersections': ireps}))
`;

  const rawPy = execFileSync('python', ['-c', pyScript], {
    input: JSON.stringify({ records: recs, liveTelemetry: liveTelem }),
    encoding: 'utf-8',
  });
  const pyOut = JSON.parse(rawPy) as {
    strategy: StrategyPerformanceReport;
    intersections: IntersectionPerformanceReport[];
  };

  assertEqual(
    JSON.stringify(tsStrategy.efficiency),
    JSON.stringify(pyOut.strategy.efficiency),
    'Exact TS/Python parity on efficiency metrics'
  );
  assertEqual(
    JSON.stringify(tsStrategy.congestion),
    JSON.stringify(pyOut.strategy.congestion),
    'Exact TS/Python parity on congestion metrics'
  );
  assertEqual(
    JSON.stringify(tsStrategy.emergency),
    JSON.stringify(pyOut.strategy.emergency),
    'Exact TS/Python parity on emergency metrics'
  );
  assertEqual(
    JSON.stringify(tsStrategy.corridor),
    JSON.stringify(pyOut.strategy.corridor),
    'Exact TS/Python parity on corridor metrics'
  );
  tsIntersections.forEach((ti, i) => {
    const pi = pyOut.intersections[i];
    assertEqual(ti.bottleneckScore, pi.bottleneckScore, `Node ${ti.intersectionId} bottleneckScore`);
    assertEqual(ti.queueSharePct, pi.queueSharePct, `Node ${ti.intersectionId} queueSharePct`);
    assertEqual(ti.throughputSharePct, pi.throughputSharePct, `Node ${ti.intersectionId} tpSharePct`);
  });

  console.log('PASS: TypeScript <-> Python Stage 7.4 performance parity verified cleanly');
}

function main(): void {
  testMissingDataNoDoubleCountingAndReproducibleBenchmarks();
  testTypeScriptPythonFormulaParity();
  console.log('ALL STAGE 7.4 PERFORMANCE ANALYTICS & STRATEGY COMPARISON TESTS PASSED');
}

main();

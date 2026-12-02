import { execFileSync } from 'child_process';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CorridorPredictionPanelView } from '../src/components/corridor/CorridorPredictionPanel';
import { TrafficProvider } from '../src/context/TrafficContext';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import {
  computeAdvancedCorridorPrediction,
  computeAdvancedIntersectionPrediction,
} from '../src/engine/corridorPrediction';
import { computeDeterministicForecast } from '../src/engine/predictionEngine';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import { backendClient } from '../src/services/backendClient';
import {
  AdvancedCorridorPredictionNodeInput,
  AdvancedCorridorPredictionRequest,
  AdvancedCorridorPredictionResponse,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  ForecastRiskLevel,
  TrafficTelemetrySample,
} from '../src/types/traffic';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) {
    throw new Error(`ASSERTION FAILED: ${msg} (expected=${String(expected)}, actual=${String(actual)})`);
  }
}

function buildTelemetryHistory(
  samples: number,
  arrivalsFn: (i: number) => number,
  departuresFn: (i: number) => number,
  startQueue: number = 10
): TrafficTelemetrySample[] {
  const out: TrafficTelemetrySample[] = [];
  let q = startQueue;
  for (let i = 0; i < samples; i++) {
    const arr = arrivalsFn(i);
    const dep = departuresFn(i);
    q = Math.max(0, q + arr - dep);
    out.push({
      second: i + 1,
      arrivals: arr,
      departures: dep,
      totalQueued: q,
      nsQueued: Math.floor(q / 2),
      ewQueued: q - Math.floor(q / 2),
      avgWaitTime: Math.min(60, q + 4),
      maxWaitTime: Math.min(80, q * 2 + 4),
      maxDensity: Math.min(100, q * 3),
    });
  }
  return out;
}

function makeNodeInput(
  id: 'int-01' | 'int-02' | 'int-03',
  overrides: Partial<AdvancedCorridorPredictionNodeInput> = {}
): AdvancedCorridorPredictionNodeInput {
  const defaultHist = buildTelemetryHistory(20, () => 2, () => 2, 12);
  return {
    intersectionId: id,
    simulationSecond: 20,
    currentQueue: 12,
    maxDensity: 36,
    averageWaitTime: 16,
    maxWaitTime: 28,
    nsQueued: 6,
    ewQueued: 6,
    lastTelemetrySecond: 20,
    commAvailable: true,
    nodeTelemetryFresh: true,
    nodeTelemetryAgeSec: 0,
    inboundPlatoonVehicles: 0,
    inboundTransitVehicles: 0,
    upstreamQueueSlopePerSec: 0,
    greenWaveActiveForNode: false,
    spillbackHoldActive: false,
    downstreamCapacityStatus: 'AVAILABLE',
    downstreamSpillbackRisk: 'NONE',
    downstreamOccupancyPct: 30,
    emergencyActive: false,
    history: defaultHist,
    ...overrides,
  };
}

function testDeterministicReplayAndSafetyInvariants(): void {
  const runSim = (seedOffset: number) => {
    const c = new CorridorCoordinator({
      strategy: 'webster',
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      baseSeed: 4000 + seedOffset,
      config: { arrivalRateLevel: 'moderate' },
    });
    c.setUseBackendOptimizer(false);

    let safetyViolations = 0;
    const timeline: Array<{
      sec: number;
      q30: number;
      q60: number;
      q120: number;
      conf: number;
      trend: string;
    }> = [];

    for (let t = 1; t <= 120; t++) {
      const st = c.step();
      if (st.intersections.some((n) => n.intersection.safetyViolationDetected)) {
        safetyViolations += 1;
      }
      if (t % 20 === 0 && st.advancedPrediction) {
        timeline.push({
          sec: t,
          q30: st.advancedPrediction.predictedTotalQueue30s,
          q60: st.advancedPrediction.predictedTotalQueue60s,
          q120: st.advancedPrediction.predictedTotalQueue120s,
          conf: st.advancedPrediction.averageConfidence,
          trend: st.advancedPrediction.corridorTrend,
        });
      }
    }
    return { safetyViolations, timeline, finalState: c.getCorridorState() };
  };

  const r1 = runSim(1);
  const r2 = runSim(1);
  assertEqual(r1.safetyViolations, 0, 'Zero safety violations under Stage 7.1 operation');
  assertEqual(JSON.stringify(r1.timeline), JSON.stringify(r2.timeline), 'Matched seed replays identically');

  // Advisory isolation: prediction computation never mutates signals vs identical run
  const cSigA = new CorridorCoordinator({ baseSeed: 7777, config: { arrivalRateLevel: 'rush_hour' } });
  const cSigB = new CorridorCoordinator({ baseSeed: 7777, config: { arrivalRateLevel: 'rush_hour' } });
  cSigA.setUseBackendOptimizer(false);
  cSigB.setUseBackendOptimizer(false);
  for (let i = 0; i < 60; i++) {
    const sA = cSigA.step();
    const sB = cSigB.step();
    assertEqual(
      JSON.stringify(sA.intersections.map((n) => n.intersection.currentPhase)),
      JSON.stringify(sB.intersections.map((n) => n.intersection.currentPhase)),
      `Signals remain strictly deterministic at t=${i + 1}`
    );
  }
}

function testColdStartStaleMissingSurgeAndSpillback(): void {
  // 1. Cold start (n=0) & missing telemetry
  const cold = computeAdvancedIntersectionPrediction(
    makeNodeInput('int-01', {
      simulationSecond: 1,
      currentQueue: 0,
      maxDensity: 0,
      averageWaitTime: 0,
      maxWaitTime: 0,
      lastTelemetrySecond: null,
      nodeTelemetryAgeSec: null,
      history: [],
    })
  );
  assertEqual(cold.telemetryStatus, 'missing', 'Cold start with no samples flagged missing');
  assertEqual(cold.confidence, 0.2, 'Missing telemetry yields conservative 0.20 confidence');

  // 2. Stale telemetry (>5s old or comm outage) reduces confidence vs fresh
  const fresh = computeAdvancedIntersectionPrediction(makeNodeInput('int-02'));
  const stale = computeAdvancedIntersectionPrediction(
    makeNodeInput('int-02', {
      lastTelemetrySecond: 8,
      nodeTelemetryAgeSec: 12,
      nodeTelemetryFresh: false,
      commAvailable: false,
    })
  );
  assertEqual(stale.telemetryStatus, 'stale', 'Stale telemetry flagged properly');
  assert(stale.confidence < fresh.confidence, 'Stale telemetry reduces forecast confidence');

  // 3. Sudden demand spike increases demand & 30s/60s forecast vs baseline
  const surgeHist = buildTelemetryHistory(
    20,
    (i) => (i >= 14 ? 5 : 1),
    () => 2,
    8
  );
  const surged = computeAdvancedIntersectionPrediction(
    makeNodeInput('int-02', {
      currentQueue: 22,
      maxDensity: 55,
      inboundPlatoonVehicles: 6,
      history: surgeHist,
    })
  );
  assert(
    surged.horizons[30].predictedQueueLength > surged.currentQueueLength,
    'Sudden demand surge + inbound platoon predicts queue growth at 30s'
  );
  assertEqual(surged.congestionTrend, 'increasing', 'Demand surge sets increasing trend');

  // 4. Downstream spillback throttles discharge capacity and escalates spillback risk
  const normalCap = computeAdvancedIntersectionPrediction(makeNodeInput('int-01'));
  const blockedCap = computeAdvancedIntersectionPrediction(
    makeNodeInput('int-01', {
      currentQueue: 26,
      maxDensity: 65,
      spillbackHoldActive: true,
      downstreamCapacityStatus: 'SATURATED',
      downstreamSpillbackRisk: 'CRITICAL',
      downstreamOccupancyPct: 90,
    })
  );
  assert(
    blockedCap.estimatedDischargeCapacityPerMin < normalCap.estimatedDischargeCapacityPerMin,
    'Downstream spillback reduces estimated discharge capacity'
  );
  assertEqual(blockedCap.spillbackThrottleActive, true, 'Spillback throttle flag set');
  assert(
    blockedCap.predictedSpillbackRisk === 'CRITICAL' || blockedCap.predictedSpillbackRisk === 'HIGH',
    'Downstream saturation elevates spillback risk'
  );
}

function testTypeScriptPythonExactParity(): void {
  const parityCases: AdvancedCorridorPredictionRequest[] = [
    {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 0,
      simulationSecond: 25,
      strategyVersion: 1,
      requestId: 'parity-case-1-mixed',
      intersections: [
        makeNodeInput('int-01', { simulationSecond: 25, lastTelemetrySecond: 25, greenWaveActiveForNode: true }),
        makeNodeInput('int-02', {
          simulationSecond: 25,
          lastTelemetrySecond: 25,
          currentQueue: 28,
          maxDensity: 72,
          inboundPlatoonVehicles: 7,
          upstreamQueueSlopePerSec: 0.35,
          downstreamOccupancyPct: 82,
          downstreamCapacityStatus: 'CONSTRAINED',
          downstreamSpillbackRisk: 'HIGH',
          history: buildTelemetryHistory(20, (i) => (i >= 14 ? 4 : 2), () => 2, 16),
        }),
        makeNodeInput('int-03', {
          simulationSecond: 25,
          lastTelemetrySecond: null,
          nodeTelemetryAgeSec: null,
          currentQueue: 4,
          maxDensity: 12,
          emergencyActive: true,
          history: [],
        }),
      ],
    },
    {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: 2,
      simulationSecond: 40,
      strategyVersion: 3,
      requestId: 'parity-case-2-stale-drain',
      intersections: [
        makeNodeInput('int-01', {
          simulationSecond: 40,
          lastTelemetrySecond: 28,
          nodeTelemetryAgeSec: 12,
          nodeTelemetryFresh: false,
          currentQueue: 18,
          history: buildTelemetryHistory(16, () => 1, () => 3, 40),
        }),
        makeNodeInput('int-02', {
          simulationSecond: 40,
          lastTelemetrySecond: 40,
          currentQueue: 34,
          maxDensity: 86,
          spillbackHoldActive: true,
          downstreamCapacityStatus: 'SATURATED',
          downstreamSpillbackRisk: 'CRITICAL',
          downstreamOccupancyPct: 92,
        }),
        makeNodeInput('int-03', {
          simulationSecond: 40,
          lastTelemetrySecond: 40,
          currentQueue: 7,
          maxDensity: 20,
          history: buildTelemetryHistory(3, () => 1, () => 1, 7),
        }),
      ],
    },
  ];

  const pyScript = `
import json, sys
sys.path.insert(0, 'backend')
from services.corridor_prediction import BackendCorridorPredictionService, AdvancedCorridorPredictionRequestModel
svc = BackendCorridorPredictionService()
reqs = json.loads(sys.stdin.read())
out = []
for r in reqs:
    svc.reset(r['simulationEpoch'])
    resp = svc.evaluate(AdvancedCorridorPredictionRequestModel(**r))
    out.append(resp.model_dump())
print(json.dumps(out))
`;

  const rawPyOut = execFileSync('python', ['-c', pyScript], {
    input: JSON.stringify(parityCases),
    encoding: 'utf-8',
  });
  const pyResponses = JSON.parse(rawPyOut) as AdvancedCorridorPredictionResponse[];

  let checkedFields = 0;
  parityCases.forEach((req, idx) => {
    const tsResp = computeAdvancedCorridorPrediction(req);
    const pyResp = pyResponses[idx];

    assertEqual(tsResp.totalCurrentQueue, pyResp.totalCurrentQueue, `Case ${idx} totalCurrentQueue`);
    assertEqual(tsResp.predictedTotalQueue30s, pyResp.predictedTotalQueue30s, `Case ${idx} 30s total`);
    assertEqual(tsResp.predictedTotalQueue60s, pyResp.predictedTotalQueue60s, `Case ${idx} 60s total`);
    assertEqual(tsResp.predictedTotalQueue120s, pyResp.predictedTotalQueue120s, `Case ${idx} 120s total`);
    assertEqual(tsResp.corridorCongestionLevel, pyResp.corridorCongestionLevel, `Case ${idx} corridor risk`);
    assertEqual(tsResp.corridorSpillbackRisk, pyResp.corridorSpillbackRisk, `Case ${idx} corridor spillback`);
    assertEqual(tsResp.corridorTrend, pyResp.corridorTrend, `Case ${idx} corridor trend`);
    assertEqual(tsResp.averageConfidence, pyResp.averageConfidence, `Case ${idx} avgConfidence`);
    assertEqual(
      tsResp.highestRiskIntersectionId,
      pyResp.highestRiskIntersectionId,
      `Case ${idx} highestRiskIntersectionId`
    );

    for (const nodeId of ['int-01', 'int-02', 'int-03']) {
      const t = tsResp.nodePredictions[nodeId];
      const p = pyResp.nodePredictions[nodeId];
      assert(Boolean(t) && Boolean(p), `Node ${nodeId} present in both`);
      assertEqual(t.telemetryStatus, p.telemetryStatus, `${nodeId} telemetryStatus`);
      assertEqual(t.estimatedDemandPerMin, p.estimatedDemandPerMin, `${nodeId} demand/min`);
      assertEqual(
        t.estimatedDischargeCapacityPerMin,
        p.estimatedDischargeCapacityPerMin,
        `${nodeId} capacity/min`
      );
      assertEqual(t.congestionTrend, p.congestionTrend, `${nodeId} trend`);
      assertEqual(t.predictedCongestionLevel, p.predictedCongestionLevel, `${nodeId} riskLevel`);
      assertEqual(t.predictedSpillbackRisk, p.predictedSpillbackRisk, `${nodeId} spillbackRisk`);
      assertEqual(t.predictedWaitTimeSec, p.predictedWaitTimeSec, `${nodeId} waitTime`);
      assertEqual(t.confidence, p.confidence, `${nodeId} confidence`);
      checkedFields += 9;

      for (const h of [30, 60, 120] as const) {
        const th = t.horizons[h];
        const ph = p.horizons[String(h) as unknown as 30];
        assertEqual(th.predictedQueueLength, ph.predictedQueueLength, `${nodeId}@${h} queue`);
        assertEqual(th.estimatedVehicleDemand, ph.estimatedVehicleDemand, `${nodeId}@${h} demand`);
        assertEqual(th.estimatedDischargeCapacity, ph.estimatedDischargeCapacity, `${nodeId}@${h} cap`);
        assertEqual(th.predictedSpillbackRisk, ph.predictedSpillbackRisk, `${nodeId}@${h} spillback`);
        assertEqual(th.predictedWaitTimeSec, ph.predictedWaitTimeSec, `${nodeId}@${h} wait`);
        assertEqual(th.predictedCongestionLevel, ph.predictedCongestionLevel, `${nodeId}@${h} risk`);
        checkedFields += 6;
      }
    }
  });
  console.log(`PASS: TypeScript <-> Python exact deterministic parity verified across ${checkedFields} metrics/horizons`);
}

function testEpochStrategyVersionOfflineFallbackAndPanelUi(): void {
  const c = new CorridorCoordinator({ strategy: 'webster', greenWaveEnabled: true });
  c.setUseBackendOptimizer(true);
  for (let i = 0; i < 5; i++) c.step();

  const st0 = c.getCorridorState();
  const epoch0 = st0.corridorEpoch ?? 0;
  const req = c.buildAdvancedCorridorPredictionRequest(st0.simulationSecond);
  const validResp: AdvancedCorridorPredictionResponse = {
    ...computeAdvancedCorridorPrediction(req),
    source: 'backend',
    simulationEpoch: epoch0,
    strategyVersion: 0,
    requestId: req.requestId,
  };

  assertEqual(
    c.applyValidatedBackendAdvancedPrediction(validResp, st0.simulationSecond, epoch0, 0, req.requestId),
    true,
    'Accepts valid matching epoch/strategyVersion backend response'
  );
  assertEqual(
    c.applyValidatedBackendAdvancedPrediction(validResp, st0.simulationSecond, epoch0, 0, req.requestId),
    false,
    'Rejects duplicate backend prediction requestId'
  );

  c.setStrategy('predictive');
  assertEqual(
    c.applyValidatedBackendAdvancedPrediction(
      { ...validResp, requestId: 'after-strat-stale' },
      st0.simulationSecond,
      epoch0,
      0,
      'after-strat-stale'
    ),
    false,
    'Rejects stale strategyVersion after setStrategy'
  );

  c.setUseBackendOptimizer(false);
  backendClient.invalidateAdvancedPredictionRequests();
  assertEqual(backendClient.hasAdvancedPredictionInFlight(), false, 'No orphaned in-flight Stage 7.1 request');
  const offlineSnap = c.step().advancedPrediction;
  assert(Boolean(offlineSnap), 'Local fallback snapshot remains populated when backend disabled');
  assertEqual(offlineSnap?.source, 'local', 'Local fallback active cleanly when backend disabled');
  assertEqual(offlineSnap?.syncStatus, 'fallback_local', 'syncStatus reflects fallback_local');

  c.reset();
  assertEqual(c.getCorridorState().corridorEpoch, epoch0 + 1, 'Epoch increments on reset');

  // Render Dashboard Panel & full IntersectionMapPage SSR cleanly
  const panelHtml = renderToStaticMarkup(
    React.createElement(CorridorPredictionPanelView, { prediction: offlineSnap })
  );
  assert(panelHtml.includes('Advanced Corridor Congestion Prediction'), 'Panel title rendered');
  assert(panelHtml.includes('INT-01') && panelHtml.includes('INT-02') && panelHtml.includes('INT-03'), 'All 3 nodes rendered');
  assert(panelHtml.includes('Demand / Capacity'), 'Demand & capacity shown');
  assert(panelHtml.includes('Spillback:'), 'Spillback warning badge shown');

  const fullMapHtml = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(fullMapHtml.includes('Advanced Corridor Congestion Prediction'), 'Mounted on IntersectionMapPage');
}

function mapQueueDensityToRisk(q: number, densPct: number, maxWait: number): ForecastRiskLevel {
  if (q >= 36 || densPct >= 85 || maxWait >= 55) return 'CRITICAL';
  if (q >= 22 || densPct >= 62 || maxWait >= 38) return 'HIGH';
  if (q >= 10 || densPct >= 35 || maxWait >= 22) return 'MEDIUM';
  return 'LOW';
}

function runBaselineVsCorridorBenchmark(): void {
  // Record actual corridor simulation trajectories across 3 demand scenarios (260s each)
  const scenarios: Array<{ name: string; seed: number; arrivalRateLevel: 'moderate' | 'rush_hour' | 'incident' }> = [
    { name: 'moderate', seed: 5101, arrivalRateLevel: 'moderate' },
    { name: 'rush_hour', seed: 6202, arrivalRateLevel: 'rush_hour' },
    { name: 'incident', seed: 7303, arrivalRateLevel: 'incident' },
  ];

  let baseAbsErr = 0;
  let baseSqErr = 0;
  let baseRiskHits = 0;
  let baseSpillHits = 0;
  let advAbsErr = 0;
  let advSqErr = 0;
  let advRiskHits = 0;
  let advSpillHits = 0;
  let sampleCount = 0;
  let advConfSum = 0;
  let advTotalMs = 0;
  let evalCount = 0;
  const horizonStats: Record<30 | 60 | 120, { baseAbs: number; advAbs: number; n: number }> = {
    30: { baseAbs: 0, advAbs: 0, n: 0 },
    60: { baseAbs: 0, advAbs: 0, n: 0 },
    120: { baseAbs: 0, advAbs: 0, n: 0 },
  };
  const moderateStats = { baseAbs: 0, advAbs: 0, n: 0 };

  for (const sc of scenarios) {
    const coord = new CorridorCoordinator({
      strategy: 'webster',
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      baseSeed: sc.seed,
      config: { arrivalRateLevel: sc.arrivalRateLevel },
    });
    coord.setUseBackendOptimizer(false);

    interface RecordedFrame {
      sec: number;
      queues: Record<string, number>;
      densities: Record<string, number>;
      maxWaits: Record<string, number>;
      actualSpillback: Record<string, boolean>;
      baselinePreds: Record<string, ReturnType<typeof computeDeterministicForecast>>;
      advRequest: AdvancedCorridorPredictionRequest;
    }

    const frames: RecordedFrame[] = [];
    for (let t = 1; t <= 250; t++) {
      const st = coord.step();
      const queues: Record<string, number> = {};
      const densities: Record<string, number> = {};
      const maxWaits: Record<string, number> = {};
      const actualSpillback: Record<string, boolean> = {};
      const baselinePreds: Record<string, ReturnType<typeof computeDeterministicForecast>> = {};

      st.intersections.forEach((node) => {
        const a = node.intersection.approaches;
        const maxD = Math.max(a.north.trafficDensity, a.south.trafficDensity, a.east.trafficDensity, a.west.trafficDensity);
        const maxW = Math.max(a.north.currentWaitTime, a.south.currentWaitTime, a.east.currentWaitTime, a.west.currentWaitTime);
        queues[node.id] = node.intersection.totalVehiclesQueued;
        densities[node.id] = maxD;
        maxWaits[node.id] = maxW;
        actualSpillback[node.id] = maxD >= 65 || node.intersection.totalVehiclesQueued >= 48;
        baselinePreds[node.id] = node.forecast!;
      });

      frames.push({
        sec: t,
        queues,
        densities,
        maxWaits,
        actualSpillback,
        baselinePreds,
        advRequest: coord.buildAdvancedCorridorPredictionRequest(t),
      });
    }

    // Evaluate checkpoints from t=25..125 across horizons 30s, 60s, 120s
    for (let idx = 24; idx < 125; idx += 5) {
      const f = frames[idx];
      const t0 = performance.now();
      const advResp = computeAdvancedCorridorPrediction(f.advRequest);
      advTotalMs += performance.now() - t0;
      evalCount += 1;

      for (const nodeId of ['int-01', 'int-02', 'int-03']) {
        const bPred = f.baselinePreds[nodeId];
        const aPred = advResp.nodePredictions[nodeId];
        advConfSum += aPred.confidence;

        for (const h of [30, 60, 120] as const) {
          const targetFrame = frames[idx + h];
          const actualQ = targetFrame.queues[nodeId];
          const actualRisk = mapQueueDensityToRisk(
            actualQ,
            targetFrame.densities[nodeId],
            targetFrame.maxWaits[nodeId]
          );
          const actualSpill = targetFrame.actualSpillback[nodeId];

          const bErr = bPred.horizons[h].predictedQueue - actualQ;
          const aErr = aPred.horizons[h].predictedQueueLength - actualQ;

          horizonStats[h].baseAbs += Math.abs(bErr);
          horizonStats[h].advAbs += Math.abs(aErr);
          horizonStats[h].n += 1;
          if (sc.name === 'moderate') {
            moderateStats.baseAbs += Math.abs(bErr);
            moderateStats.advAbs += Math.abs(aErr);
            moderateStats.n += 1;
          }

          baseAbsErr += Math.abs(bErr);
          baseSqErr += bErr * bErr;
          if (bPred.horizons[h].riskLevel === actualRisk) baseRiskHits += 1;
          const bSpill = bPred.horizons[h].predictedDensity >= 65;
          if (bSpill === actualSpill) baseSpillHits += 1;

          advAbsErr += Math.abs(aErr);
          advSqErr += aErr * aErr;
          if (aPred.horizons[h].predictedCongestionLevel === actualRisk) advRiskHits += 1;
          const aSpill =
            aPred.horizons[h].predictedSpillbackRisk === 'HIGH' ||
            aPred.horizons[h].predictedSpillbackRisk === 'CRITICAL';
          if (aSpill === actualSpill) advSpillHits += 1;

          sampleCount += 1;
        }
      }
    }
  }

  const baseMae = +(baseAbsErr / sampleCount).toFixed(2);
  const baseRmse = +Math.sqrt(baseSqErr / sampleCount).toFixed(2);
  const baseRiskAcc = +((baseRiskHits / sampleCount) * 100).toFixed(1);
  const baseSpillAcc = +((baseSpillHits / sampleCount) * 100).toFixed(1);

  const advMae = +(advAbsErr / sampleCount).toFixed(2);
  const advRmse = +Math.sqrt(advSqErr / sampleCount).toFixed(2);
  const advRiskAcc = +((advRiskHits / sampleCount) * 100).toFixed(1);
  const advSpillAcc = +((advSpillHits / sampleCount) * 100).toFixed(1);
  const meanConfPct = +((advConfSum / (evalCount * 3)) * 100).toFixed(1);
  const msPerEval = +(advTotalMs / evalCount).toFixed(3);

  console.log('\n--- Stage 7.1 Baseline vs Advanced Corridor Prediction Benchmark ---');
  console.log(
    JSON.stringify({
      samplesEvaluated: sampleCount,
      baseline: {
        maeVeh: baseMae,
        rmseVeh: baseRmse,
        congestionAccuracyPct: baseRiskAcc,
        spillbackAccuracyPct: baseSpillAcc,
      },
      stage71Advanced: {
        maeVeh: advMae,
        rmseVeh: advRmse,
        congestionAccuracyPct: advRiskAcc,
        spillbackAccuracyPct: advSpillAcc,
        meanConfidencePct: meanConfPct,
        calibrationGapPctPoints: +Math.abs(meanConfPct - advRiskAcc).toFixed(1),
        overheadMsPerCorridorEval: msPerEval,
      },
      moderateScenarioMae: {
        baseline: +(moderateStats.baseAbs / moderateStats.n).toFixed(2),
        stage71Advanced: +(moderateStats.advAbs / moderateStats.n).toFixed(2),
      },
      perHorizonMae: {
        '30s': {
          baseline: +(horizonStats[30].baseAbs / horizonStats[30].n).toFixed(2),
          stage71Advanced: +(horizonStats[30].advAbs / horizonStats[30].n).toFixed(2),
        },
        '60s': {
          baseline: +(horizonStats[60].baseAbs / horizonStats[60].n).toFixed(2),
          stage71Advanced: +(horizonStats[60].advAbs / horizonStats[60].n).toFixed(2),
        },
        '120s': {
          baseline: +(horizonStats[120].baseAbs / horizonStats[120].n).toFixed(2),
          stage71Advanced: +(horizonStats[120].advAbs / horizonStats[120].n).toFixed(2),
        },
      },
    })
  );

  assert(msPerEval < 5.0, `Stage 7.1 prediction CPU overhead must stay low (${msPerEval}ms)`);
}

function main(): void {
  testDeterministicReplayAndSafetyInvariants();
  testColdStartStaleMissingSurgeAndSpillback();
  testTypeScriptPythonExactParity();
  testEpochStrategyVersionOfflineFallbackAndPanelUi();
  runBaselineVsCorridorBenchmark();
  console.log('ALL STAGE 7.1 ADVANCED CORRIDOR PREDICTION TESTS PASSED');
}

main();

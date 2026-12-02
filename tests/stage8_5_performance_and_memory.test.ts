import { performance } from 'perf_hooks';
import {
  CorridorCoordinator,
  MAX_LINK_TRANSIT_DEDUP_IDS,
} from '../src/engine/corridorCoordinator';
import { computeAdvancedCorridorPrediction } from '../src/engine/corridorPrediction';
import { IntersectionController } from '../src/engine/intersectionController';
import { verifySignalSafety } from '../src/engine/safetyStateMachine';
import {
  OptimizationStrategy,
  TrafficConfig,
} from '../src/types/traffic';

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

function roundTo(v: number, d: number = 4): number {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

function forceGc(): void {
  if (typeof globalThis.gc === 'function') {
    globalThis.gc();
  }
}

function memSnapshot() {
  const m = process.memoryUsage();
  return {
    heapUsedMB: roundTo(m.heapUsed / (1024 * 1024), 2),
    heapTotalMB: roundTo(m.heapTotal / (1024 * 1024), 2),
    rssMB: roundTo(m.rss / (1024 * 1024), 2),
  };
}

function computeLatencies(samples: number[]) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const n = sorted.length;
  const total = samples.reduce((s, x) => s + x, 0);
  const pct = (p: number) => sorted[Math.min(n - 1, Math.floor((n - 1) * p))];
  return {
    avgMs: roundTo(total / n, 4),
    medianMs: roundTo(pct(0.5), 4),
    p95Ms: roundTo(pct(0.95), 4),
    p99Ms: roundTo(pct(0.99), 4),
    maxMs: roundTo(sorted[n - 1], 4),
    totalMs: roundTo(total, 2),
  };
}

// =========================================================================
// PART A: Baseline Performance Profiling (3 Strategies x 4 Traffic Profiles)
// =========================================================================
function runPartABaseline(): void {
  const strategies: OptimizationStrategy[] = ['fixed', 'webster', 'predictive'];
  const profiles: Array<TrafficConfig['arrivalRateLevel']> = [
    'light',
    'moderate',
    'rush_hour',
    'incident',
  ];
  const SEED = 8501;
  const TICKS = 300;
  const rows: Array<Record<string, unknown>> = [];

  for (const profile of profiles) {
    for (const strategy of strategies) {
      const c = new CorridorCoordinator({
        strategy,
        baseSeed: SEED,
        greenWaveEnabled: true,
        enableSpillbackProtection: true,
        enableCorridorEmergencyPreemption: true,
        config: { arrivalRateLevel: profile },
      });
      c.setUseBackendOptimizer(false);

      const durations: number[] = [];
      let maxQueue = 0;
      let safetyViolations = 0;

      for (let t = 1; t <= TICKS; t++) {
        const t0 = performance.now();
        const st = c.step();
        durations.push(performance.now() - t0);
        if (st.totalVehiclesQueued > maxQueue) maxQueue = st.totalVehiclesQueued;
        st.intersections.forEach((n) => {
          const safe = verifySignalSafety({
            north: n.intersection.approaches.north.signalLight,
            south: n.intersection.approaches.south.signalLight,
            east: n.intersection.approaches.east.signalLight,
            west: n.intersection.approaches.west.signalLight,
          });
          if (!safe.isSafe || n.intersection.safetyViolationDetected) {
            safetyViolations += 1;
          }
        });
      }

      const fin = c.getCorridorState();
      const generated = fin.intersections.reduce(
        (s, n) => s + n.trafficBreakdown.adaptive.localGenerated,
        0
      );
      const lat = computeLatencies(durations);

      rows.push({
        profile,
        strategy,
        ...lat,
        generated,
        served: fin.totalVehiclesServed,
        currentQueue: fin.totalVehiclesQueued,
        maxQueue,
        avgWaitSec: fin.averageWaitTimeOverall,
        spillbackIncidents: fin.spillbackSummary.spillbackIncidentsObserved,
        safetyViolations,
      });
    }
  }

  // Emergency overhead differential check (moderate, 300 ticks, same seed)
  const measureEmergencyOverhead = (withEmergencies: boolean) => {
    const c = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: SEED,
      config: { arrivalRateLevel: 'moderate' },
    });
    c.setUseBackendOptimizer(false);
    const times: number[] = [];
    for (let t = 1; t <= TICKS; t++) {
      if (withEmergencies && (t === 20 || t === 100 || t === 180)) {
        c.submitOperatorEmergencyRequest({
          category: 'ambulance',
          intersectionId: 'int-01',
          travelDirection: 'south',
          vehicleId: `parta-emg-${t}`,
        });
      }
      const t0 = performance.now();
      c.step();
      times.push(performance.now() - t0);
    }
    return computeLatencies(times);
  };
  const noEmg = measureEmergencyOverhead(false);
  const withEmg = measureEmergencyOverhead(true);

  console.log('PART_A_BASELINE_JSON:', JSON.stringify({ rows, noEmg, withEmg }));
}

// =========================================================================
// PART B, C & G: Long-Duration Stability (up to 20,000 ticks), Forced GC Memory & High-Load Queue Attribution
// =========================================================================
function runPartsBCGStabilityAndMemory(): void {
  const measureLongRun = (params: {
    label: string;
    ticks: number;
    level: TrafficConfig['arrivalRateLevel'];
    seed: number;
    withEmergencies?: boolean;
  }) => {
    forceGc();
    const initMem = memSnapshot();

    const c = new CorridorCoordinator({
      strategy: 'predictive',
      baseSeed: params.seed,
      enableReverseLinks: true,
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      historyCollectionIntervalSec: 5,
      config: { arrivalRateLevel: params.level },
    });
    c.setUseBackendOptimizer(false);

    const checkpoints = [1000, 5000, 10000, 15000, 20000].filter((x) => x <= params.ticks);
    const cpRows: Array<Record<string, unknown>> = [];
    const windowTimes: number[] = [];
    let safetyViolations = 0;
    let totalInj = 0;

    const runT0 = performance.now();
    for (let t = 1; t <= params.ticks; t++) {
      if (params.withEmergencies && t % 500 === 50) {
        const r = c.submitOperatorEmergencyRequest({
          category: 'ambulance',
          intersectionId: 'int-01',
          travelDirection: 'south',
          vehicleId: `${params.label}-emg-${t}`,
        });
        if (r.accepted) totalInj += 1;
      }

      const t0 = performance.now();
      const st = c.step();
      windowTimes.push(performance.now() - t0);

      if (t % 250 === 0) {
        st.intersections.forEach((n) => {
          const s = verifySignalSafety({
            north: n.intersection.approaches.north.signalLight,
            south: n.intersection.approaches.south.signalLight,
            east: n.intersection.approaches.east.signalLight,
            west: n.intersection.approaches.west.signalLight,
          });
          if (!s.isSafe || n.intersection.safetyViolationDetected) safetyViolations += 1;
        });
      }

      if (checkpoints.includes(t)) {
        forceGc();
        const m = memSnapshot();
        const comm = c.getCommunicationService();
        const dedup = c.getLinkDedupStats();
        const lat = computeLatencies(windowTimes.slice(-1000));
        const localGen = st.intersections.reduce((s, n) => s + n.trafficBreakdown.adaptive.localGenerated, 0);
        const exited = st.intersections.reduce((s, n) => s + n.trafficBreakdown.adaptive.corridorExited, 0);
        const conservationDelta =
          3 * 26 + localGen + totalInj - (exited + st.totalVehiclesQueued + st.adaptiveVehiclesInTransit.length);
        assert(conservationDelta === 0, `${params.label}@${t}: exact vehicle conservation delta=0`);

        cpRows.push({
          tick: t,
          ...m,
          avgWindowMs: lat.avgMs,
          p95WindowMs: lat.p95Ms,
          adaptiveQueued: st.totalVehiclesQueued,
          fixedQueued: st.totalFixedVehiclesQueued,
          combinedQueueObjects: st.totalVehiclesQueued + st.totalFixedVehiclesQueued,
          perNodeQueued: st.perIntersectionQueueCounts,
          localGenPerSec: roundTo(localGen / t, 3),
          exitedPerSec: roundTo(exited / t, 3),
          historyRecords: c.getHistoricalService().getRecordsForEpoch(0).length,
          anomalyHist: st.anomalySnapshot.recentHistory.length,
          emgHist: st.emergencyTracking.recentVehicles.length,
          platoonTracked: st.platoonSummary.activePlatoons.length + st.platoonSummary.recentPlatoons.length,
          maxCommInbox: Math.max(...(['int-01', 'int-02', 'int-03'] as const).map((id) => comm.getDeliveredMessages(id, 1000).length)),
          maxLinkDedup: Math.max(...dedup.map((d) => d.recordedAdaptiveCount)),
          maxLinkDedupCap: MAX_LINK_TRANSIT_DEDUP_IDS,
          diagnostics: st.corridorDiagnostics.length,
          spillbackIncidents: st.spillbackSummary.spillbackIncidentsObserved,
          safetyViolations,
        });
      }
    }
    const totalWallMs = roundTo(performance.now() - runT0, 2);

    // Measure memory reclaimed after reset() + GC -> directly attributes heap held by queued vehicle objects!
    forceGc();
    const beforeResetMem = memSnapshot();
    const queuedBeforeReset = c.getCorridorState().totalVehiclesQueued + c.getCorridorState().totalFixedVehiclesQueued;
    c.reset();
    forceGc();
    const afterResetMem = memSnapshot();

    return {
      label: params.label,
      level: params.level,
      seed: params.seed,
      ticks: params.ticks,
      totalWallMs,
      initMem,
      beforeResetMem,
      afterResetMem,
      freedHeapByResetMB: roundTo(beforeResetMem.heapUsedMB - afterResetMem.heapUsedMB, 2),
      queuedObjectsCleared: queuedBeforeReset - (c.getCorridorState().totalVehiclesQueued + c.getCorridorState().totalFixedVehiclesQueued),
      checkpoints: cpRows,
    };
  };

  // Run 20,000-tick moderate + 10,000-tick rush_hour + 5,000-tick emergency-heavy!
  const mod20k = measureLongRun({ label: 'moderate-20k', ticks: 20000, level: 'moderate', seed: 4242 });
  const rush10k = measureLongRun({ label: 'rush_hour-10k', ticks: 10000, level: 'rush_hour', seed: 8350 });
  const emg5k = measureLongRun({ label: 'emergency-5k', ticks: 5000, level: 'rush_hour', seed: 8550, withEmergencies: true });

  console.log('PART_BCG_STABILITY_JSON:', JSON.stringify({ mod20k, rush10k, emg5k }));
}

// =========================================================================
// PART F: Three-Intersection Scalability & Per-Subsystem Breakdown
// =========================================================================
function runPartFScalabilityAndBreakdown(): void {
  const TICKS = 1000;

  // 1 vs 2 independent IntersectionControllers vs full 3-intersection CorridorCoordinator
  const runControllers = (count: number) => {
    const ctrls = Array.from({ length: count }, (_, i) =>
      new IntersectionController({
        id: `node-${i + 1}`,
        arrivalSeed: 4242 + i * 1111,
        config: { arrivalRateLevel: 'moderate' },
        strategy: 'predictive',
      })
    );
    const times: number[] = [];
    for (let t = 1; t <= TICKS; t++) {
      const t0 = performance.now();
      ctrls.forEach((ctrl) => ctrl.step());
      times.push(performance.now() - t0);
    }
    return computeLatencies(times);
  };

  const single1k = runControllers(1);
  const two1k = runControllers(2);
  const threeRaw1k = runControllers(3);

  const coord = new CorridorCoordinator({
    strategy: 'predictive',
    baseSeed: 4242,
    enableReverseLinks: true,
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'moderate' },
  });
  coord.setUseBackendOptimizer(false);
  const coordTimes: number[] = [];
  for (let t = 1; t <= TICKS; t++) {
    if (t === 50) {
      coord.submitOperatorEmergencyRequest({
        category: 'ambulance',
        intersectionId: 'int-01',
        travelDirection: 'south',
        vehicleId: 'partf-emg',
      });
    }
    const t0 = performance.now();
    coord.step();
    coordTimes.push(performance.now() - t0);
  }
  const threeCorridor1k = computeLatencies(coordTimes);

  // Measure individual subsystem costs at tick 1000 AND at tick 10000 (high queue depth!)
  const profileSubsystemsAtQueueDepth = (ticksBeforeMeasure: number) => {
    const c = new CorridorCoordinator({
      strategy: 'predictive',
      baseSeed: 4242,
      enableReverseLinks: true,
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      config: { arrivalRateLevel: 'rush_hour' },
    });
    c.setUseBackendOptimizer(false);
    for (let t = 1; t <= ticksBeforeMeasure; t++) c.step();

    const ci = c as unknown as {
      deliverMaturedTransitVehicles: (t: number) => void;
      updatePlatoonTracking: (t: number) => unknown;
      updateEmergencyTracking: (t: number) => unknown;
      synchronizeEmergencyPriorityCorridor: (t: number) => void;
      synchronizeGreenWaveCorridor: (t: number) => void;
      buildAdvancedCorridorPredictionRequest: (t: number) => Parameters<typeof computeAdvancedCorridorPrediction>[0];
      buildAnomalyEvaluationRequest: (r: unknown) => unknown;
      updateLocalAnomalies: (r: unknown) => void;
      getCorridorState: () => unknown;
    };

    const tSim = ticksBeforeMeasure;
    const ITERS = 50;
    const bench = (fn: () => void) => {
      const a0 = performance.now();
      for (let i = 0; i < ITERS; i++) fn();
      return roundTo((performance.now() - a0) / ITERS, 4);
    };

    const advReq = ci.buildAdvancedCorridorPredictionRequest(tSim);
    const anomReq = ci.buildAnomalyEvaluationRequest(advReq);

    return {
      tickDepth: ticksBeforeMeasure,
      totalQueued: c.getCorridorState().totalVehiclesQueued,
      platoonMs: bench(() => ci.updatePlatoonTracking(tSim)),
      emergencyTrackingMs: bench(() => ci.updateEmergencyTracking(tSim)),
      emergencyPriorityMs: bench(() => ci.synchronizeEmergencyPriorityCorridor(tSim)),
      greenWaveMs: bench(() => ci.synchronizeGreenWaveCorridor(tSim)),
      advPredictionMs: bench(() => computeAdvancedCorridorPrediction(advReq)),
      anomalyEvalMs: bench(() => ci.updateLocalAnomalies(anomReq)),
      getCorridorStateMs: bench(() => ci.getCorridorState()),
      fullStepMs: bench(() => c.step()),
    };
  };

  const depth500 = profileSubsystemsAtQueueDepth(500);
  const depth5000 = profileSubsystemsAtQueueDepth(5000);

  console.log(
    'PART_F_SCALABILITY_JSON:',
    JSON.stringify({
      singleNode1k: single1k,
      twoNodes1k: two1k,
      threeIndependent1k: threeRaw1k,
      threeFullCorridor1k: threeCorridor1k,
      depth500,
      depth5000,
    })
  );
}

function verifyO1MetricsBitExactParity(): void {
  const c = new CorridorCoordinator({
    strategy: 'predictive',
    baseSeed: 8599,
    enableReverseLinks: true,
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'rush_hour' },
  });
  c.setUseBackendOptimizer(false);

  const dirs = ['north', 'south', 'east', 'west'] as const;
  for (let t = 1; t <= 120; t++) {
    if (t === 15 || t === 65) {
      c.submitOperatorEmergencyRequest({
        category: t === 15 ? 'ambulance' : 'fire_truck',
        intersectionId: 'int-01',
        travelDirection: 'south',
        vehicleId: `parity-emg-${t}`,
      });
    }
    c.step();

    // Compare O(1) avgWaitTime & getEmergencyQueueSnapshot against brute-force scan
    c.getIntersectionIds().forEach((id) => {
      const ctrl = c.getController(id)!;
      dirs.forEach((d) => {
        const allQ = ctrl.getQueueSnapshot(d, 'adaptive');
        const expectedSum = allQ.reduce((sum, v) => sum + Math.max(0, ctrl.simulationSecond - v.entrySecond), 0);
        const expectedAvg = allQ.length > 0 ? Math.round(expectedSum / allQ.length) : 0;
        const actualAvg = ctrl.intersection.approaches[d].avgWaitTime;
        assert(
          actualAvg === expectedAvg,
          `O(1) avgWait parity mismatch on ${id}:${d}@t${t}: actual=${actualAvg} expected=${expectedAvg}`
        );

        const expectedEmg = allQ.filter((v) => v.type === 'emergency').map((v) => v.id);
        const actualEmg = ctrl.getEmergencyQueueSnapshot(d, 'adaptive').map((v) => v.id);
        assert(
          JSON.stringify(actualEmg) === JSON.stringify(expectedEmg),
          `Emergency queue snapshot mismatch on ${id}:${d}@t${t}`
        );
      });
    });
  }
  console.log('PASS [Part H Parity]: O(1) wait-sum and emergency queue filter match brute-force bit-for-bit');
}

function main(): void {
  verifyO1MetricsBitExactParity();
  runPartABaseline();
  runPartsBCGStabilityAndMemory();
  runPartFScalabilityAndBreakdown();
  console.log('ALL STAGE 8.5 PERFORMANCE, STABILITY & SCALABILITY BENCHMARKS PASSED');
}

main();

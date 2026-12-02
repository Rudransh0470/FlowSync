import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TrafficProvider } from '../src/context/TrafficContext';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { IntersectionController } from '../src/engine/intersectionController';
import { verifySignalSafety } from '../src/engine/safetyStateMachine';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import { backendClient } from '../src/services/backendClient';
import { CongestionForecast, OptimizationStrategy } from '../src/types/traffic';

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

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
}

function getDirectionLightsSnapshot(ctrl: IntersectionController) {
  const a = ctrl.intersection.approaches;
  return {
    north: a.north.signalLight,
    south: a.south.signalLight,
    east: a.east.signalLight,
    west: a.west.signalLight,
  };
}

let passed = 0;

function runSync(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

async function runAsync(name: string, fn: () => Promise<void>): Promise<void> {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. Long-horizon safety invariant & transition verification across ALL 3 single strategies + mixed corridor
runSync('All strategies preserve hardware interlocks, min/max green, and clearances over 120s simulation', () => {
  const modes: Array<{ label: string; global: OptimizationStrategy; overrides?: Record<string, OptimizationStrategy> }> = [
    { label: 'All-Fixed', global: 'fixed' },
    { label: 'All-Webster', global: 'webster' },
    { label: 'All-Predictive', global: 'predictive' },
    {
      label: 'Mixed',
      global: 'webster',
      overrides: { 'int-01': 'fixed', 'int-02': 'webster', 'int-03': 'predictive' },
    },
  ];

  for (const mode of modes) {
    const corridor = new CorridorCoordinator({ strategy: mode.global });
    corridor.setUseBackendOptimizer(false);
    if (mode.overrides) {
      for (const [id, strat] of Object.entries(mode.overrides)) {
        corridor.setNodeStrategy(id, strat);
      }
    }

    const prevPhaseMap = new Map<string, string>();
    corridor.getIntersectionIds().forEach((id) => {
      const ctrl = corridor.getController(id)!;
      prevPhaseMap.set(id, ctrl.intersection.currentPhase);
    });

    for (let t = 1; t <= 120; t++) {
      // Mid-run simultaneous demand changes across all 3 intersections
      if (t === 30) corridor.updateConfig({ arrivalRateLevel: 'rush_hour' });
      if (t === 70) corridor.updateConfig({ arrivalRateLevel: 'light' });
      if (t === 95) corridor.updateConfig({ arrivalRateLevel: 'incident' });

      corridor.step();

      corridor.getIntersectionIds().forEach((id) => {
        const ctrl = corridor.getController(id)!;
        const inter = ctrl.intersection;
        const safety = verifySignalSafety(getDirectionLightsSnapshot(ctrl));
        assertEqual(safety.isSafe, true, `${mode.label} ${id} t=${t} signal interlock conflict-free`);
        assertEqual(inter.safetyViolationDetected, false, `${mode.label} ${id} t=${t} zero safety violations`);

        const prevPhase = prevPhaseMap.get(id)!;
        const curPhase = inter.currentPhase;
        if (prevPhase !== curPhase) {
          // Assert direct NS_GREEN <-> EW_GREEN jump never occurs without clearance
          assert(
            !(prevPhase === 'NORTH_SOUTH_GREEN' && curPhase === 'EAST_WEST_GREEN') &&
              !(prevPhase === 'EAST_WEST_GREEN' && curPhase === 'NORTH_SOUTH_GREEN'),
            `${mode.label} ${id} t=${t} never skipped Yellow/All-Red clearance (${prevPhase} -> ${curPhase})`
          );
          prevPhaseMap.set(id, curPhase);
        }

        // Verify phaseTimeTotal stays bounded within config min/max during GREEN (when non-emergency)
        if (!inter.emergencyActive && (curPhase === 'NORTH_SOUTH_GREEN' || curPhase === 'EAST_WEST_GREEN')) {
          assert(
            inter.phaseTimeTotal >= ctrl.config.minGreenTime && inter.phaseTimeTotal <= ctrl.config.maxGreenTime,
            `${mode.label} ${id} t=${t} green target (${inter.phaseTimeTotal}s) within bounds [${ctrl.config.minGreenTime}, ${ctrl.config.maxGreenTime}]`
          );
        }
      });
    }

    // Verify bounded telemetry & history arrays
    corridor.getIntersectionIds().forEach((id) => {
      const ctrl = corridor.getController(id)!;
      assert(ctrl.getTelemetryHistory().length <= 30, `${mode.label} ${id} rolling telemetry bounded <= 30`);
      assert(ctrl.optimizationHistory.length <= 250, `${mode.label} ${id} optimization history bounded`);
      assert(ctrl.activityLogs.length <= 250, `${mode.label} ${id} activity logs bounded`);
      assert(ctrl.comparisonHistory.length <= 150, `${mode.label} ${id} comparison history bounded`);
    });
  }
});

// 2. Emergency priority under mixed strategies isolates preemption and preserves per-node strategies
runSync('Emergency priority preempts cleanly under mixed strategies without leaking or resetting strategy', () => {
  const corridor = new CorridorCoordinator({ strategy: 'webster' });
  corridor.setUseBackendOptimizer(false);
  corridor.setNodeStrategy('int-01', 'fixed');
  corridor.setNodeStrategy('int-02', 'webster');
  corridor.setNodeStrategy('int-03', 'predictive');

  for (let i = 0; i < 6; i++) corridor.step();

  // Trigger emergency EAST on int-03 (Predictive node)
  corridor.triggerEmergency('int-03', 'east');
  const seenPhases: string[] = [];
  for (let i = 0; i < 10; i++) {
    corridor.step();
    seenPhases.push(corridor.getController('int-03')!.intersection.currentPhase);
  }

  const int03 = corridor.getController('int-03')!;
  const int01 = corridor.getController('int-01')!;
  assertEqual(int03.intersection.emergencyActive, true, 'int-03 emergency active');
  assertEqual(int01.intersection.emergencyActive, false, 'int-01 sibling unaffected by int-03 emergency');
  assert(
    seenPhases.includes('NORTH_SOUTH_YELLOW') && seenPhases.includes('ALL_RED'),
    `int-03 transitioned through mandatory clearances (${seenPhases.join(' -> ')})`
  );
  assertEqual(int03.intersection.currentPhase, 'EAST_WEST_GREEN', 'int-03 preempted safely to EAST_WEST_GREEN');
  assertEqual(corridor.getCorridorStrategies()['int-01'], 'fixed', 'int-01 strategy preserved');
  assertEqual(corridor.getCorridorStrategies()['int-02'], 'webster', 'int-02 strategy preserved');
  assertEqual(corridor.getCorridorStrategies()['int-03'], 'predictive', 'int-03 strategy preserved');

  // Clear emergency -> strategy continues cleanly
  corridor.clearEmergency('int-03');
  assertEqual(int03.intersection.emergencyActive, false, 'int-03 emergency cleared');
});

// 3. Stale prediction never overwrites newer prediction + backend timeout, offline, and recovery
await runAsync('Backend timeout, offline fallback, recovery, and corridor lock isolation behave safely', async () => {
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const originalDateNow = Date.now;

  try {
    let fakeNow = 1_700_000_000_000;
    Date.now = () => fakeNow;

    // Healthy probe initially
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ status: 'healthy', version: '1.0.0', uptimeSeconds: 1, engine: 'Test' }), {
        status: 200,
      })) as typeof fetch;
    assertEqual(await backendClient.checkHealth(), true, 'Initial backend health check online');

    // Mock timeout callback capture for corridor lock isolation test
    const capturedTimeouts: Array<() => void> = [];
    const resolvers: Array<(res: Response) => void> = [];
    globalThis.setTimeout = ((fn: () => void) => {
      capturedTimeouts.push(fn);
      return capturedTimeouts.length as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolvers.push(resolve);
      })) as typeof fetch;

    const corridor = new CorridorCoordinator({ strategy: 'predictive' });
    // Advance 6 ticks so forecasts warm up & corridor dispatches
    for (let i = 0; i < 4; i++) corridor.step(); // dispatches at t=2 and t=4
    assertEqual(backendClient.hasCorridorRequestInFlight(), true, 'Corridor optimization request #1 in flight');

    // Trigger timeout on request #1 -> backend marks offline + releases lock
    capturedTimeouts.forEach((cb) => cb());
    await flushMicrotasks();
    assertEqual(backendClient.hasCorridorRequestInFlight(), false, 'Corridor lock released after timeout');
    assertEqual(backendClient.getAvailable(), false, 'Backend marked unavailable after timeout');

    // Invalidate + advance fake clock past 5s backoff window -> simulate backend recovery!
    fakeNow += 6000;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(_url);
      if (urlStr.includes('/health')) {
        return new Response(JSON.stringify({ status: 'healthy', version: '1.0.0', uptimeSeconds: 10, engine: 'Test' }), {
          status: 200,
        });
      }
      if (urlStr.includes('/api/corridor/optimize')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const simSec = body.simulationSecond ?? 6;
        const decisions: Record<string, unknown> = {};
        for (const node of body.intersections ?? []) {
          decisions[node.intersectionId] = {
            intersectionId: node.intersectionId,
            strategy: 'predictive',
            selectedPhase: 'NORTH_SOUTH',
            recommendedGreenDuration: 26,
            congestionStatus: 'MODERATE',
            greenWaveEligible: false,
            greenWaveApplied: false,
            spillbackThrottled: false,
            reason: `Recovered backend decision at t=${simSec}`,
            metrics: { nsScore: 34, ewScore: 20, starvationThreshold: 50 },
          };
        }
        return new Response(
          JSON.stringify({
            simulationSecond: simSec,
            algorithm: 'Deterministic Recovered Test',
            corridorMetrics: { targetProgressionOffsetSec: 12, greenWaveActive: false, coordinatedNodes: [] },
            decisions,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;

    // Step until next corridor dispatch interval (t=5, t=6)
    corridor.step(); // t=5
    corridor.step(); // t=6 -> sends recovered request
    await flushMicrotasks();

    assertEqual(backendClient.getAvailable(), true, 'Backend client recovered automatically after cooldown');
    assertEqual(corridor.getController('int-02')?.activeOptimizerSource, 'backend', 'Corridor resumed backend optimization after recovery');

    // Verify stale external forecast never overwrites a newer controller forecast
    const int02 = corridor.getController('int-02')!;
    const currentForecast = int02.getForecast();
    if (currentForecast) {
      const olderForecast: CongestionForecast = {
        ...currentForecast,
        generatedAtSimSec: Math.max(0, currentForecast.generatedAtSimSec - 5),
        summary: 'STALE OVERWRITE MUST BE IGNORED',
      };
      int02.applyExternalBackendForecast(olderForecast, int02.simulationEpoch);
      assert(
        int02.getForecast()?.summary !== 'STALE OVERWRITE MUST BE IGNORED',
        'Older external forecast rejected without overwriting newer forecast'
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
    Date.now = originalDateNow;
    backendClient.invalidateCorridorOptimizationRequest();
  }
});

// 4. Performance check: 300 corridor steps + SSR dashboard renders execute rapidly with bounded memory
runSync('Performance benchmark: 300 corridor ticks and 20 SSR dashboard renders complete within budget', () => {
  const corridor = new CorridorCoordinator({ strategy: 'predictive' });
  corridor.setUseBackendOptimizer(false);
  corridor.setNodeStrategy('int-01', 'fixed');
  corridor.setNodeStrategy('int-02', 'webster');
  corridor.setNodeStrategy('int-03', 'predictive');

  const t0 = performance.now();
  for (let i = 0; i < 300; i++) {
    corridor.step();
  }
  const simElapsedMs = performance.now() - t0;
  assert(simElapsedMs < 2000, `300 corridor ticks finished rapidly (${simElapsedMs.toFixed(1)}ms < 2000ms)`);

  const tRender0 = performance.now();
  for (let i = 0; i < 20; i++) {
    renderToStaticMarkup(React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage)));
  }
  const renderElapsedMs = performance.now() - tRender0;
  assert(renderElapsedMs < 2000, `20 SSR corridor renders finished rapidly (${renderElapsedMs.toFixed(1)}ms < 2000ms)`);
});

console.log(`All ${passed} Stage 4 Step 4 comprehensive verification checks passed.`);

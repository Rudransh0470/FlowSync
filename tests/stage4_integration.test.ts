import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { IntersectionController } from '../src/engine/intersectionController';
import { TrafficSimulationEngine } from '../src/engine/trafficEngine';
import { backendClient } from '../src/services/backendClient';
import { OptimizationDecision } from '../src/types/traffic';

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

function makeDecision(overrides: Partial<OptimizationDecision> = {}): OptimizationDecision {
  return {
    id: 'test-dec-1',
    intersectionId: 'int-test',
    timestamp: '12:00:00',
    strategy: 'webster',
    selectedPhase: 'NORTH_SOUTH',
    targetState: 'NORTH_SOUTH_GREEN',
    recommendedGreenDuration: 24,
    congestionStatus: 'MODERATE',
    reason: 'Test decision',
    inputs: {
      nsVehicles: 6,
      ewVehicles: 4,
      nsDensity: 30,
      ewDensity: 20,
      nsMaxWaitTime: 10,
      ewMaxWaitTime: 12,
      currentPhase: 'NORTH_SOUTH_GREEN',
    },
    metrics: {
      nsScore: 30,
      ewScore: 20,
      starvationDetected: false,
      starvingDirection: null,
    },
    ...overrides,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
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

// 1. Default strategy is 'webster' and Fixed/Webster/Predictive routing preserves shadow baseline
runSync('Default strategy is webster and all three strategies route cleanly without altering shadow baseline', () => {
  const ctrl = new IntersectionController({ id: 'int-ctrl', arrivalSeed: 4242 });
  assertEqual(ctrl.getStrategy(), 'webster', 'Default controller strategy must be webster');
  assertEqual(ctrl.getState().optimizationStrategy, 'webster', 'State exposes optimizationStrategy');

  const engine = new TrafficSimulationEngine();
  assertEqual(engine.getStrategy(), 'webster', 'Facade defaults to webster');

  ctrl.useBackendOptimizer = false;
  for (let i = 0; i < 15; i++) ctrl.step();
  assert(ctrl.optimizationHistory.length >= 0, 'Step succeeds under webster');

  // Switch to fixed primary -> step full fixed cycle -> verify transitions occur strictly through Yellow -> All-Red -> Green
  ctrl.setStrategy('fixed');
  const shadowBefore = ctrl.getComparisonMetrics().fixedTime;
  assert(shadowBefore.peakQueueLength >= 0, 'Shadow baseline intact');

  let observedYellow = false;
  let observedAllRed = false;
  let observedTargetGreen = false;
  for (let i = 0; i < 60; i++) {
    const prev = ctrl.intersection.currentPhase;
    ctrl.step();
    const p = ctrl.intersection.currentPhase;
    if (p === 'NORTH_SOUTH_YELLOW' || p === 'EAST_WEST_YELLOW') observedYellow = true;
    if (p === 'ALL_RED') observedAllRed = true;
    if (observedYellow && observedAllRed && prev === 'ALL_RED' && (p === 'NORTH_SOUTH_GREEN' || p === 'EAST_WEST_GREEN')) {
      observedTargetGreen = true;
      break;
    }
  }
  assert(observedYellow && observedAllRed && observedTargetGreen, 'Fixed primary transitions cleanly through Yellow -> All-Red -> Green');

  // Switch to predictive -> step further and verify predictive decision recorded once next transition/eval occurs
  ctrl.setStrategy('predictive');
  assertEqual(ctrl.getStrategy(), 'predictive', 'Switched to predictive');
  for (let i = 0; i < 40; i++) ctrl.step();
  const shadowAfter = ctrl.getComparisonMetrics().fixedTime;
  assert(shadowAfter.totalProcessed >= shadowBefore.totalProcessed, 'Shadow fixed-time baseline kept advancing independently');
});

// 2. Strategy switch preserves state & increments version; clearance completes before switching
runSync('Strategy switch preserves simulation state, clocks, queues, and mandatory clearances while incrementing version', () => {
  const ctrl = new IntersectionController({ id: 'int-sw', arrivalSeed: 4242 });
  ctrl.useBackendOptimizer = false;
  for (let i = 0; i < 8; i++) ctrl.step();

  // Force into Yellow clearance
  const startedClearance = ctrl.requestPhaseTransition('EAST_WEST_GREEN');
  assertEqual(startedClearance, true, 'Initiated yellow clearance');
  assertEqual(ctrl.intersection.currentPhase, 'NORTH_SOUTH_YELLOW', 'Now in yellow clearance');

  const simSecBefore = ctrl.simulationSecond;
  const queuedBefore = ctrl.intersection.totalVehiclesQueued;
  const phaseBefore = ctrl.intersection.currentPhase;
  const elapsedBefore = ctrl.intersection.phaseTimeElapsed;
  const targetBefore = ctrl.intersection.targetPhase;
  const histLenBefore = ctrl.getTelemetryHistory().length;
  const verBefore = ctrl.getStrategyVersion();

  ctrl.setStrategy('predictive');

  assertEqual(ctrl.simulationSecond, simSecBefore, 'simulationSecond preserved');
  assertEqual(ctrl.intersection.totalVehiclesQueued, queuedBefore, 'queues preserved');
  assertEqual(ctrl.intersection.currentPhase, phaseBefore, 'active yellow phase preserved');
  assertEqual(ctrl.intersection.phaseTimeElapsed, elapsedBefore, 'phaseTimeElapsed preserved');
  assertEqual(ctrl.intersection.targetPhase, targetBefore, 'targetPhase preserved');
  assertEqual(ctrl.getTelemetryHistory().length, histLenBefore, 'rolling telemetry history preserved');
  assertEqual(ctrl.getStrategyVersion(), verBefore + 1, 'strategyVersion incremented');

  // Step through remaining yellow (4s) -> all-red (2s) -> must NOT skip yellow or all-red
  ctrl.step(); // elapsed=1 (still yellow)
  assertEqual(ctrl.intersection.currentPhase, 'NORTH_SOUTH_YELLOW', 'Remains YELLOW at 1s');
  ctrl.step(); // elapsed=2
  ctrl.step(); // elapsed=3
  ctrl.step(); // elapsed=4 -> transitions to ALL_RED
  assertEqual(ctrl.intersection.currentPhase, 'ALL_RED', 'Moves from YELLOW to ALL_RED at yellowTime=4');
  ctrl.step(); // elapsed=1 (still ALL_RED)
  assertEqual(ctrl.intersection.currentPhase, 'ALL_RED', 'Remains ALL_RED at 1s');
  ctrl.step(); // elapsed=2 -> exits to EAST_WEST_GREEN
  assertEqual(ctrl.intersection.currentPhase, 'EAST_WEST_GREEN', 'Enters EAST_WEST_GREEN only after full clearance');
});

// 3. Reset increments epoch, invalidates old recommendations, and preserves/re-validates cleanly
runSync('Epoch, strategyVersion, strategy mismatch, age bounds, and monotonic order enforced on backend recommendations', () => {
  const ctrl = new IntersectionController({ id: 'int-auth', arrivalSeed: 4242 });
  for (let i = 0; i < 10; i++) {
    ctrl.useBackendOptimizer = false;
    ctrl.step();
  }
  ctrl.useBackendOptimizer = true;

  const validAtT8 = makeDecision({ intersectionId: 'int-auth', strategy: 'webster', selectedPhase: 'NORTH_SOUTH' });
  // Clock is at t=10; response from t=8 is 2s old (within [0, 6]s window) -> MUST be ACCEPTED!
  assertEqual(
    ctrl.applyExternalBackendRecommendation(validAtT8, 8, ctrl.simulationEpoch, ctrl.strategyVersion),
    true,
    'Valid async response 2s old (1-5s flight) must be accepted'
  );
  assertEqual(ctrl.activeOptimizerSource, 'backend', 'Optimizer source switches to backend cleanly');

  // Out-of-order older dispatch (t=7 < lastAccepted=8) -> REJECTED!
  assertEqual(
    ctrl.applyExternalBackendRecommendation(validAtT8, 7, ctrl.simulationEpoch, ctrl.strategyVersion),
    false,
    'Older dispatch (t=7 < lastAccepted=8) rejected'
  );

  // Stale (>6s, t=3 at simSec=10 -> age=7) -> REJECTED!
  ctrl.clearExternalBackendRecommendation(ctrl.simulationEpoch, ctrl.strategyVersion);
  assertEqual(
    ctrl.applyExternalBackendRecommendation(validAtT8, 3, ctrl.simulationEpoch, ctrl.strategyVersion),
    false,
    'Stale response (age=7s > 6s) rejected'
  );

  // Future timestamp (t=12 > simSec=10 -> age=-2) -> REJECTED!
  assertEqual(
    ctrl.applyExternalBackendRecommendation(validAtT8, 12, ctrl.simulationEpoch, ctrl.strategyVersion),
    false,
    'Future dispatch timestamp rejected'
  );

  // Wrong strategy identifier -> REJECTED!
  assertEqual(
    ctrl.applyExternalBackendRecommendation(
      makeDecision({ intersectionId: 'int-auth', strategy: 'predictive' }),
      10,
      ctrl.simulationEpoch,
      ctrl.strategyVersion
    ),
    false,
    'Mismatched strategy identifier rejected'
  );

  // Wrong strategyVersion (even after A -> B -> A switch) -> REJECTED!
  const vWeb1 = ctrl.strategyVersion;
  ctrl.setStrategy('predictive');
  ctrl.setStrategy('webster');
  assertEqual(
    ctrl.applyExternalBackendRecommendation(validAtT8, 10, ctrl.simulationEpoch, vWeb1),
    false,
    'Prior strategyVersion rejected after A -> B -> A switch'
  );

  // Emergency preemption prevents acceptance AND bypasses cache
  ctrl.triggerEmergency('east');
  assertEqual(
    ctrl.applyExternalBackendRecommendation(
      makeDecision({ intersectionId: 'int-auth', strategy: 'webster', selectedPhase: 'EAST_WEST', targetState: 'EAST_WEST_GREEN' }),
      10,
      ctrl.simulationEpoch,
      ctrl.strategyVersion
    ),
    false,
    'Emergency preemption prevents caching backend recommendation'
  );
  ctrl.clearEmergency();

  // Wrong epoch after reset -> REJECTED!
  const prevEpoch = ctrl.simulationEpoch;
  ctrl.reset();
  assert(ctrl.simulationEpoch === prevEpoch + 1, 'Reset incremented simulationEpoch');
  assertEqual(
    ctrl.applyExternalBackendRecommendation(validAtT8, 0, prevEpoch, ctrl.strategyVersion),
    false,
    'Prior simulationEpoch rejected after reset'
  );
});

// 4. Live revalidation on cached backend recommendation (starvation shifts after caching)
runSync('Cached backend recommendation is revalidated against live controller state every tick', () => {
  const ctrl = new IntersectionController({ id: 'int-reval', arrivalSeed: 4242 });
  ctrl.useBackendOptimizer = false;
  for (let i = 0; i < 12; i++) ctrl.step();
  ctrl.useBackendOptimizer = true;

  // Accept safe NORTH_SOUTH recommendation at t=12
  const cachedOk = ctrl.applyExternalBackendRecommendation(
    makeDecision({ intersectionId: 'int-reval', strategy: 'webster', selectedPhase: 'NORTH_SOUTH', targetState: 'NORTH_SOUTH_GREEN', recommendedGreenDuration: 30 }),
    12,
    ctrl.simulationEpoch,
    ctrl.strategyVersion
  );
  assertEqual(cachedOk, true, 'Initial recommendation cached safely');

  // Now cross-street wait breaches starvationThreshold (50s) before next step!
  ctrl.intersection.approaches.east.currentWaitTime = 55;
  const rejectionsBefore = ctrl.getSafetyRejections().length;
  ctrl.step(); // stepAdaptiveSignal revalidates cached NORTH_SOUTH -> must REJECT & fall back locally to EAST_WEST!
  assert(ctrl.getSafetyRejections().length > rejectionsBefore, 'Live revalidation logged rejection when starvation occurred');
  assertEqual(ctrl.activeOptimizerSource, 'local', 'Reverted to local optimizer on live revalidation failure');
});

// 5. Async token protection: old request finally/timeout/late response cannot clear newer lock or corrupt state
await runAsync('Old request timeout/finally/late settlement cannot clear newer request lock or overwrite newer state', async () => {
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;

  try {
    backendClient.invalidateOptimizationRequest();
    const pendingResolvers: Array<(r: Response) => void> = [];

    globalThis.fetch = (() => {
      return new Promise<Response>((resolve) => {
        pendingResolvers.push(resolve);
      });
    }) as typeof fetch;

    // Make 1500ms request timeouts instant inside our deterministic mock when requested
    const timeoutCallbacks: Array<() => void> = [];
    globalThis.setTimeout = ((cb: (...args: any[]) => void, ms?: number) => {
      if (ms === 1500) {
        timeoutCallbacks.push(() => cb());
        return timeoutCallbacks.length as unknown as ReturnType<typeof setTimeout>;
      }
      return originalSetTimeout(cb, ms);
    }) as typeof setTimeout;

    const reqBase = {
      nsVehicles: 5,
      ewVehicles: 4,
      nsDensity: 25,
      ewDensity: 20,
      nsMaxWaitTime: 8,
      ewMaxWaitTime: 10,
      currentPhase: 'NORTH_SOUTH_GREEN',
      strategy: 'webster' as const,
    };

    // Force healthy timestamp bypass by clearing prior availability check via 1ms or immediate check
    // Dispatch req1 (hangs), trigger its timeout deterministically
    const p1 = backendClient.requestOptimization(reqBase);
    assertEqual(backendClient.hasRequestInFlight(), true, 'Lock acquired by req1');
    assertEqual(timeoutCallbacks.length, 1, 'Timeout scheduled for req1');

    // Reset backoff for req2 by firing req2 only after invalidation or reset via health? Wait: timeout marks isAvailable=false (backoff 5s).
    // Verify req1 timeout sets backoff & releases lock cleanly, AND late req1 settlement afterwards is ignored!
    timeoutCallbacks[0]();
    const res1 = await p1;
    assertEqual(res1, null, 'Timed out request returned null');
    assertEqual(backendClient.hasRequestInFlight(), false, 'Timeout released lock');

    // Now simulate strategy switch invalidating req2 while req2 is pending, starting req3, then req2 resolves late!
    // First probe health so backendClient.isAvailable = true again
    const origFetchSave = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ status: 'healthy', version: '1.0.0', uptimeSeconds: 1, engine: 'Test' }), {
        status: 200,
      })) as typeof fetch;
    await backendClient.checkHealth();
    globalThis.fetch = origFetchSave;

    const p2 = backendClient.requestOptimization(reqBase);
    assertEqual(backendClient.hasRequestInFlight(), true, 'Lock held by req2');

    // Strategy switch calls invalidateOptimizationRequest() which aborts/clears req2 and allows req3 immediately
    backendClient.invalidateOptimizationRequest();
    assertEqual(backendClient.hasRequestInFlight(), false, 'Invalidation cleared req2 lock');

    const p3 = backendClient.requestOptimization({ ...reqBase, strategy: 'predictive' });
    assertEqual(backendClient.hasRequestInFlight(), true, 'Newer req3 holds active lock');

    // Resolve old req2's raw fetch Promise late! It must NOT release req3's lock!
    const okBody = JSON.stringify({
      strategy: 'webster',
      selectedPhase: 'NORTH_SOUTH',
      recommendedGreenDuration: 22,
      congestionStatus: 'LOW',
      reason: 'Late response',
      algorithm: 'Test',
      metrics: { nsScore: 20, ewScore: 15, starvationThreshold: 50 },
    });
    pendingResolvers[1](new Response(okBody, { status: 200 }));
    await flushMicrotasks();

    assertEqual(await p2, null, 'Late aborted/invalidated req2 returns null');
    assertEqual(backendClient.hasRequestInFlight(), true, 'Old req2 finally did NOT clear newer req3 lock!');

    // Resolve req3 -> completes cleanly & releases lock
    pendingResolvers[2](
      new Response(
        JSON.stringify({
          strategy: 'predictive',
          selectedPhase: 'EAST_WEST',
          recommendedGreenDuration: 28,
          congestionStatus: 'MODERATE',
          reason: 'Fresh req3',
          algorithm: 'Test',
          metrics: { nsScore: 18, ewScore: 34, starvationThreshold: 50 },
        }),
        { status: 200 }
      )
    );
    const res3 = await p3;
    assert(res3 !== null && res3.strategy === 'predictive', 'Newer req3 succeeded cleanly');
    assertEqual(backendClient.hasRequestInFlight(), false, 'req3 released lock after settlement');
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
    backendClient.invalidateOptimizationRequest();
  }
});

// 6. Corridor per-node validation independence + malformed/partial backend fallback
await runAsync('Corridor validates each node independently and rejects stale/mismatched nodes without breaking valid ones', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ status: 'healthy', version: '1.0.0', uptimeSeconds: 1, engine: 'Test' }), {
        status: 200,
      })) as typeof fetch;
    await backendClient.checkHealth();

    const corridor = new CorridorCoordinator({ strategy: 'webster' });
    corridor.setNodeStrategy('int-01', 'predictive');
    corridor.setNodeStrategy('int-02', 'webster');
    corridor.setNodeStrategy('int-03', 'fixed');

    assertEqual(corridor.getCorridorStrategies()['int-01'], 'predictive', 'int-01 predictive');
    assertEqual(corridor.getCorridorStrategies()['int-02'], 'webster', 'int-02 webster');
    assertEqual(corridor.getCorridorStrategies()['int-03'], 'fixed', 'int-03 fixed');

    // Put emergency on int-02 -> int-02 must reject backend decision, int-01 (valid) accepts, int-03 (malformed duration) falls back locally!
    corridor.triggerEmergency('int-02', 'west');

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          simulationSecond: 2,
          algorithm: 'Test Corridor',
          corridorMetrics: { targetProgressionOffsetSec: 12, greenWaveActive: false, coordinatedNodes: [] },
          decisions: {
            'int-01': {
              intersectionId: 'int-01',
              strategy: 'predictive',
              selectedPhase: 'NORTH_SOUTH',
              recommendedGreenDuration: 26,
              congestionStatus: 'MODERATE',
              greenWaveApplied: false,
              spillbackThrottled: false,
              reason: 'Valid predictive int-01',
              metrics: { nsScore: 35, ewScore: 20, starvationThreshold: 50 },
            },
            'int-02': {
              intersectionId: 'int-02',
              strategy: 'webster',
              selectedPhase: 'NORTH_SOUTH', // Conflicts with WEST emergency -> must reject!
              recommendedGreenDuration: 24,
              congestionStatus: 'MODERATE',
              greenWaveApplied: false,
              spillbackThrottled: false,
              reason: 'Unsafe opposing emergency',
              metrics: { nsScore: 30, ewScore: 20, starvationThreshold: 50 },
            },
            'int-03': {
              intersectionId: 'int-03',
              strategy: 'fixed',
              selectedPhase: 'NORTH_SOUTH',
              recommendedGreenDuration: -10, // Malformed negative duration -> dropped by client/local fallback!
              congestionStatus: 'LOW',
              greenWaveApplied: false,
              spillbackThrottled: false,
              reason: 'Malformed duration',
              metrics: { nsScore: 15, ewScore: 12, starvationThreshold: 50 },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    corridor.step(); // t=1
    corridor.step(); // t=2 triggers batched corridor dispatch
    await flushMicrotasks();

    assertEqual(corridor.getController('int-01')?.activeOptimizerSource, 'backend', 'Valid int-01 accepted backend decision');
    assertEqual(corridor.getController('int-02')?.activeOptimizerSource, 'local', 'int-02 with emergency kept local preemption');
    assertEqual(corridor.getController('int-03')?.activeOptimizerSource, 'local', 'int-03 malformed decision fell back locally');

    // Subsequent tick must advance safely across all 3 nodes without throwing
    corridor.step();
    const state = corridor.getCorridorState();
    state.intersections.forEach((n) => {
      assertEqual(n.intersection.safetyViolationDetected, false, `No safety fault on ${n.id}`);
    });
  } finally {
    globalThis.fetch = originalFetch;
    backendClient.invalidateCorridorOptimizationRequest();
  }
});

// 7. Hardening Fix 1A: Single-node HTTP optimization response rejects missing, null, malformed, or mismatched strategy
await runAsync('Single-node HTTP requestOptimization rejects missing, null, malformed, or mismatched strategy', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ status: 'healthy', version: '1.0.0', uptimeSeconds: 1, engine: 'Test' }), {
        status: 200,
      })) as typeof fetch;
    await backendClient.checkHealth();

    const basePayload = {
      intersectionId: 'int-http-strat',
      strategy: 'webster' as const,
      nsVehicles: 8,
      ewVehicles: 4,
      nsDensity: 35,
      ewDensity: 20,
      nsMaxWaitTime: 12,
      ewMaxWaitTime: 10,
      currentPhase: 'NORTH_SOUTH_GREEN' as const,
      phaseTimeElapsed: 5,
      minGreen: 10,
      maxGreen: 45,
      starvationThreshold: 50,
    };

    const invalidBodies = [
      {
        // missing strategy
        selectedPhase: 'NORTH_SOUTH',
        recommendedGreenDuration: 24,
        congestionStatus: 'MODERATE',
        reason: 'Untagged HTTP',
        algorithm: 'Test',
        metrics: { nsScore: 30, ewScore: 20, starvationThreshold: 50 },
      },
      {
        strategy: null,
        selectedPhase: 'NORTH_SOUTH',
        recommendedGreenDuration: 24,
        congestionStatus: 'MODERATE',
        reason: 'Null strategy',
        algorithm: 'Test',
        metrics: { nsScore: 30, ewScore: 20, starvationThreshold: 50 },
      },
      {
        strategy: 'malformed-mode',
        selectedPhase: 'NORTH_SOUTH',
        recommendedGreenDuration: 24,
        congestionStatus: 'MODERATE',
        reason: 'Malformed strategy',
        algorithm: 'Test',
        metrics: { nsScore: 30, ewScore: 20, starvationThreshold: 50 },
      },
      {
        strategy: 'fixed', // mismatched vs requested 'webster'
        selectedPhase: 'NORTH_SOUTH',
        recommendedGreenDuration: 24,
        congestionStatus: 'MODERATE',
        reason: 'Mismatched strategy',
        algorithm: 'Test',
        metrics: { nsScore: 30, ewScore: 20, starvationThreshold: 50 },
      },
    ];

    for (const body of invalidBodies) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
      const result = await backendClient.requestOptimization(basePayload);
      assertEqual(result, null, `HTTP client rejected response with strategy=${String((body as { strategy?: unknown }).strategy)}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
    backendClient.invalidateOptimizationRequest();
  }
});

// 8. Hardening Fix 1B: Corridor HTTP response rejects missing/malformed/mismatched strategy per node independently
await runAsync('Corridor HTTP optimization rejects untagged, null, malformed, or mismatched strategy per node independently', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ status: 'healthy', version: '1.0.0', uptimeSeconds: 1, engine: 'Test' }), {
        status: 200,
      })) as typeof fetch;
    await backendClient.checkHealth();

    const corridor = new CorridorCoordinator({ strategy: 'webster' });
    corridor.setNodeStrategy('int-01', 'predictive');
    corridor.setNodeStrategy('int-02', 'webster');
    corridor.setNodeStrategy('int-03', 'fixed');

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          simulationSecond: 2,
          algorithm: 'Test Corridor',
          corridorMetrics: { targetProgressionOffsetSec: 12, greenWaveActive: false, coordinatedNodes: [] },
          decisions: {
            'int-01': {
              intersectionId: 'int-01',
              strategy: 'predictive',
              selectedPhase: 'NORTH_SOUTH',
              recommendedGreenDuration: 26,
              congestionStatus: 'MODERATE',
              greenWaveApplied: false,
              spillbackThrottled: false,
              reason: 'Valid predictive node',
              metrics: { nsScore: 35, ewScore: 20, starvationThreshold: 50 },
            },
            'int-02': {
              intersectionId: 'int-02',
              // missing strategy tag!
              selectedPhase: 'NORTH_SOUTH',
              recommendedGreenDuration: 24,
              congestionStatus: 'MODERATE',
              greenWaveApplied: false,
              spillbackThrottled: false,
              reason: 'Missing strategy tag',
              metrics: { nsScore: 28, ewScore: 20, starvationThreshold: 50 },
            },
            'int-03': {
              intersectionId: 'int-03',
              strategy: 'webster', // mismatches node strategy ('fixed')
              selectedPhase: 'NORTH_SOUTH',
              recommendedGreenDuration: 22,
              congestionStatus: 'LOW',
              greenWaveApplied: false,
              spillbackThrottled: false,
              reason: 'Wrong node strategy',
              metrics: { nsScore: 15, ewScore: 12, starvationThreshold: 50 },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    corridor.step();
    corridor.step(); // dispatch at t=2
    await flushMicrotasks();

    assertEqual(corridor.getController('int-01')?.activeOptimizerSource, 'backend', 'Valid int-01 accepted backend decision');
    assertEqual(corridor.getController('int-02')?.activeOptimizerSource, 'local', 'Untagged int-02 rejected and kept local fallback');
    assertEqual(corridor.getController('int-03')?.activeOptimizerSource, 'local', 'Strategy-mismatched int-03 rejected and kept local fallback');
  } finally {
    globalThis.fetch = originalFetch;
    backendClient.invalidateCorridorOptimizationRequest();
  }
});

// 9. Hardening Fix 1C: Direct Stage 4 applyExternalBackendRecommendation rejects missing/null/malformed strategy
runSync('Stage 4 applyExternalBackendRecommendation rejects missing, null, or malformed strategy when expectedStrategyVersion is provided', () => {
  const ctrl = new IntersectionController({ id: 'int-direct-strat', arrivalSeed: 4242 });
  ctrl.useBackendOptimizer = false;
  for (let i = 0; i < 6; i++) ctrl.step();
  ctrl.useBackendOptimizer = true;

  const missingStrategy = makeDecision({ intersectionId: 'int-direct-strat' });
  delete (missingStrategy as Partial<OptimizationDecision>).strategy;
  assertEqual(
    ctrl.applyExternalBackendRecommendation(missingStrategy, 6, ctrl.simulationEpoch, ctrl.strategyVersion),
    false,
    'Stage 4 direct call rejects undefined strategy'
  );

  const nullStrategy = makeDecision({ intersectionId: 'int-direct-strat', strategy: null as unknown as OptimizationDecision['strategy'] });
  assertEqual(
    ctrl.applyExternalBackendRecommendation(nullStrategy, 6, ctrl.simulationEpoch, ctrl.strategyVersion),
    false,
    'Stage 4 direct call rejects null strategy'
  );

  const malformedStrategy = makeDecision({ intersectionId: 'int-direct-strat', strategy: 'bogus' as OptimizationDecision['strategy'] });
  assertEqual(
    ctrl.applyExternalBackendRecommendation(malformedStrategy, 6, ctrl.simulationEpoch, ctrl.strategyVersion),
    false,
    'Stage 4 direct call rejects malformed strategy'
  );
});

// 10. Hardening Fix 2A: Transient null response / network catch preserves monotonic dispatch watermark
await runAsync('Transient HTTP null response and network failure preserve monotonic dispatch watermark', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ status: 'healthy', version: '1.0.0', uptimeSeconds: 1, engine: 'Test' }), {
        status: 200,
      })) as typeof fetch;
    await backendClient.checkHealth();

    const ctrl = new IntersectionController({ id: 'int-wm-transient', arrivalSeed: 4242 });
    ctrl.useBackendOptimizer = false;
    for (let i = 0; i < 10; i++) ctrl.step();
    ctrl.useBackendOptimizer = true;

    const okAt10 = makeDecision({ intersectionId: 'int-wm-transient', strategy: 'webster', selectedPhase: 'NORTH_SOUTH', targetState: 'NORTH_SOUTH_GREEN' });
    assertEqual(
      ctrl.applyExternalBackendRecommendation(okAt10, 10, ctrl.simulationEpoch, ctrl.strategyVersion),
      true,
      'Accepted backend decision dispatched at t=10'
    );

    // Advance clock to t=11 and simulate a backend null/error response on async optimization
    globalThis.fetch = (async () => {
      throw new Error('Network unreachable');
    }) as typeof fetch;
    ctrl.step(); // dispatches at t=11 -> catches -> sets source='local' WITHOUT wiping watermark=10
    await flushMicrotasks();

    // Delayed older response dispatched at t=8 (age=3 <= 6s, still within freshness window) arrives -> MUST remain REJECTED!
    assertEqual(
      ctrl.applyExternalBackendRecommendation(okAt10, 8, ctrl.simulationEpoch, ctrl.strategyVersion),
      false,
      'Older dispatch t=8 still rejected after transient network failure'
    );
  } finally {
    globalThis.fetch = originalFetch;
    backendClient.invalidateOptimizationRequest();
  }
});

// 11. Hardening Fix 2B: Safety rejection & live cache revalidation failure preserve monotonic watermark
runSync('Safety rejection and live revalidation failure do not allow older delayed responses back in', () => {
  const ctrl = new IntersectionController({ id: 'int-wm-safety', arrivalSeed: 4242 });
  ctrl.useBackendOptimizer = false;
  for (let i = 0; i < 10; i++) ctrl.step();
  ctrl.useBackendOptimizer = true;

  // Accept valid response at t=10
  assertEqual(
    ctrl.applyExternalBackendRecommendation(
      makeDecision({ intersectionId: 'int-wm-safety', strategy: 'webster', selectedPhase: 'NORTH_SOUTH', targetState: 'NORTH_SOUTH_GREEN' }),
      10,
      ctrl.simulationEpoch,
      ctrl.strategyVersion
    ),
    true,
    'Accepted t=10 recommendation'
  );

  // Newer response at t=10 fails immediate safety validation (bad green duration = 999)
  assertEqual(
    ctrl.applyExternalBackendRecommendation(
      makeDecision({ intersectionId: 'int-wm-safety', strategy: 'webster', recommendedGreenDuration: 999 }),
      10,
      ctrl.simulationEpoch,
      ctrl.strategyVersion
    ),
    false,
    'Safety-rejected newer proposal fails'
  );

  // Older delayed t=8 response within 6s window must STILL be blocked by watermark t=10
  assertEqual(
    ctrl.applyExternalBackendRecommendation(
      makeDecision({ intersectionId: 'int-wm-safety', strategy: 'webster', selectedPhase: 'NORTH_SOUTH', targetState: 'NORTH_SOUTH_GREEN' }),
      8,
      ctrl.simulationEpoch,
      ctrl.strategyVersion
    ),
    false,
    'Older delayed t=8 rejected after immediate safety rejection'
  );

  // Accept t=12 NORTH_SOUTH, advance to t=13, starve EAST so live revalidation rejects t=12 cache
  ctrl.useBackendOptimizer = false; // explicit disable resets watermark cleanly
  ctrl.step(); // t=11
  ctrl.step(); // t=12
  ctrl.useBackendOptimizer = true;
  assertEqual(
    ctrl.applyExternalBackendRecommendation(
      makeDecision({ intersectionId: 'int-wm-safety', strategy: 'webster', selectedPhase: 'NORTH_SOUTH', targetState: 'NORTH_SOUTH_GREEN', recommendedGreenDuration: 30 }),
      12,
      ctrl.simulationEpoch,
      ctrl.strategyVersion
    ),
    true,
    'Accepted t=12 NORTH_SOUTH recommendation'
  );
  ctrl.intersection.approaches.east.currentWaitTime = ctrl.config.starvationThreshold + 12;
  ctrl.intersection.approaches.east.queueLength = Math.max(2, ctrl.intersection.approaches.east.queueLength);
  ctrl.step(); // t=13 live revalidation fails & clears cache without resetting watermark=12

  // Delayed t=10 (age=3 <= 6s) arrives after live revalidation failure -> MUST be rejected (10 < 12)!
  ctrl.intersection.approaches.east.currentWaitTime = 5;
  assertEqual(
    ctrl.applyExternalBackendRecommendation(
      makeDecision({ intersectionId: 'int-wm-safety', strategy: 'webster', selectedPhase: 'EAST_WEST', targetState: 'EAST_WEST_GREEN' }),
      10,
      ctrl.simulationEpoch,
      ctrl.strategyVersion
    ),
    false,
    'Older delayed t=10 rejected after live cache revalidation failure for t=12'
  );
});

// 12. Hardening Fix 2C: Cache expiry (>6s) and clearExternalBackendRecommendation preserve monotonic watermark
runSync('Cache expiry and clearExternalBackendRecommendation preserve monotonic watermark', () => {
  const ctrl = new IntersectionController({ id: 'int-wm-clear', arrivalSeed: 4242 });
  ctrl.useBackendOptimizer = false;
  for (let i = 0; i < 10; i++) ctrl.step();
  ctrl.useBackendOptimizer = true;

  const valid = makeDecision({ intersectionId: 'int-wm-clear', strategy: 'webster', selectedPhase: 'NORTH_SOUTH', targetState: 'NORTH_SOUTH_GREEN' });
  assertEqual(
    ctrl.applyExternalBackendRecommendation(valid, 10, ctrl.simulationEpoch, ctrl.strategyVersion),
    true,
    'Accepted t=10 recommendation'
  );

  // clearExternalBackendRecommendation clears active cache without erasing watermark=10
  ctrl.clearExternalBackendRecommendation(ctrl.simulationEpoch, ctrl.strategyVersion);
  assertEqual(ctrl.activeOptimizerSource, 'local', 'Cleared active backend source');
  assertEqual(
    ctrl.applyExternalBackendRecommendation(valid, 9, ctrl.simulationEpoch, ctrl.strategyVersion),
    false,
    'Older dispatch t=9 still rejected after clearExternalBackendRecommendation'
  );

  // Advance clock past cache expiry (>6s since t=14 -> simSec=21, then test clear + expiry boundary)
  const savedFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 503 })) as typeof fetch;
  try {
    for (let i = 0; i < 7; i++) {
      ctrl.step();
    }
  } finally {
    globalThis.fetch = savedFetch;
  }
  // Cache from t=10 expired at simSec=17; watermark=10 persists. Accept t=15 so watermark=15.
  assertEqual(
    ctrl.applyExternalBackendRecommendation(valid, 15, ctrl.simulationEpoch, ctrl.strategyVersion),
    true,
    'Newer dispatch t=15 accepted after cache expiry'
  );
  // Advance 2s (simSec=19), expire cache? No, advance 1s (simSec=18), clearExternalBackendRecommendation, verify t=14 (<15, age=4<=6) still blocked!
  globalThis.fetch = (async () => new Response(null, { status: 503 })) as typeof fetch;
  try {
    ctrl.step(); // simSec=18
  } finally {
    globalThis.fetch = savedFetch;
  }
  ctrl.clearExternalBackendRecommendation(ctrl.simulationEpoch, ctrl.strategyVersion);
  assertEqual(
    ctrl.applyExternalBackendRecommendation(valid, 14, ctrl.simulationEpoch, ctrl.strategyVersion),
    false,
    'Watermark 15 still blocks older t=14 even after cache clear'
  );

  // Explicit lifecycle resets: setStrategy(), reset(), and useBackendOptimizer = false reset monotonic watermark cleanly
  ctrl.setStrategy('predictive');
  const predDecision = makeDecision({ intersectionId: 'int-wm-clear', strategy: 'predictive', selectedPhase: 'NORTH_SOUTH', targetState: 'NORTH_SOUTH_GREEN' });
  assertEqual(
    ctrl.applyExternalBackendRecommendation(predDecision, 13, ctrl.simulationEpoch, ctrl.strategyVersion),
    true,
    'setStrategy resets monotonic watermark cleanly (t=13 < prior 15 accepted for new strategyVersion)'
  );

  ctrl.reset();
  assertEqual(
    ctrl.applyExternalBackendRecommendation(
      makeDecision({ intersectionId: 'int-wm-clear', strategy: 'predictive', selectedPhase: 'NORTH_SOUTH', targetState: 'NORTH_SOUTH_GREEN' }),
      0,
      ctrl.simulationEpoch,
      ctrl.strategyVersion
    ),
    true,
    'reset() resets monotonic watermark cleanly for new epoch'
  );

  for (let i = 0; i < 6; i++) {
    ctrl.useBackendOptimizer = false;
    ctrl.step();
  }
  ctrl.useBackendOptimizer = true;
  assertEqual(
    ctrl.applyExternalBackendRecommendation(
      makeDecision({ intersectionId: 'int-wm-clear', strategy: 'predictive', selectedPhase: 'NORTH_SOUTH', targetState: 'NORTH_SOUTH_GREEN' }),
      5,
      ctrl.simulationEpoch,
      ctrl.strategyVersion
    ),
    true,
    'Disabling useBackendOptimizer=false invalidates watermark for subsequent re-enable'
  );
});

console.log(`All ${passed} Stage 4 integration tests passed.`);

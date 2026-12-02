import { IntersectionController } from '../src/engine/intersectionController';
import { TrafficSimulationEngine } from '../src/engine/trafficEngine';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { getDirectionLights, isValidTransition, verifySignalSafety } from '../src/engine/safetyStateMachine';
import { validateOptimizationDecision, validateSignalTransitionStep } from '../src/engine/safetyValidator';
import { hashSeededUnit, SeededRandom } from '../src/engine/seededRandom';
import { OptimizationDecision, SignalState, SimulationConfig } from '../src/types/traffic';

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

const defaultConfig: SimulationConfig = {
  minGreenTime: 10,
  maxGreenTime: 60,
  yellowTime: 4,
  allRedTime: 2,
  starvationThreshold: 50,
  arrivalRateLevel: 'moderate',
  simulationSpeed: 1,
  pedestrianCall: false,
};

function makeDecision(overrides: Partial<OptimizationDecision> = {}): OptimizationDecision {
  return {
    id: 'test-decision-1',
    timestamp: '12:00:00',
    selectedPhase: 'NORTH_SOUTH',
    targetState: 'NORTH_SOUTH_GREEN',
    recommendedGreenDuration: 24,
    congestionStatus: 'MODERATE',
    reason: 'Test proposal',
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

let passed = 0;

function runTest(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. Valid and invalid signal transitions (delegating to safetyStateMachine.ts)
runTest('Valid and invalid signal transitions preserve safetyStateMachine rules', () => {
  assertEqual(isValidTransition('NORTH_SOUTH_GREEN', 'EAST_WEST_GREEN'), false, 'Direct NS->EW jump must fail');
  assertEqual(isValidTransition('EAST_WEST_GREEN', 'NORTH_SOUTH_GREEN'), false, 'Direct EW->NS jump must fail');
  assertEqual(isValidTransition('NORTH_SOUTH_YELLOW', 'EAST_WEST_GREEN'), false, 'Skip ALL_RED must fail');
  assertEqual(isValidTransition('NORTH_SOUTH_GREEN', 'NORTH_SOUTH_YELLOW'), true, 'NS Green->Yellow valid');
  assertEqual(isValidTransition('NORTH_SOUTH_YELLOW', 'ALL_RED'), true, 'NS Yellow->AllRed valid');
  assertEqual(isValidTransition('ALL_RED', 'EAST_WEST_GREEN'), true, 'AllRed->EW Green valid');

  const invalidStep = validateSignalTransitionStep({
    from: 'NORTH_SOUTH_GREEN',
    to: 'EAST_WEST_GREEN',
    phaseElapsed: 15,
    config: defaultConfig,
  });
  assertEqual(invalidStep.valid, false, 'Validator must reject direct green-to-green step');
  assert(
    invalidStep.violations.some((v) => v.code === 'UNSAFE_SIGNAL_TRANSITION'),
    'Must include UNSAFE_SIGNAL_TRANSITION'
  );
});

// 2. Yellow and All-Red clearance enforcement
runTest('Yellow and All-Red clearances cannot be bypassed', () => {
  const earlyYellowExit = validateSignalTransitionStep({
    from: 'NORTH_SOUTH_YELLOW',
    to: 'ALL_RED',
    phaseElapsed: 2,
    config: defaultConfig,
  });
  assertEqual(earlyYellowExit.valid, false, 'Cannot exit yellow before yellowTime=4s');

  const validYellowExit = validateSignalTransitionStep({
    from: 'NORTH_SOUTH_YELLOW',
    to: 'ALL_RED',
    phaseElapsed: 4,
    config: defaultConfig,
  });
  assertEqual(validYellowExit.valid, true, 'May exit yellow at 4s');

  const earlyAllRedExit = validateSignalTransitionStep({
    from: 'ALL_RED',
    to: 'EAST_WEST_GREEN',
    phaseElapsed: 1,
    config: defaultConfig,
  });
  assertEqual(earlyAllRedExit.valid, false, 'Cannot exit ALL_RED before allRedTime=2s');

  const validAllRedExit = validateSignalTransitionStep({
    from: 'ALL_RED',
    to: 'EAST_WEST_GREEN',
    phaseElapsed: 2,
    config: defaultConfig,
  });
  assertEqual(validAllRedExit.valid, true, 'May exit ALL_RED at 2s');

  // Verify controller never skips yellow or all-red across 180 simulated seconds
  const ctrl = new IntersectionController({ id: 'int-clr', arrivalSeed: 4242 });
  ctrl.useBackendOptimizer = false;
  const history: SignalState[] = [ctrl.intersection.currentPhase];
  for (let i = 0; i < 180; i++) {
    ctrl.step();
    const cur = ctrl.intersection.currentPhase;
    const prev = history[history.length - 1];
    assert(verifySignalSafety(getDirectionLights(cur)).isSafe, `Conflicting lights at t=${i + 1}`);
    assertEqual(ctrl.intersection.safetyViolationDetected, false, `Safety violation flag at t=${i + 1}`);
    if (cur !== prev) {
      assert(isValidTransition(prev, cur), `Invalid runtime transition ${prev} -> ${cur}`);
      history.push(cur);
    }
  }
  assert(history.includes('NORTH_SOUTH_YELLOW'), 'Observed NORTH_SOUTH_YELLOW clearance');
  assert(history.includes('ALL_RED'), 'Observed ALL_RED clearance');
});

// 3. Emergency preemption safety
runTest('Emergency preemption overrides unsafe backend proposal and transitions via clearance', () => {
  const ctrl = new IntersectionController({ id: 'int-emg', arrivalSeed: 4242 });
  ctrl.useBackendOptimizer = true;
  ctrl.triggerEmergency('east');

  // Unsafe backend recommendation ignoring east emergency must be rejected & logged
  const badDecision = makeDecision({
    intersectionId: 'int-emg',
    selectedPhase: 'NORTH_SOUTH',
    targetState: 'NORTH_SOUTH_GREEN',
    recommendedGreenDuration: 30,
  });
  const accepted = ctrl.applyExternalBackendRecommendation(badDecision, ctrl.simulationSecond, ctrl.simulationEpoch);
  assertEqual(accepted, false, 'Backend proposal opposing emergency must be rejected');
  assert(ctrl.getSafetyRejections().length >= 1, 'Safety rejection must be logged');
  assert(
    ctrl.getSafetyRejections()[0].violations.some((v) => v.code === 'EMERGENCY_PRIORITY_CONFLICT'),
    'Must report EMERGENCY_PRIORITY_CONFLICT'
  );

  // Advance until east-west green is granted safely via Yellow -> All-Red
  let reachedEWGreen = false;
  for (let i = 0; i < 30; i++) {
    ctrl.step();
    assertEqual(ctrl.intersection.safetyViolationDetected, false, 'No signal conflict during emergency');
    if (ctrl.intersection.currentPhase === 'EAST_WEST_GREEN') {
      reachedEWGreen = true;
      break;
    }
  }
  assert(reachedEWGreen, 'Emergency on EAST must reach EAST_WEST_GREEN safely');
});

// 4. Anti-starvation protection & duration bounds
runTest('Anti-starvation and duration bounds reject unsafe proposals', () => {
  const ctrl = new IntersectionController({ id: 'int-stv', arrivalSeed: 4242 });
  ctrl.intersection.approaches.east.currentWaitTime = 55; // exceeds starvationThreshold=50
  ctrl.intersection.approaches.north.currentWaitTime = 10;

  const ignoringStarvation = makeDecision({
    intersectionId: 'int-stv',
    selectedPhase: 'NORTH_SOUTH',
    targetState: 'NORTH_SOUTH_GREEN',
    recommendedGreenDuration: 25,
  });
  const res1 = validateOptimizationDecision({
    decision: ignoringStarvation,
    source: 'backend',
    intersectionId: 'int-stv',
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseTimeElapsed: 15,
    config: ctrl.config,
    approaches: ctrl.intersection.approaches,
    emergencyActive: false,
    emergencyDirection: null,
    checkedAtSimSec: 15,
  });
  assertEqual(res1.valid, false, 'Ignoring EW starvation must be rejected');
  assert(
    res1.violations.some((v) => v.code === 'STARVATION_OVERRIDE_CONFLICT'),
    'Must record STARVATION_OVERRIDE_CONFLICT'
  );

  const outOfBoundsDuration = makeDecision({
    intersectionId: 'int-stv',
    selectedPhase: 'EAST_WEST',
    targetState: 'EAST_WEST_GREEN',
    recommendedGreenDuration: 150,
  });
  const res2 = validateOptimizationDecision({
    decision: outOfBoundsDuration,
    source: 'backend',
    intersectionId: 'int-stv',
    currentPhase: 'NORTH_SOUTH_GREEN',
    phaseTimeElapsed: 15,
    config: ctrl.config,
    approaches: ctrl.intersection.approaches,
    emergencyActive: false,
    emergencyDirection: null,
    checkedAtSimSec: 15,
  });
  assertEqual(res2.valid, false, 'Duration > maxGreenTime must be rejected');
  assert(res2.violations.some((v) => v.code === 'DURATION_OUT_OF_BOUNDS'), 'Must record DURATION_OUT_OF_BOUNDS');
});

// 5. Deterministic PRNG & identical-seed simulation reproducibility (single + corridor)
runTest('Seeded PRNG and multi-intersection corridor produce identical results for identical seeds', () => {
  const rngA = new SeededRandom(98765);
  const rngB = new SeededRandom(98765);
  for (let i = 0; i < 50; i++) {
    assertEqual(rngA.next(), rngB.next(), `SeededRandom sequence match at step ${i}`);
  }
  assertEqual(
    hashSeededUnit(4242, 17, 'north', 'lane-depart'),
    hashSeededUnit(4242, 17, 'north', 'lane-depart'),
    'hashSeededUnit must be deterministic'
  );

  // Two independent single-intersection controllers with identical seeds over 120s
  const c1 = new IntersectionController({ id: 'int-det', arrivalSeed: 4242 });
  const c2 = new IntersectionController({ id: 'int-det', arrivalSeed: 4242 });
  c1.useBackendOptimizer = false;
  c2.useBackendOptimizer = false;

  for (let s = 0; s < 120; s++) {
    c1.step();
    c2.step();
  }

  const s1 = c1.getState();
  const s2 = c2.getState();
  assertEqual(s1.intersection.currentPhase, s2.intersection.currentPhase, 'Single phase reproducibility');
  assertEqual(s1.intersection.totalVehiclesQueued, s2.intersection.totalVehiclesQueued, 'Single queue count');
  assertEqual(s1.intersection.totalVehiclesServed, s2.intersection.totalVehiclesServed, 'Single served count');
  assertEqual(s1.comparisonData.fixedTime.totalProcessed, s2.comparisonData.fixedTime.totalProcessed, 'Fixed served count');
  assertEqual(
    JSON.stringify(c1.getQueueSnapshot('north', 'adaptive').map((v) => ({ id: v.id, type: v.type }))),
    JSON.stringify(c2.getQueueSnapshot('north', 'adaptive').map((v) => ({ id: v.id, type: v.type }))),
    'Exact queue vehicle IDs and types match'
  );

  // Two independent CorridorCoordinator instances over 120s
  const cor1 = new CorridorCoordinator({ greenWaveEnabled: true });
  const cor2 = new CorridorCoordinator({ greenWaveEnabled: true });
  cor1.useBackendOptimizer = false;
  cor2.useBackendOptimizer = false;

  for (let s = 0; s < 120; s++) {
    cor1.step();
    cor2.step();
  }

  const cs1 = cor1.getCorridorState();
  const cs2 = cor2.getCorridorState();
  assertEqual(cs1.totalVehiclesQueued, cs2.totalVehiclesQueued, 'Corridor adaptive queued match');
  assertEqual(cs1.totalFixedVehiclesQueued, cs2.totalFixedVehiclesQueued, 'Corridor fixed queued match');
  assertEqual(cs1.totalVehiclesServed, cs2.totalVehiclesServed, 'Corridor served match');
  assertEqual(cs1.totalAdaptiveInTransit, cs2.totalAdaptiveInTransit, 'Corridor adaptive in-transit match');
  assertEqual(cs1.totalFixedInTransit, cs2.totalFixedInTransit, 'Corridor fixed in-transit match');
});

// 6. Phase 1 & Phase 2 non-regression verification
runTest('Phase 1 TrafficSimulationEngine and Phase 2 CorridorCoordinator handoffs preserve behavior', () => {
  const engine = new TrafficSimulationEngine();
  engine.useBackendOptimizer = false;
  for (let i = 0; i < 40; i++) {
    engine.step();
  }
  const metrics = engine.getComparisonMetrics();
  assert(metrics.adaptive.totalProcessed > 0, 'Phase 1 adaptive engine processes vehicles');
  assert(metrics.fixedTime.totalProcessed > 0, 'Phase 1 fixed engine processes vehicles');

  // Epoch race protection after reset
  const staleEpoch = engine.simulationEpoch;
  engine.reset();
  assert(engine.simulationEpoch === staleEpoch + 1, 'Reset increments simulationEpoch');
  const staleAccepted = engine
    .getPrimaryController()
    .applyExternalBackendRecommendation(makeDecision({ intersectionId: 'int-central-01' }), 1, staleEpoch);
  assertEqual(staleAccepted, false, 'Stale epoch recommendation rejected');

  // Manual transition respects Yellow -> All-Red clearance
  const startedClearance = engine.getPrimaryController().requestPhaseTransition('EAST_WEST_GREEN');
  assertEqual(startedClearance, true, 'Manual transition initiates yellow clearance');
  assertEqual(engine.intersection.currentPhase, 'NORTH_SOUTH_YELLOW', 'Manual transition must start at YELLOW');
  assertEqual(engine.intersection.activeClearance, true, 'Manual transition marks activeClearance');

  // Phase 2 corridor handoffs & link conservation
  const corridor = new CorridorCoordinator({ greenWaveEnabled: true });
  corridor.useBackendOptimizer = false;
  for (let i = 0; i < 60; i++) {
    corridor.step();
  }
  const cState = corridor.getCorridorState();
  assertEqual(cState.intersections.length, 3, 'Three corridor intersections active');
  const breakdownSum = cState.intersections.reduce(
    (acc, node) => acc + (node.trafficBreakdown?.adaptive.transferredIn ?? 0),
    0
  );
  assert(breakdownSum > 0, 'Phase 2 corridor vehicle handoffs delivered vehicles downstream');
  cState.intersections.forEach((node) => {
    assertEqual(node.intersection.safetyViolationDetected, false, `No safety fault on ${node.id}`);
  });
});

console.log(`All ${passed} Stage 2 frontend tests passed.`);

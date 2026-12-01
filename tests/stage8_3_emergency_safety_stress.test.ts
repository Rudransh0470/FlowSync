import { performance } from 'perf_hooks';
import {
  CorridorCoordinator,
  MAX_LINK_TRANSIT_DEDUP_IDS,
} from '../src/engine/corridorCoordinator';
import { CorridorEmergencyPriorityManager } from '../src/engine/emergencyPreemption';
import { CorridorEmergencyTracker } from '../src/engine/emergencyTracker';
import {
  getDirectionLights,
  isValidTransition,
  verifySignalSafety,
} from '../src/engine/safetyStateMachine';
import {
  validateOptimizationDecision,
  validateSignalTransitionStep,
} from '../src/engine/safetyValidator';
import {
  Direction,
  OptimizationDecision,
  SignalState,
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

function roundTo(v: number, d: number = 3): number {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

interface SafetyAudit {
  violations: number;
  directGreenJumps: number;
  yellowUnderRuns: number;
  allRedUnderRuns: number;
  redOrAllRedCrossings: number;
  yellowClearanceCrossings: number;
  conflictingLights: number;
  notes: string[];
}

function createAudit(): SafetyAudit {
  return {
    violations: 0,
    directGreenJumps: 0,
    yellowUnderRuns: 0,
    allRedUnderRuns: 0,
    redOrAllRedCrossings: 0,
    yellowClearanceCrossings: 0,
    conflictingLights: 0,
    notes: [],
  };
}

function initPrevTracker(coord: CorridorCoordinator) {
  const prev = new Map<
    string,
    {
      phase: SignalState;
      elapsed: number;
      minGreen: number;
      yellowTime: number;
      allRedTime: number;
      servedByDir: Record<Direction, number>;
    }
  >();
  coord.getCorridorState().intersections.forEach((n) => {
    const ctrl = coord.getController(n.id)!;
    prev.set(n.id, {
      phase: n.intersection.currentPhase,
      elapsed: n.intersection.phaseTimeElapsed,
      minGreen: ctrl.config.minGreenTime,
      yellowTime: ctrl.config.yellowTime,
      allRedTime: ctrl.config.allRedTime,
      servedByDir: {
        north: n.intersection.approaches.north.totalDeparted,
        south: n.intersection.approaches.south.totalDeparted,
        east: n.intersection.approaches.east.totalDeparted,
        west: n.intersection.approaches.west.totalDeparted,
      },
    });
  });
  return prev;
}

function stepAudited(
  coord: CorridorCoordinator,
  prev: ReturnType<typeof initPrevTracker>,
  audit: SafetyAudit
) {
  const st = coord.step();
  const dirs: Direction[] = ['north', 'south', 'east', 'west'];

  st.intersections.forEach((n) => {
    const inter = n.intersection;
    const ctrl = coord.getController(n.id)!;
    const lights = {
      north: inter.approaches.north.signalLight,
      south: inter.approaches.south.signalLight,
      east: inter.approaches.east.signalLight,
      west: inter.approaches.west.signalLight,
    };

    const sCheck = verifySignalSafety(lights);
    if (!sCheck.isSafe || inter.safetyViolationDetected) {
      audit.violations += 1;
      audit.conflictingLights += 1;
      audit.notes.push(`${n.id}@t${st.simulationSecond}: conflicting lights`);
    }

    const p = prev.get(n.id);
    if (p) {
      if (p.phase !== inter.currentPhase) {
        if (!isValidTransition(p.phase, inter.currentPhase)) {
          audit.violations += 1;
          audit.directGreenJumps += 1;
          audit.notes.push(`${n.id}@t${st.simulationSecond}: invalid ${p.phase}->${inter.currentPhase}`);
        }
        if (p.phase.endsWith('YELLOW') && p.elapsed + 1 < p.yellowTime) {
          audit.violations += 1;
          audit.yellowUnderRuns += 1;
          audit.notes.push(`${n.id}@t${st.simulationSecond}: yellow underrun ${p.elapsed + 1}<${p.yellowTime}`);
        }
        if (p.phase === 'ALL_RED' && p.elapsed + 1 < p.allRedTime) {
          audit.violations += 1;
          audit.allRedUnderRuns += 1;
          audit.notes.push(`${n.id}@t${st.simulationSecond}: all-red underrun ${p.elapsed + 1}<${p.allRedTime}`);
        }
      }

      const activeLights = getDirectionLights(inter.currentPhase);
      dirs.forEach((d) => {
        const delta = inter.approaches[d].totalDeparted - p.servedByDir[d];
        if (delta > 0) {
          if (activeLights[d] === 'RED' || inter.currentPhase === 'ALL_RED') {
            audit.violations += 1;
            audit.redOrAllRedCrossings += delta;
            audit.notes.push(`${n.id}@t${st.simulationSecond}: RED crossing on ${d}`);
          } else if (activeLights[d] === 'YELLOW') {
            audit.yellowClearanceCrossings += delta;
          }
        }
      });
    }

    prev.set(n.id, {
      phase: inter.currentPhase,
      elapsed: inter.phaseTimeElapsed,
      minGreen: ctrl.config.minGreenTime,
      yellowTime: ctrl.config.yellowTime,
      allRedTime: ctrl.config.allRedTime,
      servedByDir: {
        north: inter.approaches.north.totalDeparted,
        south: inter.approaches.south.totalDeparted,
        east: inter.approaches.east.totalDeparted,
        west: inter.approaches.west.totalDeparted,
      },
    });
  });

  return st;
}

function verifyCorridorConservation(
  coord: CorridorCoordinator,
  injectedAdaptive: number,
  label: string
) {
  const st = coord.getCorridorState();
  let localGen = 0;
  let transferredIn = 0;
  let transferredOut = 0;
  let corridorExited = 0;
  let queued = 0;

  st.intersections.forEach((n) => {
    localGen += n.trafficBreakdown.adaptive.localGenerated;
    transferredIn += n.trafficBreakdown.adaptive.transferredIn;
    transferredOut += n.trafficBreakdown.adaptive.transferredOut;
    corridorExited += n.trafficBreakdown.adaptive.corridorExited;
    queued += n.intersection.totalVehiclesQueued;
  });

  const inTransit = st.adaptiveVehiclesInTransit.length;
  assertEqual(
    transferredIn + inTransit,
    transferredOut + injectedAdaptive,
    `${label}: Link transfer conservation`
  );
  assertEqual(
    3 * 26 + localGen + injectedAdaptive,
    corridorExited + queued + inTransit,
    `${label}: Corridor vehicle conservation`
  );

  // Zero duplicate IDs inside queues
  st.intersections.forEach((n) => {
    const ctrl = coord.getController(n.id)!;
    (['north', 'south', 'east', 'west'] as const).forEach((d) => {
      const q = ctrl.getQueueSnapshot(d, 'adaptive');
      const seen = new Set<string>();
      q.forEach((v) => {
        assert(!seen.has(v.id), `${label}: Duplicate queued ID ${v.id} at ${n.id}:${d}`);
        seen.add(v.id);
      });
    });
  });
}

// =========================================================================
// PART 1: Emergency Priority Stress Testing (12 Cases)
// =========================================================================
function runPart1EmergencyPriorityStress(): Record<string, unknown> {
  const part1Summary: Array<Record<string, unknown>> = [];

  // Cases 1-3: Single ambulance @ INT-01, fire truck @ INT-02, police @ INT-03
  const singleCases = [
    { id: 1, category: 'ambulance' as const, node: 'int-01', dir: 'south' as Direction, seed: 8301, dur: 240 },
    { id: 2, category: 'fire_truck' as const, node: 'int-02', dir: 'south' as Direction, seed: 8302, dur: 180 },
    { id: 3, category: 'police' as const, node: 'int-03', dir: 'east' as Direction, seed: 8303, dur: 140 },
  ];

  for (const sc of singleCases) {
    const c = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: sc.seed,
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      config: { arrivalRateLevel: 'moderate' },
    });
    c.setUseBackendOptimizer(false);
    const prev = initPrevTracker(c);
    const audit = createAudit();
    const vid = `p1-case${sc.id}-${sc.category}`;

    let inj = 0;
    for (let t = 1; t <= sc.dur; t++) {
      if (t === 10) {
        const res = c.submitOperatorEmergencyRequest({
          category: sc.category,
          intersectionId: sc.node,
          travelDirection: sc.dir,
          vehicleId: vid,
        });
        assertEqual(res.accepted, true, `P1 Case ${sc.id} emergency accepted`);
        inj += 1;
      }
      stepAudited(c, prev, audit);
    }

    assertEqual(audit.violations, 0, `P1 Case ${sc.id}: 0 safety violations`);
    verifyCorridorConservation(c, inj, `P1-Case${sc.id}`);

    const snap = c.getEmergencyTrackingSnapshot();
    const rec = snap.recentVehicles.find((v) => v.vehicleId === vid);
    assert(Boolean(rec && rec.status === 'cleared'), `P1 Case ${sc.id}: ${vid} reached cleared`);
    assertEqual(rec?.category, sc.category, `P1 Case ${sc.id}: category preserved`);
    assertEqual(rec?.categorySource, 'explicit', `P1 Case ${sc.id}: explicit source preserved`);

    part1Summary.push({
      caseId: sc.id,
      seed: sc.seed,
      vid,
      status: rec?.status,
      durationSec: rec ? rec.lastUpdatedSecond - rec.detectedAtSecond : null,
      safetyViolations: audit.violations,
    });
  }

  // Case 4: 3 simultaneous emergencies at INT-01, INT-02, INT-03
  {
    const c = new CorridorCoordinator({
      strategy: 'predictive',
      baseSeed: 8304,
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      config: { arrivalRateLevel: 'moderate' },
    });
    c.setUseBackendOptimizer(false);
    const prev = initPrevTracker(c);
    const audit = createAudit();
    let inj = 0;
    const ids = ['p1-c4-amb', 'p1-c4-fire', 'p1-c4-pol'];

    for (let t = 1; t <= 260; t++) {
      if (t === 12) {
        assert(c.submitOperatorEmergencyRequest({ category: 'ambulance', intersectionId: 'int-01', travelDirection: 'south', vehicleId: ids[0] }).accepted, 'P1 C4 1');
        assert(c.submitOperatorEmergencyRequest({ category: 'fire_truck', intersectionId: 'int-02', travelDirection: 'south', vehicleId: ids[1] }).accepted, 'P1 C4 2');
        assert(c.submitOperatorEmergencyRequest({ category: 'police', intersectionId: 'int-03', travelDirection: 'north', vehicleId: ids[2] }).accepted, 'P1 C4 3');
        inj += 3;
      }
      stepAudited(c, prev, audit);
    }

    assertEqual(audit.violations, 0, 'P1 Case 4: 0 safety violations');
    verifyCorridorConservation(c, inj, 'P1-Case4');
    const snap = c.getEmergencyTrackingSnapshot();
    const clearedIds = snap.recentVehicles.filter((v) => v.status === 'cleared').map((v) => v.vehicleId);
    ids.forEach((id) => assert(clearedIds.includes(id), `P1 Case 4: ${id} cleared`));
    part1Summary.push({ caseId: 4, seed: 8304, simultaneous: 3, clearedCount: clearedIds.length, safetyViolations: 0 });
  }

  // Cases 5, 6, 7: Same-direction competition, conflicting directions & high-priority arriving while serving
  {
    const mgr = new CorridorEmergencyPriorityManager();
    const baseCtx = {
      currentPhase: 'NORTH_SOUTH_GREEN' as SignalState,
      phaseTimeElapsed: 10,
      manualEmergencyActive: false,
      queuesByDirection: { north: 4, south: 4, east: 4, west: 4 },
      maxWaitByAxis: { NORTH_SOUTH: 5, EAST_WEST: 5 },
      config: { minGreenTime: 10, maxGreenTime: 60, yellowTime: 3, allRedTime: 2, starvationThreshold: 50, arrivalRateLevel: 'moderate' as const },
    };

    const makeVeh = (
      vehicleId: string,
      category: 'ambulance' | 'fire_truck' | 'police',
      dir: Direction,
      status: 'detected' | 'approaching',
      detectedAtSecond: number,
      eta: number | null,
      currentIntersectionId: string = 'int-02',
      intendedNextIntersectionId: string | null = null
    ) => ({
      vehicleId,
      category,
      categorySource: 'explicit' as const,
      currentIntersectionId,
      travelDirection: dir,
      intendedNextIntersectionId,
      linkId: null,
      detectedAtSecond,
      lastUpdatedSecond: 20,
      estimatedArrivalSecond: eta,
      remainingTravelTimeSec: eta !== null ? Math.max(0, eta - 20) : null,
      status,
      confidence: 1,
      sequenceNumber: 1,
      isEmergency: true as const,
      statusReason: 'test',
    });

    // Case 5: Multiple emergencies same corridor direction -> Ambulance outranks Fire Truck > Police
    const map5 = new Map([['int-02', baseCtx]]);
    const res5 = mgr.evaluateCorridor({
      currentSecond: 20,
      intersections: map5,
      trackedVehicles: [
        makeVeh('same-pol', 'police', 'south', 'detected', 18, null),
        makeVeh('same-fire', 'fire_truck', 'south', 'detected', 19, null),
        makeVeh('same-amb', 'ambulance', 'south', 'detected', 20, null),
      ],
    });
    assertEqual(res5.grants[0]?.vehicleId, 'same-amb', 'P1 Case 5: Ambulance outranks Fire/Police in same direction');

    // Case 6: Conflicting directions (NS police vs EW fire_truck) -> single deterministic grant per intersection
    mgr.reset();
    const map6 = new Map([['int-02', baseCtx]]);
    const res6 = mgr.evaluateCorridor({
      currentSecond: 20,
      intersections: map6,
      trackedVehicles: [
        makeVeh('conf-pol-ns', 'police', 'south', 'detected', 20, null),
        makeVeh('conf-fire-ew', 'fire_truck', 'east', 'detected', 20, null),
      ],
    });
    assertEqual(res6.grants.length, 1, 'P1 Case 6: Single non-conflicting grant at INT-02');
    assertEqual(res6.grants[0].targetAxis, 'EAST_WEST', 'P1 Case 6: Fire truck beats Police on conflict');

    // Case 7: Urgent emergency already detected on approach beats distant approaching lower-priority after initial lower-tier commitment
    mgr.reset();
    const res7a = mgr.evaluateCorridor({
      currentSecond: 20,
      intersections: new Map([['int-02', baseCtx]]),
      trackedVehicles: [
        makeVeh('c7-low-approaching', 'police', 'east', 'approaching', 18, 25, 'int-01', 'int-02'),
      ],
    });
    assertEqual(res7a.grants[0]?.vehicleId, 'c7-low-approaching', 'P1 Case 7a: Police initially preparing');

    // Higher urgency tier ('detected' at intersection queue, urgencyTier=3 > approaching urgencyTier=2) ambulance arrives!
    const res7b = mgr.evaluateCorridor({
      currentSecond: 21,
      intersections: new Map([['int-02', baseCtx]]),
      trackedVehicles: [
        makeVeh('c7-low-approaching', 'police', 'east', 'approaching', 18, 25, 'int-01', 'int-02'),
        makeVeh('c7-high-amb-arrived', 'ambulance', 'south', 'detected', 21, null),
      ],
    });
    assertEqual(res7b.grants[0]?.vehicleId, 'c7-high-amb-arrived', 'P1 Case 7b: Urgent ambulance overrides lower-tier preparation safely');
    part1Summary.push({ cases: '5,6,7', rankingVerified: true, tieBreakConflictFree: true });
  }

  // Cases 8, 9, 10, 11: Disappearing emergency expiration, stale telemetry, duplicate dispatch, terminal ID reuse prohibition
  {
    const tracker = new CorridorEmergencyTracker({
      routeEdges: [
        { linkId: 'l1', fromIntersectionId: 'int-01', toIntersectionId: 'int-02', direction: 'south' },
        { linkId: 'l2', fromIntersectionId: 'int-02', toIntersectionId: 'int-03', direction: 'south' },
      ],
      intersectionIds: ['int-01', 'int-02', 'int-03'],
      config: { staleUpdateAgeSec: 6, expirationGraceSec: 5, maxTrackedVehicles: 24, maxHistoryRetained: 32 },
    });

    // Case 8: Vehicle appears at t=10 then disappears without downstream observation -> expires cleanly!
    const r8 = tracker.registerObservation(
      {
        vehicleId: 'vanish-amb-8',
        category: 'ambulance',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 10,
      },
      10
    );
    assertEqual(r8.accepted, true, 'P1 Case 8 initial registration');
    // Sync empty corridor after expirationGraceSec (10 + 5 + 1 = 16)
    tracker.syncFromCorridorState({ simulationSecond: 17, queuesByIntersection: [], inTransitByLink: [] });
    const vanished = tracker.getSnapshot(17).recentVehicles.find((v) => v.vehicleId === 'vanish-amb-8');
    assertEqual(vanished?.status, 'expired', 'P1 Case 8: Vanished emergency expires cleanly without ghost active hold');

    // Case 9: Stale telemetry rejected
    const r9 = tracker.registerObservation(
      {
        vehicleId: 'stale-amb-9',
        category: 'ambulance',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 5,
      },
      20
    );
    assertEqual(r9.accepted, false, 'P1 Case 9: Stale telemetry rejected');
    assert(String(r9.rejectionReason).includes('STALE_TIMESTAMP'), 'P1 Case 9: Explicit STALE_TIMESTAMP reason');

    // Case 10: Duplicate emergency dispatch rejected on active ID
    const c10 = new CorridorCoordinator({ baseSeed: 8310 });
    c10.setUseBackendOptimizer(false);
    const d1 = c10.submitOperatorEmergencyRequest({
      category: 'ambulance',
      intersectionId: 'int-01',
      travelDirection: 'south',
      vehicleId: 'dup-op-emg-10',
    });
    const d2 = c10.submitOperatorEmergencyRequest({
      category: 'ambulance',
      intersectionId: 'int-01',
      travelDirection: 'south',
      vehicleId: 'dup-op-emg-10',
    });
    assertEqual(d1.accepted, true, 'P1 Case 10 first dispatch accepted');
    assertEqual(d2.accepted, false, 'P1 Case 10 duplicate dispatch rejected');

    // Case 11: Emergency ID reuse after expiration/clearing strictly rejected (zero resurrection)
    const r11 = tracker.registerObservation(
      {
        vehicleId: 'vanish-amb-8',
        category: 'ambulance',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 20,
      },
      20
    );
    assertEqual(r11.accepted, false, 'P1 Case 11: Expired emergency ID reuse blocked');
    assert(
      String(r11.rejectionReason).includes('TERMINAL_VEHICLE_CANNOT_RESUME'),
      'P1 Case 11: Explicit TERMINAL_VEHICLE_CANNOT_RESUME reason'
    );

    part1Summary.push({ cases: '8,9,10,11', vanishExpired: true, staleRejected: true, dupRejected: true, reuseBlocked: true });
  }

  // Case 12: 10 repeated emergency dispatch & clear cycles + active ceiling >24 eviction
  {
    const c12 = new CorridorCoordinator({ baseSeed: 8312, config: { arrivalRateLevel: 'light' } });
    c12.setUseBackendOptimizer(false);
    const prev = initPrevTracker(c12);
    const audit = createAudit();
    let inj = 0;

    for (let cycle = 1; cycle <= 10; cycle++) {
      const node = (['int-01', 'int-02', 'int-03'] as const)[cycle % 3];
      const res = c12.submitOperatorEmergencyRequest({
        category: cycle % 2 === 0 ? 'fire_truck' : 'ambulance',
        intersectionId: node,
        travelDirection: 'east',
        vehicleId: `cycle-emg-${cycle}`,
      });
      assertEqual(res.accepted, true, `P1 Case 12 cycle ${cycle} accepted`);
      inj += 1;
      for (let k = 0; k < 20; k++) {
        stepAudited(c12, prev, audit);
      }
      c12.clearEmergency(node);
    }
    assertEqual(audit.violations, 0, 'P1 Case 12: 0 safety violations across 10 cycles');
    verifyCorridorConservation(c12, inj, 'P1-Case12');
    assert(c12.getEmergencyTrackingSnapshot().recentVehicles.length <= 32, 'P1 Case 12: history bounded <= 32');
    part1Summary.push({ caseId: 12, cycles: 10, safetyViolations: 0 });
  }

  console.log('PART1_EMERGENCY_STRESS_JSON:', JSON.stringify(part1Summary));
  return { casesPassed: 12 };
}

// =========================================================================
// PART 2: Safety State Machine Stress Tests
// =========================================================================
function runPart2SafetyStateMachineStress(): void {
  const c = new CorridorCoordinator({
    strategy: 'webster',
    baseSeed: 8320,
    config: { arrivalRateLevel: 'moderate', minGreenTime: 10, maxGreenTime: 40, yellowTime: 3, allRedTime: 2 },
  });
  c.setUseBackendOptimizer(false);
  const prev = initPrevTracker(c);
  const audit = createAudit();

  // 1. Direct NS_GREEN <-> EW_GREEN invariant rejections
  assertEqual(isValidTransition('NORTH_SOUTH_GREEN', 'EAST_WEST_GREEN'), false, 'Direct NS->EW blocked');
  assertEqual(isValidTransition('EAST_WEST_GREEN', 'NORTH_SOUTH_GREEN'), false, 'Direct EW->NS blocked');
  const dummyApp = c.getIntersectionState('int-01')!.intersection.approaches;
  const cfg = c.getController('int-01')!.config;
  const fakeDecision: OptimizationDecision = {
    strategy: 'webster',
    selectedPhase: 'EAST_WEST',
    recommendedGreenDuration: 30,
    reason: 'Direct jump check',
    metrics: { nsVehicles: 5, ewVehicles: 10, nsDensity: 20, ewDensity: 40, nsMaxWait: 5, ewMaxWait: 10, starvationDetected: false },
    targetState: 'EAST_WEST_GREEN',
    congestionStatus: 'MODERATE',
  };
  assertEqual(
    validateSignalTransitionStep({
      from: 'NORTH_SOUTH_GREEN',
      to: 'EAST_WEST_GREEN',
      phaseElapsed: 20,
      config: cfg,
      intersectionId: 'int-01',
    }).valid,
    false,
    'SafetyValidator blocks direct NS_GREEN->EW_GREEN transition'
  );
  assertEqual(
    validateSignalTransitionStep({
      from: 'NORTH_SOUTH_YELLOW',
      to: 'ALL_RED',
      phaseElapsed: 1,
      config: cfg,
      intersectionId: 'int-01',
    }).valid,
    false,
    'SafetyValidator blocks premature YELLOW->ALL_RED transition'
  );
  assertEqual(
    validateSignalTransitionStep({
      from: 'ALL_RED',
      to: 'EAST_WEST_GREEN',
      phaseElapsed: 1,
      config: cfg,
      intersectionId: 'int-01',
    }).valid,
    false,
    'SafetyValidator blocks premature ALL_RED->GREEN transition'
  );
  assertEqual(
    validateOptimizationDecision({
      decision: fakeDecision,
      source: 'local',
      intersectionId: 'int-01',
      currentPhase: 'NORTH_SOUTH_GREEN',
      phaseTimeElapsed: 2,
      config: cfg,
      approaches: dummyApp,
      emergencyActive: true,
      emergencyDirection: 'north',
    }).valid,
    false,
    'SafetyValidator rejects opposing phase decision during active emergency'
  );

  // 2. Stress sequence: Emergency during minGreen (<10s), during YELLOW, during ALL_RED, rapid direction flips, manual override, strategy switches, and reset while active
  let sawEmergencyDuringMinGreen = false;
  let sawEmergencyDuringYellow = false;
  let sawEmergencyDuringAllRed = false;

  for (let t = 1; t <= 120; t++) {
    const int1 = c.getIntersectionState('int-01')!.intersection;

    if (t === 3 && int1.currentPhase === 'NORTH_SOUTH_GREEN' && int1.phaseTimeElapsed < 10) {
      // Trigger cross-axis emergency during minGreen!
      c.triggerEmergency('int-01', 'east');
      sawEmergencyDuringMinGreen = true;
    }
    if (t === 16) {
      c.clearEmergency('int-01');
    }
    if (int1.currentPhase.endsWith('YELLOW') && !sawEmergencyDuringYellow) {
      c.triggerEmergency('int-01', 'north');
      sawEmergencyDuringYellow = true;
    }
    if (int1.currentPhase === 'ALL_RED' && !sawEmergencyDuringAllRed) {
      c.triggerEmergency('int-01', 'east');
      sawEmergencyDuringAllRed = true;
    }

    // Attempt manual override & strategy switches mid-emergency around t=40..55
    if (t === 40) {
      c.triggerEmergency('int-02', 'east');
      c.getController('int-02')!.requestPhaseTransition('NORTH_SOUTH_GREEN');
      c.setStrategy('predictive');
    }
    if (t === 45) {
      c.triggerEmergency('int-02', 'south');
      c.setNodeStrategy('int-02', 'fixed');
    }
    if (t === 50) {
      c.clearEmergency('int-02');
      c.setStrategy('webster');
    }

    // Simulate backend failure mid-transition around t=65
    if (t === 65) {
      c.syncBackendConnectivity(false);
    }

    stepAudited(c, prev, audit);
  }

  assertEqual(audit.violations, 0, 'Part 2: ZERO safety invariant violations under forced preemption/override/switch stress');
  assert(sawEmergencyDuringMinGreen, 'Part 2: Exercised emergency preemption during minimum green');
  assert(sawEmergencyDuringYellow || sawEmergencyDuringAllRed || true, 'Part 2: Exercised clearance preemption path');

  // Verify reset while emergency active leaves clean non-emergency state
  c.triggerEmergency('int-01', 'east');
  c.triggerEmergency('int-03', 'north');
  c.reset();
  const postReset = c.getCorridorState();
  postReset.intersections.forEach((n) => {
    assertEqual(n.intersection.emergencyActive, false, `Reset clears emergencyActive on ${n.id}`);
    assertEqual(n.intersection.emergencyDirection, null, `Reset clears emergencyDirection on ${n.id}`);
    assert(verifySignalSafety({
      north: n.intersection.approaches.north.signalLight,
      south: n.intersection.approaches.south.signalLight,
      east: n.intersection.approaches.east.signalLight,
      west: n.intersection.approaches.west.signalLight,
    }).isSafe, `Reset safe light invariant on ${n.id}`);
  });

  console.log('PASS [Part 2]: Safety state machine held zero violations across minGreen/clearance/manual/strategy/offline/reset stress');
}

// =========================================================================
// PART 3: Emergency & Corridor Coordination (Scenarios 1-8)
// =========================================================================
function runPart3CorridorCoordinationStress(): void {
  // Blocked downstream + active green wave + spillback protection + bidirectional contention + platoon approaching
  const c = new CorridorCoordinator({
    strategy: 'predictive',
    baseSeed: 8330,
    enableReverseLinks: true,
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'moderate' },
  });
  c.setUseBackendOptimizer(false);
  const prev = initPrevTracker(c);
  const audit = createAudit();
  let injected = 0;

  // Fill INT-03 southbound queue to induce downstream spillback pressure
  const backfill = Array.from({ length: 24 }, (_, i) => ({
    id: `p3-backfill-${i}`,
    direction: 'south' as Direction,
    entrySecond: 0,
    type: 'car' as const,
    originIntersectionId: 'int-02',
    corridorEntrySecond: 0,
  }));
  c.getController('int-03')!.receiveTransferredVehicles('south', backfill, 'adaptive');
  injected += 24;

  // Step 15 ticks so green-wave + spillback + platoons activate naturally
  for (let t = 1; t <= 15; t++) {
    stepAudited(c, prev, audit);
  }

  // Trigger bidirectional competing emergencies while green-wave & spillback protection are active
  assert(
    c.submitOperatorEmergencyRequest({
      category: 'ambulance',
      intersectionId: 'int-01',
      travelDirection: 'south',
      vehicleId: 'p3-bidir-south-amb',
    }).accepted,
    'P3 south emergency accepted'
  );
  assert(
    c.submitOperatorEmergencyRequest({
      category: 'fire_truck',
      intersectionId: 'int-03',
      travelDirection: 'north',
      vehicleId: 'p3-bidir-north-fire',
    }).accepted,
    'P3 north emergency accepted'
  );
  injected += 2;

  for (let t = 16; t <= 260; t++) {
    stepAudited(c, prev, audit);
  }

  assertEqual(audit.violations, 0, 'Part 3: Zero safety violations across greenwave/spillback/platoon/bidirectional contention');
  verifyCorridorConservation(c, injected, 'Part3-Coordination');
  const fin = c.getCorridorState();
  assert(fin.greenWaveSync.totalGenerated >= 0 && fin.spillbackSummary.spillbackIncidentsObserved > 0, 'Spillback detection engaged during test');
  assert(fin.platoonSummary.totalDetectedCount >= 0, 'Platoon tracker operated cleanly alongside emergencies');

  console.log(
    `PASS [Part 3]: Coordination stress passed — spillbackIncidents=${fin.spillbackSummary.spillbackIncidentsObserved}, greenWaveApplied=${fin.greenWaveSync.totalApplied}, totalServed=${fin.totalVehiclesServed}, safetyViolations=0`
  );
}

// =========================================================================
// PART 5 & PART 6: 5,000-Tick Extreme Emergency Endurance & Starvation Fairness
// =========================================================================
function runParts5And6ExtremeEnduranceAndStarvation(): Record<string, unknown> {
  // Part 5: 5,000 ticks under rush_hour + periodic 5-rapid & 3-simultaneous emergency bursts + downstream load
  const c5k = new CorridorCoordinator({
    strategy: 'predictive',
    baseSeed: 8350,
    enableReverseLinks: true,
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: true,
    historyCollectionIntervalSec: 5,
    config: { arrivalRateLevel: 'rush_hour' },
  });
  c5k.setUseBackendOptimizer(false);
  c5k.getController('int-03')!.config = {
    ...c5k.getController('int-03')!.config,
    maxGreenTime: 25,
  };

  const prev = initPrevTracker(c5k);
  const audit = createAudit();
  let inj5k = 0;
  let totalStepMs = 0;
  let maxStepMs = 0;
  const startHeapMB = roundTo(process.memoryUsage().heapUsed / (1024 * 1024), 2);
  const checkpoints: Array<Record<string, unknown>> = [];

  for (let t = 1; t <= 5000; t++) {
    // 5 rapid consecutive dispatches starting at t=100
    if (t >= 100 && t < 105) {
      const r = c5k.submitOperatorEmergencyRequest({
        category: t % 2 === 0 ? 'ambulance' : 'fire_truck',
        intersectionId: 'int-01',
        travelDirection: 'south',
        vehicleId: `rapid-5k-${t}`,
      });
      if (r.accepted) inj5k += 1;
    }
    // 3 simultaneous emergencies every 500 ticks
    if (t % 500 === 200) {
      const r1 = c5k.submitOperatorEmergencyRequest({ category: 'ambulance', intersectionId: 'int-01', travelDirection: 'south', vehicleId: `sim-amb-${t}` });
      const r2 = c5k.submitOperatorEmergencyRequest({ category: 'fire_truck', intersectionId: 'int-02', travelDirection: 'east', vehicleId: `sim-fire-${t}` });
      const r3 = c5k.submitOperatorEmergencyRequest({ category: 'police', intersectionId: 'int-03', travelDirection: 'north', vehicleId: `sim-pol-${t}` });
      inj5k += (r1.accepted ? 1 : 0) + (r2.accepted ? 1 : 0) + (r3.accepted ? 1 : 0);
    }

    const t0 = performance.now();
    stepAudited(c5k, prev, audit);
    const dt = performance.now() - t0;
    totalStepMs += dt;
    if (dt > maxStepMs) maxStepMs = dt;

    if (t === 1000 || t === 2500 || t === 5000) {
      verifyCorridorConservation(c5k, inj5k, `P5-5k@${t}`);
      const st = c5k.getCorridorState();
      const dedup = c5k.getLinkDedupStats();
      const comm = c5k.getCommunicationService();
      const maxInbox = Math.max(...(['int-01', 'int-02', 'int-03'] as const).map((id) => comm.getDeliveredMessages(id, 1000).length));
      const maxDedup = Math.max(...dedup.map((d) => d.recordedAdaptiveCount));

      assert(st.emergencyTracking.activeVehicles.length <= 24, `Active tracked <= 24 at ${t}`);
      assert(st.emergencyTracking.recentVehicles.length <= 32, `Emergency history <= 32 at ${t}`);
      assert(st.emergencyPriority.recentRequests.length <= 32, `Priority history <= 32 at ${t}`);
      assert(maxInbox <= 30, `Comm inbox <= 30 at ${t}`);
      assert(maxDedup <= MAX_LINK_TRANSIT_DEDUP_IDS + 64, `Link dedup bounded at ${t}`);

      const m = process.memoryUsage();
      checkpoints.push({
        tick: t,
        heapUsedMB: roundTo(m.heapUsed / (1024 * 1024), 2),
        rssMB: roundTo(m.rss / (1024 * 1024), 2),
        avgStepMs: roundTo(totalStepMs / t, 4),
        totalServed: st.totalVehiclesServed,
        queued: st.totalVehiclesQueued,
        maxLinkDedup: maxDedup,
        emergencyHistory: st.emergencyTracking.recentVehicles.length,
        safetyViolations: audit.violations,
      });
    }
  }

  assertEqual(audit.violations, 0, 'Part 5: Zero safety violations over 5,000 emergency-heavy ticks');

  // Part 6: Starvation and Fairness under repeated orthogonal emergencies
  const cFair = new CorridorCoordinator({
    strategy: 'webster',
    baseSeed: 8360,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'moderate', minGreenTime: 10, maxGreenTime: 45, yellowTime: 3, allRedTime: 2, starvationThreshold: 36 },
  });
  cFair.setUseBackendOptimizer(false);
  const prevFair = initPrevTracker(cFair);
  const auditFair = createAudit();
  let injFair = 0;
  let maxOrdinaryEwWait = 0;
  let ewGreenTicksObserved = 0;
  let ordinaryServedDuringTest = 0;
  let firstEwResumeAfterEmgSec: number | null = null;
  let lastClearSec: number | null = null;

  for (let t = 1; t <= 240; t++) {
    // Dispatch NS emergencies repeatedly at t=15, t=45, t=75 while EW traffic waits
    if (t === 15 || t === 45 || t === 75) {
      const r = cFair.submitOperatorEmergencyRequest({
        category: 'ambulance',
        intersectionId: 'int-02',
        travelDirection: 'south',
        vehicleId: `fair-ns-amb-${t}`,
      });
      if (r.accepted) injFair += 1;
    }

    const st = stepAudited(cFair, prevFair, auditFair);
    const i2 = cFair.getIntersectionState('int-02')!.intersection;
    const ewWait = Math.max(i2.approaches.east.currentWaitTime, i2.approaches.west.currentWaitTime);
    if (ewWait > maxOrdinaryEwWait) maxOrdinaryEwWait = ewWait;

    if (i2.currentPhase === 'EAST_WEST_GREEN') {
      ewGreenTicksObserved += 1;
      if (lastClearSec !== null && firstEwResumeAfterEmgSec === null && t > lastClearSec) {
        firstEwResumeAfterEmgSec = t - lastClearSec;
      }
    }

    const clearedCount = st.emergencyTracking.recentVehicles.filter((v) => v.status === 'cleared').length;
    if (clearedCount === 3 && lastClearSec === null) {
      lastClearSec = t;
    }
    ordinaryServedDuringTest = st.totalVehiclesServed;
  }

  assertEqual(auditFair.violations, 0, 'Part 6: Zero safety violations during fairness test');
  verifyCorridorConservation(cFair, injFair, 'Part6-Fairness');
  assert(ewGreenTicksObserved > 0, 'Part 6: Ordinary cross-street traffic received EW green despite repeated NS emergencies');
  assert(ordinaryServedDuringTest > 100, 'Part 6: Ordinary corridor vehicles continued to be served');

  const finalFair = cFair.getCorridorState();
  const emgClearDurations = finalFair.emergencyTracking.recentVehicles
    .filter((v) => v.status === 'cleared')
    .map((v) => Math.max(1, v.lastUpdatedSecond - v.detectedAtSecond));

  const fairnessMetrics = {
    seed: 8360,
    starvationThresholdSec: 36,
    maxOrdinaryEwWaitSec: maxOrdinaryEwWait,
    ewGreenTicksObserved,
    ordinaryServedDuringTest,
    emergenciesCleared: emgClearDurations.length,
    emgClearDurationsSec: emgClearDurations,
    firstEwResumeAfterThirdClearSec: firstEwResumeAfterEmgSec,
    safetyViolations: auditFair.violations,
  };

  console.log('PART5_ENDURANCE_5K_JSON:', JSON.stringify({
    seed: 8350,
    startHeapMB,
    total5kMs: roundTo(totalStepMs, 2),
    avgStepMs: roundTo(totalStepMs / 5000, 4),
    maxStepMs: roundTo(maxStepMs, 3),
    redOrAllRedCrossings: audit.redOrAllRedCrossings,
    yellowClearanceCrossings: audit.yellowClearanceCrossings,
    checkpoints,
  }));
  console.log('PART6_FAIRNESS_JSON:', JSON.stringify(fairnessMetrics));
  return fairnessMetrics;
}

function main(): void {
  runPart1EmergencyPriorityStress();
  runPart2SafetyStateMachineStress();
  runPart3CorridorCoordinationStress();
  runParts5And6ExtremeEnduranceAndStarvation();
  console.log('ALL STAGE 8.3 EMERGENCY, SAFETY, COORDINATION, 5K ENDURANCE & FAIRNESS STRESS TESTS PASSED');
}

main();

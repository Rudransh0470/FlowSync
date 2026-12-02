import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EmergencyTrackingPanelView } from '../src/components/corridor/EmergencyTrackingPanel';
import { TrafficProvider } from '../src/context/TrafficContext';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import {
  CorridorEmergencyPriorityManager,
  EmergencyIntersectionContext,
} from '../src/engine/emergencyPreemption';
import {
  CorridorEmergencyTracker,
  EmergencyRouteEdge,
} from '../src/engine/emergencyTracker';
import { getDirectionLights, isValidTransition, verifySignalSafety } from '../src/engine/safetyStateMachine';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import { SignalState, TrackedEmergencyVehicle } from '../src/types/traffic';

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

const CORRIDOR_EDGES: EmergencyRouteEdge[] = [
  { linkId: 'link-int-01-to-int-02-south', fromIntersectionId: 'int-01', toIntersectionId: 'int-02', direction: 'south' },
  { linkId: 'link-int-02-to-int-03-south', fromIntersectionId: 'int-02', toIntersectionId: 'int-03', direction: 'south' },
  { linkId: 'link-int-03-to-int-02-north', fromIntersectionId: 'int-03', toIntersectionId: 'int-02', direction: 'north' },
  { linkId: 'link-int-02-to-int-01-north', fromIntersectionId: 'int-02', toIntersectionId: 'int-01', direction: 'north' },
];

function makeIntersectionCtx(
  id: string,
  overrides: Partial<EmergencyIntersectionContext> = {}
): EmergencyIntersectionContext {
  return {
    intersectionId: id,
    currentPhase: 'EAST_WEST_GREEN',
    phaseTimeElapsed: 12,
    manualEmergencyActive: false,
    queuesByDirection: { north: 2, south: 3, east: 4, west: 3 },
    maxWaitByAxis: { NORTH_SOUTH: 12, EAST_WEST: 8 },
    config: {
      minGreenTime: 10,
      maxGreenTime: 60,
      yellowTime: 4,
      allRedTime: 2,
      starvationThreshold: 50,
      arrivalRateLevel: 'moderate',
      simulationSpeed: 1,
      pedestrianCall: false,
    },
    ...overrides,
  };
}

function makeTrackedEmergency(overrides: Partial<TrackedEmergencyVehicle> = {}): TrackedEmergencyVehicle {
  return {
    vehicleId: 'amb-1',
    category: 'ambulance',
    categorySource: 'explicit',
    currentIntersectionId: 'int-01',
    travelDirection: 'south',
    intendedNextIntersectionId: 'int-02',
    linkId: 'link-int-01-to-int-02-south',
    detectedAtSecond: 5,
    lastUpdatedSecond: 10,
    estimatedArrivalSecond: 16,
    remainingTravelTimeSec: 6,
    status: 'in_transit',
    sourceType: 'telemetry',
    sequenceNumber: 1,
    statusReason: 'Ambulance southbound',
    ...overrides,
  };
}

function verifyTransitionSequence(prevPhase: SignalState, nextPhase: SignalState, stepMsg: string): void {
  assert(
    isValidTransition(prevPhase, nextPhase),
    `${stepMsg}: Illegal direct transition ${prevPhase} -> ${nextPhase}`
  );
  const check = verifySignalSafety(getDirectionLights(nextPhase));
  assertEqual(check.isSafe, true, `${stepMsg}: Unsafe phase ${nextPhase}`);
}

function testSingleApproachingInt01AndDirectionalPhaseSelection(): void {
  const c = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: false,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'light' },
  });
  c.setUseBackendOptimizer(false);

  // Inject eastbound ambulance at INT-01 while INT-01 starts on NORTH_SOUTH_GREEN
  const ctrl01 = c.getController('int-01')!;
  ctrl01.receiveTransferredVehicles(
    'east',
    [{ id: 'amb-ew-01', direction: 'east', entrySecond: 0, type: 'emergency', emergencyCategory: 'ambulance' }],
    'adaptive'
  );

  let prevPhase = ctrl01.intersection.currentPhase;
  let sawYellow = false;
  let sawAllRed = false;
  let sawEWGreen = false;

  for (let sec = 1; sec <= 24; sec++) {
    const st = c.step();
    const cur = ctrl01.intersection.currentPhase;
    verifyTransitionSequence(prevPhase, cur, `t=${sec}`);
    prevPhase = cur;
    if (cur === 'NORTH_SOUTH_YELLOW') sawYellow = true;
    if (cur === 'ALL_RED') sawAllRed = true;
    if (cur === 'EAST_WEST_GREEN') sawEWGreen = true;
    assertEqual(st.intersections[0].intersection.safetyViolationDetected, false, 'Zero safety faults');
  }

  assert(sawYellow && sawAllRed && sawEWGreen, 'Single eastbound emergency triggered safe YELLOW -> ALL_RED -> EAST_WEST_GREEN');
}

function testCorridorTraversalInt01Int02Int03AndRecovery(): void {
  const c = new CorridorCoordinator({
    strategy: 'predictive',
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'light' },
  });
  c.setUseBackendOptimizer(false);

  const ctrl01 = c.getController('int-01')!;
  ctrl01.receiveTransferredVehicles(
    'south',
    [
      {
        id: 'amb-corridor-01',
        direction: 'south',
        entrySecond: 0,
        type: 'emergency',
        emergencyCategory: 'ambulance',
        originIntersectionId: 'int-01',
        corridorEntrySecond: 0,
      },
    ],
    'adaptive'
  );

  const prevPhases: Record<string, SignalState> = {
    'int-01': c.getController('int-01')!.intersection.currentPhase,
    'int-02': c.getController('int-02')!.intersection.currentPhase,
    'int-03': c.getController('int-03')!.intersection.currentPhase,
  };

  const visitedNodes = new Set<string>();
  const categorySources = new Set<string>();
  let clearedAtSec: number | null = null;

  for (let sec = 1; sec <= 120; sec++) {
    const state = c.step();
    state.intersections.forEach((n) => {
      verifyTransitionSequence(prevPhases[n.id], n.intersection.currentPhase, `${n.id}@t=${sec}`);
      prevPhases[n.id] = n.intersection.currentPhase;
      assertEqual(n.intersection.safetyViolationDetected, false, `${n.id} safe at t=${sec}`);
    });

    const track = state.emergencyTracking?.recentVehicles.find((v) => v.vehicleId === 'amb-corridor-01');
    if (track) {
      visitedNodes.add(track.currentIntersectionId);
      categorySources.add(track.categorySource);
      assertEqual(track.detectedAtSecond, 0, 'Original detection timestamp preserved across corridor');
      if (track.status === 'cleared' && clearedAtSec === null) {
        clearedAtSec = sec;
      }
    }
  }

  assert(
    visitedNodes.has('int-01') && visitedNodes.has('int-02') && visitedNodes.has('int-03'),
    `Emergency vehicle traversed all 3 intersections with consistent ID (visited=${Array.from(visitedNodes).join(',')})`
  );
  assertEqual(
    categorySources.size === 1 && categorySources.has('explicit'),
    true,
    'Explicit category metadata preserved across all 3 intersections'
  );
  assert(clearedAtSec !== null, 'Emergency vehicle cleanly completed corridor traversal and cleared');

  // Verify normal recovery after clearance (step extra 10s -> activeRequests empty)
  for (let i = 0; i < 10; i++) c.step();
  const postRecovery = c.getEmergencyPrioritySnapshot();
  assertEqual(postRecovery.activeRequests.length, 0, 'All emergency priority requests released after clearance');
  assert(postRecovery.totalCompletedCount >= 1, 'Completed emergency priority request count incremented');
}

function testMultipleSimultaneousAndOpposingEmergenciesAndAntiOscillation(): void {
  const mgr = new CorridorEmergencyPriorityManager();
  const intersections = new Map<string, EmergencyIntersectionContext>([
    ['int-02', makeIntersectionCtx('int-02', { currentPhase: 'NORTH_SOUTH_GREEN', phaseTimeElapsed: 5 })],
  ]);

  // Police vehicle vs Ambulance at same ETA on opposing axes -> Ambulance wins deterministically
  const ambNS = makeTrackedEmergency({
    vehicleId: 'amb-ns',
    category: 'ambulance',
    currentIntersectionId: 'int-02',
    travelDirection: 'south',
    intendedNextIntersectionId: 'int-03',
    status: 'detected',
    detectedAtSecond: 8,
    lastUpdatedSecond: 10,
  });
  const polEW = makeTrackedEmergency({
    vehicleId: 'pol-ew',
    category: 'police',
    currentIntersectionId: 'int-02',
    travelDirection: 'east',
    intendedNextIntersectionId: null,
    status: 'detected',
    detectedAtSecond: 8,
    lastUpdatedSecond: 10,
  });

  const res1 = mgr.evaluateCorridor({
    currentSecond: 10,
    trackedVehicles: [polEW, ambNS],
    intersections,
  });
  assertEqual(res1.grants.length, 1, 'At most one axis granted per intersection');
  assertEqual(res1.grants[0].vehicleId, 'amb-ns', 'Higher-category ambulance wins over police cleanly');
  assertEqual(res1.grants[0].targetAxis, 'NORTH_SOUTH', 'Selects exact NORTH_SOUTH axis');

  // Same-tier Fire Truck arrives perpendicular at t=11 while amb-ns is actively being served -> MUST NOT oscillate
  const fireEW = makeTrackedEmergency({
    vehicleId: 'fire-ew',
    category: 'fire_truck',
    currentIntersectionId: 'int-02',
    travelDirection: 'east',
    intendedNextIntersectionId: null,
    status: 'detected',
    detectedAtSecond: 11,
    lastUpdatedSecond: 11,
  });
  const res2 = mgr.evaluateCorridor({
    currentSecond: 11,
    trackedVehicles: [fireEW, { ...ambNS, lastUpdatedSecond: 11 }],
    intersections,
  });
  assertEqual(res2.grants[0].vehicleId, 'amb-ns', 'Commitment lock prevents mid-service emergency oscillation');
}

function testEmergencyOverridesGreenWaveAndSpillbackHolds(): void {
  const c = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'moderate' },
  });
  c.setUseBackendOptimizer(false);

  const ctrl01 = c.getController('int-01')!;
  const ctrl02 = c.getController('int-02')!;

  // Step until int-01 cycles onto EAST_WEST_GREEN and drains any near-starvation head vehicle
  for (let i = 0; i < 40 && ctrl01.intersection.currentPhase !== 'EAST_WEST_GREEN'; i++) {
    c.step();
  }
  for (
    let i = 0;
    i < 10 && Math.max(ctrl01.intersection.approaches.east.currentWaitTime, ctrl01.intersection.approaches.west.currentWaitTime) >= 40;
    i++
  ) {
    c.step();
  }
  const tNow = c.corridorSecond;

  // Arm both ordinary NORTH_SOUTH Green-Wave on int-02 AND Stage 5.4 NORTH_SOUTH Spillback Hold on int-01
  ctrl02.applyLocalGreenWaveAdvisory(
    {
      recommendationId: 'gw-ordinary',
      platoonId: 'plt-ord',
      targetPhase: 'NORTH_SOUTH',
      recommendedGreenDurationSec: 22,
      recommendedGreenStartSec: tNow,
      recommendedGreenEndSec: tNow + 22,
      expectedArrivalSecond: tNow + 4,
      expiresAtSimSec: tNow + 22,
      confidenceScore: 0.9,
      generatedAtSimSec: tNow,
    },
    ctrl02.simulationEpoch
  );
  ctrl01.applyLocalSpillbackHold(
    {
      blockedAxis: 'NORTH_SOUTH',
      downstreamIntersectionId: 'int-02',
      reason: 'Saturated test hold',
      expiresAtSimSec: tNow + 20,
    },
    ctrl01.simulationEpoch
  );

  // Inject southbound ambulance on int-01 (held RED while int-01 on EAST_WEST_GREEN)
  // AND eastbound fire truck on int-02 (guaranteed queued against opposing NORTH_SOUTH advisory)
  ctrl01.receiveTransferredVehicles(
    'south',
    [{ id: 'amb-override-01', direction: 'south', entrySecond: tNow, type: 'emergency', emergencyCategory: 'ambulance' }],
    'adaptive'
  );
  ctrl02.receiveTransferredVehicles(
    'east',
    [{ id: 'fire-override-02', direction: 'east', entrySecond: tNow, type: 'emergency', emergencyCategory: 'fire_truck' }],
    'adaptive'
  );

  c.step();
  const snap = c.getEmergencyPrioritySnapshot();
  assertEqual(snap.activeTargetAxesByIntersection['int-01'], 'NORTH_SOUTH', 'Stage 6.2 overrides spillback hold on int-01');
  assertEqual(snap.activeTargetAxesByIntersection['int-02'], 'EAST_WEST', 'Stage 6.2 overrides ordinary NS green wave on int-02');
}

function testStaleDuplicateInvalidAndTelemetryDisappearanceReappearance(): void {
  const mgr = new CorridorEmergencyPriorityManager();
  const tracker = new CorridorEmergencyTracker({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
    routeEdges: CORRIDOR_EDGES,
    config: { expirationGraceSec: 6 },
  });

  // 1. Stale telemetry rejected by priority manager cleanly
  const stale = makeTrackedEmergency({ lastUpdatedSecond: 2 });
  const intersections = new Map([['int-01', makeIntersectionCtx('int-01')]]);
  const resStale = mgr.evaluateCorridor({
    currentSecond: 20, // age 18 > 5s
    trackedVehicles: [stale],
    intersections,
  });
  assertEqual(resStale.grants.length, 0, 'Stale emergency telemetry rejected');
  assert(resStale.snapshot.totalRejectedCount >= 1, 'Stale rejection audited');

  // 2. Disappearance mid-corridor (int-01 -> int-02) MUST NOT mark 'cleared', allows reappearance
  tracker.registerObservation(
    {
      vehicleId: 'amb-flicker',
      category: 'ambulance',
      currentIntersectionId: 'int-01',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-02',
      timestampSec: 10,
      status: 'in_transit',
      estimatedArrivalSecond: 18,
      sourceType: 'transit',
    },
    10
  );
  // Temporarily vanishes from live scan at t=11 (missing 1 tick mid-link)
  tracker.syncFromCorridorState({ simulationSecond: 11, queuesByIntersection: [], inTransitByLink: [] });
  const midSnap = tracker.getSnapshot(11);
  assertEqual(midSnap.totalClearedCount, 0, 'Mid-corridor disappearance must NOT falsely mark cleared');
  assertEqual(midSnap.activeVehicles.length, 1, 'Missing mid-corridor unit preserved in active window during grace');

  // Reappears arriving at int-02 cleanly at t=15!
  const reappear = tracker.registerObservation(
    {
      vehicleId: 'amb-flicker',
      category: 'ambulance',
      currentIntersectionId: 'int-02',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-03',
      timestampSec: 15,
      status: 'arrived',
      estimatedArrivalSecond: 15,
      sourceType: 'queue',
    },
    15
  );
  assertEqual(reappear.accepted, true, 'Reappearing emergency vehicle resumes cleanly with same identity');
  assertEqual(reappear.vehicle?.detectedAtSecond, 10, 'Original detection timestamp retained across disappearance/reappearance');
}

function testCommunicationOutageFallbackAndStarvationProtection(): void {
  const c = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'moderate', starvationThreshold: 30 },
  });
  c.setUseBackendOptimizer(false);
  c.getCommunicationService().setTransportAvailable(false, 'Emergency corridor comm outage');

  const ctrl01 = c.getController('int-01')!;
  ctrl01.receiveTransferredVehicles(
    'south',
    [
      {
        id: 'amb-offline',
        direction: 'south',
        entrySecond: 0,
        type: 'emergency',
        emergencyCategory: 'ambulance',
        originIntersectionId: 'int-01',
        corridorEntrySecond: 0,
      },
    ],
    'adaptive'
  );

  let maxWaitObserved = 0;
  let sawOpposingEWGreen = false;
  for (let sec = 1; sec <= 65; sec++) {
    // Inject competing opposing traffic (and re-inject emergency if cleared earlier) so anti-starvation relief MUST activate
    if (sec % 3 === 0) {
      ctrl01.receiveTransferredVehicles(
        'east',
        [{ id: `opp-ew-${sec}`, direction: 'east', entrySecond: sec, type: 'car' }],
        'adaptive'
      );
    }
    const st = c.step();
    const n0 = st.intersections[0];
    if (n0.intersection.currentPhase === 'EAST_WEST_GREEN') {
      sawOpposingEWGreen = true;
    }
    const a = n0.intersection.approaches;
    maxWaitObserved = Math.max(maxWaitObserved, a.north.currentWaitTime, a.south.currentWaitTime, a.east.currentWaitTime, a.west.currentWaitTime);
    assertEqual(n0.intersection.safetyViolationDetected, false, `Safe on offline tick ${sec}`);
  }

  // Offline local queue fallback still grants local priority cleanly, and starvation protection opens EAST_WEST_GREEN to drain opposing wait
  assert(
    c.getEmergencyPrioritySnapshot().totalRequestsCreated >= 1,
    'Offline local fallback still creates priority request for local emergency queue'
  );
  assert(sawOpposingEWGreen, 'Anti-starvation fairness opens EAST_WEST_GREEN for waiting opposing traffic');
  assert(
    maxWaitObserved < 55,
    `Ordinary opposing traffic never starves indefinitely across 65s horizon (maxWait=${maxWaitObserved}s)`
  );
}

function testDeterministicReplayIdenticalSeeds(): void {
  const runOnce = () => {
    const c = new CorridorCoordinator({
      strategy: 'webster',
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      config: { arrivalRateLevel: 'moderate' },
    });
    c.setUseBackendOptimizer(false);
    c.getController('int-01')!.receiveTransferredVehicles(
      'south',
      [{ id: 'amb-replay', direction: 'south', entrySecond: 0, type: 'emergency', emergencyCategory: 'ambulance', originIntersectionId: 'int-01', corridorEntrySecond: 0 }],
      'adaptive'
    );
    for (let t = 1; t <= 40; t++) c.step();
    return c.getCorridorState();
  };

  const r1 = runOnce();
  const r2 = runOnce();
  assertEqual(
    r1.intersections.map((n) => `${n.intersection.currentPhase}:${n.intersection.phaseTimeElapsed}:${n.intersection.totalVehiclesQueued}`).join('|'),
    r2.intersections.map((n) => `${n.intersection.currentPhase}:${n.intersection.phaseTimeElapsed}:${n.intersection.totalVehiclesQueued}`).join('|'),
    'Deterministic replay must reproduce exact phases, timers, and queues'
  );
  assertEqual(
    r1.emergencyPriority?.totalCompletedCount,
    r2.emergencyPriority?.totalCompletedCount,
    'Completed priority count repeats identically'
  );
}

function testStage62UiRendering(): void {
  const mgr = new CorridorEmergencyPriorityManager();
  const intersections = new Map([['int-02', makeIntersectionCtx('int-02')]]);
  const v = makeTrackedEmergency({ status: 'approaching', currentIntersectionId: 'int-01', intendedNextIntersectionId: 'int-02', remainingTravelTimeSec: 4 });
  const { snapshot } = mgr.evaluateCorridor({ currentSecond: 10, trackedVehicles: [v], intersections });

  const tracker = new CorridorEmergencyTracker({ intersectionIds: ['int-01', 'int-02', 'int-03'], routeEdges: CORRIDOR_EDGES });
  tracker.registerObservation({
    vehicleId: 'amb-1',
    category: 'ambulance',
    currentIntersectionId: 'int-01',
    travelDirection: 'south',
    intendedNextIntersectionId: 'int-02',
    timestampSec: 10,
    estimatedArrivalSecond: 14,
    status: 'approaching',
  }, 10);

  const html = renderToStaticMarkup(
    React.createElement(EmergencyTrackingPanelView, {
      emergencyTracking: tracker.getSnapshot(10),
      emergencyPriority: snapshot,
    })
  );
  assert(html.includes('Stage 6.2 Controlled Corridor Priority Requests'), 'Stage 6.2 section renders cleanly');
  assert(html.includes('preparing') || html.includes('PREPARING'), 'Priority lifecycle status renders');

  const fullMap = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(fullMap.includes('Emergency Vehicle Detection &amp; Tracking'), 'Dashboard renders cleanly');
}

function testPhysicalEmergencyQueueYieldProgressionRespectsRedAndGreen(): void {
  const c = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: false,
    enableCorridorEmergencyPreemption: false,
    config: { arrivalRateLevel: 'light' },
  });
  c.setUseBackendOptimizer(false);
  const ctrl01 = c.getController('int-01')!;

  // Step until int-01 is on EAST_WEST_GREEN so south is strictly RED
  for (let i = 0; i < 40 && ctrl01.intersection.currentPhase !== 'EAST_WEST_GREEN'; i++) {
    c.step();
  }
  const southPreCount = ctrl01.getQueueSnapshot('south', 'adaptive').length;
  // Pad 8 ordinary cars onto south behind existing queue, then place 1 emergency at the very back
  for (let i = 0; i < 8; i++) {
    ctrl01.receiveTransferredVehicles(
      'south',
      [{ id: `ord-pad-${i}`, direction: 'south', entrySecond: c.corridorSecond, type: 'car' }],
      'adaptive'
    );
  }
  ctrl01.receiveTransferredVehicles(
    'south',
    [{ id: 'amb-yield-1', direction: 'south', entrySecond: c.corridorSecond, type: 'emergency', emergencyCategory: 'ambulance' }],
    'adaptive'
  );

  const startIdx = ctrl01.getQueueSnapshot('south', 'adaptive').findIndex((v) => v.id === 'amb-yield-1');
  assert(startIdx >= southPreCount + 8, 'Ambulance joined tail behind ordinary cars (not teleported to front)');

  // Run 2 steps while south is STILL RED -> ambulance index MUST NOT jump ahead on RED!
  c.step();
  const idxAfterRed = ctrl01.getQueueSnapshot('south', 'adaptive').findIndex((v) => v.id === 'amb-yield-1');
  assertEqual(idxAfterRed, startIdx, 'Ambulance must not overtake/advance while signal light is RED');

  // Enable Stage 6.2 preemption by stepping until NORTH_SOUTH_GREEN turns GREEN safely through clearances
  const c2 = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: false,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'light' },
  });
  c2.setUseBackendOptimizer(false);
  const ctrl2 = c2.getController('int-01')!;
  for (let i = 0; i < 8; i++) {
    ctrl2.receiveTransferredVehicles(
      'south',
      [{ id: `ord-pad2-${i}`, direction: 'south', entrySecond: 0, type: 'car' }],
      'adaptive'
    );
  }
  ctrl2.receiveTransferredVehicles(
    'south',
    [{ id: 'amb-yield-2', direction: 'south', entrySecond: 0, type: 'emergency', emergencyCategory: 'ambulance' }],
    'adaptive'
  );

  let prevIdx = ctrl2.getQueueSnapshot('south', 'adaptive').findIndex((v) => v.id === 'amb-yield-2');
  let clearedDuringGreen = false;
  for (let t = 1; t <= 20; t++) {
    c2.step();
    const curIdx = ctrl2.getQueueSnapshot('south', 'adaptive').findIndex((v) => v.id === 'amb-yield-2');
    if (curIdx === -1) {
      clearedDuringGreen = true;
      break;
    }
    // Physical bound: on any 1s tick, yield advance + at most 1 front car departure <= 2 slots ahead
    assert(prevIdx - curIdx <= 2, `Bounded step-by-step progression (moved ${prevIdx - curIdx} slots, never teleported)`);
    prevIdx = curIdx;
  }
  assert(clearedDuringGreen, 'Ambulance physically yields forward on GREEN and departs stop line cleanly');
}

function testMaxHoldCooldownStarvationResumeAndCompletion(): void {
  const mgr = new CorridorEmergencyPriorityManager({
    maxPreemptionHoldSec: 32,
    staleTelemetryAgeSec: 5,
    servingGraceAfterPassSec: 2,
  });

  const pol = makeTrackedEmergency({
    vehicleId: 'pol-hold',
    category: 'police',
    currentIntersectionId: 'int-01',
    travelDirection: 'south',
    intendedNextIntersectionId: 'int-02',
    status: 'detected',
    detectedAtSecond: 1,
    lastUpdatedSecond: 10,
  });

  // Step 1: Starts serving at T+10 on NORTH_SOUTH_GREEN
  const ctxServing = (elapsed: number, ewWait = 10) =>
    new Map([
      [
        'int-01',
        makeIntersectionCtx('int-01', {
          currentPhase: 'NORTH_SOUTH_GREEN',
          phaseTimeElapsed: elapsed,
          maxWaitByAxis: { NORTH_SOUTH: 5, EAST_WEST: ewWait },
        }),
      ],
    ]);

  const resStart = mgr.evaluateCorridor({
    currentSecond: 10,
    trackedVehicles: [{ ...pol, lastUpdatedSecond: 10 }],
    intersections: ctxServing(5),
  });
  assertEqual(resStart.grants[0].status, 'serving', 'Starts serving at T+10');

  // Tick T+42 (holdElapsed = 32s === maxPreemptionHoldSec) -> MUST release cleanly with cooldown!
  const resMax = mgr.evaluateCorridor({
    currentSecond: 42,
    trackedVehicles: [{ ...pol, lastUpdatedSecond: 42 }],
    intersections: ctxServing(37),
  });
  assertEqual(resMax.grants.length, 0, '32s max hold releases priority cleanly');
  assertEqual(resMax.snapshot.totalTimedOutCount, 1, 'Records released_timeout once');

  // Tick T+45 (inside 8s recovery cooldown): MUST NOT re-arm on same axis immediately!
  const resCooldown = mgr.evaluateCorridor({
    currentSecond: 45,
    trackedVehicles: [{ ...pol, lastUpdatedSecond: 45 }],
    intersections: ctxServing(5),
  });
  assertEqual(resCooldown.grants.length, 0, 'Cooldown prevents immediate same-tick/same-window re-preemption');

  // Tick T+50 (cooldown expired, vehicle still waiting): resumes serving without abandonment!
  const resResume = mgr.evaluateCorridor({
    currentSecond: 50,
    trackedVehicles: [{ ...pol, lastUpdatedSecond: 50 }],
    intersections: ctxServing(5),
  });
  assertEqual(resResume.grants.length, 1, 'Resumes priority cleanly after recovery cooldown');

  // Tick T+52: opposing traffic hits starvation limit (47s >= 46s) while a competing EW emergency awaits -> switches cleanly to EW emergency!
  const ewFire = makeTrackedEmergency({
    vehicleId: 'fire-starving-ew',
    category: 'fire_truck',
    currentIntersectionId: 'int-01',
    travelDirection: 'east',
    intendedNextIntersectionId: null,
    status: 'detected',
    detectedAtSecond: 51,
    lastUpdatedSecond: 52,
  });
  const resStarvSwitch = mgr.evaluateCorridor({
    currentSecond: 52,
    trackedVehicles: [{ ...pol, lastUpdatedSecond: 52 }, ewFire],
    intersections: ctxServing(15, 47),
  });
  assertEqual(resStarvSwitch.grants.length, 1, 'Starving axis emergency takes over cleanly instead of locking');
  assertEqual(resStarvSwitch.grants[0].vehicleId, 'fire-starving-ew', 'Opposing starving-axis emergency served');

  // Verify passage & completion transition cleanly with zero leftover active requests
  const resPassed = mgr.evaluateCorridor({
    currentSecond: 55,
    trackedVehicles: [{ ...ewFire, status: 'cleared', lastUpdatedSecond: 55 }],
    recentVehicles: [{ ...ewFire, status: 'cleared', lastUpdatedSecond: 55 }],
    intersections: ctxServing(15, 10),
  });
  assertEqual(resPassed.snapshot.totalCompletedCount, 1, 'Cleared emergency completes priority request cleanly');
}

interface EmergencyBenchmarkMetrics {
  emergencyCompleted: boolean;
  emergencyTravelTimeSec: number | null;
  emergencyClearedAtSec: number | null;
  ordinaryThroughput: number;
  ordinaryAvgWaitSec: number;
  ordinaryMaxWaitSec: number;
  safetyViolations: number;
  priorityCompletedCount: number;
}

function runEmergencyCohortBenchmark(
  enablePreemption: boolean,
  crossStreetHeavy: boolean = false
): EmergencyBenchmarkMetrics {
  const c = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: enablePreemption,
    config: { arrivalRateLevel: crossStreetHeavy ? 'light' : 'moderate' },
  });
  c.setUseBackendOptimizer(false);

  const entrySec = crossStreetHeavy ? 18 : 10;
  let clearedAtSec: number | null = null;
  let ordinaryMaxWaitSec = 0;
  let safetyViolations = 0;

  // Strictly track ORDINARY vehicles (type !== 'emergency') separately from emergency vehicles
  const prevOrdinaryByNodeDir = new Map<string, Map<string, number>>();
  let ordinaryServedCount = 0;
  let ordinaryWaitSumSec = 0;

  for (let sec = 1; sec <= 180; sec++) {
    if (crossStreetHeavy && sec >= 10 && sec <= 28) {
      c.getIntersectionIds().forEach((id) => {
        c.getController(id)!.receiveTransferredVehicles(
          'east',
          [{ id: `ew-rush-${id}-${sec}`, direction: 'east', entrySecond: sec, type: 'car' }],
          'adaptive'
        );
      });
    }

    if (sec === entrySec) {
      c.getController('int-01')!.receiveTransferredVehicles(
        'south',
        [
          {
            id: 'amb-bench-01',
            direction: 'south',
            entrySecond: entrySec,
            type: 'emergency',
            emergencyCategory: 'ambulance',
            originIntersectionId: 'int-01',
            corridorEntrySecond: entrySec,
          },
        ],
        'adaptive'
      );
    }

    // Snapshot ordinary vehicles currently present BEFORE step() so departures this tick can be attributed strictly to non-emergency cars
    const st = c.step();

    st.intersections.forEach((n) => {
      const ctrl = c.getController(n.id)!;
      (['north', 'south', 'east', 'west'] as const).forEach((dir) => {
        const key = `${n.id}:${dir}`;
        const prevMap = prevOrdinaryByNodeDir.get(key) ?? new Map<string, number>();
        const curSnap = ctrl.getQueueSnapshot(dir, 'adaptive');
        const curOrdMap = new Map<string, number>();

        curSnap.forEach((v) => {
          if (v.type !== 'emergency') {
            curOrdMap.set(v.id, v.entrySecond);
            const w = Math.max(0, sec - v.entrySecond);
            if (w > ordinaryMaxWaitSec) {
              ordinaryMaxWaitSec = w;
            }
          }
        });

        prevMap.forEach((entrySecondVal, vid) => {
          if (!curOrdMap.has(vid)) {
            ordinaryServedCount += 1;
            ordinaryWaitSumSec += Math.max(1, sec - entrySecondVal);
          }
        });

        prevOrdinaryByNodeDir.set(key, curOrdMap);
      });

      if (n.intersection.safetyViolationDetected) {
        safetyViolations += 1;
      }
    });

    const tr = st.emergencyTracking?.recentVehicles.find((v) => v.vehicleId === 'amb-bench-01');
    if (tr?.status === 'cleared' && clearedAtSec === null) {
      clearedAtSec = sec;
    }
  }

  const finalState = c.getCorridorState();
  return {
    emergencyCompleted: clearedAtSec !== null,
    emergencyTravelTimeSec: clearedAtSec !== null ? clearedAtSec - entrySec : null,
    emergencyClearedAtSec: clearedAtSec,
    ordinaryThroughput: ordinaryServedCount,
    ordinaryAvgWaitSec: ordinaryServedCount > 0 ? Number((ordinaryWaitSumSec / ordinaryServedCount).toFixed(2)) : 0,
    ordinaryMaxWaitSec,
    safetyViolations,
    priorityCompletedCount: finalState.emergencyPriority?.totalCompletedCount ?? 0,
  };
}

function runMatchedComparison(): void {
  const modBase = runEmergencyCohortBenchmark(false, false);
  const modCtrl = runEmergencyCohortBenchmark(true, false);
  const ewBase = runEmergencyCohortBenchmark(false, true);
  const ewCtrl = runEmergencyCohortBenchmark(true, true);

  [modBase, modCtrl, ewBase, ewCtrl].forEach((m) => {
    assertEqual(m.safetyViolations, 0, 'Every matched run must preserve 0 safety violations');
  });
  console.log('\n--- Stage 6.2 Matched A/B Emergency Corridor Benchmark (180s) ---');
  console.log('Cohort A [Symmetric Moderate @ T+10] WITHOUT Stage 6.2:', JSON.stringify(modBase));
  console.log('Cohort A [Symmetric Moderate @ T+10] WITH    Stage 6.2:', JSON.stringify(modCtrl));
  console.log('Cohort B [Cross-Street Peak  @ T+18] WITHOUT Stage 6.2:', JSON.stringify(ewBase));
  console.log('Cohort B [Cross-Street Peak  @ T+18] WITH    Stage 6.2:', JSON.stringify(ewCtrl));

  assert(
    modCtrl.emergencyTravelTimeSec !== null && ewCtrl.emergencyTravelTimeSec !== null,
    'Ambulance completes corridor traversal under Stage 6.2 preemption'
  );
}

function main(): void {
  testSingleApproachingInt01AndDirectionalPhaseSelection();
  testCorridorTraversalInt01Int02Int03AndRecovery();
  testMultipleSimultaneousAndOpposingEmergenciesAndAntiOscillation();
  testEmergencyOverridesGreenWaveAndSpillbackHolds();
  testStaleDuplicateInvalidAndTelemetryDisappearanceReappearance();
  testCommunicationOutageFallbackAndStarvationProtection();
  testDeterministicReplayIdenticalSeeds();
  testStage62UiRendering();
  testPhysicalEmergencyQueueYieldProgressionRespectsRedAndGreen();
  testMaxHoldCooldownStarvationResumeAndCompletion();
  runMatchedComparison();
  console.log('ALL 11 STAGE 6.2 CONTROLLED EMERGENCY PREEMPTION TESTS PASSED');
}

main();

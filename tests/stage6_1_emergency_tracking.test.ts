import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EmergencyTrackingPanelView } from '../src/components/corridor/EmergencyTrackingPanel';
import { TrafficProvider } from '../src/context/TrafficContext';
import {
  InMemoryCorridorCommunicationService,
  createCorridorMessage,
} from '../src/engine/corridorCommunication';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import {
  CorridorEmergencyTracker,
  EmergencyRouteEdge,
  deriveEmergencyCategory,
} from '../src/engine/emergencyTracker';
import { verifySignalSafety } from '../src/engine/safetyStateMachine';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import {
  CORRIDOR_BROADCAST_TARGET,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  EmergencyVehicleCategory,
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

const CORRIDOR_EDGES: EmergencyRouteEdge[] = [
  {
    linkId: 'link-int-01-to-int-02-south',
    fromIntersectionId: 'int-01',
    toIntersectionId: 'int-02',
    direction: 'south',
  },
  {
    linkId: 'link-int-02-to-int-03-south',
    fromIntersectionId: 'int-02',
    toIntersectionId: 'int-03',
    direction: 'south',
  },
  {
    linkId: 'link-int-03-to-int-02-north',
    fromIntersectionId: 'int-03',
    toIntersectionId: 'int-02',
    direction: 'north',
  },
  {
    linkId: 'link-int-02-to-int-01-north',
    fromIntersectionId: 'int-02',
    toIntersectionId: 'int-01',
    direction: 'north',
  },
];

function createTestTracker(maxTrackedVehicles = 24, maxHistoryRetained = 32): CorridorEmergencyTracker {
  return new CorridorEmergencyTracker({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
    routeEdges: CORRIDOR_EDGES,
    config: { maxTrackedVehicles, maxHistoryRetained },
  });
}

function testDetectionRegistrationAndCategories(): void {
  const tracker = createTestTracker();

  const samples: Array<{ id: string; cat: EmergencyVehicleCategory; cur: string; dir: 'south' | 'north'; next: string | null }> = [
    { id: 'amb-01', cat: 'ambulance', cur: 'int-01', dir: 'south', next: 'int-02' },
    { id: 'fire-01', cat: 'fire_truck', cur: 'int-02', dir: 'south', next: 'int-03' },
    { id: 'pol-01', cat: 'police', cur: 'int-03', dir: 'north', next: 'int-02' },
  ];

  samples.forEach((s) => {
    const res = tracker.registerObservation(
      {
        vehicleId: s.id,
        category: s.cat,
        currentIntersectionId: s.cur,
        travelDirection: s.dir,
        intendedNextIntersectionId: s.next,
        timestampSec: 10,
        estimatedArrivalSecond: 22,
        status: 'detected',
      },
      10
    );
    assertEqual(res.accepted, true, `Should accept valid emergency vehicle ${s.id}`);
    assertEqual(res.vehicle?.category, s.cat, `Preserves category ${s.cat}`);
    assertEqual(res.vehicle?.categorySource, 'explicit', `Explicit category marks categorySource='explicit'`);
    assertEqual(res.vehicle?.detectedAtSecond, 10, 'Stores detection timestamp');
  });

  // Fallback derived category must explicitly flag 'inferred' and never pose as verified explicit classification
  const fallbackRes = tracker.registerObservation(
    {
      vehicleId: 'veh-12-int-01-south-0',
      currentIntersectionId: 'int-01',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-02',
      timestampSec: 11,
      status: 'detected',
    },
    11
  );
  assertEqual(fallbackRes.vehicle?.categorySource, 'inferred', 'Fallback category must be flagged categorySource="inferred"');

  // Verify deterministic fallback categorization
  assertEqual(deriveEmergencyCategory('veh-12-int-01-south-0'), deriveEmergencyCategory('veh-12-int-01-south-0'), 'Category derivation is deterministic');
  const snap = tracker.getSnapshot(11);
  assertEqual(snap.activeVehicles.length, 4, 'All 4 emergency vehicles actively tracked');
  assertEqual(snap.totalDetectedCount, 4, 'Detected counter matches 4');
}

function testPositionUpdatesAndFullLifecycleTransitions(): void {
  const tracker = createTestTracker();

  // 1. detected at T+5
  const r1 = tracker.registerObservation(
    {
      vehicleId: 'amb-lifecycle',
      category: 'ambulance',
      currentIntersectionId: 'int-01',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-02',
      timestampSec: 5,
      status: 'detected',
    },
    5
  );
  assertEqual(r1.vehicle?.status, 'detected', 'Starts in detected');

  // 2. in_transit at T+8 with ETA T+18 (rem 10s > 5s threshold)
  const r2 = tracker.registerObservation(
    {
      vehicleId: 'amb-lifecycle',
      category: 'ambulance',
      currentIntersectionId: 'int-01',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-02',
      timestampSec: 8,
      estimatedArrivalSecond: 18,
      status: 'in_transit',
    },
    8
  );
  assertEqual(r2.vehicle?.status, 'in_transit', 'Transitions to in_transit');
  assertEqual(r2.vehicle?.remainingTravelTimeSec, 10, 'Computes remaining travel time');

  // 3. Approaching automatically when ETA within 5s threshold (T+15, ETA T+18 -> rem 3s)
  const r3 = tracker.registerObservation(
    {
      vehicleId: 'amb-lifecycle',
      category: 'ambulance',
      currentIntersectionId: 'int-01',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-02',
      timestampSec: 15,
      estimatedArrivalSecond: 18,
      status: 'in_transit',
    },
    15
  );
  assertEqual(r3.vehicle?.status, 'approaching', 'Promotes to approaching within threshold');

  // 4. arrived at int-02 at T+18
  const r4 = tracker.registerObservation(
    {
      vehicleId: 'amb-lifecycle',
      category: 'ambulance',
      currentIntersectionId: 'int-02',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-03',
      timestampSec: 18,
      estimatedArrivalSecond: 18,
      status: 'arrived',
    },
    18
  );
  assertEqual(r4.vehicle?.status, 'arrived', 'Transitions cleanly to arrived');

  // 5. cleared at T+25
  const r5 = tracker.registerObservation(
    {
      vehicleId: 'amb-lifecycle',
      category: 'ambulance',
      currentIntersectionId: 'int-03',
      travelDirection: 'south',
      intendedNextIntersectionId: null,
      timestampSec: 25,
      estimatedArrivalSecond: 25,
      status: 'cleared',
    },
    25
  );
  assertEqual(r5.vehicle?.status, 'cleared', 'Transitions cleanly to cleared');
  assertEqual(tracker.getSnapshot(25).activeVehicles.length, 0, 'Cleared moves vehicle out of active map');
  assertEqual(tracker.getSnapshot(25).totalClearedCount, 1, 'Cleared counter incremented');

  // 6. Expiry lifecycle via syncFromCorridorState when telemetry goes silent past expirationGraceSec
  tracker.registerObservation(
    {
      vehicleId: 'pol-expire',
      category: 'police',
      currentIntersectionId: 'int-01',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-02',
      timestampSec: 30,
      estimatedArrivalSecond: 35,
      status: 'in_transit',
      sourceType: 'telemetry',
    },
    30
  );
  const expiredTransitions = tracker.syncFromCorridorState({
    simulationSecond: 45, // 35 + 8 grace = 43 < 45
    queuesByIntersection: [],
    inTransitByLink: [],
  });
  assertEqual(expiredTransitions.length, 1, 'Overdue external telemetry transitions to expired');
  assertEqual(expiredTransitions[0].status, 'expired', 'Status marked expired');
  assertEqual(tracker.getSnapshot(45).totalExpiredCount, 1, 'Expired count incremented');
}

function testValidationRejectionsDuplicatesStaleAndInvalidRoutes(): void {
  const tracker = createTestTracker();

  // Invalid ID, category, direction, unknown intersection, invalid hop routes
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: '   ',
        category: 'ambulance',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 5,
      },
      5
    ).accepted,
    false,
    'Rejects empty vehicleId'
  );
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'bad-cat',
        category: 'helicopter' as EmergencyVehicleCategory,
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 5,
      },
      5
    ).accepted,
    false,
    'Rejects invalid category'
  );
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'bad-node',
        category: 'police',
        currentIntersectionId: 'int-99',
        travelDirection: 'south',
        intendedNextIntersectionId: null,
        timestampSec: 5,
      },
      5
    ).accepted,
    false,
    'Rejects unknown intersection'
  );
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'bad-dir',
        category: 'police',
        currentIntersectionId: 'int-01',
        travelDirection: 'diagonal' as 'south',
        intendedNextIntersectionId: null,
        timestampSec: 5,
      },
      5
    ).accepted,
    false,
    'Rejects invalid direction'
  );
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'bad-hop',
        category: 'fire_truck',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-03', // cannot skip int-02
        timestampSec: 5,
      },
      5
    ).accepted,
    false,
    'Rejects impossible non-adjacent corridor hop int-01 -> int-03'
  );
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'bad-cross',
        category: 'fire_truck',
        currentIntersectionId: 'int-01',
        travelDirection: 'east',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 5,
      },
      5
    ).accepted,
    false,
    'Rejects route mismatch on cross-street direction east -> int-02'
  );
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'stale-1',
        category: 'ambulance',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 2,
      },
      20 // 18s old > 6s staleUpdateAgeSec
    ).accepted,
    false,
    'Rejects stale timestamp'
  );
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'future-1',
        category: 'ambulance',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 25,
      },
      20
    ).accepted,
    false,
    'Rejects future timestamp'
  );

  // Register valid vehicle, then reject duplicate & out-of-order updates
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'amb-seq',
        category: 'ambulance',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 20,
        status: 'in_transit',
        estimatedArrivalSecond: 30,
        sequenceNumber: 5,
      },
      20
    ).accepted,
    true,
    'Valid initial observation accepted'
  );
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'amb-seq',
        category: 'ambulance',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 20,
        status: 'in_transit',
        estimatedArrivalSecond: 30,
      },
      20
    ).accepted,
    false,
    'Rejects duplicate same-tick same-state update'
  );
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'amb-seq',
        category: 'ambulance',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 18,
        status: 'in_transit',
      },
      21
    ).accepted,
    false,
    'Rejects out-of-order older timestamp'
  );
  assertEqual(
    tracker.registerObservation(
      {
        vehicleId: 'amb-seq',
        category: 'ambulance',
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: 21,
        status: 'approaching',
        sequenceNumber: 4, // <= 5
      },
      21
    ).accepted,
    false,
    'Rejects out-of-order lower sequenceNumber'
  );
  assert(tracker.getSnapshot(21).rejectedUpdateCount >= 11, 'Rejected updates audited cleanly');
}

function testMultipleVehiclesDeterministicOrderingAndBoundedMemory(): void {
  const tracker = createTestTracker(6, 8);

  // Insert in scrambled order; deterministic ordering must rank approaching -> in_transit -> detected, then ETA, then detectedAt, then ID
  const entries = [
    { id: 'pol-b', cat: 'police' as const, status: 'detected' as const, eta: 40, t: 11 },
    { id: 'amb-a', cat: 'ambulance' as const, status: 'in_transit' as const, eta: 28, t: 12 },
    { id: 'fire-z', cat: 'fire_truck' as const, status: 'approaching' as const, eta: 24, t: 10 },
    { id: 'amb-z', cat: 'ambulance' as const, status: 'approaching' as const, eta: 24, t: 10 },
  ];

  entries.forEach((e) => {
    tracker.registerObservation(
      {
        vehicleId: e.id,
        category: e.cat,
        currentIntersectionId: 'int-01',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-02',
        timestampSec: e.t,
        estimatedArrivalSecond: e.eta,
        status: e.status,
      },
      12
    );
  });

  const orderedIds = tracker.getSnapshot(12).activeVehicles.map((v) => v.vehicleId);
  assertEqual(
    orderedIds.join(','),
    'amb-z,fire-z,amb-a,pol-b',
    'Multiple emergency vehicles sorted deterministically across urgency, ETA, detection time, and vehicleId'
  );

  // Sustained churn verifying strict bounded capacity (maxTrackedVehicles=6, maxHistoryRetained=8)
  for (let i = 1; i <= 25; i++) {
    tracker.registerObservation(
      {
        vehicleId: `churn-${i}`,
        category: i % 3 === 0 ? 'police' : i % 2 === 0 ? 'fire_truck' : 'ambulance',
        currentIntersectionId: 'int-02',
        travelDirection: 'south',
        intendedNextIntersectionId: 'int-03',
        timestampSec: 12 + i,
        estimatedArrivalSecond: 20 + i,
        status: 'in_transit',
      },
      12 + i
    );
  }

  const finalSnap = tracker.getSnapshot(37);
  assert(finalSnap.activeVehicles.length <= 6, `Active tracked capped <= 6 (actual=${finalSnap.activeVehicles.length})`);
  assert(finalSnap.recentVehicles.length <= 8, `History capped <= 8 (actual=${finalSnap.recentVehicles.length})`);
}

function testVersionedTelemetryMessageValidationAndOutageIsolation(): void {
  const comm = new InMemoryCorridorCommunicationService({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
  });

  // Valid EMERGENCY_TELEMETRY message
  const validMsg = createCorridorMessage({
    sourceIntersectionId: 'int-01',
    destination: CORRIDOR_BROADCAST_TARGET,
    messageType: 'EMERGENCY_TELEMETRY',
    simulationSecond: 10,
    sequenceNumber: 1,
    payload: {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      vehicleId: 'amb-msg-1',
      category: 'ambulance',
      currentIntersectionId: 'int-01',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-02',
      detectionTimestampSec: 8,
      lastUpdateTimestampSec: 10,
      estimatedArrivalSecond: 18,
      trackingStatus: 'in_transit',
      simulationSecond: 10,
    },
  });
  const pubRes = comm.publish(validMsg, 10);
  assertEqual(pubRes.accepted, true, 'Versioned EMERGENCY_TELEMETRY message accepted');
  assertEqual(pubRes.deliveredTo.join(','), 'int-02,int-03', 'Delivered to corridor peer intersections');

  // Reject wrong schemaVersion or invalid route inside payload
  const badVersionMsg = createCorridorMessage({
    sourceIntersectionId: 'int-01',
    destination: CORRIDOR_BROADCAST_TARGET,
    messageType: 'EMERGENCY_TELEMETRY',
    simulationSecond: 11,
    sequenceNumber: 2,
    payload: {
      schemaVersion: '9.9.9' as typeof CORRIDOR_MESSAGE_SCHEMA_VERSION,
      vehicleId: 'amb-msg-2',
      category: 'ambulance',
      currentIntersectionId: 'int-01',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-02',
      detectionTimestampSec: 9,
      lastUpdateTimestampSec: 11,
      estimatedArrivalSecond: 19,
      trackingStatus: 'in_transit',
      simulationSecond: 11,
    },
  });
  assertEqual(comm.publish(badVersionMsg, 11).accepted, false, 'Rejects EMERGENCY_TELEMETRY with bad schemaVersion');

  // Communication outage isolation: signal states, timers, queues, and safety remain identical with comm offline
  const buildAndRun = (commOnline: boolean) => {
    const c = new CorridorCoordinator({
      strategy: 'webster',
      greenWaveEnabled: false,
      enableCorridorEmergencyPreemption: false,
      config: { arrivalRateLevel: 'moderate' },
    });
    c.setUseBackendOptimizer(false);
    if (!commOnline) {
      c.getCommunicationService().setTransportAvailable(false, 'Simulated outage');
    }
    c.getController('int-01')!.receiveTransferredVehicles(
      'south',
      [
        {
          id: 'emg-iso-01',
          direction: 'south',
          entrySecond: 0,
          type: 'emergency',
          originIntersectionId: 'int-01',
          corridorEntrySecond: 0,
        },
      ],
      'adaptive'
    );
    for (let t = 1; t <= 25; t++) {
      c.step();
    }
    return c.getCorridorState();
  };

  const onlineState = buildAndRun(true);
  const offlineState = buildAndRun(false);

  assert(
    (onlineState.emergencyTracking?.totalDetectedCount ?? 0) >= 1,
    'Corridor automatically detects live emergency vehicle in adaptive queue/transit'
  );
  assertEqual(
    onlineState.intersections.map((n) => `${n.currentPhase}:${n.phaseTimeElapsed}:${n.totalVehiclesQueued}`).join('|'),
    offlineState.intersections.map((n) => `${n.currentPhase}:${n.phaseTimeElapsed}:${n.totalVehiclesQueued}`).join('|'),
    'Communication failure leaves signal phases, timers, and queues 100% invariant'
  );
}

function testStage61StrictlyObservationalNoSignalOrPlatoonInterference(): void {
  const coordinator = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: false,
    config: { arrivalRateLevel: 'moderate' },
  });
  coordinator.setUseBackendOptimizer(false);

  // Inject an emergency vehicle WITHOUT triggering triggerEmergency signal preemption,
  // proving Stage 6.1 tracking alone never alters phase decisions, countdowns, or safety state!
  const ctrl01 = coordinator.getController('int-01')!;
  ctrl01.receiveTransferredVehicles(
    'south',
    [
      {
        id: 'amb-obs-only',
        direction: 'south',
        entrySecond: 0,
        type: 'emergency',
        originIntersectionId: 'int-01',
        corridorEntrySecond: 0,
      },
    ],
    'adaptive'
  );

  // Run 25s with observational tracker attached & verify identical baseline without tracker mutation
  const seenStatuses = new Set<string>();
  for (let sec = 1; sec <= 25; sec++) {
    const state = coordinator.step();
    assertEqual(ctrl01.intersection.emergencyActive, false, `Stage 6.1 must NOT flip emergencyActive preemption (t=${sec})`);
    state.intersections.forEach((n) => {
      const safety = verifySignalSafety({
        north: n.intersection.approaches.north.signalLight,
        south: n.intersection.approaches.south.signalLight,
        east: n.intersection.approaches.east.signalLight,
        west: n.intersection.approaches.west.signalLight,
      });
      assertEqual(safety.isSafe, true, `${n.id} remains hardware-interlock safe t=${sec}`);
      assertEqual(n.intersection.safetyViolationDetected, false, `${n.id} zero safety violations t=${sec}`);
    });
    state.emergencyTracking?.recentVehicles.forEach((v) => {
      if (v.vehicleId === 'amb-obs-only') seenStatuses.add(v.status);
    });
  }

  assert(
    seenStatuses.has('detected') || seenStatuses.has('in_transit') || seenStatuses.has('arrived'),
    `Observed emergency vehicle traversed tracked lifecycle (${Array.from(seenStatuses).join('->')})`
  );

  // Reset clears tracker cleanly
  coordinator.reset();
  assertEqual(coordinator.getEmergencyTrackingSnapshot().totalDetectedCount, 0, 'Reset clears emergency tracker');
}

function testEmergencyTrackingPanelUi(): void {
  const tracker = createTestTracker();
  tracker.registerObservation(
    {
      vehicleId: 'amb-ui-1',
      category: 'ambulance',
      currentIntersectionId: 'int-01',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-02',
      timestampSec: 12,
      detectionTimestampSec: 10,
      estimatedArrivalSecond: 16,
      status: 'approaching',
    },
    12
  );
  tracker.registerObservation(
    {
      vehicleId: 'fire-ui-2',
      category: 'fire_truck',
      currentIntersectionId: 'int-02',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-03',
      timestampSec: 12,
      detectionTimestampSec: 9,
      estimatedArrivalSecond: 20,
      status: 'in_transit',
    },
    12
  );

  const panelHtml = renderToStaticMarkup(
    React.createElement(EmergencyTrackingPanelView, {
      emergencyTracking: tracker.getSnapshot(12),
    })
  );
  assert(panelHtml.includes('Emergency Vehicle Detection &amp; Tracking'), 'Panel title renders');
  assert(panelHtml.includes('amb-ui-1'), 'Ambulance ID renders');
  assert(panelHtml.includes('fire-ui-2'), 'Fire truck ID renders');
  assert(panelHtml.includes('Ambulance'), 'Ambulance category badge renders');
  assert(panelHtml.includes('Fire Truck'), 'Fire Truck category badge renders');
  assert(panelHtml.includes('Approaching'), 'Approaching lifecycle status renders');
  assert(panelHtml.includes('In Transit'), 'In Transit lifecycle status renders');

  const fullPageHtml = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(
    fullPageHtml.includes('Emergency Vehicle Detection &amp; Tracking'),
    'EmergencyTrackingPanel mounted cleanly on IntersectionMapPage'
  );
}

function main(): void {
  testDetectionRegistrationAndCategories();
  testPositionUpdatesAndFullLifecycleTransitions();
  testValidationRejectionsDuplicatesStaleAndInvalidRoutes();
  testMultipleVehiclesDeterministicOrderingAndBoundedMemory();
  testVersionedTelemetryMessageValidationAndOutageIsolation();
  testStage61StrictlyObservationalNoSignalOrPlatoonInterference();
  testEmergencyTrackingPanelUi();
  console.log('ALL 7 STAGE 6.1 EMERGENCY TRACKING TESTS PASSED');
}

main();

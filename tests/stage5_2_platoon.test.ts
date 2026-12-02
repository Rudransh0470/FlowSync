import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CorridorPlatoonPanelView } from '../src/components/corridor/CorridorPlatoonPanel';
import { TrafficProvider } from '../src/context/TrafficContext';
import {
  InMemoryCorridorCommunicationService,
  createCorridorMessage,
} from '../src/engine/corridorCommunication';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { CorridorPlatoonTracker, PlatoonLinkInput } from '../src/engine/platoonTracker';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import { CorridorTransitRecord, Direction } from '../src/types/traffic';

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

function makeTransitRecord(params: {
  id: string;
  origin: string;
  dest: string;
  dir: Direction;
  entrySecond: number;
  etaSecond: number;
  isEmergency?: boolean;
}): CorridorTransitRecord {
  return {
    vehicleId: params.id,
    originIntersectionId: params.origin,
    destinationIntersectionId: params.dest,
    departureDirection: params.dir,
    arrivalDirection: params.dir,
    entrySecond: params.entrySecond,
    expectedArrivalSecond: params.etaSecond,
    isEmergency: Boolean(params.isEmergency),
    mode: 'adaptive',
    vehicle: {
      id: params.id,
      direction: params.dir,
      entryTime: params.entrySecond,
      entrySecond: params.entrySecond,
      type: params.isEmergency ? 'emergency' : 'car',
      originIntersectionId: params.origin,
      corridorEntrySecond: params.entrySecond,
    } as CorridorTransitRecord['vehicle'],
  };
}

let passed = 0;

function runTest(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. Single-vehicle departure does not trigger a false platoon
runTest('Single sparse vehicle departure produces zero platoons', () => {
  const tracker = new CorridorPlatoonTracker({ minPlatoonSize: 2, departureWindowSec: 4, maxGapSec: 2 });
  const link: PlatoonLinkInput = {
    linkId: 'link-int-01-to-int-02-south',
    originIntersectionId: 'int-01',
    destinationIntersectionId: 'int-02',
    direction: 'south',
    currentTravelTimeSec: 12,
    activeRecords: [
      makeTransitRecord({ id: 'v1', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 1, etaSecond: 13 }),
    ],
    deliveredVehicleIds: new Set(),
  };

  for (let t = 1; t <= 8; t++) {
    const formed = tracker.updateFromLinks(t, [link]);
    assertEqual(formed.length, 0, `No false platoon on t=${t}`);
  }
  assertEqual(tracker.getSnapshot(8).activePlatoons.length, 0, 'Active platoons remains 0 for single vehicle');
});

// 2. Group detection across multiple ticks within window + duplicate prevention + absorption
runTest('Detects multi-vehicle platoon within configured window and prevents duplicate counting', () => {
  const tracker = new CorridorPlatoonTracker({ minPlatoonSize: 2, departureWindowSec: 4, maxGapSec: 2 });
  const delivered = new Set<string>();
  const r1 = makeTransitRecord({ id: 'v1', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 2, etaSecond: 14 });
  const r2 = makeTransitRecord({ id: 'v2', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 3, etaSecond: 15 });
  const r3 = makeTransitRecord({ id: 'v3', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 4, etaSecond: 16 });

  const t2 = tracker.updateFromLinks(2, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 12,
      activeRecords: [r1],
      deliveredVehicleIds: delivered,
    },
  ]);
  assertEqual(t2.length, 0, 'Single departure at t=2 awaits second vehicle');

  const t3 = tracker.updateFromLinks(3, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 12,
      activeRecords: [r1, r2],
      deliveredVehicleIds: delivered,
    },
  ]);
  assertEqual(t3.length, 1, 'Platoon formed cleanly once second vehicle joins at t=3');
  const pid = t3[0].platoonId;

  // Third vehicle at t=4 joins SAME platoon cleanly without spawning a duplicate platoon
  const t4 = tracker.updateFromLinks(4, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 12,
      activeRecords: [r1, r2, r3],
      deliveredVehicleIds: delivered,
    },
  ]);
  assertEqual(t4.length, 0, 'Zero duplicate formation when v3 joins open burst');

  // Re-evaluating identical buffer on t=5 produces zero duplicates and keeps count=3
  const t5 = tracker.updateFromLinks(5, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 12,
      activeRecords: [r1, r2, r3],
      deliveredVehicleIds: delivered,
    },
  ]);
  assertEqual(t5.length, 0, 'No duplicate detections on repeated buffer inspection');

  const snap = tracker.getSnapshot(5);
  assertEqual(snap.totalDetectedCount, 1, 'Total detected remains 1');
  assertEqual(snap.activePlatoons.length, 1, 'One tracked platoon active');
  assertEqual(snap.activePlatoons[0].platoonId, pid, 'Deterministic platoonId preserved');
  assertEqual(snap.activePlatoons[0].estimatedVehicleCount, 3, 'Absorbed v3 into platoon count=3');
});

// 3. Departures outside time/gap window are NOT merged with stale vehicles
runTest('Departures outside window or gap threshold do not merge across gaps', () => {
  const tracker = new CorridorPlatoonTracker({ minPlatoonSize: 2, departureWindowSec: 4, maxGapSec: 2 });
  const rOld = makeTransitRecord({ id: 'v-old', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 1, etaSecond: 13 });
  const rLate = makeTransitRecord({ id: 'v-late', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 6, etaSecond: 18 });

  tracker.updateFromLinks(1, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 12,
      activeRecords: [rOld],
      deliveredVehicleIds: new Set(),
    },
  ]);

  const at6 = tracker.updateFromLinks(6, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 12,
      activeRecords: [rOld, rLate],
      deliveredVehicleIds: new Set(),
    },
  ]);
  assertEqual(at6.length, 0, 'Gap > maxGapSec prevents merging rOld and rLate into a false platoon');
});

// 4. Independent direction, link, and simultaneous multi-platoon tracking
runTest('Tracks multiple simultaneous platoons across independent directions and links', () => {
  const tracker = new CorridorPlatoonTracker();
  const s1 = makeTransitRecord({ id: 's1', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 10, etaSecond: 22 });
  const s2 = makeTransitRecord({ id: 's2', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 10, etaSecond: 22 });
  const n1 = makeTransitRecord({ id: 'n1', origin: 'int-02', dest: 'int-01', dir: 'north', entrySecond: 10, etaSecond: 22 });
  const n2 = makeTransitRecord({ id: 'n2', origin: 'int-02', dest: 'int-01', dir: 'north', entrySecond: 10, etaSecond: 22 });
  const d1 = makeTransitRecord({ id: 'd1', origin: 'int-02', dest: 'int-03', dir: 'south', entrySecond: 10, etaSecond: 23 });
  const d2 = makeTransitRecord({ id: 'd2', origin: 'int-02', dest: 'int-03', dir: 'south', entrySecond: 10, etaSecond: 24 });

  const formed = tracker.updateFromLinks(10, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 12,
      activeRecords: [s1, s2],
      deliveredVehicleIds: new Set(),
    },
    {
      linkId: 'link-int-02-to-int-01-north',
      originIntersectionId: 'int-02',
      destinationIntersectionId: 'int-01',
      direction: 'north',
      currentTravelTimeSec: 12,
      activeRecords: [n1, n2],
      deliveredVehicleIds: new Set(),
    },
    {
      linkId: 'link-int-02-to-int-03-south',
      originIntersectionId: 'int-02',
      destinationIntersectionId: 'int-03',
      direction: 'south',
      currentTravelTimeSec: 14,
      activeRecords: [d1, d2],
      deliveredVehicleIds: new Set(),
    },
  ]);

  assertEqual(formed.length, 3, 'Three simultaneous platoons formed independently across links/directions');
  const snap = tracker.getSnapshot(10);
  assertEqual(snap.activePlatoons.length, 3, 'All 3 tracked simultaneously');
});

// 5. Arrival estimation with heterogeneous speeds + low-confidence when buffer empties / spread high
runTest('Arrival estimates handle varying vehicle speeds and degrade confidence when data is sparse or lost', () => {
  const tracker = new CorridorPlatoonTracker({ approachingThresholdSec: 5, expirationGraceSec: 4 });
  const fastRec = makeTransitRecord({ id: 'fast', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 10, etaSecond: 18 });
  const slowRec = makeTransitRecord({ id: 'slow', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 11, etaSecond: 28 });

  const formed = tracker.updateFromLinks(11, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 13,
      activeRecords: [fastRec, slowRec],
      deliveredVehicleIds: new Set(),
    },
  ]);

  assertEqual(formed.length, 1, 'Heterogeneous speed platoon formed');
  assertEqual(formed[0].minExpectedArrivalSecond, 18, 'Preserves earliest arrival second');
  assertEqual(formed[0].maxExpectedArrivalSecond, 28, 'Preserves slowest arrival second');
  assertEqual(formed[0].expectedArrivalSecond, 23, 'Mean arrival ETA balances spread across vehicles');
  assert(
    formed[0].confidenceLevel === 'low' || formed[0].confidenceLevel === 'medium',
    'Large speed spread (10s) and small size (2) avoid overstated high confidence'
  );

  // If transit buffer abruptly empties without any deliveries -> drops honestly to low confidence
  tracker.updateFromLinks(12, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 13,
      activeRecords: [],
      deliveredVehicleIds: new Set(),
    },
  ]);
  const emptyBufSnap = tracker.getSnapshot(12);
  assertEqual(emptyBufSnap.activePlatoons[0].confidenceLevel, 'low', 'Emptied buffer reports low confidence honestly');
});

// 6. Full lifecycle progression: detected -> in_transit -> approaching -> arrived, plus expiration & reset
runTest('Platoon lifecycle transitions cleanly through detected, in_transit, approaching, arrived, expired, and reset', () => {
  const tracker = new CorridorPlatoonTracker({ approachingThresholdSec: 5, expirationGraceSec: 4 });
  const delivered = new Set<string>();
  const r1 = makeTransitRecord({ id: 'a1', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 10, etaSecond: 22 });
  const r2 = makeTransitRecord({ id: 'a2', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 10, etaSecond: 22 });

  const baseLink = (active: CorridorTransitRecord[]): PlatoonLinkInput => ({
    linkId: 'link-int-01-to-int-02-south',
    originIntersectionId: 'int-01',
    destinationIntersectionId: 'int-02',
    direction: 'south',
    currentTravelTimeSec: 12,
    activeRecords: active,
    deliveredVehicleIds: delivered,
  });

  // t=10 -> detected
  tracker.updateFromLinks(10, [baseLink([r1, r2])]);
  assertEqual(tracker.getSnapshot(10).activePlatoons[0].status, 'detected', 'Status is detected at t=10');

  // t=11 -> in_transit (remaining = 11 > 5)
  tracker.updateFromLinks(11, [baseLink([r1, r2])]);
  assertEqual(tracker.getSnapshot(11).activePlatoons[0].status, 'in_transit', 'Status is in_transit at t=11');
  assertEqual(tracker.getSnapshot(11).activePlatoons[0].remainingTravelTimeSec, 11, 'Remaining ETA = 11s');

  // t=17 -> approaching (remaining = 5 <= 5)
  tracker.updateFromLinks(17, [baseLink([r1, r2])]);
  assertEqual(tracker.getSnapshot(17).activePlatoons[0].status, 'approaching', 'Status becomes approaching at t=17');

  // t=22 -> both delivered -> arrived
  delivered.add('a1');
  delivered.add('a2');
  tracker.updateFromLinks(22, [baseLink([])]);
  const arrivedSnap = tracker.getSnapshot(22);
  assertEqual(arrivedSnap.activePlatoons.length, 0, 'Arrived platoon leaves activePlatoons');
  assertEqual(arrivedSnap.totalArrivedCount, 1, 'Arrived counter incremented');
  assertEqual(arrivedSnap.recentPlatoons[0].status, 'arrived', 'Recent history marks arrived');
  assertEqual(arrivedSnap.recentPlatoons[0].remainingTravelTimeSec, 0, 'Remaining travel time is 0 on arrival');

  // Expiration test: second platoon formed at t=30 (eta=36), never delivered -> expired at t=41 (> 36 + 4)
  const b1 = makeTransitRecord({ id: 'b1', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 30, etaSecond: 36 });
  const b2 = makeTransitRecord({ id: 'b2', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 30, etaSecond: 36 });
  tracker.updateFromLinks(30, [baseLink([b1, b2])]);
  assertEqual(tracker.getSnapshot(30).activePlatoons.length, 1, 'Platoon B tracked');
  tracker.updateFromLinks(41, [baseLink([b1, b2])]);
  const expSnap = tracker.getSnapshot(41);
  assertEqual(expSnap.activePlatoons.length, 0, 'Overdue platoon expired out of active list');
  assertEqual(expSnap.totalExpiredCount, 1, 'Expired count = 1');

  // Reset test
  tracker.reset();
  const postReset = tracker.getSnapshot(0);
  assertEqual(postReset.activePlatoons.length, 0, 'Reset clears active platoons');
  assertEqual(postReset.totalDetectedCount, 0, 'Reset clears counters');
  assertEqual(postReset.lastDetectionSecond, null, 'Reset clears lastDetectionSecond');
});

// 7. Communication validation rejects invalid PLATOON_DETECTED messages + corridor delivery test
runTest('Communication service delivers valid PLATOON_DETECTED exclusively to downstream target and rejects malformed frames', () => {
  const comm = new InMemoryCorridorCommunicationService({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
  });

  // Valid directed PLATOON_DETECTED from int-01 -> int-02
  const validRes = comm.publish(
    createCorridorMessage({
      sourceIntersectionId: 'int-01',
      destination: 'int-02',
      messageType: 'PLATOON_DETECTED',
      simulationSecond: 12,
      sequenceNumber: 1,
      payload: {
        platoonId: 'plt-1',
        originIntersectionId: 'int-01',
        destinationIntersectionId: 'int-02',
        linkId: 'link-int-01-to-int-02-south',
        direction: 'south',
        estimatedVehicleCount: 3,
        departureSecond: 10,
        expectedArrivalSecond: 22,
        confidenceLevel: 'high',
        confidenceScore: 0.85,
        simulationSecond: 12,
      },
    }),
    12
  );
  assertEqual(validRes.accepted, true, 'Valid PLATOON_DETECTED accepted');
  assertEqual(validRes.deliveredTo.join(','), 'int-02', 'Delivered strictly to downstream int-02');
  assertEqual(comm.getDeliveredMessages('int-03').length, 0, 'int-03 does not receive private int-01->int-02 platoon msg');

  // Invalid negative vehicle count rejected
  const badCount = comm.publish(
    createCorridorMessage({
      sourceIntersectionId: 'int-01',
      destination: 'int-02',
      messageType: 'PLATOON_DETECTED',
      simulationSecond: 12,
      sequenceNumber: 2,
      payload: {
        platoonId: 'plt-bad',
        originIntersectionId: 'int-01',
        destinationIntersectionId: 'int-02',
        linkId: 'link-int-01-to-int-02-south',
        direction: 'south',
        estimatedVehicleCount: 0,
        departureSecond: 10,
        expectedArrivalSecond: 22,
        confidenceLevel: 'high',
        confidenceScore: 0.85,
        simulationSecond: 12,
      },
    }),
    12
  );
  assertEqual(badCount.accepted, false, 'Zero vehicle count PLATOON_DETECTED rejected');

  // Invalid out-of-range confidenceScore > 1 rejected
  const badConf = comm.publish(
    createCorridorMessage({
      sourceIntersectionId: 'int-01',
      destination: 'int-02',
      messageType: 'PLATOON_DETECTED',
      simulationSecond: 12,
      sequenceNumber: 3,
      payload: {
        platoonId: 'plt-bad-conf',
        originIntersectionId: 'int-01',
        destinationIntersectionId: 'int-02',
        linkId: 'link-int-01-to-int-02-south',
        direction: 'south',
        estimatedVehicleCount: 3,
        departureSecond: 10,
        expectedArrivalSecond: 22,
        confidenceLevel: 'high',
        confidenceScore: 1.5,
        simulationSecond: 12,
      },
    }),
    12
  );
  assertEqual(badConf.accepted, false, 'Out-of-bounds confidenceScore PLATOON_DETECTED rejected');
});

// 8. End-to-end Corridor integration: real platoons detected, PLATOON_DETECTED transmitted, zero signal timing change, UI renders cleanly
runTest('Corridor integration detects real platoons without altering signals or emergency preemption, and renders UI cleanly', () => {
  const corridor = new CorridorCoordinator({
    strategy: 'webster',
    config: { arrivalRateLevel: 'rush_hour' },
  });
  const corridorBaseline = new CorridorCoordinator({
    strategy: 'webster',
    config: { arrivalRateLevel: 'rush_hour' },
    platoonConfig: { minPlatoonSize: 99 }, // Suppresses platoon formation cleanly for bit-exact signal timing A/B proof
  });
  corridor.setUseBackendOptimizer(false);
  corridorBaseline.setUseBackendOptimizer(false);

  let sawDeliveredPlatoonMsg = false;

  // Run 35 ticks under rush_hour so multiple vehicles depart into arterial links naturally
  for (let t = 1; t <= 35; t++) {
    if (t === 22) {
      corridor.triggerEmergency('int-02', 'west');
      corridorBaseline.triggerEmergency('int-02', 'west');
    }
    corridor.step();
    corridorBaseline.step();

    corridor.getIntersectionIds().forEach((id) => {
      const a = corridor.getController(id)!.intersection;
      const b = corridorBaseline.getController(id)!.intersection;
      assertEqual(a.currentPhase, b.currentPhase, `${id} t=${t} phase unchanged by platoon tracker`);
      assertEqual(a.countdown, b.countdown, `${id} t=${t} countdown unchanged by platoon tracker`);
      assertEqual(a.totalVehiclesQueued, b.totalVehiclesQueued, `${id} t=${t} queues unchanged`);

      if (
        corridor
          .getCommunicationService()
          .getDeliveredMessages(id, 30)
          .some((m) => m.messageType === 'PLATOON_DETECTED')
      ) {
        sawDeliveredPlatoonMsg = true;
      }
    });
  }

  const state = corridor.getCorridorState();
  const platoonSnap = state.platoonSummary!;
  assert(platoonSnap.totalDetectedCount >= 1, 'Real simulation detected at least 1 natural platoon');
  assertEqual(corridorBaseline.getCorridorState().platoonSummary!.totalDetectedCount, 0, 'Baseline formed 0 platoons');

  // Verify PLATOON_DETECTED was delivered to target peer inbox via Stage 5.1 communication service
  assert(sawDeliveredPlatoonMsg, 'Stage 5.1 communication delivered PLATOON_DETECTED message to downstream peer inbox');
  assert(
    corridor
      .getIntersectionIds()
      .some((id) => corridor.getCommunicationService().getLatestByType(id, 'PLATOON_DETECTED') !== null),
    'Latest PLATOON_DETECTED message recorded in communication service'
  );

  assertEqual(
    corridor.getController('int-02')?.intersection.emergencyActive,
    true,
    'Emergency preemption unaffected by platoon tracking'
  );
  corridor.getIntersectionIds().forEach((id) => {
    assertEqual(
      corridor.getController(id)?.intersection.safetyViolationDetected,
      false,
      `${id} zero safety violations`
    );
  });

  // Render UI empty & populated views cleanly
  const panelHtml = renderToStaticMarkup(
    React.createElement(CorridorPlatoonPanelView, { platoonSummary: platoonSnap })
  );
  assert(panelHtml.includes('Vehicle Platoon Monitoring'), 'Platoon panel title rendered');
  assert(panelHtml.includes('Signal Timing Unchanged') || panelHtml.includes('Observational tracking only'), 'Safety notice rendered');

  const emptyHtml = renderToStaticMarkup(
    React.createElement(CorridorPlatoonPanelView, {
      platoonSummary: {
        config: platoonSnap.config,
        simulationSecond: 0,
        activePlatoons: [],
        recentPlatoons: [],
        totalDetectedCount: 0,
        totalArrivedCount: 0,
        totalExpiredCount: 0,
        lastDetectionSecond: null,
      },
    })
  );
  assert(emptyHtml.includes('No active vehicle platoons detected'), 'Empty state clearly communicates no platoons');

  const fullMapHtml = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(fullMapHtml.includes('Vehicle Platoon Monitoring'), 'Platoon panel mounted on IntersectionMapPage');
});

// 9. Audit 1 Regression: Strict surviving-member threshold prevents premature arrival on partial/unrelated deliveries
runTest('Arrival confirmation enforces strict majority surviving-member threshold and rejects foreign deliveries', () => {
  const tracker = new CorridorPlatoonTracker({
    minPlatoonSize: 2,
    departureWindowSec: 4,
    maxGapSec: 2,
    approachingThresholdSec: 4,
    expirationGraceSec: 3,
  });
  const delivered = new Set<string>(['unrelated-v99', 'unrelated-v100']);
  const batch6 = Array.from({ length: 6 }, (_, i) =>
    makeTransitRecord({
      id: `p6-v${i + 1}`,
      origin: 'int-01',
      dest: 'int-02',
      dir: 'south',
      entrySecond: 10,
      etaSecond: 20,
    })
  );

  tracker.updateFromLinks(10, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 10,
      activeRecords: batch6,
      deliveredVehicleIds: delivered,
    },
  ]);

  // Simulate only 2/6 members delivered while buffer drained -> below strict majority (4/6) -> MUST NOT mark arrived!
  delivered.add('p6-v1');
  delivered.add('p6-v2');
  tracker.updateFromLinks(21, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 10,
      activeRecords: [],
      deliveredVehicleIds: delivered,
    },
  ]);
  assertEqual(tracker.getSnapshot(21).totalArrivedCount, 0, '2/6 minority delivery does not falsely mark 6-veh platoon arrived');

  // Deliver 2 more (now 4/6 > 50% surviving majority) -> confirms arrival cleanly
  delivered.add('p6-v3');
  delivered.add('p6-v4');
  tracker.updateFromLinks(22, [
    {
      linkId: 'link-int-01-to-int-02-south',
      originIntersectionId: 'int-01',
      destinationIntersectionId: 'int-02',
      direction: 'south',
      currentTravelTimeSec: 10,
      activeRecords: [],
      deliveredVehicleIds: delivered,
    },
  ]);
  assertEqual(tracker.getSnapshot(22).totalArrivedCount, 1, '4/6 surviving majority confirms platoon arrival');
});

// 10. Audit 2 Regression: Bounded memory across many platoons without allowing re-detection of live/pinned vehicles
runTest('Bounded tracked platoon and assigned-ID memory holds under extended multi-platoon churn', () => {
  const tracker = new CorridorPlatoonTracker({
    minPlatoonSize: 2,
    departureWindowSec: 2,
    maxGapSec: 1,
    maxTrackedPlatoons: 6,
    expirationGraceSec: 2,
  });
  const delivered = new Set<string>();
  const lingeringOld = [
    makeTransitRecord({ id: 'linger-1', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 1, etaSecond: 3 }),
    makeTransitRecord({ id: 'linger-2', origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: 1, etaSecond: 3 }),
  ];

  // Produce 30 separate 3-vehicle platoons sequentially (90 unique IDs > 6*6=36 prune threshold)
  for (let burst = 0; burst < 30; burst++) {
    const t = 1 + burst * 5;
    const burstRecords = [
      makeTransitRecord({ id: `b${burst}-a`, origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: t, etaSecond: t + 2 }),
      makeTransitRecord({ id: `b${burst}-b`, origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: t, etaSecond: t + 2 }),
      makeTransitRecord({ id: `b${burst}-c`, origin: 'int-01', dest: 'int-02', dir: 'south', entrySecond: t, etaSecond: t + 2 }),
    ];
    // Keep lingeringOld inside activeRecords on later ticks to prove pinned IDs never re-trigger duplicate formation
    tracker.updateFromLinks(t, [
      {
        linkId: 'link-int-01-to-int-02-south',
        originIntersectionId: 'int-01',
        destinationIntersectionId: 'int-02',
        direction: 'south',
        currentTravelTimeSec: 2,
        activeRecords: burst === 0 ? [...lingeringOld, ...burstRecords] : [...lingeringOld, ...burstRecords],
        deliveredVehicleIds: delivered,
      },
    ]);
    burstRecords.forEach((r) => delivered.add(r.vehicleId));
    tracker.updateFromLinks(t + 2, [
      {
        linkId: 'link-int-01-to-int-02-south',
        originIntersectionId: 'int-01',
        destinationIntersectionId: 'int-02',
        direction: 'south',
        currentTravelTimeSec: 2,
        activeRecords: lingeringOld,
        deliveredVehicleIds: delivered,
      },
    ]);
  }

  const snap = tracker.getSnapshot(160);
  assert(snap.recentPlatoons.length <= 6, `Tracked platoon history capped <= 6 (actual=${snap.recentPlatoons.length})`);
  // Only 31 bursts (burst 0 lingering+b0 = 1 or 2? Wait: lingeringOld + burst 0 formed 1 merged platoon at t=1, then bursts 1..29 = 29 platoons -> total = 30!)
  assertEqual(snap.totalDetectedCount, 30, 'Lingering old records stayed pinned and never caused duplicate detections');
});

// 11. Audit 3 Regression: Communication rejects origin/destination/departure mismatch in PLATOON_DETECTED frames
runTest('Communication service enforces PLATOON_DETECTED routing and departure consistency', () => {
  const comm = new InMemoryCorridorCommunicationService({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
  });

  // Spoofed origin in payload != sourceIntersectionId
  assertEqual(
    comm.publish(
      createCorridorMessage({
        sourceIntersectionId: 'int-01',
        destination: 'int-02',
        messageType: 'PLATOON_DETECTED',
        simulationSecond: 10,
        sequenceNumber: 1,
        payload: {
          platoonId: 'plt-spoof',
          originIntersectionId: 'int-03',
          destinationIntersectionId: 'int-02',
          linkId: 'link-int-01-to-int-02-south',
          direction: 'south',
          estimatedVehicleCount: 3,
          departureSecond: 10,
          expectedArrivalSecond: 22,
          confidenceLevel: 'high',
          confidenceScore: 0.8,
          simulationSecond: 10,
        },
      }),
      10
    ).accepted,
    false,
    'Rejects payload origin mismatch vs sourceIntersectionId'
  );

  // Mismatched destination vs payload.destinationIntersectionId
  assertEqual(
    comm.publish(
      createCorridorMessage({
        sourceIntersectionId: 'int-01',
        destination: 'int-02',
        messageType: 'PLATOON_DETECTED',
        simulationSecond: 10,
        sequenceNumber: 2,
        payload: {
          platoonId: 'plt-dest-mismatch',
          originIntersectionId: 'int-01',
          destinationIntersectionId: 'int-03',
          linkId: 'link-int-01-to-int-02-south',
          direction: 'south',
          estimatedVehicleCount: 3,
          departureSecond: 10,
          expectedArrivalSecond: 22,
          confidenceLevel: 'high',
          confidenceScore: 0.8,
          simulationSecond: 10,
        },
      }),
      10
    ).accepted,
    false,
    'Rejects payload destination mismatch vs envelope destination'
  );

  // Future departureSecond > simulationSecond
  assertEqual(
    comm.publish(
      createCorridorMessage({
        sourceIntersectionId: 'int-01',
        destination: 'int-02',
        messageType: 'PLATOON_DETECTED',
        simulationSecond: 10,
        sequenceNumber: 3,
        payload: {
          platoonId: 'plt-future-dep',
          originIntersectionId: 'int-01',
          destinationIntersectionId: 'int-02',
          linkId: 'link-int-01-to-int-02-south',
          direction: 'south',
          estimatedVehicleCount: 3,
          departureSecond: 15,
          expectedArrivalSecond: 22,
          confidenceLevel: 'high',
          confidenceScore: 0.8,
          simulationSecond: 10,
        },
      }),
      10
    ).accepted,
    false,
    'Rejects departureSecond > simulationSecond'
  );
});

console.log(`All ${passed} Stage 5.2 platoon detection & tracking tests passed.`);

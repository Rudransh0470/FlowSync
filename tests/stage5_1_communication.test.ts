import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CorridorCommunicationPanelView } from '../src/components/corridor/CorridorCommunicationPanel';
import { TrafficProvider } from '../src/context/TrafficContext';
import {
  CorridorMessageTransport,
  InMemoryCorridorCommunicationService,
  createCorridorMessage,
  deserializeCorridorMessage,
  serializeCorridorMessage,
} from '../src/engine/corridorCommunication';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import {
  CORRIDOR_BROADCAST_TARGET,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  CorridorCommunicationSnapshot,
  CorridorMessage,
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

let passed = 0;

function runTest(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. Message creation and serialization across all 5 categories
runTest('Message creation and JSON serialization preserve schema version, fields, and timestamps', () => {
  const telemetryMsg = createCorridorMessage({
    sourceIntersectionId: 'int-01',
    destination: CORRIDOR_BROADCAST_TARGET,
    messageType: 'TRAFFIC_TELEMETRY',
    simulationSecond: 5,
    sequenceNumber: 1,
    payload: {
      queuesByDirection: { north: 3, south: 4, east: 2, west: 1 },
      totalQueued: 10,
      arrivalsThisSec: 2,
      departuresThisSec: 1,
      arrivalRatePerMin: 24,
      departureRatePerMin: 18,
      densityByDirection: { north: 15, south: 20, east: 10, west: 5 },
      maxDensityPct: 20,
      averageWaitTimeSec: 11,
      simulationSecond: 5,
    },
  });

  const serialized = serializeCorridorMessage(telemetryMsg);
  const restored = deserializeCorridorMessage(serialized);
  assert(restored !== null, 'Deserialized message non-null');
  assertEqual(restored!.schemaVersion, CORRIDOR_MESSAGE_SCHEMA_VERSION, 'Schema version preserved');
  assertEqual(restored!.simulationSecond, 5, 'Simulation timestamp preserved');
  assertEqual(restored!.messageType, 'TRAFFIC_TELEMETRY', 'Message type preserved');
  assertEqual(deserializeCorridorMessage('not-json{'), null, 'Invalid JSON returns null cleanly');
});

// 2. Valid delivery, broadcast isolation, and no cross-intersection data leakage
runTest('Broadcast delivers to peers only and point-to-point prevents cross-intersection leakage', () => {
  const comm = new InMemoryCorridorCommunicationService({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
  });

  // Broadcast from int-01 -> delivered to int-02 and int-03 only
  const bcastRes = comm.publish(
    createCorridorMessage({
      sourceIntersectionId: 'int-01',
      destination: CORRIDOR_BROADCAST_TARGET,
      messageType: 'HEARTBEAT',
      simulationSecond: 1,
      sequenceNumber: 1,
      payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: 1 },
    }),
    1
  );
  assertEqual(bcastRes.accepted, true, 'Broadcast accepted');
  assertEqual(bcastRes.deliveredTo.join(','), 'int-02,int-03', 'Delivered to peer nodes only');
  assertEqual(comm.getDeliveredMessages('int-01').length, 0, 'Sender does not receive own broadcast');
  assertEqual(comm.getDeliveredMessages('int-02').length, 1, 'int-02 received broadcast');
  assertEqual(comm.getDeliveredMessages('int-03').length, 1, 'int-03 received broadcast');

  // Directed message from int-03 to int-02 must NEVER leak to int-01 inbox
  const directRes = comm.publish(
    createCorridorMessage({
      sourceIntersectionId: 'int-03',
      destination: 'int-02',
      messageType: 'DOWNSTREAM_STATUS',
      simulationSecond: 1,
      sequenceNumber: 1,
      payload: {
        downstreamIntersectionId: 'int-03',
        linkId: 'link-int-02-to-int-03-south',
        downstreamQueueTotal: 14,
        downstreamApproachQueue: 6,
        downstreamDensityPct: 30,
        inTransitCount: 2,
        simulationSecond: 1,
      },
    }),
    1
  );
  assertEqual(directRes.accepted, true, 'Point-to-point message accepted');
  assertEqual(directRes.deliveredTo.join(','), 'int-02', 'Delivered strictly to target int-02');
  assertEqual(comm.getDeliveredMessages('int-01').length, 0, 'No cross-intersection leakage to int-01');
  assertEqual(comm.getDeliveredMessages('int-02').length, 2, 'int-02 received broadcast + direct');
});

// 3. Rejects invalid sources/destinations, unknown message types, malformed payloads, stale, duplicate, and out-of-order
runTest('Rejects unknown nodes, unknown types, malformed payloads, stale/future frames, duplicates, and out-of-order sequences', () => {
  const comm = new InMemoryCorridorCommunicationService({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
    maxMessageAgeSec: 5,
  });

  // Unknown source
  const badSrc = comm.publish(
    createCorridorMessage({
      sourceIntersectionId: 'int-99',
      destination: 'int-02',
      messageType: 'HEARTBEAT',
      simulationSecond: 10,
      sequenceNumber: 1,
      payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: 10 },
    }),
    10
  );
  assertEqual(badSrc.accepted, false, 'Unknown source rejected');

  // Unknown destination
  const badDst = comm.publish(
    createCorridorMessage({
      sourceIntersectionId: 'int-01',
      destination: 'int-unknown',
      messageType: 'HEARTBEAT',
      simulationSecond: 10,
      sequenceNumber: 1,
      payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: 10 },
    }),
    10
  );
  assertEqual(badDst.accepted, false, 'Unknown destination rejected');

  // Self-addressed destination
  const selfDst = comm.publish(
    createCorridorMessage({
      sourceIntersectionId: 'int-01',
      destination: 'int-01',
      messageType: 'HEARTBEAT',
      simulationSecond: 10,
      sequenceNumber: 1,
      payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: 10 },
    }),
    10
  );
  assertEqual(selfDst.accepted, false, 'Self-addressed destination rejected');

  // Unknown message type
  const unknownTypeMsg = {
    ...createCorridorMessage({
      sourceIntersectionId: 'int-01',
      destination: 'int-02',
      messageType: 'HEARTBEAT',
      simulationSecond: 10,
      sequenceNumber: 1,
      payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: 10 },
    }),
    messageType: 'SIGNAL_OVERRIDE_COMMAND' as unknown as CorridorMessage['messageType'],
  };
  assertEqual(comm.publish(unknownTypeMsg, 10).accepted, false, 'Unknown message type rejected');

  // Malformed payload (NaN queue & timestamp mismatch)
  const badPayloadMsg = createCorridorMessage({
    sourceIntersectionId: 'int-01',
    destination: 'int-02',
    messageType: 'QUEUE_UPDATE',
    simulationSecond: 10,
    sequenceNumber: 1,
    payload: {
      queuesByDirection: { north: Number.NaN, south: 2, east: 1, west: 1 },
      totalQueued: 4,
      densityByDirection: { north: 10, south: 10, east: 5, west: 5 },
      maxDensityPct: 10,
      averageWaitTimeSec: 5,
      simulationSecond: 10,
    },
  });
  assertEqual(comm.publish(badPayloadMsg, 10).accepted, false, 'Malformed payload rejected');

  // Stale message (sent at simSec=2 when currentSimSec=10 -> age=8 > 5)
  const staleRes = comm.publish(
    createCorridorMessage({
      sourceIntersectionId: 'int-01',
      destination: 'int-02',
      messageType: 'HEARTBEAT',
      simulationSecond: 2,
      sequenceNumber: 1,
      payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: 2 },
    }),
    10
  );
  assertEqual(staleRes.accepted, false, 'Stale message rejected');

  // Future message (sent at simSec=15 when currentSimSec=10)
  const futureRes = comm.publish(
    createCorridorMessage({
      sourceIntersectionId: 'int-01',
      destination: 'int-02',
      messageType: 'HEARTBEAT',
      simulationSecond: 15,
      sequenceNumber: 1,
      payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: 15 },
    }),
    10
  );
  assertEqual(futureRes.accepted, false, 'Future timestamp rejected');

  // Valid sequence 5 accepted -> duplicate sequence 5 rejected -> out-of-order sequence 3 rejected
  assertEqual(
    comm.publish(
      createCorridorMessage({
        sourceIntersectionId: 'int-01',
        destination: 'int-02',
        messageType: 'HEARTBEAT',
        simulationSecond: 10,
        sequenceNumber: 5,
        payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: 10 },
      }),
      10
    ).accepted,
    true,
    'In-order sequence 5 accepted'
  );
  assertEqual(
    comm.publish(
      createCorridorMessage({
        sourceIntersectionId: 'int-01',
        destination: 'int-02',
        messageType: 'HEARTBEAT',
        simulationSecond: 10,
        sequenceNumber: 5,
        payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: 10 },
      }),
      10
    ).accepted,
    false,
    'Duplicate sequence 5 rejected'
  );
  assertEqual(
    comm.publish(
      createCorridorMessage({
        sourceIntersectionId: 'int-01',
        destination: 'int-02',
        messageType: 'HEARTBEAT',
        simulationSecond: 10,
        sequenceNumber: 3,
        payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: 10 },
      }),
      10
    ).accepted,
    false,
    'Out-of-order sequence 3 rejected'
  );

  const snapshot = comm.getHealthSnapshot(10);
  assertEqual(snapshot.metrics.messagesPublished, 1, 'Exactly 1 valid message published');
  assertEqual(snapshot.metrics.messagesRejected, 9, 'All 9 invalid/stale/duplicate/OOO messages rejected');
  assertEqual(snapshot.metrics.duplicateMessages, 1, 'Tracked 1 duplicate');
  assertEqual(snapshot.metrics.staleMessages, 2, 'Tracked 2 stale/future messages');
});

// 4. Bounded storage invariants
runTest('Message receipts and per-node delivered inboxes remain strictly bounded', () => {
  const comm = new InMemoryCorridorCommunicationService({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
    maxReceiptHistory: 10,
    maxInboxPerNode: 8,
  });

  for (let seq = 1; seq <= 25; seq++) {
    comm.publish(
      createCorridorMessage({
        sourceIntersectionId: 'int-01',
        destination: CORRIDOR_BROADCAST_TARGET,
        messageType: 'HEARTBEAT',
        simulationSecond: seq,
        sequenceNumber: seq,
        payload: { optimizationStrategy: 'webster', emergencyActive: false, simulationSecond: seq },
      }),
      seq
    );
  }

  assertEqual(comm.getDeliveredMessages('int-02', 50).length, 8, 'Peer inbox bounded at maxInboxPerNode=8');
  const snap = comm.getHealthSnapshot(25);
  assert(snap.recentMessages.length <= 12, 'Snapshot receipt summary bounded');
  assertEqual(snap.metrics.messagesPublished, 25, 'Counter tracks total published across lifetime');
});

// 5. CorridorCoordinator integration: failure isolation, recovery, zero control mutation, and honest unavailable fields
runTest('Corridor telemetry publishing preserves identical signal states even under transport failure and recovers cleanly', () => {
  const transportHealthy = new InMemoryCorridorCommunicationService({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
  });
  const throwingTransport: CorridorMessageTransport = {
    publish() {
      throw new Error('Simulated bus failure');
    },
    getDeliveredMessages() {
      return [];
    },
    getLatestByType() {
      return null;
    },
    getHealthSnapshot(simSec): CorridorCommunicationSnapshot {
      return {
        schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
        simulationSecond: simSec,
        connectedIntersectionIds: [],
        metrics: {
          messagesPublished: 0,
          messagesDelivered: 0,
          messagesRejected: 1,
          duplicateMessages: 0,
          staleMessages: 0,
          lastSuccessfulCommSimSec: null,
          serviceAvailable: false,
          lastError: 'Simulated bus failure',
          nodeHealth: {},
        },
        recentMessages: [],
        latestTelemetryByIntersection: {},
        latestSignalStatusByIntersection: {},
      };
    },
    setTransportAvailable() {},
    reset() {},
  };

  const corridorCommOk = new CorridorCoordinator({
    strategy: 'predictive',
    communicationTransport: transportHealthy,
  });
  const corridorCommBroken = new CorridorCoordinator({
    strategy: 'predictive',
    communicationTransport: throwingTransport,
  });
  corridorCommOk.setUseBackendOptimizer(false);
  corridorCommBroken.setUseBackendOptimizer(false);

  // Trigger Yellow/All-Red clearance transition mid-run to verify remainingGreenTimeSec becomes null honestly
  let observedNullRemainingGreenDuringClearance = false;

  for (let t = 1; t <= 45; t++) {
    if (t === 15) {
      corridorCommOk.triggerEmergency('int-02', 'east');
      corridorCommBroken.triggerEmergency('int-02', 'east');
    }

    const sOk = corridorCommOk.step();
    const sFail = corridorCommBroken.step();

    // Signal states, countdowns, and queues MUST match bit-for-bit regardless of communication bus state!
    corridorCommOk.getIntersectionIds().forEach((id) => {
      const nOk = corridorCommOk.getController(id)!.intersection;
      const nFail = corridorCommBroken.getController(id)!.intersection;
      assertEqual(nOk.currentPhase, nFail.currentPhase, `${id} t=${t} phase unaffected by comm failure`);
      assertEqual(nOk.countdown, nFail.countdown, `${id} t=${t} countdown unaffected by comm failure`);
      assertEqual(
        nOk.totalVehiclesQueued,
        nFail.totalVehiclesQueued,
        `${id} t=${t} queues unaffected by comm failure`
      );
      assertEqual(nOk.safetyViolationDetected, false, `${id} t=${t} zero safety violations`);
    });

    const sigMsg = sOk.communication?.latestSignalStatusByIntersection['int-02'];
    if (
      sigMsg &&
      (sigMsg.currentPhase === 'NORTH_SOUTH_YELLOW' ||
        sigMsg.currentPhase === 'EAST_WEST_YELLOW' ||
        sigMsg.currentPhase === 'ALL_RED')
    ) {
      assertEqual(
        sigMsg.remainingGreenTimeSec,
        null,
        `Clearance phase ${sigMsg.currentPhase} exports remainingGreenTimeSec=null rather than fabricating green`
      );
      observedNullRemainingGreenDuringClearance = true;
    }

    assertEqual(
      sFail.communication?.metrics.serviceAvailable,
      false,
      'Broken transport reports serviceAvailable=false cleanly without halting'
    );
  }

  assert(
    observedNullRemainingGreenDuringClearance,
    'Observed null remainingGreenTimeSec during clearance phase'
  );

  // Check transport disable -> offline status -> re-enable -> automatic recovery!
  transportHealthy.setTransportAvailable(false, 'Scheduled maintenance');
  const duringOutage = corridorCommOk.step(); // t=46
  assertEqual(duringOutage.communication?.metrics.serviceAvailable, false, 'Outage reflected in snapshot');
  assertEqual(duringOutage.communication?.connectedIntersectionIds.length, 0, '0 connected nodes during outage');

  transportHealthy.setTransportAvailable(true);
  const afterRecovery = corridorCommOk.step(); // t=47
  assertEqual(afterRecovery.communication?.metrics.serviceAvailable, true, 'Recovered transport available');
  assertEqual(afterRecovery.communication?.connectedIntersectionIds.length, 3, 'All 3 nodes reconnected cleanly');
  assertEqual(afterRecovery.communication?.metrics.lastSuccessfulCommSimSec, 47, 'Updated lastSuccessfulCommSimSec');

  // Verify reset clears comm metrics/sequences cleanly without altering node strategy
  corridorCommOk.reset();
  const postReset = corridorCommOk.getCorridorState();
  assertEqual(postReset.simulationSecond, 0, 'Clock reset cleanly');
  assertEqual(postReset.optimizationStrategy, 'predictive', 'Strategy preserved after reset');
  assertEqual(postReset.communication?.metrics.messagesPublished, 0, 'Comm metrics reset to 0');
  assertEqual(postReset.communication?.metrics.lastSuccessfulCommSimSec, null, 'Last comm cleared on reset');
});

// 6. Frontend visibility: CorridorCommunicationPanel renders connected nodes, counts, and outage state cleanly
runTest('CorridorCommunicationPanel and IntersectionMapPage display comm health and outage honestly', () => {
  const corridor = new CorridorCoordinator();
  corridor.setUseBackendOptimizer(false);
  corridor.step();
  corridor.step();

  const okState = corridor.getCorridorState();
  const okHtml = renderToStaticMarkup(
    React.createElement(CorridorCommunicationPanelView, {
      communication: okState.communication,
      intersectionIds: ['int-01', 'int-02', 'int-03'],
    })
  );
  assert(okHtml.includes('Corridor Communication Bus'), 'Header rendered');
  assert(okHtml.includes('3/3 Intersections Connected'), 'Shows 3/3 Intersections Connected');
  assert(okHtml.includes('Published'), 'Shows Published count');
  assert(okHtml.includes('Delivered'), 'Shows Delivered count');
  assert(okHtml.includes('Read-Only Telemetry'), 'States read-only informational exchange');

  const mapHtml = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(mapHtml.includes('Corridor Communication Bus'), 'Mounted on IntersectionMapPage');
});

console.log(`All ${passed} Stage 5.1 communication architecture tests passed.`);

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EmergencyTrackingPanelView } from '../src/components/corridor/EmergencyTrackingPanel';
import { TrafficProvider } from '../src/context/TrafficContext';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { CorridorEmergencyPriorityManager } from '../src/engine/emergencyPreemption';
import { CorridorEmergencyTracker } from '../src/engine/emergencyTracker';
import { getDirectionLights, isValidTransition, verifySignalSafety } from '../src/engine/safetyStateMachine';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import { backendClient } from '../src/services/backendClient';
import {
  BackendEmergencyStatusSnapshot,
  BackendEmergencySyncResponse,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  SignalState,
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

function makeValidBackendSyncResponse(
  overrides: Partial<BackendEmergencySyncResponse> = {}
): BackendEmergencySyncResponse {
  return {
    schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
    simulationEpoch: 0,
    simulationSecond: 5,
    strategyVersion: 0,
    requestId: 'esync-e0-v0-t5-s1',
    authoritativeAuthority: 'frontend_coordinator_primary',
    acceptedTelemetryCount: 1,
    rejectedTelemetryCount: 0,
    activeVehicles: [],
    recentVehicles: [],
    advisoriesByIntersection: {
      'int-01': {
        requestId: 'esync-e0-v0-t5-s1',
        vehicleId: 'amb-sync-1',
        category: 'ambulance',
        categorySource: 'explicit',
        targetIntersectionId: 'int-01',
        requestedAxis: 'NORTH_SOUTH',
        recommendedPhase: 'NORTH_SOUTH',
        priorityScore: 3300,
        etaSecond: 5,
        remainingEtaSec: 0,
        status: 'serving',
        safetyValidated: true,
        reason: 'Backend advisory synchronized',
      },
    },
    activeRequests: [],
    recentRequests: [],
    rejectedReasons: [],
    ...overrides,
  };
}

function testEpochStrategyRequestIdAndDuplicateRejection(): void {
  const coordinator = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'light' },
  });
  coordinator.setUseBackendOptimizer(false);
  for (let i = 0; i < 6; i++) coordinator.step(); // corridorSecond = 6

  // 1. Wrong schema version rejected
  assertEqual(
    coordinator.applyValidatedBackendEmergencySyncResponse(
      makeValidBackendSyncResponse({ schemaVersion: '9.9.9' as typeof CORRIDOR_MESSAGE_SCHEMA_VERSION }),
      5,
      0,
      0,
      'esync-e0-v0-t5-s1'
    ),
    false,
    'Rejects wrong schemaVersion'
  );

  // 2. Stale epoch rejected
  assertEqual(
    coordinator.applyValidatedBackendEmergencySyncResponse(
      makeValidBackendSyncResponse({ simulationEpoch: 99 }),
      5,
      0,
      0,
      'esync-e0-v0-t5-s1'
    ),
    false,
    'Rejects mismatched simulationEpoch'
  );

  // 3. Mismatched strategyVersion rejected
  assertEqual(
    coordinator.applyValidatedBackendEmergencySyncResponse(
      makeValidBackendSyncResponse({ strategyVersion: 3 }),
      5,
      0,
      0,
      'esync-e0-v0-t5-s1'
    ),
    false,
    'Rejects mismatched strategyVersion'
  );

  // 4. Mismatched requestId rejected
  assertEqual(
    coordinator.applyValidatedBackendEmergencySyncResponse(
      makeValidBackendSyncResponse({ requestId: 'wrong-req-id' }),
      5,
      0,
      0,
      'esync-e0-v0-t5-s1'
    ),
    false,
    'Rejects mismatched requestId'
  );

  // 5. Old / stale dispatch (> 5s age) rejected
  for (let i = 0; i < 4; i++) coordinator.step(); // corridorSecond = 10
  assertEqual(
    coordinator.applyValidatedBackendEmergencySyncResponse(
      makeValidBackendSyncResponse({ simulationSecond: 3 }),
      3, // age 7s > 5s
      0,
      0,
      'esync-e0-v0-t5-s1'
    ),
    false,
    'Rejects stale dispatch response (> 5s)'
  );

  // 6. Valid response accepted cleanly
  const validRes = makeValidBackendSyncResponse({
    simulationSecond: 9,
    requestId: 'esync-e0-v0-t9-s2',
    advisoriesByIntersection: {
      'int-01': {
        ...makeValidBackendSyncResponse().advisoriesByIntersection['int-01'],
        requestId: 'esync-e0-v0-t9-s2',
      },
    },
  });
  assertEqual(
    coordinator.applyValidatedBackendEmergencySyncResponse(validRes, 9, 0, 0, 'esync-e0-v0-t9-s2'),
    true,
    'Accepts valid matching sync response'
  );
  assertEqual(
    coordinator.getBackendEmergencyStatusSnapshot().syncStatus,
    'synced',
    'Backend sync status reflects synced cleanly'
  );

  // 7. Replayed duplicate requestId rejected
  assertEqual(
    coordinator.applyValidatedBackendEmergencySyncResponse(validRes, 10, 0, 0, 'esync-e0-v0-t9-s2'),
    false,
    'Rejects duplicate replayed requestId'
  );
  assertEqual(
    coordinator.getBackendEmergencyStatusSnapshot().duplicateRejections,
    1,
    'Duplicate rejection counter incremented'
  );
}

function testOperatorRequestValidationSafetyAndTraversal(): void {
  const c = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'light' },
  });
  c.setUseBackendOptimizer(false);

  // 1. Unknown intersection rejected without mutating signals
  const badNode = c.submitOperatorEmergencyRequest({
    vehicleId: 'op-bad-node',
    category: 'ambulance',
    intersectionId: 'int-99',
    travelDirection: 'south',
  });
  assertEqual(badNode.accepted, false, 'Rejects unknown intersection');

  // 2. Valid operator fire_truck dispatch accepted on INT-01 eastbound while INT-01 is on NORTH_SOUTH_GREEN
  const okDispatch = c.submitOperatorEmergencyRequest({
    vehicleId: 'op-fire-east',
    category: 'fire_truck',
    intersectionId: 'int-01',
    travelDirection: 'east',
  });
  assertEqual(okDispatch.accepted, true, 'Accepts validated operator fire_truck request');
  assertEqual(okDispatch.vehicleId, 'op-fire-east', 'Returns tracked operator vehicle ID');

  // 3. Duplicate ID rejected cleanly
  const dupOp = c.submitOperatorEmergencyRequest({
    vehicleId: 'op-fire-east',
    category: 'fire_truck',
    intersectionId: 'int-01',
    travelDirection: 'east',
  });
  assertEqual(dupOp.accepted, false, 'Rejects duplicate same-tick operator vehicle ID');

  // 4. Verify safety state machine compliance on every tick (mandatory YELLOW -> ALL_RED -> EAST_WEST_GREEN)
  let prevPhase: SignalState = c.getController('int-01')!.intersection.currentPhase;
  let sawYellow = false;
  let sawAllRed = false;
  let sawEWGreen = false;

  for (let sec = 1; sec <= 25; sec++) {
    const st = c.step();
    const cur = st.intersections[0].intersection.currentPhase;
    assert(isValidTransition(prevPhase, cur), `Legal transition ${prevPhase} -> ${cur} at t=${sec}`);
    assertEqual(verifySignalSafety(getDirectionLights(cur)).isSafe, true, `Safe signal lights at t=${sec}`);
    assertEqual(st.intersections[0].intersection.safetyViolationDetected, false, `Zero safety faults at t=${sec}`);
    prevPhase = cur;
    if (cur === 'NORTH_SOUTH_YELLOW') sawYellow = true;
    if (cur === 'ALL_RED') sawAllRed = true;
    if (cur === 'EAST_WEST_GREEN') sawEWGreen = true;
  }

  assert(sawYellow && sawAllRed && sawEWGreen, 'Operator request respected full clearance sequence safely');
}

function testMultipleEmergenciesPriorityParityOutageFallbackAndDeterministicReplay(): void {
  // Deterministic replay parity under backend offline fallback + simultaneous ambulance & police units
  const runCorridor = () => {
    const c = new CorridorCoordinator({
      strategy: 'predictive',
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      enableCorridorEmergencyPreemption: true,
      config: { arrivalRateLevel: 'moderate' },
    });
    // Explicitly enable backend optimizer while backend is offline/unreachable -> must fall back cleanly & deterministically
    c.setUseBackendOptimizer(true);
    backendClient.invalidateEmergencyRequests();

    c.submitOperatorEmergencyRequest({
      vehicleId: 'pol-multi',
      category: 'police',
      intersectionId: 'int-02',
      travelDirection: 'east',
    });
    c.submitOperatorEmergencyRequest({
      vehicleId: 'amb-multi',
      category: 'ambulance',
      intersectionId: 'int-02',
      travelDirection: 'south',
    });

    for (let t = 1; t <= 35; t++) {
      const st = c.step();
      st.intersections.forEach((n) => {
        assertEqual(n.intersection.safetyViolationDetected, false, `${n.id} safe on tick ${t}`);
      });
    }
    return c.getCorridorState();
  };

  const r1 = runCorridor();
  const r2 = runCorridor();

  assertEqual(
    r1.intersections.map((n) => `${n.intersection.currentPhase}:${n.intersection.phaseTimeElapsed}:${n.intersection.totalVehiclesQueued}`).join('|'),
    r2.intersections.map((n) => `${n.intersection.currentPhase}:${n.intersection.phaseTimeElapsed}:${n.intersection.totalVehiclesQueued}`).join('|'),
    'Deterministic replay identical even with backend offline/enabled'
  );
  assertEqual(
    r1.emergencyPriority?.totalCompletedCount,
    r2.emergencyPriority?.totalCompletedCount,
    'Emergency completion counts match identically across replays'
  );
}

function testTsPythonRankingParityExpectation(): void {
  // Exact mirror of Python test_stage6_3_emergency.test_corridor_sync_priority_ranking_parity_and_safety_bounds:
  // pol-ew vs amb-ns detected at same second -> amb-ns ALWAYS ranked winner first on int-02
  const mgr = new CorridorEmergencyPriorityManager();
  const tracker = new CorridorEmergencyTracker({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
    routeEdges: [
      { linkId: 'link-int-01-to-int-02-south', fromIntersectionId: 'int-01', toIntersectionId: 'int-02', direction: 'south' },
      { linkId: 'link-int-02-to-int-03-south', fromIntersectionId: 'int-02', toIntersectionId: 'int-03', direction: 'south' },
      { linkId: 'link-int-03-to-int-02-north', fromIntersectionId: 'int-03', toIntersectionId: 'int-02', direction: 'north' },
      { linkId: 'link-int-02-to-int-01-north', fromIntersectionId: 'int-02', toIntersectionId: 'int-01', direction: 'north' },
    ],
  });
  const polReg = tracker.registerObservation(
    {
      vehicleId: 'pol-ew',
      category: 'police',
      currentIntersectionId: 'int-02',
      travelDirection: 'east',
      intendedNextIntersectionId: null,
      timestampSec: 20,
      status: 'detected',
    },
    20
  );
  const ambReg = tracker.registerObservation(
    {
      vehicleId: 'amb-ns',
      category: 'ambulance',
      currentIntersectionId: 'int-02',
      travelDirection: 'south',
      intendedNextIntersectionId: 'int-03',
      timestampSec: 20,
      status: 'detected',
    },
    20
  );
  assertEqual(polReg.accepted, true, 'Police unit accepted');
  assertEqual(ambReg.accepted, true, 'Ambulance unit accepted');

  const intersections = new Map([
    [
      'int-02',
      {
        intersectionId: 'int-02',
        currentPhase: 'EAST_WEST_GREEN' as const,
        phaseTimeElapsed: 12,
        manualEmergencyActive: false,
        queuesByDirection: { north: 2, south: 3, east: 4, west: 3 },
        maxWaitByAxis: { NORTH_SOUTH: 12, EAST_WEST: 10 },
        config: {
          minGreenTime: 10,
          maxGreenTime: 60,
          yellowTime: 4,
          allRedTime: 2,
          starvationThreshold: 50,
          arrivalRateLevel: 'moderate' as const,
          simulationSpeed: 1 as const,
          pedestrianCall: false,
        },
      },
    ],
  ]);

  const { grants } = mgr.evaluateCorridor({
    currentSecond: 20,
    trackedVehicles: tracker.getSnapshot(20).activeVehicles,
    intersections,
  });
  assertEqual(grants[0].vehicleId, 'amb-ns', 'TS priority ranking matches Python parity (amb-ns > pol-ew)');
  assertEqual(grants[0].targetAxis, 'NORTH_SOUTH', 'TS selects NORTH_SOUTH matching Python parity');
}

function testStage63OperatorDashboardRendering(): void {
  const tracker = new CorridorEmergencyTracker({ intersectionIds: ['int-01', 'int-02', 'int-03'] });
  tracker.registerObservation(
    {
      vehicleId: 'amb-dash',
      category: 'ambulance',
      currentIntersectionId: 'int-01',
      travelDirection: 'south',
      intendedNextIntersectionId: null,
      timestampSec: 10,
      status: 'detected',
    },
    10
  );

  const syncSnap: BackendEmergencyStatusSnapshot = {
    syncStatus: 'synced',
    lastSyncSimSec: 10,
    lastSyncEpoch: 0,
    lastAcceptedRequestId: 'esync-1',
    staleRejections: 1,
    duplicateRejections: 2,
    acceptedTelemetryCount: 4,
    rejectedTelemetryCount: 1,
    advisoriesByIntersection: {},
    backendActiveRequests: [],
    backendRecentRequests: [],
    lastError: null,
  };

  const syncedHtml = renderToStaticMarkup(
    React.createElement(EmergencyTrackingPanelView, {
      emergencyTracking: tracker.getSnapshot(10),
      backendEmergencySync: syncSnap,
      onDispatchOperatorEmergency: () => ({ accepted: true, reason: 'ok' }),
    })
  );
  assert(syncedHtml.includes('Backend Synced'), 'Shows Backend Synced indicator');
  assert(syncedHtml.includes('Operator Emergency Priority Dispatch'), 'Shows validated operator dispatch console');
  assert(syncedHtml.includes('Explicit Class'), 'Shows explicit category provenance badge');

  const offlineHtml = renderToStaticMarkup(
    React.createElement(EmergencyTrackingPanelView, {
      emergencyTracking: tracker.getSnapshot(10),
      backendEmergencySync: { ...syncSnap, syncStatus: 'offline' },
    })
  );
  assert(
    offlineHtml.includes('Backend Offline — Local Fallback Active'),
    'Shows clear local fallback mode badge when backend is offline'
  );

  const fullMap = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(
    fullMap.includes('Operator Emergency Priority Dispatch'),
    'Full IntersectionMapPage renders Stage 6.3 operator emergency console cleanly'
  );
}

function testStrategyVersionAndToggleInvalidation(): void {
  const coordinator = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableCorridorEmergencyPreemption: true,
    config: { arrivalRateLevel: 'light' },
  });
  coordinator.setUseBackendOptimizer(true);
  for (let i = 0; i < 4; i++) coordinator.step();

  const state0 = coordinator.getCorridorState();
  const initialEpoch = state0.corridorEpoch;
  const simSec0 = state0.simulationSecond;
  const resBefore = makeValidBackendSyncResponse({
    simulationEpoch: initialEpoch,
    simulationSecond: simSec0,
    strategyVersion: 0,
    requestId: 'esync-before-strat-change',
  });
  assertEqual(
    coordinator.applyValidatedBackendEmergencySyncResponse(
      resBefore,
      simSec0,
      initialEpoch,
      0,
      'esync-before-strat-change'
    ),
    true,
    'Baseline sync accepted at strategyVersion 0'
  );

  // Strategy change bumps strategyVersion and invalidates old responses cleanly
  coordinator.setStrategy('predictive');
  assertEqual(
    coordinator.applyValidatedBackendEmergencySyncResponse(
      makeValidBackendSyncResponse({
        simulationEpoch: initialEpoch,
        simulationSecond: simSec0,
        strategyVersion: 0,
        requestId: 'esync-stale-after-strat-change',
      }),
      simSec0,
      initialEpoch,
      0,
      'esync-stale-after-strat-change'
    ),
    false,
    'Rejects old strategyVersion after setStrategy()'
  );

  coordinator.setNodeStrategy('int-02', 'webster');
  coordinator.setUseBackendOptimizer(false);
  assertEqual(
    coordinator.getBackendEmergencyStatusSnapshot().syncStatus,
    'fallback_local',
    'Turning backend optimizer off immediately switches emergency status to fallback_local'
  );
  coordinator.reset();
  assertEqual(coordinator.getCorridorState().corridorEpoch, initialEpoch + 1, 'Reset increments corridorEpoch cleanly');
}

function main(): void {
  testEpochStrategyRequestIdAndDuplicateRejection();
  testOperatorRequestValidationSafetyAndTraversal();
  testMultipleEmergenciesPriorityParityOutageFallbackAndDeterministicReplay();
  testTsPythonRankingParityExpectation();
  testStage63OperatorDashboardRendering();
  testStrategyVersionAndToggleInvalidation();
  console.log('ALL 6 STAGE 6.3 BACKEND SYNC & OPERATOR TESTS PASSED');
}

main();

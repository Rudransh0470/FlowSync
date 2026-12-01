import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DownstreamCongestionPanelView } from '../src/components/corridor/DownstreamCongestionPanel';
import { GreenWaveSyncPanelView } from '../src/components/corridor/GreenWaveSyncPanel';
import { TrafficProvider } from '../src/context/TrafficContext';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import {
  DestinationCoordinationContext,
  GreenWaveCoordinator,
} from '../src/engine/greenWaveCoordinator';
import { IntersectionController } from '../src/engine/intersectionController';
import { verifySignalSafety } from '../src/engine/safetyStateMachine';
import {
  CorridorSpillbackMonitor,
  DEFAULT_SPILLBACK_CONFIG,
  SpillbackLinkInput,
  evaluateDownstreamLinkCapacity,
} from '../src/engine/spillbackProtection';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import {
  CorridorGreenWaveSyncSummary,
  CorridorTransitRecord,
  DownstreamLinkCapacityEstimate,
  GreenWaveConfig,
  TrackedPlatoon,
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

function makeTransitRecord(
  vehicleId: string,
  originIntersectionId = 'int-01',
  destinationIntersectionId = 'int-02',
  expectedArrivalSecond = 16
): CorridorTransitRecord {
  return {
    vehicleId,
    originIntersectionId,
    destinationIntersectionId,
    departureDirection: 'south',
    arrivalDirection: 'south',
    entrySecond: 8,
    expectedArrivalSecond,
    isEmergency: false,
    mode: 'adaptive',
    vehicle: {
      id: vehicleId,
      direction: 'south',
      entryTime: 8,
      entrySecond: 8,
      position: 50,
      speed: 12.5,
      hasDeparted: false,
      type: 'car',
      color: '#527C65',
    } as unknown as CorridorTransitRecord['vehicle'],
  };
}

function makeLinkInput(overrides: Partial<SpillbackLinkInput> = {}): SpillbackLinkInput {
  return {
    linkId: 'link-int-01-to-int-02-south',
    originIntersectionId: 'int-01',
    destinationIntersectionId: 'int-02',
    direction: 'south',
    measuredQueueVehicles: 6,
    measuredDensityPct: 30,
    measuredOpposingQueueVehicles: 4,
    measuredActivePhase: 'EAST_WEST_GREEN',
    measuredPhaseCountdownSec: 12,
    telemetryTimestampSec: 10,
    inTransitRecords: [],
    approachingPlatoons: [],
    ...overrides,
  };
}

function makePlatoon(overrides: Partial<TrackedPlatoon> = {}): TrackedPlatoon {
  return {
    platoonId: 'plt-int-01-to-int-02-south-t10-p1',
    originIntersectionId: 'int-01',
    destinationIntersectionId: 'int-02',
    linkId: 'link-int-01-to-int-02-south',
    direction: 'south',
    vehicleIds: ['v1', 'v2', 'v3', 'v4'],
    estimatedVehicleCount: 4,
    arrivedVehicleCount: 0,
    firstDepartureSecond: 8,
    lastDepartureSecond: 10,
    expectedArrivalSecond: 18,
    minExpectedArrivalSecond: 17,
    maxExpectedArrivalSecond: 19,
    estimatedTravelTimeSec: 10,
    remainingTravelTimeSec: 6,
    status: 'approaching',
    confidenceLevel: 'high',
    confidenceScore: 0.85,
    hasEmergency: false,
    lastUpdatedSecond: 10,
    ...overrides,
  };
}

function makeDestContext(overrides: Partial<DestinationCoordinationContext> = {}): DestinationCoordinationContext {
  return {
    intersectionId: 'int-02',
    strategy: 'webster',
    currentPhase: 'EAST_WEST_GREEN',
    phaseTimeElapsed: 12,
    emergencyActive: false,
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
    queuesByDirection: { north: 4, south: 6, east: 2, west: 2 },
    densityByDirection: { north: 20, south: 30, east: 10, west: 10 },
    maxWaitByAxis: { NORTH_SOUTH: 15, EAST_WEST: 10 },
    ...overrides,
  };
}

const DEFAULT_GW_CFG: GreenWaveConfig = {
  enabled: true,
  progressionSpeedMps: 12.5,
  platoonDetectionWindowSec: 8,
  minPlatoonSize: 2,
  maxGreenWaveBonus: 24,
  spillbackDensityThreshold: 85,
  minDownstreamCapacityPct: 15,
};

function testCapacityCalculationAndMeasuredVsEstimated(): void {
  const est = evaluateDownstreamLinkCapacity({
    input: makeLinkInput({
      measuredQueueVehicles: 8,
      measuredDensityPct: 40,
      inTransitRecords: [makeTransitRecord('v1', 'int-01', 'int-02', 16)],
      approachingPlatoons: [makePlatoon({ vehicleIds: ['v1', 'v2', 'v3'], estimatedVehicleCount: 3 })],
    }),
    currentSecond: 10,
  });

  // Measured values preserved accurately
  assertEqual(est.measuredQueueVehicles, 8, 'Measured queue must preserve raw telemetry count');
  assertEqual(est.measuredDensityPct, 40, 'Measured density must preserve raw telemetry density');
  assert(est.telemetryFresh, 'Telemetry at age 0s must be fresh');
  // Estimated values deduplicate v1 across inTransitRecords & platoon => 3 unique arriving vehicles
  assertEqual(est.estimatedArrivingVehicles, 3, 'Duplicate arriving IDs across transit & platoon must be deduplicated');
  assertEqual(est.nominalCapacityVehicles, 20, 'Nominal capacity matches FlowSync 20-vehicle link limit');
  assertEqual(est.projectedOccupancyVehicles, 11, 'Projected occupancy should add deduplicated arrivals (8 + 3 - 0)');
  assertEqual(est.availableCapacityVehicles, 12, 'Available current capacity should equal 20 - 8');
  assertEqual(est.capacityStatus, 'AVAILABLE', '55% projected occupancy should be AVAILABLE');
  assertEqual(est.spillbackRisk, 'NONE', '55% projected occupancy should have NONE spillback risk');

  // Audit 5 check: Already-delivered platoon members present in measuredQueueVehicles must NEVER be double-counted
  const partialArrivalEst = evaluateDownstreamLinkCapacity({
    input: makeLinkInput({
      measuredQueueVehicles: 8,
      measuredDensityPct: 40,
      deliveredVehicleIds: new Set(['v1', 'v2']),
      inTransitRecords: [makeTransitRecord('v3', 'int-01', 'int-02', 15)],
      approachingPlatoons: [
        makePlatoon({
          vehicleIds: ['v1', 'v2', 'v3', 'v4'],
          estimatedVehicleCount: 4,
          arrivedVehicleCount: 2,
          remainingTravelTimeSec: 5,
        }),
      ],
    }),
    currentSecond: 10,
  });
  assertEqual(
    partialArrivalEst.estimatedArrivingVehicles,
    2,
    'Already-delivered platoon vehicles (v1, v2) must not be double-counted with measured queue'
  );
  assertEqual(
    partialArrivalEst.projectedOccupancyVehicles,
    10,
    'Only undelivered vehicles (v3, v4) add to projected downstream occupancy (8 + 2)'
  );
}

function testLowVsHighCongestionAndGreenWaveGating(): void {
  const gw = new GreenWaveCoordinator();
  const platoon = makePlatoon();

  // 1. Low congestion -> granted/applied
  const lowEstimate = evaluateDownstreamLinkCapacity({
    input: makeLinkInput({ measuredQueueVehicles: 4, measuredDensityPct: 20 }),
    currentSecond: 10,
  });
  assertEqual(lowEstimate.capacityStatus, 'AVAILABLE', 'Low queue should yield AVAILABLE status');

  const assessmentsLow = new Map<string, DownstreamLinkCapacityEstimate>([
    [lowEstimate.linkId, lowEstimate],
  ]);

  const resAllow = gw.evaluateCorridor({
    currentSecond: 12,
    greenWaveEnabled: true,
    greenWaveConfig: DEFAULT_GW_CFG,
    communicationHealthy: true,
    activePlatoons: [platoon],
    destinations: new Map([
      [
        'int-02',
        makeDestContext({
          queuesByDirection: { north: 2, south: 4, east: 2, west: 2 },
          densityByDirection: { north: 10, south: 20, east: 10, west: 10 },
        }),
      ],
    ]),
    spillbackAssessments: assessmentsLow,
    enableSpillbackProtection: true,
  });

  assertEqual(resAllow.grants.length, 1, 'Expected 1 grant on low congestion');
  assertEqual(resAllow.grants[0].status, 'pending', 'Low congestion grant starts pending until controller confirmation');
  gw.recordControllerOutcome(resAllow.grants[0].recommendationId, true, 'Applied on int-02');
  assertEqual(
    gw.getStats(12).activeRecommendations[0].status,
    'applied',
    'Controller confirmation transitions low congestion grant to applied'
  );

  // 2. High congestion downstream -> rejected_congestion
  const gw2 = new GreenWaveCoordinator();
  const highEstimate = evaluateDownstreamLinkCapacity({
    input: makeLinkInput({
      measuredQueueVehicles: 16,
      measuredDensityPct: 80,
      approachingPlatoons: [platoon],
    }),
    currentSecond: 10,
  });
  assertEqual(highEstimate.capacityStatus, 'SATURATED', '16 queued + 4 arriving >= 85% threshold must be SATURATED');
  assert(highEstimate.spillbackPredicted, 'High occupancy + arriving platoon must trigger spillbackPredicted');

  const assessmentsHigh = new Map<string, DownstreamLinkCapacityEstimate>([
    [highEstimate.linkId, highEstimate],
  ]);

  const resBlock = gw2.evaluateCorridor({
    currentSecond: 12,
    greenWaveEnabled: true,
    greenWaveConfig: DEFAULT_GW_CFG,
    communicationHealthy: true,
    activePlatoons: [platoon],
    destinations: new Map([
      [
        'int-02',
        makeDestContext({
          queuesByDirection: { north: 6, south: 16, east: 2, west: 2 },
          densityByDirection: { north: 30, south: 80, east: 10, west: 10 },
        }),
      ],
    ]),
    spillbackAssessments: assessmentsHigh,
    enableSpillbackProtection: true,
  });

  assertEqual(resBlock.grants.length, 0, 'Saturated downstream link must withhold active controller advisory');
  const summaryBlock = gw2.getStats(12);
  assertEqual(
    summaryBlock.totalRejectedCongestion,
    1,
    'Summary must count rejected_congestion recommendation cleanly'
  );
  assertEqual(
    summaryBlock.recentRecommendations[0].status,
    'rejected_congestion',
    'History item must record rejected_congestion distinct from policy/safety rejection'
  );
}

function testMultipleApproachingPlatoonsPreventOverflow(): void {
  const plt1 = makePlatoon({
    platoonId: 'plt-1',
    vehicleIds: ['a1', 'a2', 'a3', 'a4'],
    estimatedVehicleCount: 4,
    remainingTravelTimeSec: 4,
  });
  const plt2 = makePlatoon({
    platoonId: 'plt-2',
    vehicleIds: ['b1', 'b2', 'b3', 'b4'],
    estimatedVehicleCount: 4,
    remainingTravelTimeSec: 8,
  });

  // Current queue alone is 10 (50%, healthy in isolation), but 2 approaching platoons add 8 -> 18/20 (90% >= 85%)
  const est = evaluateDownstreamLinkCapacity({
    input: makeLinkInput({
      measuredQueueVehicles: 10,
      measuredDensityPct: 50,
      approachingPlatoons: [plt1, plt2],
    }),
    currentSecond: 10,
  });

  assertEqual(est.estimatedArrivingVehicles, 8, 'Both platoons within horizon must sum into arriving load');
  assertEqual(est.projectedOccupancyPct, 90, '10 queued + 8 arriving on 20 cap = 90% projected occupancy');
  assertEqual(est.capacityStatus, 'SATURATED', 'Multiple platoons pushing occupancy >= 85% must block upstream release');
}

function testHysteresisRecoveryAndPendingRecoveryState(): void {
  const monitor = new CorridorSpillbackMonitor();

  // T=10: 17 queued + 2 arriving = 19/20 (95% >= 85%) -> SATURATED
  const map1 = monitor.evaluateCorridorLinks({
    currentSecond: 10,
    protectionEnabled: true,
    inputs: [
      makeLinkInput({
        telemetryTimestampSec: 10,
        measuredQueueVehicles: 17,
        measuredDensityPct: 85,
        approachingPlatoons: [makePlatoon({ vehicleIds: ['v1', 'v2'], estimatedVehicleCount: 2, remainingTravelTimeSec: 5 })],
      }),
    ],
  });
  assertEqual(map1.get('link-int-01-to-int-02-south')!.capacityStatus, 'SATURATED', 'Step 1 should enter SATURATED');

  // T=14: Queue drains slightly to 14 + 2 arriving = 16/20 (80% -> between recovery 75% and block 85%) -> RECOVERING
  const map2 = monitor.evaluateCorridorLinks({
    currentSecond: 14,
    protectionEnabled: true,
    inputs: [
      makeLinkInput({
        telemetryTimestampSec: 14,
        measuredQueueVehicles: 14,
        measuredDensityPct: 70,
        approachingPlatoons: [makePlatoon({ vehicleIds: ['v1', 'v2'], estimatedVehicleCount: 2, remainingTravelTimeSec: 4 })],
      }),
    ],
  });
  const estRecovering = map2.get('link-int-01-to-int-02-south')!;
  assertEqual(estRecovering.capacityStatus, 'RECOVERING', 'Hysteresis band (75% < 80% < 85%) must stay RECOVERING');
  assert(estRecovering.recoveringFromSpillback, 'recoveringFromSpillback flag must be true');

  const gw = new GreenWaveCoordinator();
  const resRecover = gw.evaluateCorridor({
    currentSecond: 14,
    greenWaveEnabled: true,
    greenWaveConfig: DEFAULT_GW_CFG,
    communicationHealthy: true,
    activePlatoons: [makePlatoon({ vehicleIds: ['v1', 'v2'], estimatedVehicleCount: 2, remainingTravelTimeSec: 4 })],
    destinations: new Map([['int-02', makeDestContext({ queuesByDirection: { north: 2, south: 14, east: 2, west: 2 }, densityByDirection: { north: 10, south: 70, east: 10, west: 10 } })]]),
    spillbackAssessments: map2,
    enableSpillbackProtection: true,
  });
  const summaryRecover = gw.getStats(14);
  assertEqual(summaryRecover.totalPendingRecovery, 1, 'RECOVERING link must record pending_recovery status');
  assertEqual(summaryRecover.recentRecommendations[0].status, 'pending_recovery', 'Must emit pending_recovery');

  // T=18: Queue drains further to 11 + 2 arriving = 13/20 (65% <= 75% recovery threshold) -> unlocks CONSTRAINED
  const map3 = monitor.evaluateCorridorLinks({
    currentSecond: 18,
    protectionEnabled: true,
    inputs: [
      makeLinkInput({
        telemetryTimestampSec: 18,
        measuredQueueVehicles: 11,
        measuredDensityPct: 55,
        approachingPlatoons: [makePlatoon({ vehicleIds: ['v1', 'v2'], estimatedVehicleCount: 2, remainingTravelTimeSec: 4 })],
      }),
    ],
  });
  assertEqual(map3.get('link-int-01-to-int-02-south')!.capacityStatus, 'CONSTRAINED', 'Below 75% recovery unlocks CONSTRAINED');
  assert(!map3.get('link-int-01-to-int-02-south')!.recoveringFromSpillback, 'Hysteresis lock released once <= 75%');

  // T=20: Queue drains to 8 + 2 arriving = 10/20 (50% < 65% warning threshold) -> AVAILABLE
  const map4 = monitor.evaluateCorridorLinks({
    currentSecond: 20,
    protectionEnabled: true,
    inputs: [
      makeLinkInput({
        telemetryTimestampSec: 20,
        measuredQueueVehicles: 8,
        measuredDensityPct: 40,
        approachingPlatoons: [makePlatoon({ vehicleIds: ['v1', 'v2'], estimatedVehicleCount: 2, remainingTravelTimeSec: 4 })],
      }),
    ],
  });
  assertEqual(map4.get('link-int-01-to-int-02-south')!.capacityStatus, 'AVAILABLE', 'Below 65% warning reaches AVAILABLE');
}

function testMissingOrStaleTelemetryAndCommOutageFallback(): void {
  // Missing / stale telemetry
  const staleEst = evaluateDownstreamLinkCapacity({
    input: makeLinkInput({
      measuredQueueVehicles: 18,
      telemetryTimestampSec: 1,
    }),
    currentSecond: 15, // age 14s > 5s maxTelemetryAgeSec
  });

  assert(!staleEst.telemetryFresh, '14s old telemetry must be flagged stale');
  assertEqual(staleEst.measuredQueueVehicles, null, 'Stale telemetry must expose null measuredQueueVehicles');
  assertEqual(staleEst.capacityStatus, 'UNAVAILABLE', 'Stale telemetry must degrade cleanly to UNAVAILABLE');
  assertEqual(staleEst.spillbackRisk, 'UNKNOWN', 'Stale telemetry risk must be UNKNOWN');

  // Comm outage in CorridorCoordinator forces autonomous safe operation without crashes
  const coordinator = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    config: { arrivalRateLevel: 'moderate' },
  });
  coordinator.setUseBackendOptimizer(false);

  for (let i = 0; i < 6; i++) coordinator.step();
  coordinator.getCommunicationService().setTransportAvailable(false, 'Simulated network partition');
  for (let i = 0; i < 12; i++) coordinator.step();

  const state = coordinator.getCorridorState();
  const est = state.spillbackSummary?.linkEstimates.find((l) => l.destinationIntersectionId === 'int-02');
  assert(est !== undefined, 'Expected link estimate targeting int-02');
  assert(!est!.telemetryFresh || est!.capacityStatus === 'UNAVAILABLE', 'Comm outage must mark downstream telemetry stale/unavailable cleanly');
  coordinator.getIntersectionIds().forEach((id) => {
    assertEqual(coordinator.getController(id)?.intersection.safetyViolationDetected, false, `${id} zero safety faults on comm outage`);
  });
}

function testMutualCircularWaitDeadlockPrevention(): void {
  const monitor = new CorridorSpillbackMonitor();

  // Both int-01->int-02 (south) and int-02->int-01 (north) saturated simultaneously
  const map = monitor.evaluateCorridorLinks({
    currentSecond: 20,
    protectionEnabled: true,
    inputs: [
      makeLinkInput({
        linkId: 'link-int-01-to-int-02-south',
        originIntersectionId: 'int-01',
        destinationIntersectionId: 'int-02',
        direction: 'south',
        measuredQueueVehicles: 19,
        measuredDensityPct: 95,
        telemetryTimestampSec: 20,
      }),
      makeLinkInput({
        linkId: 'link-int-02-to-int-01-north',
        originIntersectionId: 'int-02',
        destinationIntersectionId: 'int-01',
        direction: 'north',
        measuredQueueVehicles: 19,
        measuredDensityPct: 95,
        telemetryTimestampSec: 20,
      }),
    ],
  });

  const a = map.get('link-int-01-to-int-02-south')!;
  const b = map.get('link-int-02-to-int-01-north')!;
  assert(a.circularWaitDetected && b.circularWaitDetected, 'Bidirectional saturation must detect mutual circular wait');
  assert(
    monitor.getSnapshot(true).circularWaitPreventionCount >= 1,
    'Monitor must record circular-wait deadlock prevention'
  );
  assert(
    a.decisionReason.includes('Circular-wait guard: local discharge stays autonomous') &&
      b.decisionReason.includes('Circular-wait guard: local discharge stays autonomous'),
    'Circular-wait guard must explicitly keep local signal discharge autonomous without deadlocking'
  );

  // Verify live CorridorCoordinator continues servicing & discharging both saturated directions under mutual hold
  const coordinator = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    config: { arrivalRateLevel: 'rush_hour' },
  });
  coordinator.setUseBackendOptimizer(false);
  const c01 = coordinator.getController('int-01')!;
  const c02 = coordinator.getController('int-02')!;
  for (let i = 0; i < 18; i++) {
    c01.receiveTransferredVehicles(
      'north',
      [{ id: `cw1-${i}`, direction: 'north', entrySecond: 0, type: 'car' }],
      'adaptive'
    );
    c02.receiveTransferredVehicles(
      'south',
      [{ id: `cw2-${i}`, direction: 'south', entrySecond: 0, type: 'car' }],
      'adaptive'
    );
  }
  const initialServed = coordinator.getCorridorState().totalVehiclesServed;
  for (let sec = 1; sec <= 25; sec++) {
    coordinator.step();
  }
  const afterState = coordinator.getCorridorState();
  assert(
    afterState.totalVehiclesServed > initialServed,
    'Intersections under reciprocal saturation must still discharge locally without circular-waiting deadlock'
  );
  assert(
    (afterState.spillbackSummary?.circularWaitPreventionCount ?? 0) >= 1,
    'Live corridor coordinator must detect & log circular-wait guard on reciprocal saturation'
  );
}

function testEmergencyAndStarvationSafetyInvariance(): void {
  const gw = new GreenWaveCoordinator();
  const emergencyPlatoon = makePlatoon({
    platoonId: 'plt-emergency',
    hasEmergency: true,
    remainingTravelTimeSec: 3,
  });

  // Even when downstream estimate reports SATURATED, emergency platoon is NOT rejected_congestion
  const saturatedMap = new Map<string, DownstreamLinkCapacityEstimate>([
    [
      'link-int-01-to-int-02-south',
      evaluateDownstreamLinkCapacity({
        input: makeLinkInput({ measuredQueueVehicles: 19, measuredDensityPct: 95 }),
        currentSecond: 10,
      }),
    ],
  ]);

  const res = gw.evaluateCorridor({
    currentSecond: 12,
    greenWaveEnabled: true,
    greenWaveConfig: DEFAULT_GW_CFG,
    communicationHealthy: true,
    activePlatoons: [emergencyPlatoon],
    destinations: new Map([['int-02', makeDestContext({ emergencyActive: false })]]),
    spillbackAssessments: saturatedMap,
    enableSpillbackProtection: true,
  });
  assertEqual(
    gw.getStats(12).totalRejectedCongestion,
    0,
    'Emergency platoon must never be rejected_congestion by Stage 5.4 filter'
  );
  assertEqual(res.grants.length, 1, 'Emergency platoon retains coordination priority safely');
  assert(
    res.grants[0].statusReason.includes('Emergency platoon priority overrides spillback hold'),
    'Emergency grant explicitly notes downstream congestion flush override'
  );

  // Verify upstream spillback hold on origin intersection clears immediately on emergency preemption
  const originCtrl = new IntersectionController({
    id: 'int-01',
    arrivalSeed: 101,
    strategy: 'webster',
    config: { arrivalRateLevel: 'moderate' },
  });
  originCtrl.useBackendOptimizer = false;
  for (let i = 0; i < 4; i++) originCtrl.step();
  const holdApplied = originCtrl.applyLocalSpillbackHold(
    {
      blockedAxis: 'NORTH_SOUTH',
      downstreamIntersectionId: 'int-02',
      reason: 'Downstream saturated',
      expiresAtSimSec: 12,
    },
    originCtrl.simulationEpoch
  );
  assertEqual(holdApplied.applied, true, 'Upstream spillback hold applies when opposing queue exists and safe');
  originCtrl.triggerEmergency('south');
  const blockedOnEmergency = originCtrl.applyLocalSpillbackHold(
    {
      blockedAxis: 'NORTH_SOUTH',
      downstreamIntersectionId: 'int-02',
      reason: 'Downstream saturated',
      expiresAtSimSec: 12,
    },
    originCtrl.simulationEpoch
  );
  assertEqual(blockedOnEmergency.applied, false, 'Emergency preemption blocks any upstream spillback hold');
  originCtrl.clearEmergency();

  // Check starvation overrides advisory & emergency preemption supersedes on local IntersectionController
  const ctrl = new IntersectionController({
    id: 'int-02',
    arrivalSeed: 99,
    strategy: 'webster',
    config: { arrivalRateLevel: 'rush_hour' },
  });
  ctrl.useBackendOptimizer = false;
  for (let i = 0; i < 6; i++) ctrl.step();

  ctrl.applyLocalGreenWaveAdvisory(
    {
      recommendationId: 'gw-hold-test',
      platoonId: 'plt-1',
      targetPhase: 'NORTH_SOUTH',
      recommendedGreenDurationSec: 20,
      recommendedGreenStartSec: 6,
      recommendedGreenEndSec: 26,
      expectedArrivalSecond: 10,
      expiresAtSimSec: 16,
      confidenceScore: 0.9,
      generatedAtSimSec: 6,
    },
    ctrl.simulationEpoch
  );

  for (let i = 0; i < 65; i++) {
    ctrl.step();
    const safety = verifySignalSafety({
      north: ctrl.intersection.approaches.north.signalLight,
      south: ctrl.intersection.approaches.south.signalLight,
      east: ctrl.intersection.approaches.east.signalLight,
      west: ctrl.intersection.approaches.west.signalLight,
    });
    assert(safety.isSafe, `Safety violation during controller step ${i}: ${safety.reason ?? 'unknown'}`);
    assertEqual(ctrl.intersection.safetyViolationDetected, false, `Zero safety fault at step ${i}`);
  }
}

function testCorridorDeterministicRepeatability(): void {
  const run = () => {
    const c = new CorridorCoordinator({
      strategy: 'predictive',
      greenWaveEnabled: true,
      enableSpillbackProtection: true,
      config: { arrivalRateLevel: 'rush_hour' },
    });
    c.setUseBackendOptimizer(false);
    for (let i = 0; i < 45; i++) {
      c.step();
    }
    return c.getCorridorState();
  };

  const r1 = run();
  const r2 = run();
  assertEqual(r1.simulationSecond, r2.simulationSecond, 'Sim clock must repeat identically');
  assertEqual(
    r1.spillbackSummary?.totalSpillbackBlocks,
    r2.spillbackSummary?.totalSpillbackBlocks,
    'Spillback blocks must repeat deterministically'
  );
  assertEqual(
    r1.greenWaveSync?.totalRejectedCongestion,
    r2.greenWaveSync?.totalRejectedCongestion,
    'Rejected congestion count must repeat deterministically'
  );
  assertEqual(r1.totalVehiclesServed, r2.totalVehiclesServed, 'Corridor throughput must repeat deterministically');
}

function testUiRenderingStage54(): void {
  const mockEstimate: DownstreamLinkCapacityEstimate = evaluateDownstreamLinkCapacity({
    input: makeLinkInput({
      measuredQueueVehicles: 16,
      measuredDensityPct: 80,
      telemetryTimestampSec: 24,
      approachingPlatoons: [makePlatoon({ remainingTravelTimeSec: 5 })],
    }),
    currentSecond: 25,
  });

  const panelHtml = renderToStaticMarkup(
    React.createElement(DownstreamCongestionPanelView, {
      spillbackSummary: {
        config: DEFAULT_SPILLBACK_CONFIG,
        simulationSecond: 25,
        protectionEnabled: true,
        linkEstimates: [mockEstimate],
        saturatedLinkCount: 1,
        recoveringLinkCount: 0,
        totalSpillbackBlocks: 3,
        spillbackIncidentsObserved: 2,
        circularWaitPreventionCount: 1,
      },
    })
  );

  assert(panelHtml.includes('Downstream Capacity &amp; Spillback Protection'), 'Panel title must render');
  assert(panelHtml.includes('Measured (Telemetry)'), 'Measured telemetry section must be explicitly labeled');
  assert(panelHtml.includes('Estimated (Projection)'), 'Estimated projection section must be explicitly labeled');
  assert(panelHtml.includes('SATURATED'), 'Saturated status badge must render');

  const gwSummary: CorridorGreenWaveSyncSummary = {
    enabled: true,
    simulationSecond: 25,
    activeRecommendations: [],
    recentRecommendations: [
      {
        recommendationId: 'rec-cong',
        platoonId: 'plt-1',
        originIntersectionId: 'int-01',
        targetIntersectionId: 'int-02',
        direction: 'south',
        targetPhase: 'NORTH_SOUTH',
        generatedAtSimSec: 25,
        expiresAtSimSec: 36,
        expectedArrivalSecond: 30,
        remainingTravelTimeSec: 5,
        recommendedGreenStartSec: 28,
        recommendedGreenEndSec: 36,
        recommendedGreenDurationSec: 8,
        confidenceScore: 0.85,
        confidenceLevel: 'high',
        status: 'rejected_congestion',
        appliedToController: false,
        statusReason: 'Blocked: int-02 south is SATURATED at 90%',
        explanation: 'Downstream saturation blocked green wave',
      },
      {
        recommendationId: 'rec-rec',
        platoonId: 'plt-2',
        originIntersectionId: 'int-02',
        targetIntersectionId: 'int-03',
        direction: 'south',
        targetPhase: 'NORTH_SOUTH',
        generatedAtSimSec: 25,
        expiresAtSimSec: 40,
        expectedArrivalSecond: 34,
        remainingTravelTimeSec: 9,
        recommendedGreenStartSec: 32,
        recommendedGreenEndSec: 40,
        recommendedGreenDurationSec: 8,
        confidenceScore: 0.78,
        confidenceLevel: 'high',
        status: 'pending_recovery',
        appliedToController: false,
        statusReason: 'Waiting for int-03 south to drain below 75%',
        explanation: 'Capacity recovery hysteresis active',
      },
    ],
    totalGenerated: 2,
    totalApplied: 0,
    totalRejected: 0,
    totalRejectedCongestion: 1,
    totalPendingRecovery: 1,
    totalExpired: 0,
    platoonVehiclesArrivedOnGreen: 0,
    platoonVehiclesArrivedTotal: 0,
    communicationHealthy: true,
    lastSyncSimSec: 25,
  };

  const gwHtml = renderToStaticMarkup(
    React.createElement(GreenWaveSyncPanelView, {
      greenWaveSync: gwSummary,
      greenWaveEnabled: true,
    })
  );
  assert(gwHtml.includes('Rejected (Downstream Congestion)'), 'GreenWaveSyncPanel must distinguish rejected_congestion');
  assert(gwHtml.includes('Pending Capacity Recovery'), 'GreenWaveSyncPanel must distinguish pending_recovery');

  const fullPageHtml = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(
    fullPageHtml.includes('Downstream Capacity') && fullPageHtml.includes('Spillback Protection'),
    'IntersectionMapPage must mount DownstreamCongestionPanel cleanly'
  );
}

interface BenchmarkMetrics {
  throughput: number;
  avgWaitSec: number;
  maxQueue: number;
  spillbackIncidents: number;
  spillbackBlocks: number;
  saturationTicks: number;
  stopsPerVehicle: number;
  safetyViolations: number;
  rejectedCongestion: number;
  pendingRecovery: number;
  appliedGrants: number;
  upstreamHoldsApplied: number;
}

function runCohortScenario(params: {
  enableSpillbackProtection: boolean;
  arrivalRateLevel: 'light' | 'moderate';
  pulseEverySec: number;
  pulseStartSec: number;
  pulseEndSec: number;
}): BenchmarkMetrics {
  const { enableSpillbackProtection, arrivalRateLevel, pulseEverySec, pulseStartSec, pulseEndSec } = params;
  const coordinator = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableSpillbackProtection,
    config: { arrivalRateLevel },
  });
  coordinator.setUseBackendOptimizer(false);

  const ctrl01 = coordinator.getController('int-01')!;
  const ctrl02 = coordinator.getController('int-02')!;

  let maxQueue = 0;
  let saturationTicks = 0;
  let safetyViolations = 0;
  const observedStopsByApproach = new Map<string, Set<string>>();
  let upstreamSaturatedDispatches = 0;
  let prevTransferredInInt02 = 0;
  let upstreamHoldsApplied = 0;

  for (let sec = 1; sec <= 240; sec++) {
    if (sec >= pulseStartSec && sec <= pulseEndSec) {
      if (sec % pulseEverySec === 0) {
        ctrl02.receiveTransferredVehicles(
          'south',
          [
            {
              id: `pulse-02-s-${sec}`,
              direction: 'south',
              entrySecond: sec,
              type: 'car',
              originIntersectionId: 'int-01',
              corridorEntrySecond: sec - 4,
            },
          ],
          'adaptive'
        );
      }
      if (sec % 2 === 0) {
        ctrl01.receiveTransferredVehicles(
          'east',
          [{ id: `pulse-01-e-${sec}`, direction: 'east', entrySecond: sec, type: 'car' }],
          'adaptive'
        );
      }
    }

    const int02SouthSaturatedBeforeStep = ctrl02.intersection.approaches.south.trafficDensity >= 85;
    const st = coordinator.step();
    const transferredInNow = ctrl02.getTrafficBreakdown().adaptive.transferredIn;
    if (int02SouthSaturatedBeforeStep && transferredInNow > prevTransferredInInt02) {
      upstreamSaturatedDispatches += transferredInNow - prevTransferredInInt02;
    }
    prevTransferredInInt02 = transferredInNow;

    if (ctrl01.optimizationHistory[0]?.greenWave?.spillbackThrottled) {
      upstreamHoldsApplied += 1;
    }

    st.intersections.forEach((node) => {
      const ctrl = coordinator.getController(node.id)!;
      (['north', 'south', 'east', 'west'] as const).forEach((d) => {
        const approach = node.intersection.approaches[d];
        if (approach.vehicleCount > maxQueue) {
          maxQueue = approach.vehicleCount;
        }
        if ((node.id === 'int-02' || node.id === 'int-03') && (d === 'north' || d === 'south')) {
          if (approach.trafficDensity >= 85) {
            saturationTicks += 1;
          }
        }

        const dirGreen =
          d === 'north' || d === 'south'
            ? node.currentPhase === 'NORTH_SOUTH_GREEN'
            : node.currentPhase === 'EAST_WEST_GREEN';
        if (!dirGreen) {
          const key = `${node.id}:${d}`;
          let seenSet = observedStopsByApproach.get(key);
          if (!seenSet) {
            seenSet = new Set<string>();
            observedStopsByApproach.set(key, seenSet);
          }
          ctrl.getQueueSnapshot(d, 'adaptive').forEach((v) => {
            seenSet!.add(v.id);
          });
        }
      });
      if (node.intersection.safetyViolationDetected) {
        safetyViolations += 1;
      }
    });
  }

  const finalState = coordinator.getCorridorState();
  let totalDistinctStops = 0;
  observedStopsByApproach.forEach((s) => {
    totalDistinctStops += s.size;
  });
  const totalCohortVehicles = finalState.totalVehiclesServed + finalState.totalVehiclesQueued;
  const stopsPerVehicle =
    totalCohortVehicles > 0 ? Number((totalDistinctStops / totalCohortVehicles).toFixed(3)) : 0;

  return {
    throughput: finalState.totalVehiclesServed,
    avgWaitSec: Number(finalState.averageWaitTimeOverall.toFixed(2)),
    maxQueue,
    spillbackIncidents: upstreamSaturatedDispatches,
    spillbackBlocks: finalState.spillbackSummary?.totalSpillbackBlocks ?? 0,
    saturationTicks,
    stopsPerVehicle,
    safetyViolations,
    rejectedCongestion: finalState.greenWaveSync?.totalRejectedCongestion ?? 0,
    pendingRecovery: finalState.greenWaveSync?.totalPendingRecovery ?? 0,
    appliedGrants: finalState.greenWaveSync?.totalApplied ?? 0,
    upstreamHoldsApplied,
  };
}

function runPairedComparison(): void {
  // Profile 1: Corridor-wide heavy/moderate saturation (both origin & destination saturated)
  const modBase = runCohortScenario({
    enableSpillbackProtection: false,
    arrivalRateLevel: 'moderate',
    pulseEverySec: 2,
    pulseStartSec: 25,
    pulseEndSec: 165,
  });
  const modProt = runCohortScenario({
    enableSpillbackProtection: true,
    arrivalRateLevel: 'moderate',
    pulseEverySec: 2,
    pulseStartSec: 25,
    pulseEndSec: 165,
  });

  // Profile 2: Healthy upstream (light baseline) feeding a localized downstream bottleneck at int-02
  const lightBase = runCohortScenario({
    enableSpillbackProtection: false,
    arrivalRateLevel: 'light',
    pulseEverySec: 1,
    pulseStartSec: 15,
    pulseEndSec: 95,
  });
  const lightProt = runCohortScenario({
    enableSpillbackProtection: true,
    arrivalRateLevel: 'light',
    pulseEverySec: 1,
    pulseStartSec: 15,
    pulseEndSec: 95,
  });

  assertEqual(modBase.safetyViolations, 0, 'Moderate baseline must have 0 safety violations');
  assertEqual(modProt.safetyViolations, 0, 'Moderate protected must have 0 safety violations');
  assertEqual(lightBase.safetyViolations, 0, 'Light bottleneck baseline must have 0 safety violations');
  assertEqual(lightProt.safetyViolations, 0, 'Light bottleneck protected must have 0 safety violations');
  assert(
    modProt.spillbackBlocks > 0 && lightProt.spillbackBlocks > 0,
    'Protected runs must actively detect saturation and engage Stage 5.4 holds'
  );
  assert(
    lightProt.spillbackIncidents <= lightBase.spillbackIncidents,
    'Localized bottleneck protection must not increase saturated dispatches into congested int-02'
  );

  console.log('\n--- Stage 5.4 Paired Matched-Cohort A/B Benchmark (240s) ---');
  console.log('Profile 1 [Moderate Corridor] WITHOUT Protection (A):', JSON.stringify(modBase));
  console.log('Profile 1 [Moderate Corridor] WITH    Protection (B):', JSON.stringify(modProt));
  console.log('Profile 2 [Upstream Healthy + int-02 Bottleneck] WITHOUT Protection (A):', JSON.stringify(lightBase));
  console.log('Profile 2 [Upstream Healthy + int-02 Bottleneck] WITH    Protection (B):', JSON.stringify(lightProt));
}

function testExtendedProlongedReciprocalRecovery(): void {
  const c = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    config: { arrivalRateLevel: 'moderate' },
  });
  c.setUseBackendOptimizer(false);
  const c01 = c.getController('int-01')!;
  const c02 = c.getController('int-02')!;

  const phasesSeen01 = new Set<string>();
  const phasesSeen02 = new Set<string>();
  let maxWait01 = 0;
  let maxWait02 = 0;

  // Phase 1: 28s prolonged reciprocal saturation (>= 85% both ways between int-01 & int-02)
  for (let sec = 1; sec <= 28; sec++) {
    c01.receiveTransferredVehicles(
      'north',
      [{ id: `ext-01-${sec}`, direction: 'north', entrySecond: sec, type: 'car' }],
      'adaptive'
    );
    c02.receiveTransferredVehicles(
      'south',
      [{ id: `ext-02-${sec}`, direction: 'south', entrySecond: sec, type: 'car' }],
      'adaptive'
    );
    c.step();
    phasesSeen01.add(c01.intersection.currentPhase);
    phasesSeen02.add(c02.intersection.currentPhase);
    const s1 = c01.intersection.approaches;
    const s2 = c02.intersection.approaches;
    maxWait01 = Math.max(maxWait01, s1.north.currentWaitTime, s1.south.currentWaitTime, s1.east.currentWaitTime, s1.west.currentWaitTime);
    maxWait02 = Math.max(maxWait02, s2.north.currentWaitTime, s2.south.currentWaitTime, s2.east.currentWaitTime, s2.west.currentWaitTime);
  }

  const midState = c.getCorridorState();
  const servedMid = midState.totalVehiclesServed;
  assert((midState.spillbackSummary?.circularWaitPreventionCount ?? 0) >= 1, 'Reciprocal saturation triggers circular-wait guard');

  // Phase 2: Post-surge off-peak cool-down so accumulated corridor queues drain cleanly & hysteresis resets
  c.getIntersectionIds().forEach((id) => {
    const ctrl = c.getController(id)!;
    ctrl.config.arrivalRateLevel = 'light';
    ctrl.setCorridorApproachArrivalScale(0);
  });
  for (let sec = 29; sec <= 168; sec++) {
    c.step();
    phasesSeen01.add(c01.intersection.currentPhase);
    phasesSeen02.add(c02.intersection.currentPhase);
    assertEqual(c01.intersection.safetyViolationDetected, false, `No safety fault int-01 t=${sec}`);
    assertEqual(c02.intersection.safetyViolationDetected, false, `No safety fault int-02 t=${sec}`);
  }

  const endState = c.getCorridorState();
  assert(phasesSeen01.has('NORTH_SOUTH_GREEN') && phasesSeen01.has('EAST_WEST_GREEN'), 'int-01 cycles both axes safely');
  assert(phasesSeen02.has('NORTH_SOUTH_GREEN') && phasesSeen02.has('EAST_WEST_GREEN'), 'int-02 cycles both axes safely');
  assert(endState.totalVehiclesServed > servedMid + 60, 'Queues discharge strongly once inflow drops');
  assert(maxWait01 <= 65 && maxWait02 <= 65, `Anti-starvation bounds wait under reciprocal load (${maxWait01}s, ${maxWait02}s)`);
  assertEqual(
    endState.spillbackSummary?.saturatedLinkCount,
    0,
    `All corridor links recover below threshold (remaining=${JSON.stringify(
      endState.spillbackSummary?.linkEstimates.map((l) => `${l.linkId}:${l.capacityStatus}:${l.projectedOccupancyPct}%`)
    )})`
  );
}

function main(): void {
  testCapacityCalculationAndMeasuredVsEstimated();
  testLowVsHighCongestionAndGreenWaveGating();
  testMultipleApproachingPlatoonsPreventOverflow();
  testHysteresisRecoveryAndPendingRecoveryState();
  testMissingOrStaleTelemetryAndCommOutageFallback();
  testMutualCircularWaitDeadlockPrevention();
  testEmergencyAndStarvationSafetyInvariance();
  testCorridorDeterministicRepeatability();
  testExtendedProlongedReciprocalRecovery();
  testUiRenderingStage54();
  runPairedComparison();
  console.log('ALL STAGE 5.4 SPILLBACK TESTS PASSED');
}

main();

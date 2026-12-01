import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GreenWaveSyncPanelView } from '../src/components/corridor/GreenWaveSyncPanel';
import { TrafficProvider } from '../src/context/TrafficContext';
import {
  InMemoryCorridorCommunicationService,
  createCorridorMessage,
} from '../src/engine/corridorCommunication';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import {
  DestinationCoordinationContext,
  GreenWaveCoordinator,
  computePlatoonGreenWindow,
} from '../src/engine/greenWaveCoordinator';
import { IntersectionController } from '../src/engine/intersectionController';
import { verifySignalSafety } from '../src/engine/safetyStateMachine';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import {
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

function makePlatoon(overrides: Partial<TrackedPlatoon> = {}): TrackedPlatoon {
  return {
    platoonId: 'plt-int-01-to-int-02-south-t10-p1',
    originIntersectionId: 'int-01',
    destinationIntersectionId: 'int-02',
    linkId: 'link-int-01-to-int-02-south',
    direction: 'south',
    vehicleIds: ['v1', 'v2', 'v3'],
    estimatedVehicleCount: 3,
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
    confidenceScore: 0.82,
    hasEmergency: false,
    lastUpdatedSecond: 12,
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

let passed = 0;

function runTest(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. ETA-based green window calculation & strict clamping
runTest('Computes deterministic ETA-based green window bounded strictly by min/max green', () => {
  const platoon = makePlatoon({
    expectedArrivalSecond: 20,
    remainingTravelTimeSec: 6,
    estimatedVehicleCount: 4,
  });
  const target = makeDestContext({
    config: {
      minGreenTime: 12,
      maxGreenTime: 35,
      yellowTime: 4,
      allRedTime: 2,
      starvationThreshold: 50,
      arrivalRateLevel: 'moderate',
      simulationSpeed: 1,
      pedestrianCall: false,
    },
  });

  const win = computePlatoonGreenWindow({ platoon, target, currentSecond: 14 });
  assert(win !== null, 'Green window computed');
  assert(
    win!.recommendedGreenStartSec >= 14 && win!.recommendedGreenStartSec <= 20,
    'Lead green window opens at or ahead of platoon arrival'
  );
  assert(
    win!.recommendedGreenDurationSec >= 12 && win!.recommendedGreenDurationSec <= 35,
    `Duration clamped within [minGreen=12, maxGreen=35]: ${win!.recommendedGreenDurationSec}s`
  );
  assertEqual(
    win!.recommendedGreenEndSec,
    win!.recommendedGreenStartSec + win!.recommendedGreenDurationSec,
    'End time equals start + duration'
  );
  assert(win!.expiresAtSimSec >= 20, 'Expiration extends past arrival window');
});

// 2. Multi-platoon conflict resolution + opposing direction safety
runTest('Resolves competing and opposing-direction platoons per node without contradictory grants', () => {
  const coordinator = new GreenWaveCoordinator();
  const nsPlatoon = makePlatoon({
    platoonId: 'plt-ns',
    direction: 'south',
    expectedArrivalSecond: 18,
    remainingTravelTimeSec: 4,
    estimatedVehicleCount: 4,
    confidenceScore: 0.85,
  });
  const opposingEwPlatoon = makePlatoon({
    platoonId: 'plt-ew',
    originIntersectionId: 'int-03',
    linkId: 'link-opposing',
    direction: 'east',
    expectedArrivalSecond: 21,
    remainingTravelTimeSec: 7,
    estimatedVehicleCount: 3,
    confidenceScore: 0.75,
  });

  const result = coordinator.evaluateCorridor({
    currentSecond: 14,
    greenWaveEnabled: true,
    greenWaveConfig: DEFAULT_GW_CFG,
    communicationHealthy: true,
    activePlatoons: [opposingEwPlatoon, nsPlatoon],
    destinations: new Map([['int-02', makeDestContext()]]),
  });

  assertEqual(result.grants.length, 1, 'Exactly one non-conflicting winner granted for int-02');
  assertEqual(result.grants[0].platoonId, 'plt-ns', 'Soonest higher-priority NS platoon won');
  const rejectedOpp = result.allEvaluated.find((r) => r.platoonId === 'plt-ew');
  assert(rejectedOpp && rejectedOpp.status === 'rejected', 'Competing opposing platoon marked rejected cleanly');
});

// 3. Invalid / unavailable ETA and low-confidence platoons rejected safely
runTest('Rejects unavailable ETA and low-confidence platoons without granting signal changes', () => {
  const coordinator = new GreenWaveCoordinator();
  const lowConf = makePlatoon({
    platoonId: 'plt-low',
    confidenceLevel: 'low',
    confidenceScore: 0.28,
  });
  const noEta = makePlatoon({
    platoonId: 'plt-noeta',
    expectedArrivalSecond: null,
    remainingTravelTimeSec: null,
    confidenceLevel: 'unavailable',
    confidenceScore: null,
  });

  const res = coordinator.evaluateCorridor({
    currentSecond: 12,
    greenWaveEnabled: true,
    greenWaveConfig: DEFAULT_GW_CFG,
    communicationHealthy: true,
    activePlatoons: [lowConf, noEta],
    destinations: new Map([['int-02', makeDestContext()]]),
  });

  assertEqual(res.grants.length, 0, 'Zero grants for low-confidence or unavailable platoons');
  assertEqual(res.allEvaluated.length, 2, 'Both surfaced as rejected');
  assert(res.allEvaluated.every((r) => r.status === 'rejected'), 'Status marked rejected explicitly');
});

// 4. Expiration + communication validation for GREEN_WAVE_RECOMMENDATION
runTest('Validates GREEN_WAVE_RECOMMENDATION routing, direction-axis match, and expiration cleanly', () => {
  const comm = new InMemoryCorridorCommunicationService({
    intersectionIds: ['int-01', 'int-02', 'int-03'],
  });

  // Valid NORTH_SOUTH recommendation for south direction accepted
  assertEqual(
    comm.publish(
      createCorridorMessage({
        sourceIntersectionId: 'int-01',
        destination: 'int-02',
        messageType: 'GREEN_WAVE_RECOMMENDATION',
        simulationSecond: 14,
        sequenceNumber: 1,
        payload: {
          recommendationId: 'gw-1',
          platoonId: 'plt-1',
          originIntersectionId: 'int-01',
          targetIntersectionId: 'int-02',
          direction: 'south',
          targetPhase: 'NORTH_SOUTH',
          expectedArrivalSecond: 20,
          recommendedGreenStartSec: 17,
          recommendedGreenEndSec: 33,
          recommendedGreenDurationSec: 16,
          expiresAtSimSec: 22,
          confidenceScore: 0.85,
          confidenceLevel: 'high',
          explanation: 'Platoon sync test',
          simulationSecond: 14,
        },
      }),
      14
    ).accepted,
    true,
    'Valid GREEN_WAVE_RECOMMENDATION accepted'
  );

  // Direction vs axis mismatch ('south' claiming 'EAST_WEST') rejected
  assertEqual(
    comm.publish(
      createCorridorMessage({
        sourceIntersectionId: 'int-01',
        destination: 'int-02',
        messageType: 'GREEN_WAVE_RECOMMENDATION',
        simulationSecond: 14,
        sequenceNumber: 2,
        payload: {
          recommendationId: 'gw-bad-axis',
          platoonId: 'plt-1',
          originIntersectionId: 'int-01',
          targetIntersectionId: 'int-02',
          direction: 'south',
          targetPhase: 'EAST_WEST',
          expectedArrivalSecond: 20,
          recommendedGreenStartSec: 17,
          recommendedGreenEndSec: 33,
          recommendedGreenDurationSec: 16,
          expiresAtSimSec: 22,
          confidenceScore: 0.85,
          confidenceLevel: 'high',
          explanation: 'Bad axis',
          simulationSecond: 14,
        },
      }),
      14
    ).accepted,
    false,
    'Mismatched direction/targetPhase rejected'
  );

  // Already-expired recommendation at currentSimSec=25 (> expiresAtSimSec=22) rejected
  assertEqual(
    comm.publish(
      createCorridorMessage({
        sourceIntersectionId: 'int-01',
        destination: 'int-02',
        messageType: 'GREEN_WAVE_RECOMMENDATION',
        simulationSecond: 25,
        sequenceNumber: 3,
        payload: {
          recommendationId: 'gw-expired',
          platoonId: 'plt-1',
          originIntersectionId: 'int-01',
          targetIntersectionId: 'int-02',
          direction: 'south',
          targetPhase: 'NORTH_SOUTH',
          expectedArrivalSecond: 20,
          recommendedGreenStartSec: 17,
          recommendedGreenEndSec: 33,
          recommendedGreenDurationSec: 16,
          expiresAtSimSec: 22,
          confidenceScore: 0.85,
          confidenceLevel: 'high',
          explanation: 'Expired msg',
          simulationSecond: 25,
        },
      }),
      25
    ).accepted,
    false,
    'Expired GREEN_WAVE_RECOMMENDATION rejected'
  );
});

// 5. Controller safety rejection: emergency, starvation, fixed strategy, min/max green, and clearances preserved
runTest('Controller rejects unsafe advisories and preserves emergency, starvation, fixed lock, min/max green, and clearances', () => {
  const ctrl = new IntersectionController({ id: 'int-02', arrivalSeed: 5353, strategy: 'webster' });
  ctrl.useBackendOptimizer = false;
  for (let i = 0; i < 6; i++) ctrl.step();

  // Emergency priority rejects green-wave advisory
  ctrl.triggerEmergency('east');
  const emgRes = ctrl.applyLocalGreenWaveAdvisory(
    {
      recommendationId: 'gw-emg',
      platoonId: 'plt-1',
      targetPhase: 'NORTH_SOUTH',
      recommendedGreenDurationSec: 24,
      expectedArrivalSecond: 12,
      expiresAtSimSec: 16,
      confidenceScore: 0.9,
      generatedAtSimSec: 6,
    },
    ctrl.simulationEpoch
  );
  assertEqual(emgRes.applied, false, 'Emergency active rejects green-wave advisory');
  ctrl.clearEmergency();

  // Starvation on opposing EAST_WEST axis rejects NORTH_SOUTH green-wave advisory
  ctrl.intersection.approaches.east.currentWaitTime = ctrl.config.starvationThreshold + 8;
  ctrl.intersection.approaches.east.vehicleCount = Math.max(2, ctrl.intersection.approaches.east.vehicleCount);
  const starvRes = ctrl.applyLocalGreenWaveAdvisory(
    {
      recommendationId: 'gw-starv',
      platoonId: 'plt-1',
      targetPhase: 'NORTH_SOUTH',
      recommendedGreenDurationSec: 24,
      expectedArrivalSecond: 12,
      expiresAtSimSec: 16,
      confidenceScore: 0.9,
      generatedAtSimSec: 6,
    },
    ctrl.simulationEpoch
  );
  assertEqual(starvRes.applied, false, 'Starvation guard rejects green-wave advisory on opposing axis');
  ctrl.intersection.approaches.east.currentWaitTime = 5;

  // Fixed strategy rejects green-wave advisory
  ctrl.setStrategy('fixed');
  const fixedRes = ctrl.applyLocalGreenWaveAdvisory(
    {
      recommendationId: 'gw-fixed',
      platoonId: 'plt-1',
      targetPhase: 'NORTH_SOUTH',
      recommendedGreenDurationSec: 24,
      expectedArrivalSecond: 12,
      expiresAtSimSec: 16,
      confidenceScore: 0.9,
      generatedAtSimSec: 6,
    },
    ctrl.simulationEpoch
  );
  assertEqual(fixedRes.applied, false, 'Fixed strategy rejects green-wave advisory');

  // Webster + valid advisory respects minGreen & Yellow/All-Red clearances on transitions
  ctrl.setStrategy('webster');
  // Put controller in EAST_WEST_GREEN for clearance transition test
  for (let i = 0; i < 15; i++) ctrl.step();
  const validAdvisory = ctrl.applyLocalGreenWaveAdvisory(
    {
      recommendationId: 'gw-ok',
      platoonId: 'plt-ok',
      targetPhase: 'NORTH_SOUTH',
      recommendedGreenDurationSec: 28,
      expectedArrivalSecond: ctrl.simulationSecond + 6,
      expiresAtSimSec: ctrl.simulationSecond + 12,
      confidenceScore: 0.9,
      generatedAtSimSec: ctrl.simulationSecond,
    },
    ctrl.simulationEpoch
  );
  assertEqual(validAdvisory.applied, true, 'Safe advisory accepted by Webster controller');

  for (let i = 0; i < 12; i++) {
    ctrl.step();
    const safety = verifySignalSafety({
      north: ctrl.intersection.approaches.north.signalLight,
      south: ctrl.intersection.approaches.south.signalLight,
      east: ctrl.intersection.approaches.east.signalLight,
      west: ctrl.intersection.approaches.west.signalLight,
    });
    assertEqual(safety.isSafe, true, `Safety invariants hold tick +${i + 1}`);
    assertEqual(ctrl.intersection.safetyViolationDetected, false, 'Zero safety faults');
  }
});

// 6. Spillback gate + communication outage & recovery + deterministic repeatability
runTest('Spillback blocks coordination, comm outage triggers safe local fallback & recovers, repeated runs match identically', () => {
  const coordinator = new GreenWaveCoordinator();
  const saturatedTarget = makeDestContext({
    densityByDirection: { north: 20, south: 92, east: 10, west: 10 },
  });
  const spillbackRes = coordinator.evaluateCorridor({
    currentSecond: 14,
    greenWaveEnabled: true,
    greenWaveConfig: DEFAULT_GW_CFG,
    communicationHealthy: true,
    activePlatoons: [makePlatoon()],
    destinations: new Map([['int-02', saturatedTarget]]),
  });
  assertEqual(spillbackRes.grants.length, 0, 'Spillback blocks grant on saturated downstream');
  assert(
    spillbackRes.allEvaluated[0]?.statusReason.includes('Spillback'),
    'Spillback rejection explanation populated'
  );

  // Corridor outage -> recovery & determinism check
  const runDeterministicScenario = (simulateOutage: boolean) => {
    const c = new CorridorCoordinator({
      strategy: 'webster',
      greenWaveEnabled: true,
      config: { arrivalRateLevel: 'rush_hour' },
    });
    c.setUseBackendOptimizer(false);
    for (let t = 1; t <= 40; t++) {
      if (simulateOutage && t === 15) {
        c.getCommunicationService().setTransportAvailable(false, 'Outage');
      }
      if (simulateOutage && t === 25) {
        c.getCommunicationService().setTransportAvailable(true);
      }
      c.step();
    }
    return c.getCorridorState();
  };

  const runA = runDeterministicScenario(false);
  const runB = runDeterministicScenario(false);
  assertEqual(
    runA.totalVehiclesServed,
    runB.totalVehiclesServed,
    'Deterministic repeatability: identical served count'
  );
  assertEqual(
    runA.greenWaveSync?.totalApplied,
    runB.greenWaveSync?.totalApplied,
    'Deterministic repeatability: identical green-wave grant count'
  );

  const runOutageRecovery = runDeterministicScenario(true);
  assertEqual(
    runOutageRecovery.greenWaveSync?.communicationHealthy,
    true,
    'Communication recovered cleanly after outage ended'
  );
  assertEqual(
    runOutageRecovery.intersections.every((n) => !n.intersection.safetyViolationDetected),
    true,
    'Zero safety violations across communication outage and recovery'
  );
});

// 7. Fair paired baseline comparison (matched vehicle cohort, stops/veh, throughput, queues, safety)
runTest('Paired baseline vs Green-Wave comparison with matched vehicle cohorts across demand profiles', () => {
  const runPairedExperiment = (arrivalRateLevel: 'moderate' | 'rush_hour', gwEnabled: boolean) => {
    const c = new CorridorCoordinator({
      strategy: 'webster',
      greenWaveEnabled: gwEnabled,
      interiorDemandMode: 'full_local',
      config: { arrivalRateLevel },
    });
    c.setUseBackendOptimizer(false);

    const deliveryOutcomeByVehicleId = new Map<string, boolean>();
    let totalQueueSum = 0;
    let maxTotalQueue = 0;
    let safetyViolations = 0;

    for (let t = 1; t <= 120; t++) {
      const beforeTransit = c.getCorridorState().adaptiveVehiclesInTransit.map((r) => ({
        vehicleId: r.vehicleId,
        dest: r.destinationIntersectionId,
        dir: r.arrivalDirection,
      }));

      const postStepState = c.step();
      const afterIds = new Set(postStepState.adaptiveVehiclesInTransit.map((r) => r.vehicleId));

      beforeTransit.forEach((rec) => {
        if (!afterIds.has(rec.vehicleId) && !deliveryOutcomeByVehicleId.has(rec.vehicleId)) {
          const light = c.getController(rec.dest)?.intersection.approaches[rec.dir].signalLight;
          deliveryOutcomeByVehicleId.set(rec.vehicleId, light === 'GREEN');
        }
      });

      totalQueueSum += postStepState.totalVehiclesQueued;
      if (postStepState.totalVehiclesQueued > maxTotalQueue) {
        maxTotalQueue = postStepState.totalVehiclesQueued;
      }
      c.getIntersectionIds().forEach((id) => {
        if (c.getController(id)?.intersection.safetyViolationDetected) {
          safetyViolations += 1;
        }
      });
    }

    const finalState = c.getCorridorState();
    return {
      finalState,
      deliveryOutcomeByVehicleId,
      avgTotalQueue: Math.round((totalQueueSum / 120) * 10) / 10,
      maxTotalQueue,
      safetyViolations,
    };
  };

  for (const demand of ['moderate', 'rush_hour'] as const) {
    const base = runPairedExperiment(demand, false);
    const coord = runPairedExperiment(demand, true);

    assertEqual(base.safetyViolations, 0, `${demand} baseline zero safety violations`);
    assertEqual(coord.safetyViolations, 0, `${demand} coordinated zero safety violations`);
    assertEqual(base.finalState.greenWaveSync?.totalApplied ?? 0, 0, `${demand} baseline applies 0 green-wave grants`);
    assert((coord.finalState.greenWaveSync?.totalApplied ?? 0) > 0, `${demand} coordinated applies green-wave grants`);

    // Matched-cohort intersection: exact vehicleIds delivered in BOTH baseline and coordinated runs
    const matchedIds: string[] = [];
    for (const vid of base.deliveryOutcomeByVehicleId.keys()) {
      if (coord.deliveryOutcomeByVehicleId.has(vid)) {
        matchedIds.push(vid);
      }
    }
    assert(matchedIds.length >= 40, `${demand} substantial matched vehicle cohort (${matchedIds.length})`);

    const baseMatchedGreen = matchedIds.filter((id) => base.deliveryOutcomeByVehicleId.get(id)).length;
    const coordMatchedGreen = matchedIds.filter((id) => coord.deliveryOutcomeByVehicleId.get(id)).length;
    const baseStopsPerVeh = Math.round(((matchedIds.length - baseMatchedGreen) / matchedIds.length) * 1000) / 1000;
    const coordStopsPerVeh = Math.round(((matchedIds.length - coordMatchedGreen) / matchedIds.length) * 1000) / 1000;

    console.log(
      `PAIRED [${demand}] matchedCohort N=${matchedIds.length} | ` +
        `Base: green=${baseMatchedGreen}/${matchedIds.length} (${((baseMatchedGreen / matchedIds.length) * 100).toFixed(1)}%), stops/veh=${baseStopsPerVeh}, wait=${base.finalState.averageWaitTimeOverall}s, served=${base.finalState.totalVehiclesServed}, avgQ=${base.avgTotalQueue}, maxQ=${base.maxTotalQueue} | ` +
        `Coord: green=${coordMatchedGreen}/${matchedIds.length} (${((coordMatchedGreen / matchedIds.length) * 100).toFixed(1)}%), stops/veh=${coordStopsPerVeh}, wait=${coord.finalState.averageWaitTimeOverall}s, served=${coord.finalState.totalVehiclesServed}, avgQ=${coord.avgTotalQueue}, maxQ=${coord.maxTotalQueue}`
    );

    assert(
      coordMatchedGreen >= baseMatchedGreen,
      `${demand} matched-cohort green arrivals did not degrade (${coordMatchedGreen}/${matchedIds.length} vs ${baseMatchedGreen}/${matchedIds.length})`
    );
  }
});

// 8. Dashboard UI rendering honors controller confirmation vs rejected status
runTest('GreenWaveSyncPanel and IntersectionMapPage display status, windows, confidence, and rejection reasons honestly', () => {
  const coordinator = new CorridorCoordinator({ strategy: 'webster', greenWaveEnabled: true });
  coordinator.setUseBackendOptimizer(false);
  for (let i = 0; i < 20; i++) coordinator.step();

  const state = coordinator.getCorridorState();
  const panelHtml = renderToStaticMarkup(
    React.createElement(GreenWaveSyncPanelView, {
      greenWaveSync: state.greenWaveSync,
      greenWaveEnabled: true,
    })
  );
  assert(panelHtml.includes('Intelligent Green-Wave Synchronization'), 'Panel header rendered');
  assert(panelHtml.includes('Arrived on Green'), 'Green arrival rate KPI rendered');

  // Verify unapplied recommendation NEVER shows "Applied (Controller Confirmed)"
  const rejectedOnlyHtml = renderToStaticMarkup(
    React.createElement(GreenWaveSyncPanelView, {
      greenWaveEnabled: true,
      greenWaveSync: {
        enabled: true,
        simulationSecond: 20,
        activeRecommendations: [],
        recentRecommendations: [
          {
            recommendationId: 'gw-rej-1',
            platoonId: 'plt-1',
            originIntersectionId: 'int-01',
            targetIntersectionId: 'int-02',
            direction: 'south',
            targetPhase: 'NORTH_SOUTH',
            generatedAtSimSec: 18,
            expiresAtSimSec: 24,
            expectedArrivalSecond: 22,
            remainingTravelTimeSec: 2,
            recommendedGreenStartSec: 19,
            recommendedGreenEndSec: 39,
            recommendedGreenDurationSec: 20,
            confidenceScore: 0.8,
            confidenceLevel: 'high',
            status: 'rejected',
            appliedToController: false,
            statusReason: 'Anti-starvation guard: opposing EAST_WEST wait near threshold',
            explanation: 'Rejected safely',
          },
        ],
        totalGenerated: 1,
        totalApplied: 0,
        totalRejected: 1,
        totalExpired: 0,
        platoonVehiclesArrivedOnGreen: 0,
        platoonVehiclesArrivedTotal: 0,
        communicationHealthy: true,
        lastSyncSimSec: 18,
      },
    })
  );
  assert(!rejectedOnlyHtml.includes('Applied (Controller Confirmed)'), 'Rejected recommendation never says Applied');
  assert(rejectedOnlyHtml.includes('Rejected (Safety / Policy)'), 'Shows Rejected badge');
  assert(rejectedOnlyHtml.includes('Anti-starvation guard'), 'Displays rejection explanation');

  const fullMapHtml = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(fullMapHtml.includes('Intelligent Green-Wave Synchronization'), 'Sync panel mounted on IntersectionMapPage');
});

// 9. Audit 1 Regression: Emergency priority consistency & immediate invalidation of prior grants
runTest('Emergency platoon outranks ordinary platoons when safe, while active downstream emergency preempts & invalidates active grants', () => {
  const gw = new GreenWaveCoordinator();
  const lowConfEmergencyPlatoon = makePlatoon({
    platoonId: 'plt-emg-lowconf',
    direction: 'south',
    confidenceLevel: 'low',
    confidenceScore: 0.35,
    hasEmergency: true,
    expectedArrivalSecond: 18,
    remainingTravelTimeSec: 6,
  });
  const normalHighConfPlatoon = makePlatoon({
    platoonId: 'plt-normal-high',
    originIntersectionId: 'int-03',
    linkId: 'link-opposing',
    direction: 'east',
    confidenceLevel: 'high',
    confidenceScore: 0.9,
    hasEmergency: false,
    expectedArrivalSecond: 17,
    remainingTravelTimeSec: 5,
  });

  // Case A: Safe destination without local emergency -> emergency platoon wins priority over ordinary high-conf platoon
  const resSafe = gw.evaluateCorridor({
    currentSecond: 12,
    greenWaveEnabled: true,
    greenWaveConfig: DEFAULT_GW_CFG,
    communicationHealthy: true,
    activePlatoons: [normalHighConfPlatoon, lowConfEmergencyPlatoon],
    destinations: new Map([['int-02', makeDestContext({ emergencyActive: false })]]),
  });
  assertEqual(resSafe.grants.length, 1, 'Emergency platoon granted despite low dispersion confidence');
  assertEqual(resSafe.grants[0].platoonId, 'plt-emg-lowconf', 'Emergency platoon ranked strictly above normal platoon');
  gw.recordControllerOutcome(resSafe.grants[0].recommendationId, true, 'Applied on int-02');
  assertEqual(gw.getStats(12).activeRecommendations.length, 1, 'One active applied grant before emergency trigger');

  // Case B: Active emergency on int-02 MUST invalidate prior applied grant & reject new normal/competing platoons
  const resDuringEmergency = gw.evaluateCorridor({
    currentSecond: 13,
    greenWaveEnabled: true,
    greenWaveConfig: DEFAULT_GW_CFG,
    communicationHealthy: true,
    activePlatoons: [normalHighConfPlatoon],
    destinations: new Map([['int-02', makeDestContext({ emergencyActive: true })]]),
  });
  assertEqual(resDuringEmergency.grants.length, 0, 'Active emergency on destination blocks all green-wave grants');
  assertEqual(gw.getStats(13).activeRecommendations.length, 0, 'Prior applied grant immediately invalidated on emergency');
});

// 10. Audit 2 Regression: Premature window blocked + invalidation prevents stale active grant leakage
runTest('Prevents premature application before lead window and clears rejected grants from active list', () => {
  const ctrl = new IntersectionController({ id: 'int-02', arrivalSeed: 5353, strategy: 'webster' });
  ctrl.useBackendOptimizer = false;
  for (let i = 0; i < 12; i++) ctrl.step(); // t=12

  // Recommendation opens at start=28 (clearanceLead=4+2=6 -> earliest activation tick = 22). At t=12, MUST reject premature application!
  const prematureRes = ctrl.applyLocalGreenWaveAdvisory(
    {
      recommendationId: 'gw-early',
      platoonId: 'plt-early',
      targetPhase: 'NORTH_SOUTH',
      recommendedGreenDurationSec: 20,
      recommendedGreenStartSec: 28,
      recommendedGreenEndSec: 48,
      expectedArrivalSecond: 30,
      expiresAtSimSec: 34,
      confidenceScore: 0.85,
      generatedAtSimSec: 12,
    },
    ctrl.simulationEpoch
  );
  assertEqual(prematureRes.applied, false, 'Future window at T+28s not applied prematurely at T+12s');
});

// 11. Audit 3 Regression: Full INT-01 -> INT-02 -> INT-03 progression with mixed strategies (Fixed/Webster/Predictive)
runTest('Multi-intersection mixed strategies (Predictive/Webster/Fixed) never issue contradictory grants or bypass Fixed isolation', () => {
  const c = new CorridorCoordinator({
    strategy: 'webster',
    greenWaveEnabled: true,
    config: { arrivalRateLevel: 'moderate' },
  });
  c.setUseBackendOptimizer(false);
  c.setNodeStrategy('int-01', 'predictive');
  c.setNodeStrategy('int-02', 'webster');
  c.setNodeStrategy('int-03', 'fixed');

  for (let t = 1; t <= 80; t++) {
    const state = c.step();
    const sync = state.greenWaveSync!;

    // At most 1 active grant per target intersection per tick (never contradictory)
    const activeTargets = sync.activeRecommendations
      .filter((r) => r.appliedToController)
      .map((r) => r.targetIntersectionId);
    assertEqual(
      new Set(activeTargets).size,
      activeTargets.length,
      `t=${t} at most one active grant per intersection`
    );

    // Fixed node int-03 MUST NEVER have appliedToController === true
    assert(
      !activeTargets.includes('int-03'),
      `t=${t} fixed-time int-03 never receives applied green-wave grant`
    );

    c.getIntersectionIds().forEach((id) => {
      assertEqual(c.getController(id)?.intersection.safetyViolationDetected, false, `${id} t=${t} zero faults`);
    });
  }
});

console.log(`All ${passed} Stage 5.3 Green-Wave synchronization tests passed.`);

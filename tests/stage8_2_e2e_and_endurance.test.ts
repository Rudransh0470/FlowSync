import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { performance } from 'perf_hooks';
import { TrafficProvider } from '../src/context/TrafficContext';
import {
  CorridorCoordinator,
  MAX_LINK_TRANSIT_DEDUP_IDS,
} from '../src/engine/corridorCoordinator';
import { computeAdvancedCorridorPrediction } from '../src/engine/corridorPrediction';
import {
  getDirectionLights,
  isValidTransition,
  verifySignalSafety,
} from '../src/engine/safetyStateMachine';
import { DashboardPage } from '../src/pages/DashboardPage';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import {
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  Direction,
  OptimizationStrategy,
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

function roundTo(val: number, decimals: number = 3): number {
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

interface SafetyAuditCounters {
  safetyViolations: number;
  directGreenJumps: number;
  yellowUnderRuns: number;
  allRedUnderRuns: number;
  redOrAllRedCrossings: number;
  yellowClearanceCrossings: number;
  conflictingLightsCount: number;
}

/**
 * Steps a coordinator for 1 tick while auditing EVERY signal phase transition, clearance duration,
 * mutual-exclusion invariant, and whether any vehicle departed during RED/ALL_RED vs YELLOW.
 */
function stepWithSafetyAudit(
  coord: CorridorCoordinator,
  prevSnapshot: Map<
    string,
    {
      phase: SignalState;
      elapsed: number;
      minGreen: number;
      yellowTime: number;
      allRedTime: number;
      servedByDir: Record<Direction, number>;
    }
  >,
  counters: SafetyAuditCounters
) {
  const state = coord.step();
  const dirs: Direction[] = ['north', 'south', 'east', 'west'];

  state.intersections.forEach((node) => {
    const inter = node.intersection;
    const ctrl = coord.getController(node.id)!;
    const lights = {
      north: inter.approaches.north.signalLight,
      south: inter.approaches.south.signalLight,
      east: inter.approaches.east.signalLight,
      west: inter.approaches.west.signalLight,
    };

    const safety = verifySignalSafety(lights);
    if (!safety.isSafe || inter.safetyViolationDetected) {
      counters.safetyViolations += 1;
      counters.conflictingLightsCount += 1;
    }

    const prev = prevSnapshot.get(node.id);
    if (prev) {
      // Transition audit
      if (prev.phase !== inter.currentPhase) {
        if (!isValidTransition(prev.phase, inter.currentPhase)) {
          counters.safetyViolations += 1;
          counters.directGreenJumps += 1;
        }
        if (prev.phase.endsWith('YELLOW') && prev.elapsed + 1 < prev.yellowTime) {
          counters.safetyViolations += 1;
          counters.yellowUnderRuns += 1;
        }
        if (prev.phase === 'ALL_RED' && prev.elapsed + 1 < prev.allRedTime) {
          counters.safetyViolations += 1;
          counters.allRedUnderRuns += 1;
        }
      }

      // Check departures against the signal phase active during processAdaptiveDepartures() (after stepAdaptiveSignal)
      const phaseLightsAtStep = getDirectionLights(inter.currentPhase);
      dirs.forEach((d) => {
        const deltaServed = inter.approaches[d].totalDeparted - prev.servedByDir[d];
        if (deltaServed > 0) {
          if (phaseLightsAtStep[d] === 'RED' || inter.currentPhase === 'ALL_RED') {
            counters.safetyViolations += 1;
            counters.redOrAllRedCrossings += deltaServed;
          } else if (phaseLightsAtStep[d] === 'YELLOW') {
            counters.yellowClearanceCrossings += deltaServed;
          }
        }
      });
    }

    prevSnapshot.set(node.id, {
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

  return state;
}

function initPrevMap(coord: CorridorCoordinator) {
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
  const st = coord.getCorridorState();
  st.intersections.forEach((node) => {
    const ctrl = coord.getController(node.id)!;
    prev.set(node.id, {
      phase: node.intersection.currentPhase,
      elapsed: node.intersection.phaseTimeElapsed,
      minGreen: ctrl.config.minGreenTime,
      yellowTime: ctrl.config.yellowTime,
      allRedTime: ctrl.config.allRedTime,
      servedByDir: {
        north: node.intersection.approaches.north.totalDeparted,
        south: node.intersection.approaches.south.totalDeparted,
        east: node.intersection.approaches.east.totalDeparted,
        west: node.intersection.approaches.west.totalDeparted,
      },
    });
  });
  return prev;
}

function createSafetyCounters(): SafetyAuditCounters {
  return {
    safetyViolations: 0,
    directGreenJumps: 0,
    yellowUnderRuns: 0,
    allRedUnderRuns: 0,
    redOrAllRedCrossings: 0,
    yellowClearanceCrossings: 0,
    conflictingLightsCount: 0,
  };
}

function verifyConservation(
  coord: CorridorCoordinator,
  extraInjectedAdaptive: number,
  label: string
) {
  const st = coord.getCorridorState();
  let localGen = 0;
  let transferredIn = 0;
  let transferredOut = 0;
  let corridorExited = 0;
  let queued = 0;
  let passesServed = 0;

  st.intersections.forEach((n) => {
    localGen += n.trafficBreakdown.adaptive.localGenerated;
    transferredIn += n.trafficBreakdown.adaptive.transferredIn;
    transferredOut += n.trafficBreakdown.adaptive.transferredOut;
    corridorExited += n.trafficBreakdown.adaptive.corridorExited;
    queued += n.intersection.totalVehiclesQueued;
    passesServed += n.intersection.totalVehiclesServed;
  });

  const inTransit = st.adaptiveVehiclesInTransit.length;
  // Each of the 3 controllers seeds 26 initial vehicles in seedInitialVehicles() (6+5+8+7 = 78 total across corridor)
  const initialSeededTotal = 3 * 26;

  assertEqual(
    transferredIn + inTransit,
    transferredOut + extraInjectedAdaptive,
    `${label}: Link conservation (transferredIn + inTransit === transferredOut + injected)`
  );
  assertEqual(
    initialSeededTotal + localGen + extraInjectedAdaptive,
    corridorExited + queued + inTransit,
    `${label}: Global corridor vehicle conservation (initialSeeded + generated + injected === exited + queued + inTransit)`
  );

  // Verify zero duplicate vehicle IDs inside active queues across all nodes/directions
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

  return {
    vehiclesGenerated: localGen + extraInjectedAdaptive,
    intersectionPassesServed: passesServed,
    uniqueVehiclesExited: corridorExited,
    vehiclesInTransit: inTransit,
    vehiclesRemainingInQueues: queued,
  };
}

interface ScenarioReport {
  id: number;
  name: string;
  durationSec: number;
  seed: number;
  vehiclesGenerated: number;
  intersectionPassesServed: number;
  uniqueVehiclesExited: number;
  vehiclesInTransit: number;
  vehiclesRemainingInQueues: number;
  avgWaitSec: number;
  maxQueueLength: number;
  spillbackEvents: number;
  emergencyResponseSec: string;
  safetyViolations: number;
  yellowClearanceCrossings: number;
  redOrAllRedCrossings: number;
  backendFallbackStatus: string;
  conservationVerified: boolean;
}

async function runScenarioSuite(): Promise<ScenarioReport[]> {
  const reports: ScenarioReport[] = [];

  // Helper to run standard profile scenarios cleanly
  const execScenario = async (params: {
    id: number;
    name: string;
    seed: number;
    durationSec: number;
    level: 'light' | 'moderate' | 'rush_hour' | 'incident';
    interiorScale?: number;
    greenWave?: boolean;
    spillback?: boolean;
    useBackend?: boolean;
    simulateOffline?: boolean;
    setupFn?: (coord: CorridorCoordinator) => number;
    tickHookFn?: (t: number, coord: CorridorCoordinator) => number;
  }): Promise<ScenarioReport> => {
    const coord = new CorridorCoordinator({
      strategy: 'webster',
      baseSeed: params.seed,
      greenWaveEnabled: params.greenWave ?? true,
      enableSpillbackProtection: params.spillback ?? true,
      enableCorridorEmergencyPreemption: true,
      historyCollectionIntervalSec: 5,
      config: { arrivalRateLevel: params.level },
    });

    if (params.useBackend) {
      coord.setUseBackendOptimizer(true);
      if (params.simulateOffline) {
        coord.syncBackendConnectivity(false);
      }
    } else {
      coord.setUseBackendOptimizer(false);
    }

    if (params.interiorScale !== undefined) {
      coord.setInteriorDemandPolicy('custom', params.interiorScale);
    }

    let injected = params.setupFn ? params.setupFn(coord) : 0;
    const prev = initPrevMap(coord);
    const safety = createSafetyCounters();
    let maxQueueObserved = 0;

    for (let t = 1; t <= params.durationSec; t++) {
      if (params.tickHookFn) {
        injected += params.tickHookFn(t, coord);
      }
      const st = stepWithSafetyAudit(coord, prev, safety);
      if (st.totalVehiclesQueued > maxQueueObserved) {
        maxQueueObserved = st.totalVehiclesQueued;
      }
    }

    if (params.simulateOffline) {
      await new Promise((r) => setTimeout(r, 15));
    }

    assertEqual(safety.safetyViolations, 0, `${params.name}: Zero safety violations required`);
    assertEqual(safety.redOrAllRedCrossings, 0, `${params.name}: Zero RED/ALL_RED vehicle crossings`);

    const cons = verifyConservation(coord, injected, params.name);
    const finalState = coord.getCorridorState();

    // Check emergency response times if emergencies occurred
    const emgHist = finalState.emergencyTracking.recentVehicles;
    const emgActive = finalState.emergencyTracking.activeVehicles;
    const allEmg = [...emgHist, ...emgActive];
    const emgPri = finalState.emergencyPriority;
    let emgRespStr = 'N/A';
    if (allEmg.length > 0 || emgPri.totalCompletedCount > 0 || emgPri.activeRequests.length > 0) {
      const cleared = emgHist.filter((v) => v.status === 'cleared');
      const totalClearSec = cleared.map((v) => Math.max(1, v.lastUpdatedSecond - v.detectedAtSecond));
      emgRespStr = `detected=${allEmg.length}, cleared=${cleared.length}, priCompleted=${emgPri.totalCompletedCount}, durations=[${totalClearSec.join(',')}s]`;
    }

    return {
      id: params.id,
      name: params.name,
      durationSec: params.durationSec,
      seed: params.seed,
      vehiclesGenerated: cons.vehiclesGenerated,
      intersectionPassesServed: cons.intersectionPassesServed,
      uniqueVehiclesExited: cons.uniqueVehiclesExited,
      vehiclesInTransit: cons.vehiclesInTransit,
      vehiclesRemainingInQueues: cons.vehiclesRemainingInQueues,
      avgWaitSec: finalState.averageWaitTimeOverall,
      maxQueueLength: maxQueueObserved,
      spillbackEvents: finalState.spillbackSummary.spillbackIncidentsObserved,
      emergencyResponseSec: emgRespStr,
      safetyViolations: safety.safetyViolations,
      yellowClearanceCrossings: safety.yellowClearanceCrossings,
      redOrAllRedCrossings: safety.redOrAllRedCrossings,
      backendFallbackStatus: `${finalState.activeOptimizerSource}/${finalState.backendEmergencySync.syncStatus}`,
      conservationVerified: true,
    };
  };

  // Scenario 1: Low traffic
  reports.push(
    await execScenario({ id: 1, name: 'Low Traffic', seed: 1101, durationSec: 180, level: 'light' })
  );

  // Scenario 2: Moderate traffic
  reports.push(
    await execScenario({ id: 2, name: 'Moderate Traffic', seed: 2202, durationSec: 180, level: 'moderate' })
  );

  // Scenario 3: Rush-hour traffic
  reports.push(
    await execScenario({ id: 3, name: 'Rush-Hour Traffic', seed: 3303, durationSec: 180, level: 'rush_hour' })
  );

  // Scenario 4: Uneven traffic distribution across intersections
  reports.push(
    await execScenario({
      id: 4,
      name: 'Uneven Distribution (INT-01 Heavy, INT-02 Cross-Only, INT-03 Moderate)',
      seed: 4404,
      durationSec: 180,
      level: 'moderate',
      interiorScale: 0.15,
      setupFn: (c) => {
        const c1 = c.getController('int-01')!;
        c1.config = { ...c1.config, arrivalRateLevel: 'rush_hour' };
        const c3 = c.getController('int-03')!;
        c3.config = { ...c3.config, arrivalRateLevel: 'light' };
        return 0;
      },
    })
  );

  // Scenario 5: Sudden traffic surge
  reports.push(
    await execScenario({
      id: 5,
      name: 'Sudden Traffic Surge (Light -> Rush Burst T+40..90 -> Recovery)',
      seed: 5505,
      durationSec: 180,
      level: 'light',
      tickHookFn: (t, c) => {
        if (t === 40) {
          c.updateConfig({ arrivalRateLevel: 'rush_hour' });
        } else if (t === 91) {
          c.updateConfig({ arrivalRateLevel: 'light' });
        }
        return 0;
      },
    })
  );

  // Scenario 6: Downstream bottleneck at INT-03
  reports.push(
    await execScenario({
      id: 6,
      name: 'Downstream Bottleneck (INT-03 High Load + Spillback Guard)',
      seed: 6606,
      durationSec: 180,
      level: 'moderate',
      setupFn: (c) => {
        const c3 = c.getController('int-03')!;
        c3.config = { ...c3.config, arrivalRateLevel: 'rush_hour', maxGreenTime: 25 };
        // Seed initial south bottleneck vehicles at INT-03 via receiveTransferredVehicles
        const batch = Array.from({ length: 18 }, (_, i) => ({
          id: `bn-seed-${i}`,
          direction: 'south' as Direction,
          entrySecond: 0,
          type: 'car' as const,
          originIntersectionId: 'int-02',
          corridorEntrySecond: 0,
        }));
        c3.receiveTransferredVehicles('south', batch, 'adaptive');
        return 18;
      },
    })
  );

  // Scenario 7: Emergency entering at INT-01
  reports.push(
    await execScenario({
      id: 7,
      name: 'Emergency Entering at INT-01 (South Corridor Traversal)',
      seed: 7707,
      durationSec: 240,
      level: 'moderate',
      tickHookFn: (t, c) => {
        if (t === 15) {
          const res = c.submitOperatorEmergencyRequest({
            category: 'ambulance',
            intersectionId: 'int-01',
            travelDirection: 'south',
            vehicleId: 'amb-sc7-1',
          });
          assertEqual(res.accepted, true, 'Scenario 7 emergency accepted at INT-01');
          return 1;
        }
        return 0;
      },
    })
  );

  // Scenario 8: Emergency entering at INT-02
  reports.push(
    await execScenario({
      id: 8,
      name: 'Emergency Entering at INT-02',
      seed: 8808,
      durationSec: 180,
      level: 'moderate',
      tickHookFn: (t, c) => {
        if (t === 18) {
          const res = c.submitOperatorEmergencyRequest({
            category: 'fire_truck',
            intersectionId: 'int-02',
            travelDirection: 'south',
            vehicleId: 'fire-sc8-1',
          });
          assertEqual(res.accepted, true, 'Scenario 8 emergency accepted at INT-02');
          return 1;
        }
        return 0;
      },
    })
  );

  // Scenario 9: Multiple simultaneous/overlapping emergencies
  reports.push(
    await execScenario({
      id: 9,
      name: 'Multiple Simultaneous Emergencies (INT-01, INT-02, INT-03)',
      seed: 9909,
      durationSec: 200,
      level: 'moderate',
      tickHookFn: (t, c) => {
        if (t === 10) {
          const r = c.submitOperatorEmergencyRequest({
            category: 'ambulance',
            intersectionId: 'int-01',
            travelDirection: 'south',
            vehicleId: 'multi-amb-1',
          });
          assertEqual(r.accepted, true, 'Multi-emg 1 accepted');
          return 1;
        }
        if (t === 14) {
          const r = c.submitOperatorEmergencyRequest({
            category: 'fire_truck',
            intersectionId: 'int-02',
            travelDirection: 'east',
            vehicleId: 'multi-fire-2',
          });
          assertEqual(r.accepted, true, 'Multi-emg 2 accepted');
          return 1;
        }
        if (t === 20) {
          const r = c.submitOperatorEmergencyRequest({
            category: 'police',
            intersectionId: 'int-03',
            travelDirection: 'north',
            vehicleId: 'multi-pol-3',
          });
          assertEqual(r.accepted, true, 'Multi-emg 3 accepted');
          return 1;
        }
        return 0;
      },
    })
  );

  // Scenario 10: Backend unavailable during active simulation (fetch rejection mock)
  const origFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new Error('ECONNREFUSED'))) as typeof fetch;
  try {
    reports.push(
      await execScenario({
        id: 10,
        name: 'Backend Unavailable During Active Simulation (Offline Fallback)',
        seed: 1010,
        durationSec: 180,
        level: 'moderate',
        useBackend: true,
        simulateOffline: true,
      })
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  console.log('SCENARIO_MATRIX_JSON:', JSON.stringify(reports));
  return reports;
}

function testStrategyComparisonAndDynamicSwitch(): void {
  const strategies: OptimizationStrategy[] = ['fixed', 'webster', 'predictive'];
  const seeds = [2024, 4242];
  const profiles: Array<'moderate' | 'rush_hour'> = ['moderate', 'rush_hour'];
  const matrix: Array<Record<string, unknown>> = [];

  for (const profile of profiles) {
    for (const seed of seeds) {
      for (const strategy of strategies) {
        const coord = new CorridorCoordinator({
          strategy,
          baseSeed: seed,
          greenWaveEnabled: true,
          enableSpillbackProtection: true,
          enableCorridorEmergencyPreemption: true,
          historyCollectionIntervalSec: 5,
          config: { arrivalRateLevel: profile },
        });
        coord.setUseBackendOptimizer(false);

        const prev = initPrevMap(coord);
        const safety = createSafetyCounters();
        let maxQ = 0;

        for (let t = 1; t <= 180; t++) {
          const st = stepWithSafetyAudit(coord, prev, safety);
          if (st.totalVehiclesQueued > maxQ) maxQ = st.totalVehiclesQueued;
          assertEqual(st.optimizationStrategy, strategy, `Strategy ${strategy} remains set`);
          assertEqual(st.nodeStrategies['int-01'], strategy, `INT-01 strategy=${strategy}`);
          assertEqual(st.nodeStrategies['int-02'], strategy, `INT-02 strategy=${strategy}`);
          assertEqual(st.nodeStrategies['int-03'], strategy, `INT-03 strategy=${strategy}`);
        }

        assertEqual(safety.safetyViolations, 0, `Strategy ${strategy}/${profile}/${seed}: 0 safety violations`);
        const cons = verifyConservation(coord, 0, `Strategy-${strategy}-${profile}-${seed}`);
        const fin = coord.getCorridorState();

        matrix.push({
          profile,
          seed,
          strategy,
          passesServed: cons.intersectionPassesServed,
          uniqueExited: cons.uniqueVehiclesExited,
          avgWaitSec: fin.averageWaitTimeOverall,
          maxQueue: maxQ,
          remainingQueued: cons.vehiclesRemainingInQueues,
          spillbackEvents: fin.spillbackSummary.spillbackIncidentsObserved,
          safetyViolations: safety.safetyViolations,
        });
      }
    }
  }

  // Verify dynamic strategy switching mid-run preserves simulationSecond and queues + rejects stale backend decisions
  const dyn = new CorridorCoordinator({
    strategy: 'fixed',
    baseSeed: 8181,
    config: { arrivalRateLevel: 'moderate' },
  });
  dyn.setUseBackendOptimizer(true);
  for (let t = 1; t <= 25; t++) dyn.step();

  const preClock = dyn.corridorSecond;
  const preQueues = dyn.getCorridorState().perIntersectionQueueCounts;
  dyn.setStrategy('predictive');
  assertEqual(dyn.corridorSecond, preClock, 'Strategy switch preserves simulationSecond');
  assertEqual(
    JSON.stringify(dyn.getCorridorState().perIntersectionQueueCounts),
    JSON.stringify(preQueues),
    'Strategy switch preserves node queues'
  );
  // Stale backend decision from strategyVersion 0 rejected after switch to strategyVersion 1
  const c1 = dyn.getController('int-01')!;
  const acceptedStale = c1.acceptBackendRecommendation(
    {
      strategy: 'fixed',
      selectedPhase: 'NORTH_SOUTH',
      recommendedGreenDuration: 30,
      congestionStatus: 'MODERATE',
      reason: 'Stale test payload',
      algorithm: 'Test',
      metrics: { nsScore: 10, ewScore: 8, starvationThreshold: 50 },
    },
    25,
    c1.simulationEpoch,
    0 // stale strategyVersion!
  );
  assertEqual(acceptedStale, false, 'Controller rejects stale strategyVersion backend recommendation');

  console.log('STRATEGY_COMPARISON_JSON:', JSON.stringify(matrix));
}

function testEnduranceBoundedMemoryAndPerformance(): void {
  const milestones = [1000, 3000, 5000, 7500, 10000];
  const milestoneMetrics: Array<Record<string, unknown>> = [];

  const coord = new CorridorCoordinator({
    strategy: 'predictive',
    baseSeed: 4242,
    enableReverseLinks: true,
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: true,
    historyCollectionIntervalSec: 5,
    config: { arrivalRateLevel: 'moderate' },
  });
  coord.setUseBackendOptimizer(false);

  const prev = initPrevMap(coord);
  const safety = createSafetyCounters();

  let totalStepMs = 0;
  let maxSingleStepMs = 0;
  let injectedEmergencies = 0;

  const initialMem = process.memoryUsage();

  for (let t = 1; t <= 10000; t++) {
    if (t === 50 || t === 2500 || t === 6500) {
      const r = coord.submitOperatorEmergencyRequest({
        category: t === 50 ? 'ambulance' : t === 2500 ? 'fire_truck' : 'police',
        intersectionId: 'int-01',
        travelDirection: 'south',
        vehicleId: `endurance-emg-${t}`,
      });
      if (r.accepted) injectedEmergencies += 1;
    }

    const t0 = performance.now();
    stepWithSafetyAudit(coord, prev, safety);
    const dt = performance.now() - t0;
    totalStepMs += dt;
    if (dt > maxSingleStepMs) maxSingleStepMs = dt;

    if (milestones.includes(t)) {
      const cons = verifyConservation(coord, injectedEmergencies, `Endurance@${t}`);
      const st = coord.getCorridorState();
      const dedup = coord.getLinkDedupStats();
      const mem = process.memoryUsage();

      const maxRecordedLink = Math.max(...dedup.map((d) => d.recordedAdaptiveCount));
      const maxDeliveredLink = Math.max(...dedup.map((d) => d.deliveredAdaptiveCount));
      const commSvc = coord.getCommunicationService();
      const maxInbox = Math.max(
        ...(['int-01', 'int-02', 'int-03'] as const).map(
          (id) => commSvc.getDeliveredMessages(id, 1000).length
        )
      );

      // Assert all bounded collections respect configured ceilings!
      assert(maxRecordedLink <= MAX_LINK_TRANSIT_DEDUP_IDS + 64, `Link recordedIds bounded at ${t}`);
      assert(maxDeliveredLink <= MAX_LINK_TRANSIT_DEDUP_IDS + 64, `Link deliveredIds bounded at ${t}`);
      assert(
        coord.getHistoricalService().getRecordsForEpoch(0).length <= 540,
        `History records <= 540 at ${t}`
      );
      assert(
        st.historicalAnalytics.eventTimeline.length <= 48,
        `History eventTimeline <= 48 at ${t}`
      );
      assert(st.anomalySnapshot.recentHistory.length <= 32, `Anomaly recentHistory <= 32 at ${t}`);
      assert(st.anomalySnapshot.corridorEvents.length <= 16, `Anomaly corridorEvents <= 16 at ${t}`);
      assert(st.emergencyTracking.recentVehicles.length <= 32, `Emergency history <= 32 at ${t}`);
      assert(st.corridorDiagnostics.length <= 50, `Corridor diagnostics <= 50 at ${t}`);
      assert(maxInbox <= 30, `Communication inbox <= 30 per node at ${t}`);
      assert(st.performanceAnalytics.benchmarkRuns.length <= 12, `Benchmarks <= 12 at ${t}`);

      milestoneMetrics.push({
        tick: t,
        avgStepMs: roundTo(totalStepMs / t, 4),
        maxStepMs: roundTo(maxSingleStepMs, 3),
        heapUsedMB: roundTo(mem.heapUsed / (1024 * 1024), 2),
        rssMB: roundTo(mem.rss / (1024 * 1024), 2),
        totalQueued: cons.vehiclesRemainingInQueues,
        inTransit: cons.vehiclesInTransit,
        exited: cons.uniqueVehiclesExited,
        maxLinkDedup: maxRecordedLink,
        historyRecords: coord.getHistoricalService().getRecordsForEpoch(0).length,
        anomalyHistory: st.anomalySnapshot.recentHistory.length,
        emergencyHistory: st.emergencyTracking.recentVehicles.length,
        diagnosticsCount: st.corridorDiagnostics.length,
        safetyViolations: safety.safetyViolations,
      });
    }
  }

  assertEqual(safety.safetyViolations, 0, '10,000-tick endurance run has ZERO safety violations');

  // Measure benchmark / prediction / anomaly / SSR UI overhead using genuine coordinator payloads
  const coordInternal = coord as unknown as {
    buildAdvancedCorridorPredictionRequest: (
      t: number
    ) => Parameters<typeof computeAdvancedCorridorPrediction>[0];
    buildAnomalyEvaluationRequest: (adv?: unknown) => unknown;
    updateLocalAnomalies: (req: unknown) => void;
  };
  const advReq = coordInternal.buildAdvancedCorridorPredictionRequest(coord.corridorSecond);
  const anomReq = coordInternal.buildAnomalyEvaluationRequest(advReq);

  const p0 = performance.now();
  for (let i = 0; i < 100; i++) {
    computeAdvancedCorridorPrediction(advReq);
  }
  const avgAdvPredMs = roundTo((performance.now() - p0) / 100, 4);

  const a0 = performance.now();
  for (let i = 0; i < 100; i++) {
    coordInternal.updateLocalAnomalies(anomReq);
  }
  const avgAnomalyEvalMs = roundTo((performance.now() - a0) / 100, 4);

  const ui0 = performance.now();
  for (let i = 0; i < 10; i++) {
    renderToStaticMarkup(React.createElement(TrafficProvider, null, React.createElement(DashboardPage)));
    renderToStaticMarkup(React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage)));
  }
  const avgDualSsrRenderMs = roundTo((performance.now() - ui0) / 10, 3);

  // Verify reset determinism after 10,000 ticks
  coord.reset();
  const afterReset = coord.getCorridorState();
  assertEqual(afterReset.simulationSecond, 0, 'Post-endurance reset restores simulationSecond=0');
  assertEqual(afterReset.totalVehiclesQueued, 78, 'Post-endurance reset restores initial seeded totalVehiclesQueued=78 (26x3)');
  assertEqual(afterReset.totalVehiclesServed, 0, 'Post-endurance reset restores totalVehiclesServed=0');

  const fresh = new CorridorCoordinator({
    strategy: 'predictive',
    baseSeed: 4242,
    enableReverseLinks: true,
    greenWaveEnabled: true,
    enableSpillbackProtection: true,
    enableCorridorEmergencyPreemption: true,
    historyCollectionIntervalSec: 5,
    config: { arrivalRateLevel: 'moderate' },
  });
  fresh.setUseBackendOptimizer(false);

  for (let i = 0; i < 100; i++) {
    coord.step();
    fresh.step();
  }
  assertEqual(
    coord.getCorridorState().totalVehiclesServed,
    fresh.getCorridorState().totalVehiclesServed,
    'Reset corridor reproduces deterministic clean run identically'
  );
  assertEqual(
    JSON.stringify(coord.getCorridorState().perIntersectionQueueCounts),
    JSON.stringify(fresh.getCorridorState().perIntersectionQueueCounts),
    'Reset corridor reproduces identical per-node queue distribution'
  );

  console.log(
    'ENDURANCE_SUMMARY_JSON:',
    JSON.stringify({
      initialHeapMB: roundTo(initialMem.heapUsed / (1024 * 1024), 2),
      total10kMs: roundTo(totalStepMs, 2),
      avgStepMs10k: roundTo(totalStepMs / 10000, 4),
      maxStepMs10k: roundTo(maxSingleStepMs, 3),
      avgAdvPredictionEvalMs: avgAdvPredMs,
      avgAnomalyEvalMs,
      avgDualPageSsrRenderMs: avgDualSsrRenderMs,
      milestones: milestoneMetrics,
    })
  );
}

async function main(): Promise<void> {
  await runScenarioSuite();
  testStrategyComparisonAndDynamicSwitch();
  testEnduranceBoundedMemoryAndPerformance();
  console.log('ALL STAGE 8.2 E2E, SCENARIO, SAFETY & 10,000-TICK ENDURANCE TESTS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

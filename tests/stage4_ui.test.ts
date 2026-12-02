import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PredictiveForecastPanelView } from '../src/components/analytics/PredictiveForecastPanel';
import { StrategySelectorView } from '../src/components/corridor/StrategySelectorPanel';
import {
  deriveIntersectionStrategyStatus,
  isPredictivePanelRelevant,
  STRATEGY_OPTIONS,
  StrategyStatusBadge,
} from '../src/components/corridor/StrategyStatusBadge';
import { Navbar } from '../src/components/Navbar';
import { TrafficProvider } from '../src/context/TrafficContext';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { IntersectionController } from '../src/engine/intersectionController';
import { TrafficSimulationEngine } from '../src/engine/trafficEngine';
import { DashboardPage } from '../src/pages/DashboardPage';
import { IntersectionMapPage } from '../src/pages/IntersectionMapPage';
import { CongestionForecast, OptimizationDecision } from '../src/types/traffic';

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

function makeForecast(overrides: Partial<CongestionForecast> = {}): CongestionForecast {
  return {
    intersectionId: 'int-02',
    generatedAtSimSec: 12,
    source: 'local',
    algorithm: 'Deterministic Forecast Engine',
    windowSamples: 10,
    currentQueue: 12,
    arrivalRatePerMin: 28,
    departureRatePerMin: 22,
    netFlowPerMin: 6,
    queueSlopePerMin: 5.5,
    averageWaitTime: 18,
    trend: 'GROWING',
    riskLevel: 'HIGH',
    confidence: 0.78,
    horizons: {
      30: { horizonSec: 30, predictedQueue: 15, deltaFromCurrent: 3, predictedDensity: 54, riskLevel: 'MEDIUM' },
      60: { horizonSec: 60, predictedQueue: 18, deltaFromCurrent: 6, predictedDensity: 65, riskLevel: 'HIGH' },
      120: { horizonSec: 120, predictedQueue: 23, deltaFromCurrent: 11, predictedDensity: 80, riskLevel: 'HIGH' },
    },
    factors: [
      {
        code: 'POSITIVE_NET_INFLOW',
        label: 'Positive Net Inflow',
        impact: 'increasing',
        detail: 'Arrivals exceed departures.',
      },
    ],
    summary: 'Queues growing moderately over the next 60s.',
    ...overrides,
  };
}

function makePredictiveDecision(forecastUsed: boolean, fallbackReason: string | null = null): OptimizationDecision {
  return {
    id: 'opt-ui-1',
    intersectionId: 'int-02',
    timestamp: '12:00:12',
    strategy: 'predictive',
    selectedPhase: 'NORTH_SOUTH',
    targetState: 'NORTH_SOUTH_GREEN',
    recommendedGreenDuration: forecastUsed ? 30 : 25,
    congestionStatus: 'HIGH',
    reason: forecastUsed ? 'Predictive optimization adjusted green duration.' : 'Webster fallback active.',
    inputs: {
      nsVehicles: 8,
      ewVehicles: 4,
      nsDensity: 45,
      ewDensity: 20,
      nsMaxWaitTime: 18,
      ewMaxWaitTime: 12,
      currentPhase: 'NORTH_SOUTH_GREEN',
    },
    metrics: {
      nsScore: 48,
      ewScore: 30,
      starvationDetected: false,
      starvingDirection: null,
    },
    predictiveContext: {
      forecastUsed,
      forecastAgeSec: forecastUsed ? 0 : null,
      confidenceWeight: forecastUsed ? 0.7167 : 0,
      nsPredictiveBonus: forecastUsed ? 6 : 0,
      ewPredictiveBonus: 0,
      greenAdjustmentSec: forecastUsed ? 4 : 0,
      nsAxisSlopePerSec: 0.25,
      ewAxisSlopePerSec: 0,
      fallbackReason,
    },
  };
}

// 1. Default strategy selection is Webster + descriptions distinguish Fixed, Webster, and Predictive
runTest('Default strategy selection is Webster and options expose clear descriptions', () => {
  const engine = new TrafficSimulationEngine();
  const corridor = new CorridorCoordinator();

  assertEqual(engine.getStrategy(), 'webster', 'Engine defaults to webster');
  assertEqual(corridor.getStrategy(), 'webster', 'Corridor defaults to webster');
  assertEqual(corridor.getCorridorStrategies()['int-01'], 'webster', 'int-01 defaults to webster');
  assertEqual(corridor.getCorridorStrategies()['int-02'], 'webster', 'int-02 defaults to webster');
  assertEqual(corridor.getCorridorStrategies()['int-03'], 'webster', 'int-03 defaults to webster');

  assertEqual(STRATEGY_OPTIONS.length, 3, 'Exactly 3 strategies configured');
  const html = renderToStaticMarkup(
    React.createElement(
      TrafficProvider,
      null,
      React.createElement(Navbar),
      React.createElement(IntersectionMapPage)
    )
  );

  assert(html.includes('Predictable fixed-duration cycles.'), 'Fixed description rendered');
  assert(html.includes('Adaptive optimization based on current traffic demand.'), 'Webster description rendered');
  assert(html.includes('Adaptive optimization informed by congestion forecasts.'), 'Predictive description rendered');
  assert(html.includes('Global: Webster'), 'Intersection cards display Global: Webster by default');
  assert(html.includes('Webster Demand Control'), 'Intersection cards show active Webster Demand Control');
});

// 2. Global strategy change updates all intersections and clears overrides cleanly
runTest('Global strategy update synchronizes all intersections and clears per-node overrides', () => {
  const corridor = new CorridorCoordinator();
  corridor.setUseBackendOptimizer(false);
  corridor.setNodeStrategy('int-01', 'fixed');
  corridor.setNodeStrategy('int-03', 'predictive');
  assertEqual(corridor.getCorridorStrategies()['int-01'], 'fixed', 'Pre-condition override on int-01');
  assertEqual(corridor.getCorridorStrategies()['int-03'], 'predictive', 'Pre-condition override on int-03');

  // Switching global updates all nodes and clears individual overrides
  corridor.setStrategy('predictive');
  const strategiesAfterGlobal = corridor.getCorridorStrategies();
  assertEqual(corridor.getStrategy(), 'predictive', 'Global strategy changed to predictive');
  assertEqual(strategiesAfterGlobal['int-01'], 'predictive', 'int-01 updated to global predictive');
  assertEqual(strategiesAfterGlobal['int-02'], 'predictive', 'int-02 updated to global predictive');
  assertEqual(strategiesAfterGlobal['int-03'], 'predictive', 'int-03 updated to global predictive');

  const selectorHtml = renderToStaticMarkup(
    React.createElement(StrategySelectorView, {
      globalStrategy: corridor.getStrategy(),
      nodeStrategies: strategiesAfterGlobal,
      corridorState: corridor.getCorridorState(),
      backendStatus: 'offline',
      useBackendOptimizer: true,
      onSelectGlobalStrategy: () => {},
      onSelectNodeStrategy: () => {},
    })
  );
  assert(!selectorHtml.includes('Node Override Active'), 'Override count badge cleared after global change');
  assert(
    selectorHtml.includes('Backend Offline — Local Strategy Fallback Active'),
    'Offline backend connectivity banner explains local fallback clearly'
  );
});

// 3. Per-node strategy override works and UI distinguishes Global vs Override vs Active control
runTest('Per-node override clearly distinguishes global, override, and active control labels', () => {
  const corridor = new CorridorCoordinator({ strategy: 'webster' });
  corridor.setUseBackendOptimizer(false);
  corridor.setNodeStrategy('int-01', 'fixed');
  corridor.setNodeStrategy('int-03', 'predictive');

  for (let i = 0; i < 6; i++) {
    corridor.step();
  }

  const state = corridor.getCorridorState();
  const nodeStrategies = corridor.getCorridorStrategies();
  assertEqual(corridor.getStrategy(), 'webster', 'Global remains webster');
  assertEqual(nodeStrategies['int-01'], 'fixed', 'int-01 override fixed');
  assertEqual(nodeStrategies['int-02'], 'webster', 'int-02 remains webster');
  assertEqual(nodeStrategies['int-03'], 'predictive', 'int-03 override predictive');

  const html = renderToStaticMarkup(
    React.createElement(StrategySelectorView, {
      globalStrategy: 'webster',
      nodeStrategies,
      corridorState: state,
      backendStatus: 'connected',
      useBackendOptimizer: true,
      onSelectGlobalStrategy: () => {},
      onSelectNodeStrategy: () => {},
    })
  );

  assert(html.includes('2 Node Override Active'), 'Displays count of overridden corridor nodes');
  assert(html.includes('Override: Fixed (Global: Webster)'), 'int-01 displays Fixed override vs Global Webster');
  assert(html.includes('Fixed Cycle Control'), 'int-01 displays Fixed Cycle Control active mode');
  assert(html.includes('Global: Webster'), 'int-02 displays Global Webster');
  assert(html.includes('Webster Demand Control'), 'int-02 displays Webster Demand Control active mode');
  assert(html.includes('Override: Predictive (Global: Webster)'), 'int-03 displays Predictive override vs Global Webster');
  assert(html.includes('Use Global'), 'Overridden nodes offer one-click reset to global');
});

// 4. Active strategy status helper accurately matches controller predictive vs fallback vs emergency states
runTest('Active strategy status accurately mirrors controller state and avoids false predictive claims', () => {
  const freshForecast = makeForecast({ generatedAtSimSec: 12, windowSamples: 10, confidence: 0.78 });

  const activePredictive = deriveIntersectionStrategyStatus({
    globalStrategy: 'predictive',
    configuredStrategy: 'predictive',
    simulationSecond: 12,
    emergencyActive: false,
    latestDecision: makePredictiveDecision(true),
    forecast: freshForecast,
  });
  assertEqual(activePredictive.sourceMode, 'predictive_forecast', 'Predictive active when forecastUsed=true');
  assertEqual(activePredictive.activeControlLabel, 'Predictive (Forecast Active)', 'Label states forecast active');

  const staleDecisionFallback = deriveIntersectionStrategyStatus({
    globalStrategy: 'predictive',
    configuredStrategy: 'predictive',
    simulationSecond: 20,
    emergencyActive: false,
    latestDecision: makePredictiveDecision(false, 'Forecast rejected: stale (8s > 6s)'),
    forecast: makeForecast({ generatedAtSimSec: 12 }),
  });
  assertEqual(staleDecisionFallback.sourceMode, 'predictive_fallback', 'Fallback when forecastUsed=false');
  assertEqual(staleDecisionFallback.activeControlLabel, 'Webster Fallback Active', 'Never implies predictive active on fallback');

  const emergencyStatus = deriveIntersectionStrategyStatus({
    globalStrategy: 'predictive',
    configuredStrategy: 'predictive',
    simulationSecond: 12,
    emergencyActive: true,
    emergencyDirection: 'north',
    latestDecision: makePredictiveDecision(true),
    forecast: freshForecast,
  });
  assertEqual(emergencyStatus.sourceMode, 'emergency', 'Emergency preemption overrides strategy control display');
});

// 5. Strategy selection does not reset simulation time, queues, phase elapsed timers, or metrics
runTest('Switching strategies preserves simulation time, queues, phase timers, and metrics', () => {
  const engine = new TrafficSimulationEngine();
  const corridor = new CorridorCoordinator();
  engine.useBackendOptimizer = false;
  corridor.setUseBackendOptimizer(false);

  for (let i = 0; i < 8; i++) {
    engine.step();
    corridor.step();
  }

  const timeBefore = engine.simulationSecond;
  const queuedBefore = engine.intersection.totalVehiclesQueued;
  const phaseBefore = engine.intersection.currentPhase;
  const elapsedBefore = engine.intersection.phaseTimeElapsed;
  const corridorTimeBefore = corridor.getCorridorState().simulationSecond;
  const corridorQueuesBefore = corridor.getCorridorState().perIntersectionQueueCounts;

  engine.setStrategy('predictive');
  corridor.setStrategy('predictive');
  corridor.setNodeStrategy('int-01', 'fixed');

  assertEqual(engine.simulationSecond, timeBefore, 'Engine simulationSecond unchanged');
  assertEqual(engine.intersection.totalVehiclesQueued, queuedBefore, 'Engine queue unchanged');
  assertEqual(engine.intersection.currentPhase, phaseBefore, 'Engine phase unchanged');
  assertEqual(engine.intersection.phaseTimeElapsed, elapsedBefore, 'Engine phase elapsed unchanged');

  const corridorAfter = corridor.getCorridorState();
  assertEqual(corridorAfter.simulationSecond, corridorTimeBefore, 'Corridor clock unchanged');
  assertEqual(corridorAfter.perIntersectionQueueCounts['int-01'], corridorQueuesBefore['int-01'], 'int-01 queue preserved');
  assertEqual(corridorAfter.perIntersectionQueueCounts['int-02'], corridorQueuesBefore['int-02'], 'int-02 queue preserved');
  assertEqual(corridorAfter.perIntersectionQueueCounts['int-03'], corridorQueuesBefore['int-03'], 'int-03 queue preserved');
});

// 6. Predictive panel only appears when relevant (hidden on Fixed/Webster, shown when Predictive global or per-node)
runTest('PredictiveForecastPanel is hidden for Fixed/Webster and shown only when Predictive is active', () => {
  assertEqual(
    isPredictivePanelRelevant('webster', { 'int-01': 'webster', 'int-02': 'webster', 'int-03': 'webster' }),
    false,
    'Hidden under all-Webster'
  );
  assertEqual(
    isPredictivePanelRelevant('fixed', { 'int-01': 'fixed', 'int-02': 'fixed', 'int-03': 'fixed' }),
    false,
    'Hidden under all-Fixed'
  );
  assertEqual(
    isPredictivePanelRelevant('webster', { 'int-01': 'webster', 'int-02': 'predictive', 'int-03': 'webster' }),
    true,
    'Shown when any corridor node overrides to Predictive'
  );
  assertEqual(
    isPredictivePanelRelevant('predictive', { 'int-01': 'predictive', 'int-02': 'predictive', 'int-03': 'predictive' }),
    true,
    'Shown when global strategy is Predictive'
  );

  // Verify IntersectionMapPage defaults to Webster -> PredictiveForecastPanel is NOT rendered initially!
  const defaultMapHtml = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(
    !defaultMapHtml.includes('Predictive Congestion Forecast'),
    'Default Webster IntersectionMapPage does not clutter UI with PredictiveForecastPanel'
  );
});

// 7. Invalid forecast (unavailable, stale, under-warmed, low-confidence) renders fallback explanations honestly
runTest('PredictiveForecastPanel explains unavailable, stale, under-warmed, and low-confidence fallback clearly', () => {
  const corridor = new CorridorCoordinator({ strategy: 'predictive' });
  corridor.setUseBackendOptimizer(false);
  corridor.step(); // t=1 -> only 1 sample (<4 min samples)
  const warmState = corridor.getCorridorState();

  // Case A: Unavailable forecast (null)
  const unavailableHtml = renderToStaticMarkup(
    React.createElement(PredictiveForecastPanelView, {
      corridorState: { ...warmState, forecastSummary: null, intersections: warmState.intersections.map((n) => ({ ...n, forecast: null })) },
      selectedCorridorNodeId: 'int-02',
      onSelectNode: () => {},
      globalStrategy: 'predictive',
      nodeStrategies: corridor.getCorridorStrategies(),
      primaryForecast: null,
    })
  );
  assert(unavailableHtml.includes('Webster Fallback Active (Predictive Not Active)'), 'Null forecast marks fallback active');
  assert(unavailableHtml.includes('Telemetry: Unavailable'), 'Null forecast shows Telemetry: Unavailable');
  assert(unavailableHtml.includes('Forecast unavailable for'), 'Null forecast explains sample requirement');

  // Case B: Under-warmed forecast (<4 samples)
  const underWarmedHtml = renderToStaticMarkup(
    React.createElement(PredictiveForecastPanelView, {
      corridorState: warmState,
      selectedCorridorNodeId: 'int-02',
      onSelectNode: () => {},
      globalStrategy: 'predictive',
      nodeStrategies: corridor.getCorridorStrategies(),
      primaryForecast: warmState.intersections[1].forecast ?? null,
    })
  );
  assert(underWarmedHtml.includes('Under-warmed (1/4 samples)'), 'Shows exact under-warmed sample count');
  assert(underWarmedHtml.includes('Webster Fallback Active (Predictive Not Active)'), 'Under-warmed shows Webster fallback');

  // Case C: Stale forecast (>6s) + Low confidence (<40%)
  const staleForecast = makeForecast({ generatedAtSimSec: 4, windowSamples: 10, confidence: 0.8 });
  const staleHtml = renderToStaticMarkup(
    React.createElement(PredictiveForecastPanelView, {
      corridorState: {
        ...warmState,
        simulationSecond: 14,
        forecastSummary: null,
        intersections: warmState.intersections.map((n) => (n.id === 'int-02' ? { ...n, forecast: staleForecast } : n)),
      },
      selectedCorridorNodeId: 'int-02',
      onSelectNode: () => {},
      globalStrategy: 'predictive',
      nodeStrategies: corridor.getCorridorStrategies(),
      primaryForecast: staleForecast,
    })
  );
  assert(staleHtml.includes('Stale (10s &gt; 6s)'), 'Explains stale age threshold');
  assert(staleHtml.includes('Webster Fallback Active'), 'Stale forecast shows Webster fallback');

  const lowConfForecast = makeForecast({ generatedAtSimSec: 14, windowSamples: 10, confidence: 0.32 });
  const lowConfHtml = renderToStaticMarkup(
    React.createElement(PredictiveForecastPanelView, {
      corridorState: {
        ...warmState,
        simulationSecond: 14,
        forecastSummary: null,
        intersections: warmState.intersections.map((n) => (n.id === 'int-02' ? { ...n, forecast: lowConfForecast } : n)),
      },
      selectedCorridorNodeId: 'int-02',
      onSelectNode: () => {},
      globalStrategy: 'predictive',
      nodeStrategies: corridor.getCorridorStrategies(),
      primaryForecast: lowConfForecast,
    })
  );
  assert(lowConfHtml.includes('Low Confidence (32%)'), 'Explains low confidence threshold');

  // Case D: Valid forecast actually used -> badge reflects Forecast Active and shows bonus context
  const ctrlWithValidDecision = new IntersectionController({ id: 'int-02', arrivalSeed: 4242, strategy: 'predictive' });
  const nodeClone = {
    ...warmState.intersections[1],
    id: 'int-02',
    optimizationStrategy: 'predictive' as const,
    optimizationHistory: [makePredictiveDecision(true)],
    forecast: makeForecast({ generatedAtSimSec: 14, windowSamples: 12, confidence: 0.82 }),
  };
  assertEqual(ctrlWithValidDecision.getStrategy(), 'predictive', 'Controller strategy matches predictive');
  const activeHtml = renderToStaticMarkup(
    React.createElement(StrategyStatusBadge, {
      globalStrategy: 'predictive',
      configuredStrategy: 'predictive',
      simulationSecond: 14,
      emergencyActive: false,
      latestDecision: nodeClone.optimizationHistory[0],
      forecast: nodeClone.forecast,
    })
  );
  assert(activeHtml.includes('Predictive (Forecast Active)'), 'Active predictive decision renders forecast active badge');
});

// 8. Reset preserves global strategy and per-intersection overrides per Step 2 semantics
runTest('Reset clears queues and clocks while preserving global and per-node strategy selections', () => {
  const engine = new TrafficSimulationEngine();
  const corridor = new CorridorCoordinator({ strategy: 'fixed' });
  corridor.setNodeStrategy('int-03', 'predictive');
  engine.setStrategy('fixed');
  engine.useBackendOptimizer = false;
  corridor.setUseBackendOptimizer(false);

  for (let i = 0; i < 6; i++) {
    engine.step();
    corridor.step();
  }
  assert(engine.simulationSecond === 6 && corridor.getCorridorState().simulationSecond === 6, 'Clocks ran to t=6');

  engine.reset();
  corridor.reset();

  assertEqual(engine.simulationSecond, 0, 'Engine clock reset to 0');
  assertEqual(corridor.getCorridorState().simulationSecond, 0, 'Corridor clock reset to 0');
  assertEqual(engine.getStrategy(), 'fixed', 'Engine preserved fixed strategy after reset');
  assertEqual(corridor.getStrategy(), 'fixed', 'Corridor preserved global fixed strategy after reset');
  assertEqual(corridor.getCorridorStrategies()['int-01'], 'fixed', 'int-01 preserved fixed after reset');
  assertEqual(corridor.getCorridorStrategies()['int-03'], 'predictive', 'int-03 preserved predictive override after reset');
});

// 9. Existing dashboard pages (DashboardPage + IntersectionMapPage) render cleanly intact
runTest('Existing DashboardPage and IntersectionMapPage render cleanly without regression', () => {
  const dashHtml = renderToStaticMarkup(
    React.createElement(
      TrafficProvider,
      null,
      React.createElement(DashboardPage)
    )
  );
  assert(dashHtml.includes('Signal Controller Status'), 'SignalStatusPanel intact on DashboardPage');
  assert(dashHtml.includes('Optimization Strategy'), 'Compact StrategySelectorPanel integrated on DashboardPage');

  const mapHtml = renderToStaticMarkup(
    React.createElement(TrafficProvider, null, React.createElement(IntersectionMapPage))
  );
  assert(mapHtml.includes('Urban Corridor Network Map'), 'IntersectionMapPage header intact');
  assert(mapHtml.includes('Green-Wave Coordination'), 'GreenWaveControlPanel intact');
  assert(mapHtml.includes('Corridor Safety'), 'CorridorSafetyMonitor intact');
  assert(mapHtml.includes('Corridor Network Analytics'), 'CorridorAnalyticsPanel intact');
});

console.log(`All ${passed} Stage 4 UI integration tests passed.`);

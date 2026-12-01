import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { CorridorCoordinator } from '../engine/corridorCoordinator';
import { TrafficSimulationEngine } from '../engine/trafficEngine';
import { backendClient } from '../services/backendClient';
import {
  AIActivityLogEntry,
  BenchmarkConfigSpec,
  BenchmarkSuiteResult,
  CongestionForecast,
  ControlMode,
  CorridorState,
  Direction,
  DualComparisonState,
  GreenWaveConfig,
  HistoricalAnalyticsSnapshot,
  HistoricalQueryFilter,
  InteriorDemandMode,
  IntersectionData,
  OperatorEmergencyDispatchResult,
  OperatorEmergencyRequestInput,
  OptimizationDecision,
  OptimizationStrategy,
  SimulationConfig,
} from '../types/traffic';

export interface TrafficContextType {
  // Single-Intersection State (Phase 1 compatibility preserved)
  intersection: IntersectionData;
  simulationSecond: number;
  isRunning: boolean;
  config: SimulationConfig;
  activityLogs: AIActivityLogEntry[];
  optimizationHistory: OptimizationDecision[];
  comparisonData: DualComparisonState;
  backendStatus: 'connected' | 'offline' | 'checking';
  simulationSpeed: 1 | 2 | 5;
  controlMode: ControlMode;
  useBackendOptimizer: boolean;
  activeOptimizerSource: 'local' | 'backend';
  primaryForecast: CongestionForecast | null;

  // Multi-Intersection Corridor State (Phase 2 & Stage 4 Strategy Authority)
  corridorState: CorridorState;
  selectedCorridorNodeId: string;
  greenWaveActiveTicks: number;
  globalStrategy: OptimizationStrategy;
  nodeStrategies: Record<string, OptimizationStrategy>;

  // Single-Intersection & Global Actions
  startSimulation: () => void;
  pauseSimulation: () => void;
  resetSimulation: () => void;
  stepSimulationOnce: () => void;
  setSimulationSpeed: (speed: 1 | 2 | 5) => void;
  updateConfig: (patch: Partial<SimulationConfig>) => void;
  setArrivalRateLevel: (level: SimulationConfig['arrivalRateLevel']) => void;
  triggerEmergency: (direction: Direction) => void;
  clearEmergency: () => void;
  setControlMode: (mode: ControlMode) => void;
  forceTransitionToPhase: (phase: 'NORTH_SOUTH_GREEN' | 'EAST_WEST_GREEN') => void;
  checkBackendConnection: () => Promise<boolean>;
  setUseBackendOptimizer: (enabled: boolean) => void;

  // Multi-Intersection Corridor Actions (Phase 2 & Stage 4 Strategy Authority)
  setSelectedCorridorNodeId: (intersectionId: string) => void;
  setGlobalStrategy: (strategy: OptimizationStrategy) => void;
  setNodeStrategy: (intersectionId: string, strategy: OptimizationStrategy) => void;
  setGreenWaveEnabled: (enabled: boolean) => void;
  updateGreenWaveConfig: (patch: Partial<GreenWaveConfig>) => void;
  setInteriorDemandPolicy: (mode: InteriorDemandMode, customScale?: number) => void;
  triggerCorridorEmergency: (intersectionId: string, direction: Direction) => void;
  clearCorridorEmergency: (intersectionId: string) => void;
  forceCorridorNodeTransition: (intersectionId: string, phase: 'NORTH_SOUTH_GREEN' | 'EAST_WEST_GREEN') => void;
  submitOperatorEmergencyRequest: (input: OperatorEmergencyRequestInput) => OperatorEmergencyDispatchResult;
  queryHistoricalAnalytics: (filter?: HistoricalQueryFilter) => HistoricalAnalyticsSnapshot;
  runMatchedPerformanceBenchmark: (config?: Partial<BenchmarkConfigSpec>) => BenchmarkSuiteResult;
}

const TrafficContext = createContext<TrafficContextType | null>(null);

export const TrafficProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const engineRef = useRef<TrafficSimulationEngine>(new TrafficSimulationEngine());
  const corridorRef = useRef<CorridorCoordinator>(new CorridorCoordinator());
  const engine = engineRef.current;
  const corridor = corridorRef.current;

  // Single-Intersection React state mirrors
  const [intersection, setIntersection] = useState<IntersectionData>(() => ({ ...engine.intersection }));
  const [simulationSecond, setSimulationSecond] = useState<number>(0);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [config, setConfig] = useState<SimulationConfig>(() => ({ ...engine.config }));
  const [activityLogs, setActivityLogs] = useState<AIActivityLogEntry[]>(() => [...engine.activityLogs]);
  const [optimizationHistory, setOptimizationHistory] = useState<OptimizationDecision[]>(() => [
    ...engine.optimizationHistory,
  ]);
  const [comparisonData, setComparisonData] = useState<DualComparisonState>(() => engine.getComparisonMetrics());
  const [backendStatus, setBackendStatus] = useState<'connected' | 'offline' | 'checking'>('checking');
  const [simulationSpeed, setSimulationSpeedState] = useState<1 | 2 | 5>(1);
  const [controlMode, setControlModeState] = useState<ControlMode>('adaptive');
  const [useBackendOptimizer, setUseBackendOptimizerState] = useState<boolean>(() => engine.useBackendOptimizer);
  const [activeOptimizerSource, setActiveOptimizerSource] = useState<'local' | 'backend'>(() => engine.activeOptimizerSource);
  const [primaryForecast, setPrimaryForecast] = useState<CongestionForecast | null>(() => engine.getForecast());

  // Corridor React state mirrors
  const [corridorState, setCorridorState] = useState<CorridorState>(() => corridor.getCorridorState());
  const [selectedCorridorNodeId, setSelectedCorridorNodeIdState] = useState<string>('int-02');
  const [greenWaveActiveTicks, setGreenWaveActiveTicks] = useState<number>(0);
  const [globalStrategy, setGlobalStrategyState] = useState<OptimizationStrategy>(() => corridor.getStrategy());
  const [nodeStrategies, setNodeStrategiesState] = useState<Record<string, OptimizationStrategy>>(() =>
    corridor.getCorridorStrategies()
  );

  // Single authoritative simulation timer loop
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Sync state helper from both engines cleanly
  const syncStateFromEngines = (ticked: boolean = false) => {
    setIntersection({
      ...engine.intersection,
      approaches: {
        north: { ...engine.intersection.approaches.north },
        south: { ...engine.intersection.approaches.south },
        east: { ...engine.intersection.approaches.east },
        west: { ...engine.intersection.approaches.west },
      },
    });
    setSimulationSecond(engine.simulationSecond);
    setActivityLogs([...engine.activityLogs]);
    setOptimizationHistory([...engine.optimizationHistory]);
    setComparisonData(engine.getComparisonMetrics());
    setActiveOptimizerSource(engine.activeOptimizerSource);
    setPrimaryForecast(engine.getForecast());

    const nextCorridor = corridor.getCorridorState();
    setCorridorState(nextCorridor);
    setGlobalStrategyState(corridor.getStrategy());
    setNodeStrategiesState(corridor.getCorridorStrategies());
    if (ticked && nextCorridor.greenWaveEnabled && nextCorridor.coordinatedNodes.length > 0) {
      setGreenWaveActiveTicks((prev) => prev + 1);
    }
  };

  const advanceSimulationTick = () => {
    engine.step();
    corridor.step();
    syncStateFromEngines(true);
  };

  // Step engine once
  const stepSimulationOnce = () => {
    advanceSimulationTick();
  };

  // Start authoritative clock loop
  const startSimulation = () => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    engine.isRunning = true;
    setIsRunning(true);

    const ms = Math.max(200, Math.round(1000 / simulationSpeed));
    intervalRef.current = setInterval(() => {
      advanceSimulationTick();
    }, ms);

    engine.logActivity('SIMULATION_EVENT', 'Simulation Started', 'Real-time vehicle generation and signal control loop running.', {}, 'info');
    syncStateFromEngines(false);
  };

  // Pause clock loop
  const pauseSimulation = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    engine.isRunning = false;
    setIsRunning(false);
    engine.logActivity('SIMULATION_EVENT', 'Simulation Paused', 'Simulation clock suspended.', {}, 'info');
    syncStateFromEngines(false);
  };

  // Reset both single-intersection engine & corridor coordinator consistently
  const resetSimulation = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    engine.reset();
    corridor.reset();
    setGreenWaveActiveTicks(0);
    setIsRunning(false);
    syncStateFromEngines(false);
  };

  // Speed adjust on the single authoritative interval
  const setSimulationSpeed = (speed: 1 | 2 | 5) => {
    setSimulationSpeedState(speed);
    engine.config.simulationSpeed = speed;
    corridor.updateConfig({ simulationSpeed: speed });
    setConfig({ ...engine.config });

    if (isRunning) {
      if (intervalRef.current) clearInterval(intervalRef.current);
      const ms = Math.max(200, Math.round(1000 / speed));
      intervalRef.current = setInterval(() => {
        advanceSimulationTick();
      }, ms);
    }
    syncStateFromEngines(false);
  };

  // Update Config across single-intersection and corridor controllers
  const updateConfig = (patch: Partial<SimulationConfig>) => {
    engine.config = { ...engine.config, ...patch };
    corridor.updateConfig(patch);
    setConfig({ ...engine.config });
    engine.logActivity('SIMULATION_EVENT', 'Configuration Updated', 'Simulation control parameters adjusted.', patch, 'info');
    syncStateFromEngines(false);
  };

  const setArrivalRateLevel = (level: SimulationConfig['arrivalRateLevel']) => {
    updateConfig({ arrivalRateLevel: level });
  };

  const triggerEmergency = (direction: Direction) => {
    engine.triggerEmergency(direction);
    syncStateFromEngines(false);
  };

  const clearEmergency = () => {
    engine.clearEmergency();
    syncStateFromEngines(false);
  };

  const setControlMode = (mode: ControlMode) => {
    setControlModeState(mode);
    engine.logActivity('SIMULATION_EVENT', `Control Mode Changed to ${mode.toUpperCase()}`, `Signal controller operating in ${mode} mode.`, {}, 'info');
    syncStateFromEngines(false);
  };

  const forceTransitionToPhase = (phase: 'NORTH_SOUTH_GREEN' | 'EAST_WEST_GREEN') => {
    engine.getPrimaryController().requestPhaseTransition(phase);
    syncStateFromEngines(false);
  };

  const checkBackendConnection = async (): Promise<boolean> => {
    setBackendStatus('checking');
    const alive = await backendClient.checkHealth();
    setBackendStatus(alive ? 'connected' : 'offline');
    if (!alive) {
      if (engine.activeOptimizerSource === 'backend') {
        engine.activeOptimizerSource = 'local';
      }
      corridor.activeOptimizerSource = 'local';
      corridor.getIntersectionIds().forEach((id) => {
        const ctrl = corridor.getController(id);
        if (ctrl) ctrl.clearExternalBackendRecommendation(ctrl.simulationEpoch);
      });
    }
    syncStateFromEngines(false);
    return alive;
  };

  const setUseBackendOptimizer = (enabled: boolean) => {
    engine.useBackendOptimizer = enabled;
    if (!enabled) {
      engine.activeOptimizerSource = 'local';
    }
    corridor.setUseBackendOptimizer(enabled);
    setUseBackendOptimizerState(enabled);
    setActiveOptimizerSource(engine.activeOptimizerSource);
    engine.logActivity(
      'SIMULATION_EVENT',
      enabled ? 'Backend Optimizer Enabled' : 'Backend Optimizer Disabled',
      enabled
        ? 'Signal controller configured to prioritize FastAPI backend optimization recommendations.'
        : 'Signal controller locked to in-browser local adaptive optimization engine.',
      {},
      'info'
    );
    syncStateFromEngines(false);
  };

  // Multi-Intersection Corridor Actions
  const setSelectedCorridorNodeId = (intersectionId: string) => {
    if (corridor.getIntersectionIds().includes(intersectionId)) {
      setSelectedCorridorNodeIdState(intersectionId);
    }
  };

  const setGlobalStrategy = (strategy: OptimizationStrategy) => {
    engine.setStrategy(strategy);
    corridor.setStrategy(strategy);
    syncStateFromEngines(false);
  };

  const setNodeStrategy = (intersectionId: string, strategy: OptimizationStrategy) => {
    const updated = corridor.setNodeStrategy(intersectionId, strategy);
    if (updated) {
      syncStateFromEngines(false);
    }
  };

  const setGreenWaveEnabled = (enabled: boolean) => {
    corridor.setGreenWaveEnabled(enabled);
    if (!enabled) {
      setGreenWaveActiveTicks(0);
    }
    syncStateFromEngines(false);
  };

  const updateGreenWaveConfig = (patch: Partial<GreenWaveConfig>) => {
    corridor.updateGreenWaveConfig(patch);
    syncStateFromEngines(false);
  };

  const setInteriorDemandPolicy = (mode: InteriorDemandMode, customScale?: number) => {
    corridor.setInteriorDemandPolicy(mode, customScale);
    syncStateFromEngines(false);
  };

  const triggerCorridorEmergency = (intersectionId: string, direction: Direction) => {
    corridor.triggerEmergency(intersectionId, direction);
    syncStateFromEngines(false);
  };

  const clearCorridorEmergency = (intersectionId: string) => {
    corridor.clearEmergency(intersectionId);
    syncStateFromEngines(false);
  };

  const forceCorridorNodeTransition = (
    intersectionId: string,
    phase: 'NORTH_SOUTH_GREEN' | 'EAST_WEST_GREEN'
  ) => {
    corridor.getController(intersectionId)?.requestPhaseTransition(phase);
    syncStateFromEngines(false);
  };

  const submitOperatorEmergencyRequest = (
    input: OperatorEmergencyRequestInput
  ): OperatorEmergencyDispatchResult => {
    const result = corridor.submitOperatorEmergencyRequest(input);
    syncStateFromEngines(false);
    return result;
  };

  const queryHistoricalAnalytics = (
    filter?: HistoricalQueryFilter
  ): HistoricalAnalyticsSnapshot => {
    return corridor.queryHistoricalAnalytics(filter);
  };

  const runMatchedPerformanceBenchmark = (
    benchConfig?: Partial<BenchmarkConfigSpec>
  ): BenchmarkSuiteResult => {
    const result = corridor.runMatchedPerformanceBenchmark(benchConfig);
    syncStateFromEngines(false);
    return result;
  };

  // Initial backend check and state sync + clean timer teardown
  useEffect(() => {
    checkBackendConnection();
    syncStateFromEngines(false);

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, []);

  return (
    <TrafficContext.Provider
      value={{
        intersection,
        simulationSecond,
        isRunning,
        config,
        activityLogs,
        optimizationHistory,
        comparisonData,
        backendStatus,
        simulationSpeed,
        controlMode,
        useBackendOptimizer,
        activeOptimizerSource,
        primaryForecast,
        corridorState,
        selectedCorridorNodeId,
        greenWaveActiveTicks,
        globalStrategy,
        nodeStrategies,
        startSimulation,
        pauseSimulation,
        resetSimulation,
        stepSimulationOnce,
        setSimulationSpeed,
        updateConfig,
        setArrivalRateLevel,
        triggerEmergency,
        clearEmergency,
        setControlMode,
        forceTransitionToPhase,
        checkBackendConnection,
        setUseBackendOptimizer,
        setSelectedCorridorNodeId,
        setGlobalStrategy,
        setNodeStrategy,
        setGreenWaveEnabled,
        updateGreenWaveConfig,
        setInteriorDemandPolicy,
        triggerCorridorEmergency,
        clearCorridorEmergency,
        forceCorridorNodeTransition,
        submitOperatorEmergencyRequest,
        queryHistoricalAnalytics,
        runMatchedPerformanceBenchmark,
      }}
    >
      {children}
    </TrafficContext.Provider>
  );
};

export const useTraffic = (): TrafficContextType => {
  const context = useContext(TrafficContext);
  if (!context) {
    throw new Error('useTraffic must be used within a TrafficProvider');
  }
  return context;
};

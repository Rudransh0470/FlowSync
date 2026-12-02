import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { TrafficSimulationEngine } from '../engine/trafficEngine';
import { backendClient } from '../services/backendClient';
import {
  AIActivityLogEntry,
  ControlMode,
  Direction,
  DualComparisonState,
  IntersectionData,
  OptimizationDecision,
  SignalState,
  SimulationConfig,
} from '../types/traffic';

export interface TrafficContextType {
  // State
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

  // Actions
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
}

const TrafficContext = createContext<TrafficContextType | null>(null);

export const TrafficProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const engineRef = useRef<TrafficSimulationEngine>(new TrafficSimulationEngine());
  const engine = engineRef.current;

  // React state mirrors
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

  const intervalRef = useRef<NodeJS.Timeout | null>(null);

  // Sync state helper
  const syncStateFromEngine = () => {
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
  };

  // Step engine once
  const stepSimulationOnce = () => {
    engine.step();
    syncStateFromEngine();
  };

  // Start loop
  const startSimulation = () => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    engine.isRunning = true;
    setIsRunning(true);

    const ms = Math.max(200, Math.round(1000 / simulationSpeed));
    intervalRef.current = setInterval(() => {
      engine.step();
      syncStateFromEngine();
    }, ms);

    engine.logActivity('SIMULATION_EVENT', 'Simulation Started', 'Real-time vehicle generation and signal control loop running.', {}, 'info');
    syncStateFromEngine();
  };

  // Pause loop
  const pauseSimulation = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    engine.isRunning = false;
    setIsRunning(false);
    engine.logActivity('SIMULATION_EVENT', 'Simulation Paused', 'Simulation clock suspended.', {}, 'info');
    syncStateFromEngine();
  };

  // Reset
  const resetSimulation = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    engine.reset();
    setIsRunning(false);
    syncStateFromEngine();
  };

  // Speed adjust
  const setSimulationSpeed = (speed: 1 | 2 | 5) => {
    setSimulationSpeedState(speed);
    engine.config.simulationSpeed = speed;
    setConfig({ ...engine.config });

    if (isRunning) {
      if (intervalRef.current) clearInterval(intervalRef.current);
      const ms = Math.max(200, Math.round(1000 / speed));
      intervalRef.current = setInterval(() => {
        engine.step();
        syncStateFromEngine();
      }, ms);
    }
  };

  // Update Config
  const updateConfig = (patch: Partial<SimulationConfig>) => {
    engine.config = { ...engine.config, ...patch };
    setConfig({ ...engine.config });
    engine.logActivity('SIMULATION_EVENT', 'Configuration Updated', 'Simulation control parameters adjusted.', patch, 'info');
  };

  const setArrivalRateLevel = (level: SimulationConfig['arrivalRateLevel']) => {
    updateConfig({ arrivalRateLevel: level });
  };

  const triggerEmergency = (direction: Direction) => {
    engine.triggerEmergency(direction);
    syncStateFromEngine();
  };

  const clearEmergency = () => {
    engine.clearEmergency();
    syncStateFromEngine();
  };

  const setControlMode = (mode: ControlMode) => {
    setControlModeState(mode);
    engine.logActivity('SIMULATION_EVENT', `Control Mode Changed to ${mode.toUpperCase()}`, `Signal controller operating in ${mode} mode.`, {}, 'info');
    syncStateFromEngine();
  };

  const forceTransitionToPhase = (phase: 'NORTH_SOUTH_GREEN' | 'EAST_WEST_GREEN') => {
    if (phase === 'NORTH_SOUTH_GREEN' && engine.intersection.currentPhase === 'EAST_WEST_GREEN') {
      engine.intersection.currentPhase = 'EAST_WEST_YELLOW';
      engine.intersection.phaseTimeElapsed = 0;
      engine.intersection.phaseTimeTotal = engine.config.yellowTime;
      engine.intersection.targetPhase = 'NORTH_SOUTH_GREEN';
      engine.intersection.activeClearance = true;
    } else if (phase === 'EAST_WEST_GREEN' && engine.intersection.currentPhase === 'NORTH_SOUTH_GREEN') {
      engine.intersection.currentPhase = 'NORTH_SOUTH_YELLOW';
      engine.intersection.phaseTimeElapsed = 0;
      engine.intersection.phaseTimeTotal = engine.config.yellowTime;
      engine.intersection.targetPhase = 'EAST_WEST_GREEN';
      engine.intersection.activeClearance = true;
    }
    syncStateFromEngine();
  };

  const checkBackendConnection = async (): Promise<boolean> => {
    setBackendStatus('checking');
    const alive = await backendClient.checkHealth();
    setBackendStatus(alive ? 'connected' : 'offline');
    if (!alive && engine.activeOptimizerSource === 'backend') {
      engine.activeOptimizerSource = 'local';
    }
    syncStateFromEngine();
    return alive;
  };

  const setUseBackendOptimizer = (enabled: boolean) => {
    engine.useBackendOptimizer = enabled;
    if (!enabled) {
      engine.activeOptimizerSource = 'local';
    }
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
    syncStateFromEngine();
  };

  // Initial backend check and initial tick
  useEffect(() => {
    checkBackendConnection();
    syncStateFromEngine();

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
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

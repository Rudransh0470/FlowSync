
import React, { useState } from 'react';
import {
  Eye,
  EyeOff,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Server,
  StepForward,
} from 'lucide-react';

import { CorridorAnalyticsPanel } from '../components/corridor/CorridorAnalyticsPanel';
import { CorridorAnomalyPanel } from '../components/corridor/CorridorAnomalyPanel';
import { CorridorCommunicationPanel } from '../components/corridor/CorridorCommunicationPanel';
import { CorridorHistoricalPanel } from '../components/corridor/CorridorHistoricalPanel';
import { CorridorNetworkView } from '../components/corridor/CorridorNetworkView';
import { CorridorPerformancePanel } from '../components/corridor/CorridorPerformancePanel';
import { CorridorPlatoonPanel } from '../components/corridor/CorridorPlatoonPanel';
import { CorridorPredictionPanel } from '../components/corridor/CorridorPredictionPanel';
import { CorridorSafetyMonitor } from '../components/corridor/CorridorSafetyMonitor';
import { DownstreamCongestionPanel } from '../components/corridor/DownstreamCongestionPanel';
import { EmergencyTrackingPanel } from '../components/corridor/EmergencyTrackingPanel';
import { GreenWaveControlPanel } from '../components/corridor/GreenWaveControlPanel';
import { GreenWaveSyncPanel } from '../components/corridor/GreenWaveSyncPanel';
import { StrategySelectorPanel } from '../components/corridor/StrategySelectorPanel';
import { isPredictivePanelRelevant } from '../components/corridor/StrategyStatusBadge';
import { PredictiveForecastPanel } from '../components/analytics/PredictiveForecastPanel';
import { IntersectionCanvas } from '../components/intersection/IntersectionCanvas';
import { useTraffic } from '../context/TrafficContext';

export const IntersectionMapPage: React.FC = () => {
  const {
    corridorState,
    isRunning,
    simulationSpeed,
    backendStatus,
    useBackendOptimizer,
    globalStrategy,
    nodeStrategies,
    startSimulation,
    pauseSimulation,
    stepSimulationOnce,
    resetSimulation,
    setSimulationSpeed,
    checkBackendConnection,
  } = useTraffic();

  const [showLegacyCanvas, setShowLegacyCanvas] = useState<boolean>(false);

  const isBackendCorridorActive =
    backendStatus === 'connected' &&
    useBackendOptimizer &&
    corridorState.activeOptimizerSource === 'backend';

  const showPredictivePanel = isPredictivePanelRelevant(
    globalStrategy,
    nodeStrategies
  );

  return (
    <div className="rounded-2xl bg-[#F7F7F2] text-[#292E2A] border border-[#EAECE6] p-4 sm:p-6 space-y-6">
      {/* Header and synchronized corridor controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-bold text-[#292E2A] tracking-tight">
              Urban Corridor Network Map
            </h1>

            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#EAF3EB] border border-[#CDE3D2] text-[#527C65] text-[11px] font-semibold">
              <Radio className="w-3 h-3" />
              <span>3 Live Intersections</span>
            </span>
          </div>

          <p className="text-xs text-[#858D84] mt-0.5">
            Main Street arterial progression (int-01 → int-02 → int-03)
            synchronized on a single clock with deterministic handoffs
          </p>
        </div>

        {/* Simulation controls and backend status */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="px-2.5 py-1.5 rounded-lg bg-[#F7F7F2] border border-[#EAECE6] font-mono text-xs font-bold text-[#292E2A]">
            T+{corridorState.simulationSecond}s
          </div>

          {isRunning ? (
            <button
              onClick={pauseSimulation}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FAF3E8] hover:bg-[#F2DFBE] text-[#8A5F14] border border-[#F2DFBE] text-xs font-semibold transition-colors"
            >
              <Pause className="w-3.5 h-3.5" />
              <span>Pause</span>
            </button>
          ) : (
            <button
              onClick={startSimulation}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#527C65] hover:bg-[#416350] text-white text-xs font-semibold transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Start</span>
            </button>
          )}

          <button
            onClick={stepSimulationOnce}
            disabled={isRunning}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#F7F7F2] disabled:opacity-40 text-[#292E2A] border border-[#EAECE6] text-xs font-medium transition-colors"
          >
            <StepForward className="w-3.5 h-3.5" />
            <span>Step</span>
          </button>

          <button
            onClick={resetSimulation}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#FCEEED] hover:text-[#D96A60] hover:border-[#F4C7C3] text-[#292E2A] border border-[#EAECE6] text-xs font-medium transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          <div className="flex items-center bg-[#F7F7F2] rounded-lg p-0.5 border border-[#EAECE6] text-xs">
            {([1, 2, 5] as const).map((spd) => (
              <button
                key={spd}
                onClick={() => setSimulationSpeed(spd)}
                className={`px-2 py-1 rounded text-[11px] font-bold transition-colors ${
                  simulationSpeed === spd
                    ? 'bg-[#527C65] text-white'
                    : 'text-[#858D84] hover:text-[#292E2A]'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>

          <button
            onClick={() => checkBackendConnection()}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors ${
              isBackendCorridorActive
                ? 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]'
                : backendStatus === 'checking'
                  ? 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]'
                  : 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]'
            }`}
            title="Click to re-probe FastAPI backend"
          >
            <Server className="w-3.5 h-3.5" />
            <span>
              {isBackendCorridorActive
                ? 'Backend Corridor Active'
                : backendStatus === 'checking'
                  ? 'Probing Backend...'
                  : 'Local Fallback Active'}
            </span>
          </button>
        </div>
      </div>

      {/* Optimization Strategy Selector (Global + Per-Intersection Overrides) */}
      <StrategySelectorPanel />

      {/* Live three-intersection corridor network */}
      <CorridorNetworkView />

      {/* Green-wave controls and platoon diagnostics */}
      <GreenWaveControlPanel />

      {/* Safety interlocks, emergency preemption and spillback monitoring */}
      <CorridorSafetyMonitor />

      {/* Stage 5.1 Informational Corridor Communication Status */}
      <CorridorCommunicationPanel />

      {/* Stage 5.2 Observational Vehicle Platoon Monitoring */}
      <CorridorPlatoonPanel />

      {/* Stage 5.3 Intelligent Green-Wave Synchronization Panel */}
      <GreenWaveSyncPanel />

      {/* Stage 5.4 Downstream Congestion & Spillback-Aware Capacity Panel */}
      <DownstreamCongestionPanel />

      {/* Stage 6.1 Observational Emergency Vehicle Detection & Tracking Panel */}
      <EmergencyTrackingPanel />

      {/* Stage 7.1 Advanced Corridor Multi-Horizon Congestion Prediction */}
      <CorridorPredictionPanel />

      {/* Stage 7.2 Intelligent Traffic Anomaly Monitor */}
      <CorridorAnomalyPanel />

      {/* Stage 7.3 Historical Traffic Analysis */}
      <CorridorHistoricalPanel />

      {/* Stage 7.4 Performance Analytics & Matched Strategy Benchmarks */}
      <CorridorPerformancePanel />

      {/* Adaptive versus fixed-time corridor analytics */}
      <CorridorAnalyticsPanel />

      {/* Predictive congestion forecast (Predictive Mode Only) */}
      {showPredictivePanel && <PredictiveForecastPanel />}

      {/* Optional Single-Intersection Reference Canvas Toggle */}
      <div className="p-4 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs font-bold text-[#292E2A] uppercase tracking-wider">
              Primary Single-Intersection Detailed Canvas (Phase 1 View)
            </h3>

            <p className="text-[11px] text-[#858D84]">
              Synchronized alongside the corridor engine on the single simulation clock
            </p>
          </div>

          <button
            onClick={() => setShowLegacyCanvas((prev) => !prev)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F7F7F2] hover:bg-[#EAF3EB] border border-[#EAECE6] text-xs font-semibold text-[#292E2A]"
          >
            {showLegacyCanvas ? (
              <EyeOff className="w-3.5 h-3.5" />
            ) : (
              <Eye className="w-3.5 h-3.5" />
            )}

            <span>
              {showLegacyCanvas ? 'Hide Detail Canvas' : 'Show Detail Canvas'}
            </span>
          </button>
        </div>

        {showLegacyCanvas && <IntersectionCanvas />}
      </div>
    </div>
  );
};

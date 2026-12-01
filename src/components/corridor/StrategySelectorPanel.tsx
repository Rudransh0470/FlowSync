import React from 'react';
import { CheckCircle2, Cpu, GitBranch, RotateCcw, Server, ServerOff, Sliders } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import { CorridorState, OptimizationStrategy } from '../../types/traffic';
import {
  STRATEGY_OPTIONS,
  StrategyStatusBadge,
} from './StrategyStatusBadge';

export interface StrategySelectorViewProps {
  globalStrategy: OptimizationStrategy;
  nodeStrategies: Record<string, OptimizationStrategy>;
  corridorState: CorridorState;
  backendStatus: 'connected' | 'offline' | 'checking';
  useBackendOptimizer: boolean;
  onSelectGlobalStrategy: (strategy: OptimizationStrategy) => void;
  onSelectNodeStrategy: (intersectionId: string, strategy: OptimizationStrategy) => void;
  variant?: 'corridor' | 'compact';
}

const NODE_ROLE_LABELS: Record<string, string> = {
  'int-01': 'Upstream',
  'int-02': 'Corridor Hub',
  'int-03': 'Downstream',
};

function getBackendSummary(
  backendStatus: 'connected' | 'offline' | 'checking',
  useBackendOptimizer: boolean,
  activeOptimizerSource: 'local' | 'backend' | undefined
) {
  if (!useBackendOptimizer) {
    return {
      label: 'Backend Disabled — Local Deterministic Engine Active',
      isOfflineOrLocal: true,
    };
  }
  if (backendStatus === 'offline') {
    return {
      label: 'Backend Offline — Local Strategy Fallback Active',
      isOfflineOrLocal: true,
    };
  }
  if (backendStatus === 'checking') {
    return {
      label: 'Checking Backend Connectivity...',
      isOfflineOrLocal: false,
    };
  }
  return {
    label:
      activeOptimizerSource === 'backend'
        ? 'Backend Connected & Optimizing'
        : 'Backend Connected (Local Ready)',
    isOfflineOrLocal: false,
  };
}

/**
 * Pure presentational Strategy Selector supporting both Corridor Workspace and Compact Dashboard variants.
 */
export const StrategySelectorView: React.FC<StrategySelectorViewProps> = ({
  globalStrategy,
  nodeStrategies,
  corridorState,
  backendStatus,
  useBackendOptimizer,
  onSelectGlobalStrategy,
  onSelectNodeStrategy,
  variant = 'corridor',
}) => {
  const overrideCount = corridorState.intersections.filter(
    (node) => (nodeStrategies[node.id] ?? globalStrategy) !== globalStrategy
  ).length;
  const backendInfo = getBackendSummary(
    backendStatus,
    useBackendOptimizer,
    corridorState.activeOptimizerSource
  );

  if (variant === 'compact') {
    return (
      <div className="rounded-xl bg-slate-900 border border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-emerald-400" />
            <div>
              <h3 className="text-sm font-bold text-white">Optimization Strategy</h3>
              <p className="text-[11px] text-slate-400">
                Applies globally across simulation without resetting queues or clocks
              </p>
            </div>
          </div>

          <span
            className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold border ${
              backendInfo.isOfflineOrLocal
                ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
            }`}
          >
            {backendInfo.label}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {STRATEGY_OPTIONS.map((option) => {
            const isSelected = globalStrategy === option.id;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => onSelectGlobalStrategy(option.id)}
                aria-pressed={isSelected}
                className={`p-3 rounded-xl border text-left transition-all ${
                  isSelected
                    ? 'bg-emerald-500/15 border-emerald-500/50 text-white'
                    : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold">{option.label}</span>
                  {isSelected && (
                    <span className="text-[10px] font-semibold text-emerald-400">Active</span>
                  )}
                </div>
                <p className="text-[11px] text-slate-400 mt-1 leading-snug">{option.description}</p>
              </button>
            );
          })}
        </div>

        {overrideCount > 0 && (
          <div className="text-[11px] text-cyan-300 bg-cyan-950/30 border border-cyan-800/40 rounded-lg px-2.5 py-1.5">
            {overrideCount} corridor intersection{overrideCount > 1 ? 's have' : ' has'} an active per-node override on the Corridor Network page. Selecting a global strategy here updates all nodes.
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-5">
      {/* Header & Honest Backend Connectivity Status */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#527C65]" />
              <span>Optimization Strategy Control</span>
            </h2>
            {overrideCount > 0 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#EDF3F8] border border-[#C6D8E8] text-[#2B5B7A] text-[11px] font-semibold">
                <GitBranch className="w-3 h-3" />
                <span>{overrideCount} Node Override Active</span>
              </span>
            )}
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            Selecting a global strategy updates all corridor intersections and clears individual overrides while preserving clocks, queues, and safety clearances.
          </p>
        </div>

        <div
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${
            backendInfo.isOfflineOrLocal
              ? 'bg-[#FAF3E8] text-[#8A5F14] border-[#F2DFBE]'
              : 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]'
          }`}
        >
          {backendInfo.isOfflineOrLocal ? (
            <ServerOff className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <Server className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{backendInfo.label}</span>
        </div>
      </div>

      {/* Global 3-Strategy Selector */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3" role="group" aria-label="Global optimization strategy">
        {STRATEGY_OPTIONS.map((option) => {
          const isGlobalSelected = globalStrategy === option.id;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => onSelectGlobalStrategy(option.id)}
              aria-pressed={isGlobalSelected}
              className={`p-3.5 rounded-xl border text-left transition-all flex flex-col justify-between gap-2 ${
                isGlobalSelected
                  ? 'bg-[#EAF3EB]/60 border-[#527C65] ring-2 ring-[#527C65]/15'
                  : 'bg-[#FAFBF8] border-[#EAECE6] hover:border-[#C5D1C7] hover:bg-white'
              }`}
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-[#292E2A]">{option.label}</span>
                  {isGlobalSelected ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#527C65] text-white text-[10px] font-bold">
                      <CheckCircle2 className="w-3 h-3" />
                      <span>Global Active</span>
                    </span>
                  ) : (
                    <span className="text-[10px] font-semibold text-[#858D84]">Select Global</span>
                  )}
                </div>
                <p className="text-xs font-medium text-[#292E2A]">{option.description}</p>
              </div>
              <p className="text-[11px] text-[#697268] leading-relaxed">{option.detail}</p>
            </button>
          );
        })}
      </div>

      {/* Per-Intersection Overrides Row */}
      <div className="pt-3 border-t border-[#EAECE6] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#292E2A]">
            Per-Intersection Strategy Overrides
          </span>
          <span className="text-[11px] text-[#858D84]">
            Customize individual intersections without resetting simulation state
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          {corridorState.intersections.map((node) => {
            const configured = nodeStrategies[node.id] ?? node.optimizationStrategy ?? globalStrategy;
            const isOverridden = configured !== globalStrategy;

            return (
              <div
                key={node.id}
                className={`p-3 rounded-xl border space-y-2.5 ${
                  isOverridden
                    ? 'bg-[#F8FBFD] border-[#C6D8E8]'
                    : 'bg-[#FAFBF8] border-[#EAECE6]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold font-mono text-[#292E2A]">{node.id}</span>
                      <span className="text-[10px] text-[#858D84]">
                        {NODE_ROLE_LABELS[node.id] ?? node.name}
                      </span>
                    </div>
                  </div>

                  {isOverridden && (
                    <button
                      type="button"
                      onClick={() => onSelectNodeStrategy(node.id, globalStrategy)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white hover:bg-[#F7F7F2] border border-[#C6D8E8] text-[10px] font-semibold text-[#2B5B7A] transition-colors"
                      title={`Reset ${node.id} to global strategy (${globalStrategy})`}
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                      <span>Use Global</span>
                    </button>
                  )}
                </div>

                {/* Per-Node Selector */}
                <div className="grid grid-cols-3 gap-1 bg-white p-1 rounded-lg border border-[#EAECE6]">
                  {STRATEGY_OPTIONS.map((opt) => {
                    const active = configured === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onSelectNodeStrategy(node.id, opt.id)}
                        aria-pressed={active}
                        className={`px-2 py-1 rounded text-[11px] font-semibold transition-colors ${
                          active
                            ? isOverridden
                              ? 'bg-[#2B5B7A] text-white'
                              : 'bg-[#527C65] text-white'
                            : 'text-[#697268] hover:bg-[#F7F7F2] hover:text-[#292E2A]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <StrategyStatusBadge
                  globalStrategy={globalStrategy}
                  configuredStrategy={configured}
                  simulationSecond={corridorState.simulationSecond}
                  emergencyActive={node.intersection.emergencyActive}
                  emergencyDirection={node.intersection.emergencyDirection}
                  latestDecision={node.optimizationHistory[0]}
                  forecast={node.forecast}
                  compact
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export const StrategySelectorPanel: React.FC<{ variant?: 'corridor' | 'compact' }> = ({
  variant = 'corridor',
}) => {
  const {
    globalStrategy,
    nodeStrategies,
    corridorState,
    backendStatus,
    useBackendOptimizer,
    setGlobalStrategy,
    setNodeStrategy,
  } = useTraffic();

  return (
    <StrategySelectorView
      globalStrategy={globalStrategy}
      nodeStrategies={nodeStrategies}
      corridorState={corridorState}
      backendStatus={backendStatus}
      useBackendOptimizer={useBackendOptimizer}
      onSelectGlobalStrategy={setGlobalStrategy}
      onSelectNodeStrategy={setNodeStrategy}
      variant={variant}
    />
  );
};

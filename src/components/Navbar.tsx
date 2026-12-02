import React from 'react';
import { NavLink, useInRouterContext } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FastForward,
  GitCompare,
  Layers,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  Server,
  ShieldCheck,
  Sliders,
  StepForward,
  Zap,
} from 'lucide-react';
import { useTraffic } from '../context/TrafficContext';
import { STRATEGY_METADATA_BY_ID } from './corridor/StrategyStatusBadge';

export const Navbar: React.FC = () => {
  const inRouter = useInRouterContext();
  const {
    intersection,
    simulationSecond,
    isRunning,
    startSimulation,
    pauseSimulation,
    resetSimulation,
    stepSimulationOnce,
    simulationSpeed,
    setSimulationSpeed,
    config,
    setArrivalRateLevel,
    backendStatus,
    checkBackendConnection,
    clearEmergency,
    useBackendOptimizer,
    activeOptimizerSource,
    globalStrategy,
  } = useTraffic();

  const activeStrategyLabel = STRATEGY_METADATA_BY_ID[globalStrategy].label;

  const phaseColorMap = {
    NORTH_SOUTH_GREEN: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/50',
    NORTH_SOUTH_YELLOW: 'bg-amber-500/20 text-amber-400 border-amber-500/50',
    ALL_RED: 'bg-rose-500/20 text-rose-400 border-rose-500/50',
    EAST_WEST_GREEN: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/50',
    EAST_WEST_YELLOW: 'bg-amber-500/20 text-amber-400 border-amber-500/50',
  };

  const phaseLabelMap = {
    NORTH_SOUTH_GREEN: 'NS GREEN',
    NORTH_SOUTH_YELLOW: 'NS YELLOW',
    ALL_RED: 'ALL RED CLEARANCE',
    EAST_WEST_GREEN: 'EW GREEN',
    EAST_WEST_YELLOW: 'EW YELLOW',
  };

  const formatSimTime = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const s = secs % 60;
    return `${mins.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <header className="sticky top-0 z-50 bg-slate-900/90 backdrop-blur-md border-b border-slate-800 px-4 lg:px-6 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Brand & Status */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-lg bg-gradient-to-tr from-emerald-600 via-teal-500 to-cyan-500 flex items-center justify-center shadow-lg shadow-emerald-500/20 ring-1 ring-emerald-400/30">
              <Activity className="w-5 h-5 text-white animate-pulse" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-extrabold text-lg tracking-tight bg-gradient-to-r from-white via-slate-100 to-slate-300 bg-clip-text text-transparent">
                  FlowSync
                </span>
                <span className="text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                  {activeStrategyLabel}
                </span>
              </div>
              <p className="text-[10.5px] text-slate-400 hidden sm:block">
                Traffic Signal Optimization & Safety Engine
              </p>
            </div>
          </div>

          <div className="hidden md:flex items-center gap-2 pl-2 border-l border-slate-800">
            {/* Active Phase Pill */}
            <div
              className={`flex items-center gap-2 px-3 py-1 rounded-full border text-xs font-semibold ${
                phaseColorMap[intersection.currentPhase]
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  intersection.currentPhase.includes('GREEN')
                    ? 'bg-emerald-400 glow-green'
                    : intersection.currentPhase.includes('YELLOW')
                    ? 'bg-amber-400 glow-yellow'
                    : 'bg-rose-400 glow-red'
                } animate-pulse`}
              />
              <span>{phaseLabelMap[intersection.currentPhase]}</span>
              <span className="px-1.5 py-0.2 rounded bg-black/40 text-[11px] font-mono">
                {intersection.countdown}s
              </span>
            </div>

            {/* Safety Interlock Pill */}
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-800/80 border border-slate-700/80 text-[11px] text-slate-300">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>Safety Interlocks:</span>
              <span className="text-emerald-400 font-semibold">Active</span>
            </div>
          </div>
        </div>

        {/* Global Simulation Controls */}
        <div className="flex items-center gap-2">
          {/* Sim Timer Display */}
          <div className="flex items-center gap-1.5 bg-slate-950 px-3 py-1.5 rounded-lg border border-slate-800 font-mono text-xs">
            <span className="text-slate-500">T+</span>
            <span className="text-emerald-400 font-bold">{formatSimTime(simulationSecond)}</span>
            <span className="text-slate-500 text-[10px]">({simulationSecond}s)</span>
          </div>

          {/* Start / Pause Button */}
          {isRunning ? (
            <button
              onClick={pauseSimulation}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-xs font-semibold transition-all shadow-sm"
              title="Pause Simulation"
            >
              <Pause className="w-3.5 h-3.5 fill-current" />
              <span>Pause</span>
            </button>
          ) : (
            <button
              onClick={startSimulation}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-md shadow-emerald-600/30 transition-all hover:scale-[1.02] active:scale-95"
              title="Start Simulation"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Start</span>
            </button>
          )}

          {/* Step Once */}
          <button
            onClick={stepSimulationOnce}
            disabled={isRunning}
            className="hidden sm:flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-300 text-xs font-medium border border-slate-700 transition-all"
            title="Advance 1 Second"
          >
            <StepForward className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Step</span>
          </button>

          {/* Reset */}
          <button
            onClick={resetSimulation}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-500/20 hover:text-rose-300 hover:border-rose-500/40 text-slate-300 text-xs font-medium border border-slate-700 transition-all"
            title="Reset Simulation to Initial Seed"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Reset</span>
          </button>

          {/* Speed Toggle */}
          <div className="flex items-center bg-slate-950 rounded-lg p-0.5 border border-slate-800 text-xs">
            {([1, 2, 5] as const).map((spd) => (
              <button
                key={spd}
                onClick={() => setSimulationSpeed(spd)}
                className={`px-2 py-1 rounded text-[11px] font-bold transition-all ${
                  simulationSpeed === spd
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>

          {/* Traffic Density Preset */}
          <select
            value={config.arrivalRateLevel}
            onChange={(e) => setArrivalRateLevel(e.target.value as any)}
            className="hidden xl:block bg-slate-950 border border-slate-800 text-slate-300 rounded-lg text-xs px-2.5 py-1.5 focus:outline-none focus:border-emerald-500"
            title="Arrival Traffic Pattern"
            aria-label="Arrival Traffic Pattern"
          >
            <option value="light">Traffic: Light Flow</option>
            <option value="moderate">Traffic: Moderate Normal</option>
            <option value="rush_hour">Traffic: Rush Hour Surge</option>
            <option value="incident">Traffic: Incident Wave</option>
          </select>

          {/* Emergency Alert Banner */}
          {intersection.emergencyActive && (
            <button
              onClick={clearEmergency}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold animate-pulse shadow-lg shadow-rose-600/40"
              title="Click to Clear Emergency Override"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>EMERGENCY: {intersection.emergencyDirection?.toUpperCase()} (Clear)</span>
            </button>
          )}

          {/* Active Optimizer Status Badge */}
          <div
            className={`hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] border font-medium transition-all ${
              !useBackendOptimizer
                ? 'bg-slate-800 text-slate-300 border-slate-700'
                : backendStatus === 'offline'
                ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                : backendStatus === 'checking'
                ? 'bg-cyan-500/10 text-cyan-400 border-cyan-500/30'
                : activeOptimizerSource === 'backend'
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                : 'bg-slate-800 text-slate-300 border-slate-700'
            }`}
            title="Active Traffic Optimizer Source"
          >
            <Zap className="w-3.5 h-3.5 text-current" />
            <span className="hidden xl:inline">Optimizer:</span>
            <span className="font-semibold">
              {!useBackendOptimizer
                ? 'Local Active'
                : backendStatus === 'offline'
                ? 'Fallback Active'
                : backendStatus === 'checking'
                ? 'Probing...'
                : activeOptimizerSource === 'backend'
                ? 'Backend Active'
                : 'Local Active'}
            </span>
          </div>

          {/* FastAPI Backend Status */}
          <button
            onClick={() => checkBackendConnection()}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] border transition-all ${
              backendStatus === 'connected'
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                : backendStatus === 'checking'
                ? 'bg-cyan-500/10 text-cyan-400 border-cyan-500/30'
                : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}
            title={`FastAPI Backend: ${backendStatus.toUpperCase()} (Click to refresh probe)`}
          >
            <Server className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">FastAPI:</span>
            <span className="font-semibold capitalize">
              {backendStatus === 'connected' ? 'Online' : backendStatus === 'checking' ? 'Probing' : 'Standalone'}
            </span>
          </button>
        </div>
      </div>

      {/* Tablet & Mobile Navigation Bar (< lg when Sidebar is hidden) */}
      <nav
        aria-label="Mobile and tablet navigation"
        className="lg:hidden mt-2 pt-2 border-t border-slate-800/80 flex items-center gap-1.5 overflow-x-auto pb-1"
      >
        {[
          { to: '/', label: 'Live Dashboard', icon: Layers },
          { to: '/map', label: 'Corridor Network', icon: MapPin },
          { to: '/comparison', label: 'Fixed vs Adaptive', icon: GitCompare },
          { to: '/optimizer', label: 'Rule Engine & Logs', icon: Cpu },
          { to: '/safety', label: 'Safety & Diagnostics', icon: ShieldCheck },
          { to: '/settings', label: 'Configuration', icon: Sliders },
        ].map(({ to, label, icon: Icon }) =>
          inRouter ? (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 transition-all ${
                  isActive
                    ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 border border-transparent'
                }`
              }
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{label}</span>
            </NavLink>
          ) : (
            <a
              key={to}
              href={to}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 transition-all text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 border border-transparent"
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{label}</span>
            </a>
          )
        )}
      </nav>
    </header>
  );
};

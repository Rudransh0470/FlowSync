import React, { useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Menu,
  Pause,
  Play,
  RotateCcw,
  Server,
  ShieldCheck,
  Sparkles,
  StepForward,
  X,
  Zap,
} from 'lucide-react';
import { useTraffic } from '../context/TrafficContext';

interface NavbarProps {
  onMobileMenuToggle?: () => void;
  mobileMenuOpen?: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({ onMobileMenuToggle, mobileMenuOpen }) => {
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
  } = useTraffic();

  const phaseMeta: Record<string, { label: string; bg: string; text: string; dot: string; border: string }> = {
    NORTH_SOUTH_GREEN: {
      label: 'N-S Active Green',
      bg: 'bg-traffic-green-light',
      text: 'text-[#3E744E]',
      dot: 'bg-traffic-green',
      border: 'border-[#C8E4D1]',
    },
    NORTH_SOUTH_YELLOW: {
      label: 'N-S Clearance Yellow',
      bg: 'bg-traffic-yellow-light',
      text: 'text-[#9A7025]',
      dot: 'bg-traffic-yellow',
      border: 'border-[#F4DEC0]',
    },
    ALL_RED: {
      label: 'All-Red Clearance',
      bg: 'bg-traffic-red-light',
      text: 'text-[#A8453B]',
      dot: 'bg-traffic-red',
      border: 'border-[#F5CDCA]',
    },
    EAST_WEST_GREEN: {
      label: 'E-W Active Green',
      bg: 'bg-traffic-green-light',
      text: 'text-[#3E744E]',
      dot: 'bg-traffic-green',
      border: 'border-[#C8E4D1]',
    },
    EAST_WEST_YELLOW: {
      label: 'E-W Clearance Yellow',
      bg: 'bg-traffic-yellow-light',
      text: 'text-[#9A7025]',
      dot: 'bg-traffic-yellow',
      border: 'border-[#F4DEC0]',
    },
  };

  const currentPhaseStyle = phaseMeta[intersection.currentPhase] || {
    label: intersection.currentPhase,
    bg: 'bg-gray-100',
    text: 'text-gray-700',
    dot: 'bg-gray-400',
    border: 'border-gray-200',
  };

  const formatSimTime = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const s = secs % 60;
    return `${mins.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <header className="sticky top-0 z-40 bg-white border-b border-surface-border px-4 lg:px-6 py-2.5 shadow-card transition-all">
      <div className="flex items-center justify-between gap-3">
        {/* Brand & Mobile Hamburger */}
        <div className="flex items-center gap-3">
          <button
            onClick={onMobileMenuToggle}
            className="lg:hidden p-1.5 rounded-lg text-content-secondary hover:text-content-primary hover:bg-[#F7F7F2] transition-colors"
            aria-label="Toggle navigation menu"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>

          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sage flex items-center justify-center text-white shadow-sm">
              <span className="font-extrabold text-sm tracking-tight">FS</span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-base tracking-tight text-content-primary">
                  FlowSync
                </span>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-sage-light text-sage border border-sage-border">
                  Adaptive
                </span>
              </div>
              <p className="text-[11px] text-content-secondary hidden sm:block">
                Traffic Signal Management System
              </p>
            </div>
          </div>

          {/* Active Phase Pill (Desktop) */}
          <div className="hidden xl:flex items-center gap-2 pl-3 ml-2 border-l border-surface-border">
            <div
              className={`flex items-center gap-2 px-3 py-1 rounded-full border text-xs font-semibold ${currentPhaseStyle.bg} ${currentPhaseStyle.text} ${currentPhaseStyle.border}`}
            >
              <span className={`w-2 h-2 rounded-full ${currentPhaseStyle.dot}`} />
              <span>{currentPhaseStyle.label}</span>
              <span className="px-1.5 py-0.2 rounded bg-white/70 text-[11px] font-mono font-bold ml-0.5">
                {intersection.countdown}s
              </span>
            </div>
          </div>
        </div>

        {/* Global Simulation Controls */}
        <div className="flex items-center gap-2">
          {/* Clock Display */}
          <div className="flex items-center gap-1.5 bg-surface-ground px-3 py-1.5 rounded-lg border border-surface-border text-xs font-mono">
            <Clock className="w-3.5 h-3.5 text-content-secondary" />
            <span className="text-content-primary font-bold">{formatSimTime(simulationSecond)}</span>
            <span className="text-content-muted text-[10px]">({simulationSecond}s)</span>
          </div>

          {/* Start / Pause Button */}
          {isRunning ? (
            <button
              onClick={pauseSimulation}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-light hover:bg-amber-100 text-amber-dark border border-amber-border text-xs font-semibold transition-all shadow-sm"
              title="Pause Simulation"
            >
              <Pause className="w-3.5 h-3.5 fill-current" />
              <span>Pause</span>
            </button>
          ) : (
            <button
              onClick={startSimulation}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-sage hover:bg-sage-dark text-white text-xs font-semibold shadow-sm transition-all"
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
            className="hidden sm:flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-surface-ground disabled:opacity-40 text-content-secondary text-xs font-medium border border-surface-border transition-all"
            title="Step 1 Second"
          >
            <StepForward className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Step</span>
          </button>

          {/* Reset */}
          <button
            onClick={resetSimulation}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-surface-ground text-content-secondary hover:text-traffic-red text-xs font-medium border border-surface-border transition-all"
            title="Reset to Baseline Seed"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Reset</span>
          </button>

          {/* Speed Toggle */}
          <div className="hidden sm:flex items-center bg-surface-ground rounded-lg p-0.5 border border-surface-border text-xs">
            {([1, 2, 5] as const).map((spd) => (
              <button
                key={spd}
                onClick={() => setSimulationSpeed(spd)}
                className={`px-2 py-0.5 rounded text-[11px] font-bold transition-all ${
                  simulationSpeed === spd
                    ? 'bg-white text-sage shadow-xs border border-surface-border'
                    : 'text-content-secondary hover:text-content-primary'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>

          {/* Flow Rate Preset */}
          <select
            value={config.arrivalRateLevel}
            onChange={(e) => setArrivalRateLevel(e.target.value as any)}
            className="hidden lg:block bg-white border border-surface-border text-content-primary rounded-lg text-xs px-2.5 py-1.5 focus:outline-none focus:border-sage font-medium"
            title="Simulated Arrival Pattern"
          >
            <option value="light">Flow: Light Off-Peak</option>
            <option value="moderate">Flow: Moderate Normal</option>
            <option value="rush_hour">Flow: Rush Hour Surge</option>
            <option value="incident">Flow: Incident Congestion</option>
          </select>

          {/* Emergency Alert Badge */}
          {intersection.emergencyActive && (
            <button
              onClick={clearEmergency}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-traffic-red text-white text-xs font-bold animate-pulse shadow-sm"
              title="Click to Clear Emergency Override"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Priority:</span>
              <span className="uppercase">{intersection.emergencyDirection}</span>
              <span className="text-[10px] underline ml-0.5">(Clear)</span>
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
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-all ${
              backendStatus === 'connected'
                ? 'bg-sage-light text-sage border-sage-border'
                : 'bg-surface-ground text-content-secondary border-surface-border hover:bg-gray-100'
            }`}
            title="Click to probe FastAPI backend"
          >
            <Server className="w-3.5 h-3.5 text-current" />
            <span className="hidden sm:inline">API:</span>
            <span className="font-semibold capitalize">
              {backendStatus === 'connected' ? 'Online' : 'Standalone'}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
};

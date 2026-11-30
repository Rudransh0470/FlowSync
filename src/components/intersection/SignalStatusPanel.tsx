import React from 'react';
import { AlertCircle, Clock, ShieldCheck, Timer, Zap } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';

export const SignalStatusPanel: React.FC = () => {
  const { intersection, config, forceTransitionToPhase, controlMode, setControlMode } = useTraffic();

  const phaseNames: Record<string, string> = {
    NORTH_SOUTH_GREEN: 'North-South Active (Green)',
    NORTH_SOUTH_YELLOW: 'North-South Clearance (Yellow)',
    ALL_RED: 'All-Red Total Intersection Clearance',
    EAST_WEST_GREEN: 'East-West Active (Green)',
    EAST_WEST_YELLOW: 'East-West Clearance (Yellow)',
  };

  const isNS = intersection.currentPhase.includes('NORTH_SOUTH');
  const isEW = intersection.currentPhase.includes('EAST_WEST');
  const isClearance = intersection.currentPhase.includes('YELLOW') || intersection.currentPhase === 'ALL_RED';

  return (
    <div className="rounded-xl bg-slate-900 border border-slate-800 p-4 space-y-4">
      {/* Top Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Timer className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">Signal Controller Status</h3>
            <p className="text-[11px] text-slate-400">Real-time state machine & countdown</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-800 border border-slate-700 text-[11px] font-semibold text-slate-300">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span>Safe State Machine</span>
        </div>
      </div>

      {/* Countdown & Phase Display */}
      <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div>
          <div className="text-[11px] uppercase tracking-wider font-semibold text-slate-400">
            Active Phase State
          </div>
          <div className="text-lg font-black text-white mt-0.5">
            {phaseNames[intersection.currentPhase] || intersection.currentPhase}
          </div>
          <div className="flex items-center gap-2 mt-1 text-xs text-slate-400">
            <span>Elapsed: {intersection.phaseTimeElapsed}s</span>
            <span>•</span>
            <span>Target: {intersection.phaseTimeTotal}s</span>
            <span>•</span>
            <span className="text-emerald-400 font-medium">Min Green: {config.minGreenTime}s</span>
          </div>
        </div>

        {/* Digital Big Countdown */}
        <div className="flex flex-col items-center justify-center px-6 py-3 rounded-xl bg-slate-900 border border-slate-700/80 shadow-inner">
          <span className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-widest">
            Countdown
          </span>
          <div className="text-3xl font-black font-mono text-emerald-400 tracking-tight">
            {intersection.countdown.toString().padStart(2, '0')}
            <span className="text-xs text-slate-500 font-sans ml-1">sec</span>
          </div>
        </div>
      </div>

      {/* Safety Interlock Guarantee Banner */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <div className="p-3 rounded-lg bg-slate-950/60 border border-slate-800 space-y-1">
          <div className="flex items-center gap-1.5 text-emerald-400 font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Zero Conflicting Greens</span>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Hardware interlock verified. Orthogonal directions are hardware-locked in RED state during active flow.
          </p>
        </div>

        <div className="p-3 rounded-lg bg-slate-950/60 border border-slate-800 space-y-1">
          <div className="flex items-center gap-1.5 text-cyan-400 font-semibold">
            <Clock className="w-3.5 h-3.5" />
            <span>Clearance Protection</span>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Transitions mandate {config.yellowTime}s Yellow followed by {config.allRedTime}s All-Red clearance before next green.
          </p>
        </div>
      </div>

      {/* Manual Phase Request (Safety Interlocked) */}
      <div className="pt-2 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-slate-400">Manual Corridor Request (Safe Transition):</span>
        <div className="flex items-center gap-2">
          <button
            onClick={() => forceTransitionToPhase('NORTH_SOUTH_GREEN')}
            disabled={isNS && !isClearance}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-semibold border border-slate-700 transition-all"
            title="Request safe transition to North-South"
          >
            Request North-South
          </button>
          <button
            onClick={() => forceTransitionToPhase('EAST_WEST_GREEN')}
            disabled={isEW && !isClearance}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-semibold border border-slate-700 transition-all"
            title="Request safe transition to East-West"
          >
            Request East-West
          </button>
        </div>
      </div>
    </div>
  );
};

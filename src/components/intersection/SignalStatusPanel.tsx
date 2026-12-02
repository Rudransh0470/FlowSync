import React from 'react';
import { Clock, ShieldCheck, Timer } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';

export const SignalStatusPanel: React.FC = () => {
  const { intersection, config, forceTransitionToPhase } = useTraffic();

  const phaseNames: Record<string, string> = {
    NORTH_SOUTH_GREEN: 'North-South Arterial Green',
    NORTH_SOUTH_YELLOW: 'North-South Yellow Clearance',
    ALL_RED: 'All-Red Intersection Clearance',
    EAST_WEST_GREEN: 'East-West Cross Street Green',
    EAST_WEST_YELLOW: 'East-West Yellow Clearance',
  };

  const isNS = intersection.currentPhase.includes('NORTH_SOUTH');
  const isEW = intersection.currentPhase.includes('EAST_WEST');
  const isClearance = intersection.currentPhase.includes('YELLOW') || intersection.currentPhase === 'ALL_RED';

  return (
    <div className="rounded-2xl bg-white border border-surface-border p-5 space-y-4 shadow-card">
      {/* Top Header */}
      <div className="flex items-center justify-between pb-3 border-b border-surface-border">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-sage-light border border-sage-border flex items-center justify-center text-sage">
            <Timer className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-content-primary">Signal State Machine</h3>
            <p className="text-[11px] text-content-secondary">Real-time state and timing telemetry</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sage-light border border-sage-border text-[11px] font-semibold text-sage">
          <span className="w-1.5 h-1.5 rounded-full bg-sage" />
          <span>Interlocked</span>
        </div>
      </div>

      {/* Countdown & Phase Display */}
      <div className="p-4 rounded-xl bg-surface-ground border border-surface-border flex flex-col sm:flex-row items-center justify-between gap-4">
        <div>
          <div className="text-[11px] uppercase tracking-wider font-semibold text-content-muted">
            Active State
          </div>
          <div className="text-base font-bold text-content-primary mt-0.5">
            {phaseNames[intersection.currentPhase] || intersection.currentPhase}
          </div>
          <div className="flex items-center gap-2 mt-1.5 text-xs text-content-secondary">
            <span>Elapsed: <strong className="text-content-primary font-mono">{intersection.phaseTimeElapsed}s</strong></span>
            <span>•</span>
            <span>Window: <strong className="text-content-primary font-mono">{intersection.phaseTimeTotal}s</strong></span>
            <span>•</span>
            <span>Min: <strong className="text-sage font-mono">{config.minGreenTime}s</strong></span>
          </div>
        </div>

        {/* Digital Countdown Box */}
        <div className="flex flex-col items-center justify-center px-5 py-2.5 rounded-xl bg-white border border-surface-border shadow-xs">
          <span className="text-[10px] font-mono font-bold text-content-muted uppercase tracking-wider">
            Remaining
          </span>
          <div className="text-3xl font-bold font-mono text-sage tracking-tight">
            {intersection.countdown.toString().padStart(2, '0')}
            <span className="text-xs text-content-muted font-sans ml-1">s</span>
          </div>
        </div>
      </div>

      {/* Safety Interlock Guarantee Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <div className="p-3 rounded-xl bg-surface-ground border border-surface-border space-y-1">
          <div className="flex items-center gap-1.5 text-sage font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Conflict Lockout</span>
          </div>
          <p className="text-[11px] text-content-secondary leading-relaxed">
            Opposing corridors are hardware-locked in RED state during active green flow.
          </p>
        </div>

        <div className="p-3 rounded-xl bg-surface-ground border border-surface-border space-y-1">
          <div className="flex items-center gap-1.5 text-[#5C899B] font-semibold">
            <Clock className="w-3.5 h-3.5" />
            <span>Clearance Enforced</span>
          </div>
          <p className="text-[11px] text-content-secondary leading-relaxed">
            Transitions mandate {config.yellowTime}s Yellow followed by {config.allRedTime}s All-Red total clearance.
          </p>
        </div>
      </div>

      {/* Manual Phase Request (Safety Interlocked) */}
      <div className="pt-2 border-t border-surface-border flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-content-secondary">Manual Transition Request:</span>
        <div className="flex items-center gap-2">
          <button
            onClick={() => forceTransitionToPhase('NORTH_SOUTH_GREEN')}
            disabled={isNS && !isClearance}
            className="px-3 py-1.5 rounded-lg bg-surface-ground hover:bg-sage-light hover:text-sage disabled:opacity-40 text-content-primary text-xs font-semibold border border-surface-border transition-all"
            title="Request safe transition to North-South"
          >
            Force North-South
          </button>
          <button
            onClick={() => forceTransitionToPhase('EAST_WEST_GREEN')}
            disabled={isEW && !isClearance}
            className="px-3 py-1.5 rounded-lg bg-surface-ground hover:bg-sage-light hover:text-sage disabled:opacity-40 text-content-primary text-xs font-semibold border border-surface-border transition-all"
            title="Request safe transition to East-West"
          >
            Force East-West
          </button>
        </div>
      </div>
    </div>
  );
};

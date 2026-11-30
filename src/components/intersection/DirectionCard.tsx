import React from 'react';
import { AlertCircle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Clock, Gauge, Plus, Siren, Users } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import { Direction, DirectionMetrics } from '../../types/traffic';

export const DirectionCard: React.FC<{ direction: Direction }> = ({ direction }) => {
  const { intersection, config, triggerEmergency } = useTraffic();
  const data: DirectionMetrics = intersection.approaches[direction];

  const dirIcons = {
    north: ArrowUp,
    south: ArrowDown,
    east: ArrowRight,
    west: ArrowLeft,
  };
  const Icon = dirIcons[direction];

  const lightColors = {
    RED: 'bg-rose-500/10 text-rose-400 border-rose-500/30',
    YELLOW: 'bg-amber-500/10 text-amber-400 border-amber-500/30',
    GREEN: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
  };

  const isStarving = data.currentWaitTime >= config.starvationThreshold;

  return (
    <div
      className={`rounded-xl bg-slate-900 border p-4 transition-all relative overflow-hidden ${
        isStarving
          ? 'border-amber-500/60 ring-1 ring-amber-500/30'
          : data.signalLight === 'GREEN'
          ? 'border-emerald-500/30 ring-1 ring-emerald-500/20'
          : 'border-slate-800'
      }`}
    >
      {/* Top Header */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-300">
            <Icon className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-white uppercase tracking-wider">{data.label}</h4>
            <span className="text-[10px] text-slate-400">Approach Corridor</span>
          </div>
        </div>

        {/* Signal Light Status Badge */}
        <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-bold ${lightColors[data.signalLight]}`}>
          <span
            className={`w-2 h-2 rounded-full ${
              data.signalLight === 'GREEN'
                ? 'bg-emerald-400 glow-green'
                : data.signalLight === 'YELLOW'
                ? 'bg-amber-400 glow-yellow'
                : 'bg-rose-400 glow-red'
            } animate-pulse`}
          />
          <span>{data.signalLight}</span>
        </div>
      </div>

      {/* Primary Metrics Grid */}
      <div className="grid grid-cols-2 gap-2 mb-3">
        {/* Vehicle Count */}
        <div className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800">
          <div className="flex items-center justify-between text-slate-400 text-[10px]">
            <span>Waiting Queue</span>
            <Users className="w-3 h-3 text-slate-500" />
          </div>
          <div className="text-xl font-black font-mono text-white mt-1">
            {data.vehicleCount}
            <span className="text-[10px] font-normal text-slate-500 ml-1">veh</span>
          </div>
        </div>

        {/* Max Wait Time */}
        <div className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800">
          <div className="flex items-center justify-between text-slate-400 text-[10px]">
            <span>Oldest Wait</span>
            <Clock className="w-3 h-3 text-slate-500" />
          </div>
          <div className={`text-xl font-black font-mono mt-1 ${isStarving ? 'text-amber-400' : 'text-slate-200'}`}>
            {data.currentWaitTime}
            <span className="text-[10px] font-normal text-slate-500 ml-1">sec</span>
          </div>
        </div>
      </div>

      {/* Density Progress Bar */}
      <div className="space-y-1 mb-3">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-slate-400 flex items-center gap-1">
            <Gauge className="w-3 h-3 text-slate-500" />
            <span>Density</span>
          </span>
          <span
            className={`font-mono font-bold ${
              data.trafficDensity >= 80
                ? 'text-rose-400'
                : data.trafficDensity >= 55
                ? 'text-amber-400'
                : 'text-emerald-400'
            }`}
          >
            {data.trafficDensity}%
          </span>
        </div>
        <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
          <div
            className={`h-full transition-all duration-500 rounded-full ${
              data.trafficDensity >= 80
                ? 'bg-rose-500'
                : data.trafficDensity >= 55
                ? 'bg-amber-500'
                : 'bg-emerald-500'
            }`}
            style={{ width: `${Math.min(100, data.trafficDensity)}%` }}
          />
        </div>
      </div>

      {/* Secondary Stats */}
      <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
        <div>
          <span>Total Cleared: </span>
          <span className="font-mono font-bold text-slate-200">{data.totalDeparted}</span>
        </div>
        <div>
          <span>Avg Wait: </span>
          <span className="font-mono text-slate-300">{data.avgWaitTime}s</span>
        </div>
      </div>

      {/* Anti-Starvation Alert Pill */}
      {isStarving && (
        <div className="mt-2.5 p-2 rounded-lg bg-amber-500/15 border border-amber-500/40 flex items-center gap-1.5 text-[10px] text-amber-300 font-semibold animate-pulse">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>Anti-Starvation Threshold Active ({data.currentWaitTime}s &gt;= {config.starvationThreshold}s)</span>
        </div>
      )}
    </div>
  );
};

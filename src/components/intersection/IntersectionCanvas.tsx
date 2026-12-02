import React from 'react';
import { AlertCircle, Plus, Siren, Volume2 } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import { Direction, LightColor } from '../../types/traffic';

export const IntersectionCanvas: React.FC = () => {
  const { intersection, simulationSecond, triggerEmergency, clearEmergency, isRunning } = useTraffic();

  const approaches = intersection.approaches;
  const currentPhase = intersection.currentPhase;

  // Signal Head component
  const SignalHead = ({
    direction,
    light,
    label,
    className = '',
  }: {
    direction: Direction;
    light: LightColor;
    label: string;
    className?: string;
  }) => {
    return (
      <div
        className={`flex flex-col items-center p-1.5 rounded-lg bg-black/90 border border-slate-700 shadow-2xl ${className}`}
      >
        <span className="text-[9px] font-mono font-bold text-slate-400 mb-1 uppercase tracking-wider">{label}</span>
        <div className="flex flex-col gap-1.5 p-1 rounded bg-slate-900 border border-slate-800">
          {/* RED */}
          <div
            className={`w-4 h-4 rounded-full transition-all duration-300 ${
              light === 'RED'
                ? 'bg-rose-500 glow-red ring-2 ring-rose-400/80 scale-105'
                : 'bg-rose-950/60 opacity-30 border border-rose-900/50'
            }`}
          />
          {/* YELLOW */}
          <div
            className={`w-4 h-4 rounded-full transition-all duration-300 ${
              light === 'YELLOW'
                ? 'bg-amber-400 glow-yellow ring-2 ring-amber-300/80 scale-105'
                : 'bg-amber-950/60 opacity-30 border border-amber-900/50'
            }`}
          />
          {/* GREEN */}
          <div
            className={`w-4 h-4 rounded-full transition-all duration-300 ${
              light === 'GREEN'
                ? 'bg-emerald-400 glow-green ring-2 ring-emerald-300/80 scale-105'
                : 'bg-emerald-950/60 opacity-30 border border-emerald-900/50'
            }`}
          />
        </div>
      </div>
    );
  };

  // Render queued vehicle dots/bars on lane
  const renderVehicleQueue = (direction: Direction, count: number) => {
    const maxVisible = 12;
    const dots = [];
    const displayCount = Math.min(count, maxVisible);

    for (let i = 0; i < displayCount; i++) {
      const isEmergency = intersection.emergencyDirection === direction && i === 0;
      dots.push(
        <div
          key={i}
          className={`rounded transition-all ${
            isEmergency
              ? 'w-5 h-7 bg-blue-500 glow-emergency animate-pulse ring-2 ring-white'
              : 'w-4 h-6 bg-gradient-to-b from-slate-200 to-slate-400 border border-slate-700 shadow'
          }`}
          title={isEmergency ? 'Emergency Priority Vehicle' : `Waiting Vehicle #${i + 1}`}
        />
      );
    }

    return (
      <div className="flex flex-wrap items-center justify-center gap-1">
        {dots}
        {count > maxVisible && (
          <span className="text-[10px] font-mono font-bold text-amber-400 bg-black/60 px-1 py-0.5 rounded">
            +{count - maxVisible}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="relative w-full bg-slate-900 rounded-2xl border border-slate-800 p-4 shadow-xl overflow-hidden flex flex-col items-center justify-center min-h-[500px]">
      {/* Background Grid Accent */}
      <div
        className="absolute inset-0 opacity-10 pointer-events-none"
        style={{
          backgroundImage: 'radial-gradient(#64748b 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        }}
      />

      {/* Street labels */}
      <div className="absolute top-3 left-4 text-xs font-bold text-slate-400 uppercase tracking-widest flex items-center gap-2">
        <span>Main St & Metropolitan Ave Intersection</span>
        {intersection.activeClearance && (
          <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 border border-amber-500/40 text-[10px] font-mono animate-pulse">
            CLEARANCE INTERVAL
          </span>
        )}
      </div>

      {/* SVG & Layout Graphic Representation */}
      <div className="w-full overflow-x-auto">
        <div className="relative w-full min-w-[480px] max-w-[560px] aspect-square flex items-center justify-center my-4 mx-auto">
        {/* Road Cross Overlay */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          {/* North-South Road */}
          <div className="w-36 h-full bg-slate-850 border-x-2 border-slate-700 relative flex justify-center">
            {/* Center Yellow Dividing Line */}
            <div className="w-1 h-full border-r-2 border-dashed border-amber-400/80" />
            {/* Crosswalk North */}
            <div className="absolute top-20 w-full h-8 flex justify-around px-2 border-y border-white/20">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="w-2.5 h-full bg-white/70" />
              ))}
            </div>
            {/* Crosswalk South */}
            <div className="absolute bottom-20 w-full h-8 flex justify-around px-2 border-y border-white/20">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="w-2.5 h-full bg-white/70" />
              ))}
            </div>
          </div>

          {/* East-West Road */}
          <div className="h-36 w-full bg-slate-850 border-y-2 border-slate-700 absolute flex items-center justify-center">
            {/* Center Yellow Dividing Line */}
            <div className="h-1 w-full border-b-2 border-dashed border-amber-400/80" />
            {/* Crosswalk West */}
            <div className="absolute left-20 h-full w-8 flex flex-col justify-around py-2 border-x border-white/20">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="h-2.5 w-full bg-white/70" />
              ))}
            </div>
            {/* Crosswalk East */}
            <div className="absolute right-20 h-full w-8 flex flex-col justify-around py-2 border-x border-white/20">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="h-2.5 w-full bg-white/70" />
              ))}
            </div>
          </div>

          {/* Center Intersection Box */}
          <div className="w-36 h-36 bg-slate-800/90 z-10 flex flex-col items-center justify-center border border-slate-600/40 shadow-inner">
            <span className="text-[9px] font-mono text-slate-400 uppercase tracking-widest">Active Phase</span>
            <div className="text-xl font-black font-mono text-white mt-0.5 tracking-tight">
              {intersection.countdown}s
            </div>
            <div className="text-[10px] font-bold text-emerald-400 uppercase tracking-wider mt-0.5">
              {intersection.currentPhase.includes('NORTH_SOUTH')
                ? 'N-S FLOW'
                : intersection.currentPhase.includes('EAST_WEST')
                ? 'E-W FLOW'
                : 'CLEARANCE'}
            </div>
          </div>
        </div>

        {/* --- Northbound Approach (Top) --- */}
        <div className="absolute top-0 flex flex-col items-center gap-1.5 z-20">
          <div className="flex items-center gap-2">
            <button
              onClick={() => triggerEmergency('north')}
              className="px-2 py-0.5 rounded bg-blue-500/20 hover:bg-blue-500/30 text-blue-400 border border-blue-500/40 text-[10px] font-bold flex items-center gap-1 shadow-sm transition-all"
              title="Inject Emergency Ambulance on Northbound"
            >
              <Siren className="w-3 h-3 text-blue-400" />
              <span>North Emergency</span>
            </button>
            <span className="text-[11px] font-mono font-bold text-slate-300">
              North: {approaches.north.vehicleCount} queued
            </span>
          </div>
          <div className="h-16 flex items-end justify-center">
            {renderVehicleQueue('north', approaches.north.vehicleCount)}
          </div>
        </div>

        {/* --- Southbound Approach (Bottom) --- */}
        <div className="absolute bottom-0 flex flex-col items-center gap-1.5 z-20">
          <div className="h-16 flex items-start justify-center">
            {renderVehicleQueue('south', approaches.south.vehicleCount)}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => triggerEmergency('south')}
              className="px-2 py-0.5 rounded bg-blue-500/20 hover:bg-blue-500/30 text-blue-400 border border-blue-500/40 text-[10px] font-bold flex items-center gap-1 shadow-sm transition-all"
              title="Inject Emergency Vehicle on Southbound"
            >
              <Siren className="w-3 h-3 text-blue-400" />
              <span>South Emergency</span>
            </button>
            <span className="text-[11px] font-mono font-bold text-slate-300">
              South: {approaches.south.vehicleCount} queued
            </span>
          </div>
        </div>

        {/* --- Westbound Approach (Left) --- */}
        <div className="absolute left-0 flex flex-col items-center gap-1.5 z-20 max-w-[130px]">
          <span className="text-[11px] font-mono font-bold text-slate-300 text-center">
            West: {approaches.west.vehicleCount} queued
          </span>
          <div className="w-24 flex items-center justify-center">
            {renderVehicleQueue('west', approaches.west.vehicleCount)}
          </div>
          <button
            onClick={() => triggerEmergency('west')}
            className="px-1.5 py-0.5 rounded bg-blue-500/20 hover:bg-blue-500/30 text-blue-400 border border-blue-500/40 text-[9px] font-bold flex items-center gap-0.5 transition-all"
          >
            <Siren className="w-2.5 h-2.5" />
            <span>Emergency</span>
          </button>
        </div>

        {/* --- Eastbound Approach (Right) --- */}
        <div className="absolute right-0 flex flex-col items-center gap-1.5 z-20 max-w-[130px]">
          <span className="text-[11px] font-mono font-bold text-slate-300 text-center">
            East: {approaches.east.vehicleCount} queued
          </span>
          <div className="w-24 flex items-center justify-center">
            {renderVehicleQueue('east', approaches.east.vehicleCount)}
          </div>
          <button
            onClick={() => triggerEmergency('east')}
            className="px-1.5 py-0.5 rounded bg-blue-500/20 hover:bg-blue-500/30 text-blue-400 border border-blue-500/40 text-[9px] font-bold flex items-center gap-0.5 transition-all"
          >
            <Siren className="w-2.5 h-2.5" />
            <span>Emergency</span>
          </button>
        </div>

        {/* --- 4 Corner Traffic Light Heads --- */}
        {/* Top-Left (Controls Northbound Traffic) */}
        <SignalHead
          direction="north"
          light={approaches.north.signalLight}
          label="North"
          className="absolute top-14 left-16 z-30"
        />

        {/* Bottom-Right (Controls Southbound Traffic) */}
        <SignalHead
          direction="south"
          light={approaches.south.signalLight}
          label="South"
          className="absolute bottom-14 right-16 z-30"
        />

        {/* Top-Right (Controls Eastbound Traffic) */}
        <SignalHead
          direction="east"
          light={approaches.east.signalLight}
          label="East"
          className="absolute top-14 right-16 z-30"
        />

        {/* Bottom-Left (Controls Westbound Traffic) */}
        <SignalHead
          direction="west"
          light={approaches.west.signalLight}
          label="West"
          className="absolute bottom-14 left-16 z-30"
        />
        </div>
      </div>

      {/* Safety Interlock Guarantee Banner */}
      <div className="w-full mt-2 pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
          <span className="text-slate-300 font-medium">Interlock Protocol:</span>
          <span>Zero-Conflict Hardware Lockout Enforced</span>
        </div>
        <div className="flex items-center gap-3 font-mono text-[11px]">
          <span>Yellow Clearance: {intersection.phaseTimeElapsed}s</span>
          <span>•</span>
          <span>Mode: Rule-Based Heuristic</span>
        </div>
      </div>
    </div>
  );
};

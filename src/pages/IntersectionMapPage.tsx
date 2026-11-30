import React from 'react';
import { Layers, MapPin, Radio, ShieldCheck, Zap } from 'lucide-react';
import { IntersectionCanvas } from '../components/intersection/IntersectionCanvas';
import { useTraffic } from '../context/TrafficContext';

export const IntersectionMapPage: React.FC = () => {
  const { intersection } = useTraffic();

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-slate-900 border border-slate-800">
        <div>
          <h2 className="text-base font-bold text-white">Urban Corridor Network Map</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Synchronized arterial coordination with deterministic safety interlocks
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-semibold">
            <Radio className="w-3.5 h-3.5 animate-pulse" />
            <span>Node 01: Active</span>
          </span>
        </div>
      </div>

      {/* Main Interactive Map Canvas */}
      <IntersectionCanvas />

      {/* Corridor Intersections Overview Grid */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-white uppercase tracking-wider">
          Corridor Intersections Network
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Node 1: Main & Metro (Current Sim) */}
          <div className="p-4 rounded-xl bg-slate-900 border border-emerald-500/40 space-y-3 relative overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-emerald-400 uppercase">Primary Node (Simulated)</span>
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            </div>
            <div className="font-bold text-white text-sm">Main St & Metropolitan Ave</div>
            <div className="text-xs text-slate-400 space-y-1 font-mono">
              <div className="flex justify-between">
                <span>Phase:</span>
                <span className="text-emerald-400">{intersection.currentPhase}</span>
              </div>
              <div className="flex justify-between">
                <span>Queued:</span>
                <span className="text-white">{intersection.totalVehiclesQueued} vehicles</span>
              </div>
              <div className="flex justify-between">
                <span>Clearance:</span>
                <span className="text-cyan-400">{intersection.activeClearance ? 'ACTIVE' : 'STEADY'}</span>
              </div>
            </div>
          </div>

          {/* Node 2: Upstream Corridor (Main & 1st St) */}
          <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-400 uppercase">Upstream Corridor Node</span>
              <span className="w-2 h-2 rounded-full bg-slate-600" />
            </div>
            <div className="font-bold text-slate-300 text-sm">Main St & 1st Avenue</div>
            <div className="text-xs text-slate-400 space-y-1 font-mono">
              <div className="flex justify-between">
                <span>Coordinated Progression:</span>
                <span className="text-emerald-400">Green Wave (30 km/h)</span>
              </div>
              <div className="flex justify-between">
                <span>Offset Delay:</span>
                <span className="text-slate-300">+12s progression</span>
              </div>
              <div className="flex justify-between">
                <span>Link Status:</span>
                <span className="text-slate-300">Synchronized</span>
              </div>
            </div>
          </div>

          {/* Node 3: Downstream Corridor (Main & 2nd St) */}
          <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-400 uppercase">Downstream Corridor Node</span>
              <span className="w-2 h-2 rounded-full bg-slate-600" />
            </div>
            <div className="font-bold text-slate-300 text-sm">Main St & 2nd Avenue</div>
            <div className="text-xs text-slate-400 space-y-1 font-mono">
              <div className="flex justify-between">
                <span>Coordinated Progression:</span>
                <span className="text-emerald-400">Green Wave (30 km/h)</span>
              </div>
              <div className="flex justify-between">
                <span>Offset Delay:</span>
                <span className="text-slate-300">+24s progression</span>
              </div>
              <div className="flex justify-between">
                <span>Link Status:</span>
                <span className="text-slate-300">Synchronized</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

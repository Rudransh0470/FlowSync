import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BarChart3,
  Clock,
  Gauge,
  ShieldCheck,
  Timer,
  Users,
  Zap,
} from 'lucide-react';
import { DirectionCard } from '../components/intersection/DirectionCard';
import { IntersectionCanvas } from '../components/intersection/IntersectionCanvas';
import { SignalStatusPanel } from '../components/intersection/SignalStatusPanel';
import { StrategySelectorPanel } from '../components/corridor/StrategySelectorPanel';
import { useTraffic } from '../context/TrafficContext';

export const DashboardPage: React.FC = () => {
  const { intersection, simulationSecond, config } = useTraffic();

  return (
    <div className="space-y-6">
      {/* Top Quick Stats Banner */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Total Queued */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>Vehicles Queued</span>
            <Users className="w-4 h-4 text-slate-500" />
          </div>
          <div className="text-2xl font-black font-mono text-white mt-1.5">
            {intersection.totalVehiclesQueued}
            <span className="text-xs font-normal text-slate-500 ml-1">vehicles</span>
          </div>
          <div className="mt-2 text-[11px] text-slate-400 flex items-center justify-between">
            <span>Peak Queue:</span>
            <span className="font-mono text-slate-300">
              {Math.max(
                intersection.totalVehiclesQueued,
                intersection.approaches.north.maxQueueSeen +
                  intersection.approaches.south.maxQueueSeen +
                  intersection.approaches.east.maxQueueSeen +
                  intersection.approaches.west.maxQueueSeen
              )}{' '}
              max
            </span>
          </div>
        </div>

        {/* Processed Throughput */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>Vehicles Served</span>
            <Zap className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-black font-mono text-emerald-400 mt-1.5">
            {intersection.totalVehiclesServed}
            <span className="text-xs font-normal text-slate-500 ml-1">total</span>
          </div>
          <div className="mt-2 text-[11px] text-slate-400 flex items-center justify-between">
            <span>Throughput:</span>
            <span className="font-mono text-emerald-300">
              {simulationSecond > 0 ? Math.round((intersection.totalVehiclesServed / simulationSecond) * 60) : 0} veh/min
            </span>
          </div>
        </div>

        {/* Average Wait Time */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>Average Wait Time</span>
            <Clock className="w-4 h-4 text-cyan-400" />
          </div>
          <div className="text-2xl font-black font-mono text-white mt-1.5">
            {intersection.averageWaitTimeOverall}
            <span className="text-xs font-normal text-slate-500 ml-1">seconds</span>
          </div>
          <div className="mt-2 text-[11px] text-slate-400 flex items-center justify-between">
            <span>Starvation Guard:</span>
            <span className="font-mono text-cyan-300">&lt; {config.starvationThreshold}s max</span>
          </div>
        </div>

        {/* Active Phase & Safety */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>Signal Safety State</span>
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-lg font-black font-mono text-emerald-400 mt-1.5 truncate">
            {intersection.currentPhase.replace('_GREEN', ' GO').replace('_YELLOW', ' CLEAR')}
          </div>
          <div className="mt-2 text-[11px] text-slate-400 flex items-center justify-between">
            <span>Hardware Lockout:</span>
            <span className="text-emerald-400 font-semibold">100% Conflict Free</span>
          </div>
        </div>
      </div>

      {/* Main Intersection Map & Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <IntersectionCanvas />
        </div>

        <div className="space-y-6">
          <SignalStatusPanel />
          <StrategySelectorPanel variant="compact" />
        </div>
      </div>

      {/* 4 Approach Direction Cards (North, South, East, West) */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-bold text-white uppercase tracking-wider">
            Approaches & Traffic Density
          </h3>
          <span className="text-xs text-slate-400">Synchronized Real-Time Corridor Tracking</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <DirectionCard direction="north" />
          <DirectionCard direction="south" />
          <DirectionCard direction="east" />
          <DirectionCard direction="west" />
        </div>
      </div>
    </div>
  );
};

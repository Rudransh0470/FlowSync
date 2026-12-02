import React from 'react';
import {
  Activity,
  ArrowUpRight,
  Clock,
  Gauge,
  Radio,
  ShieldCheck,
  TrendingUp,
  Users,
  Zap,
} from 'lucide-react';
import { DirectionCard } from '../components/intersection/DirectionCard';
import { IntersectionCanvas } from '../components/intersection/IntersectionCanvas';
import { SignalStatusPanel } from '../components/intersection/SignalStatusPanel';
import { StrategySelectorPanel } from '../components/corridor/StrategySelectorPanel';
import { useTraffic } from '../context/TrafficContext';

export const DashboardPage: React.FC = () => {
  const { intersection, simulationSecond, config, comparisonData, activityLogs } = useTraffic();

  const throughputPerMin =
    simulationSecond > 0 ? Math.round((intersection.totalVehiclesServed / simulationSecond) * 60) : 0;

  const latestActivity = activityLogs[0];

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-content-primary tracking-tight">
            Traffic Management Dashboard
          </h1>
          <p className="text-xs text-content-secondary mt-0.5">
            Real-time adaptive signal control, approach queues, and corridor safety monitoring
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-sage-light border border-sage-border text-sage text-xs font-semibold">
            <Radio className="w-3.5 h-3.5" />
            <span>Autonomous Heuristic Online</span>
          </span>
        </div>
      </div>

      {/* KPI Cards Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Vehicles Queued */}
        <div className="p-4 rounded-2xl bg-white border border-surface-border shadow-card space-y-1">
          <div className="flex items-center justify-between text-content-secondary text-xs">
            <span>Vehicles Queued</span>
            <Users className="w-4 h-4 text-content-muted" />
          </div>
          <div className="text-2xl font-bold font-mono text-content-primary">
            {intersection.totalVehiclesQueued}
            <span className="text-xs font-normal text-content-muted ml-1">veh</span>
          </div>
          <div className="pt-1 text-[11px] text-content-muted flex items-center justify-between">
            <span>Congestion:</span>
            <span className="font-semibold text-content-secondary uppercase text-[10px] bg-surface-ground px-1.5 py-0.2 rounded border border-surface-border">
              {intersection.overallCongestion}
            </span>
          </div>
        </div>

        {/* Vehicles Served */}
        <div className="p-4 rounded-2xl bg-white border border-surface-border shadow-card space-y-1">
          <div className="flex items-center justify-between text-content-secondary text-xs">
            <span>Vehicles Processed</span>
            <Zap className="w-4 h-4 text-sage" />
          </div>
          <div className="text-2xl font-bold font-mono text-sage">
            {intersection.totalVehiclesServed}
            <span className="text-xs font-normal text-content-muted ml-1">total</span>
          </div>
          <div className="pt-1 text-[11px] text-content-muted flex items-center justify-between">
            <span>Flow Rate:</span>
            <span className="font-mono text-content-secondary">{throughputPerMin} veh/min</span>
          </div>
        </div>

        {/* Average Wait Time */}
        <div className="p-4 rounded-2xl bg-white border border-surface-border shadow-card space-y-1">
          <div className="flex items-center justify-between text-content-secondary text-xs">
            <span>Average Waiting Time</span>
            <Clock className="w-4 h-4 text-[#5C899B]" />
          </div>
          <div className="text-2xl font-bold font-mono text-content-primary">
            {intersection.averageWaitTimeOverall}
            <span className="text-xs font-normal text-content-muted ml-1">sec</span>
          </div>
          <div className="pt-1 text-[11px] text-content-muted flex items-center justify-between">
            <span>Starvation Guard:</span>
            <span className="font-mono text-content-secondary">&lt; {config.starvationThreshold}s</span>
          </div>
        </div>

        {/* Traffic Efficiency Score */}
        <div className="p-4 rounded-2xl bg-white border border-surface-border shadow-card space-y-1">
          <div className="flex items-center justify-between text-content-secondary text-xs">
            <span>Traffic Efficiency</span>
            <Gauge className="w-4 h-4 text-amber" />
          </div>
          <div className="text-2xl font-bold font-mono text-content-primary flex items-baseline gap-1">
            <span>{comparisonData.adaptive.trafficEfficiency}%</span>
            <span className="text-xs font-semibold text-sage flex items-center">
              <TrendingUp className="w-3 h-3 mr-0.5" />
              Optimal
            </span>
          </div>
          <div className="pt-1 text-[11px] text-content-muted flex items-center justify-between">
            <span>Safety Invariants:</span>
            <span className="text-sage font-semibold text-[10px]">100% Locked</span>
          </div>
        </div>
      </div>

      {/* Main Intersection Diagram & Controller Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <IntersectionCanvas />
        </div>

        <div>
          <SignalStatusPanel />
          <StrategySelectorPanel variant="compact" />
        </div>
      </div>

      {/* 4 Approach Direction Cards (North, South, East, West) */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-content-primary uppercase tracking-wider">
              Corridor Approaches & Density
            </h2>
            <p className="text-xs text-content-secondary">
              Real-time monitoring of directional queues, wait times, and approach signal lights
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <DirectionCard direction="north" />
          <DirectionCard direction="south" />
          <DirectionCard direction="east" />
          <DirectionCard direction="west" />
        </div>
      </div>

      {/* Recent Optimization Activity Banner */}
      {latestActivity && (
        <div className="p-3.5 rounded-2xl bg-white border border-surface-border shadow-card flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 truncate">
            <span className="w-2 h-2 rounded-full bg-sage shrink-0" />
            <span className="font-bold text-content-primary shrink-0">Latest Controller Action:</span>
            <span className="text-content-secondary truncate">{latestActivity.title} — {latestActivity.description}</span>
          </div>
          <span className="text-[11px] font-mono text-content-muted shrink-0">{latestActivity.timestamp}</span>
        </div>
      )}
    </div>
  );
};

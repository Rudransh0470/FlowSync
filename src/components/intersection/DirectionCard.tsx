import React from 'react';
import { AlertCircle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Clock, Gauge, Users } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import { Direction, DirectionMetrics } from '../../types/traffic';

export const DirectionCard: React.FC<{ direction: Direction }> = ({ direction }) => {
  const { intersection, config } = useTraffic();
  const data: DirectionMetrics = intersection.approaches[direction];

  const dirIcons = {
    north: ArrowUp,
    south: ArrowDown,
    east: ArrowRight,
    west: ArrowLeft,
  };
  const Icon = dirIcons[direction];

  const lightStyles = {
    RED: {
      badge: 'bg-traffic-red-light text-[#A8453B] border-[#F5CDCA]',
      dot: 'bg-traffic-red',
    },
    YELLOW: {
      badge: 'bg-traffic-yellow-light text-[#9A7025] border-[#F4DEC0]',
      dot: 'bg-traffic-yellow',
    },
    GREEN: {
      badge: 'bg-traffic-green-light text-[#3E744E] border-[#C8E4D1]',
      dot: 'bg-traffic-green',
    },
  };

  const isStarving = data.currentWaitTime >= config.starvationThreshold;
  const currentLight = lightStyles[data.signalLight];

  return (
    <div
      className={`rounded-2xl bg-white border p-4 transition-all relative shadow-card ${
        isStarving
          ? 'border-amber ring-1 ring-amber/30'
          : data.signalLight === 'GREEN'
          ? 'border-sage/40 ring-1 ring-sage/20'
          : 'border-surface-border'
      }`}
    >
      {/* Top Header */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-surface-ground border border-surface-border flex items-center justify-center text-content-primary">
            <Icon className="w-3.5 h-3.5" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-content-primary uppercase tracking-wider">{data.label}</h4>
            <span className="text-[10px] text-content-muted">Approach Corridor</span>
          </div>
        </div>

        {/* Signal Light Status Badge */}
        <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-bold ${currentLight.badge}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${currentLight.dot}`} />
          <span>{data.signalLight}</span>
        </div>
      </div>

      {/* Primary Metrics Grid */}
      <div className="grid grid-cols-2 gap-2 mb-3">
        {/* Waiting Queue */}
        <div className="p-2.5 rounded-xl bg-surface-ground border border-surface-border">
          <div className="flex items-center justify-between text-content-secondary text-[10px]">
            <span>Waiting Queue</span>
            <Users className="w-3 h-3 text-content-muted" />
          </div>
          <div className="text-xl font-bold font-mono text-content-primary mt-1">
            {data.vehicleCount}
            <span className="text-[10px] font-normal text-content-muted ml-1">veh</span>
          </div>
        </div>

        {/* Oldest Wait Time */}
        <div className="p-2.5 rounded-xl bg-surface-ground border border-surface-border">
          <div className="flex items-center justify-between text-content-secondary text-[10px]">
            <span>Oldest Wait</span>
            <Clock className="w-3 h-3 text-content-muted" />
          </div>
          <div className={`text-xl font-bold font-mono mt-1 ${isStarving ? 'text-amber-dark' : 'text-content-primary'}`}>
            {data.currentWaitTime}
            <span className="text-[10px] font-normal text-content-muted ml-1">sec</span>
          </div>
        </div>
      </div>

      {/* Density Bar */}
      <div className="space-y-1.5 mb-3">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-content-secondary flex items-center gap-1">
            <Gauge className="w-3 h-3 text-content-muted" />
            <span>Density</span>
          </span>
          <span
            className={`font-mono font-bold ${
              data.trafficDensity >= 75
                ? 'text-traffic-red'
                : data.trafficDensity >= 45
                ? 'text-amber-dark'
                : 'text-sage'
            }`}
          >
            {data.trafficDensity}%
          </span>
        </div>
        <div className="w-full h-1.5 rounded-full bg-[#EAECE6] overflow-hidden">
          <div
            className={`h-full transition-all duration-500 rounded-full ${
              data.trafficDensity >= 75
                ? 'bg-traffic-red'
                : data.trafficDensity >= 45
                ? 'bg-amber'
                : 'bg-sage'
            }`}
            style={{ width: `${Math.min(100, data.trafficDensity)}%` }}
          />
        </div>
      </div>

      {/* Secondary Details */}
      <div className="pt-2 border-t border-surface-border flex items-center justify-between text-[11px] text-content-secondary">
        <div>
          <span>Cleared: </span>
          <span className="font-mono font-bold text-content-primary">{data.totalDeparted}</span>
        </div>
        <div>
          <span>Avg Wait: </span>
          <span className="font-mono text-content-primary">{data.avgWaitTime}s</span>
        </div>
      </div>

      {/* Anti-Starvation Alert Pill */}
      {isStarving && (
        <div className="mt-2.5 p-2 rounded-xl bg-amber-light border border-amber-border flex items-center gap-1.5 text-[10px] text-amber-dark font-semibold">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber" />
          <span>Starvation Limit Reached ({data.currentWaitTime}s &gt;= {config.starvationThreshold}s)</span>
        </div>
      )}
    </div>
  );
};

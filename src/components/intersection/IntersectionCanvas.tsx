
import React from 'react';
import { Siren } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import { Direction, LightColor } from '../../types/traffic';

export const IntersectionCanvas: React.FC = () => {
  const { intersection, triggerEmergency } = useTraffic();

  const approaches = intersection.approaches;

  // Signal Head Component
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
        className={`flex flex-col items-center p-1.5 rounded-xl bg-[#232825] border border-[#3A423D] shadow-md ${className}`}
      >
        <span className="text-[9px] font-mono font-bold text-[#A5ADA4] mb-1 uppercase tracking-wider">
          {label}
        </span>

        <div className="flex flex-col gap-1.5 p-1 rounded-lg bg-[#181C1A]">
          {/* RED */}
          <div
            className={`w-4 h-4 rounded-full transition-all duration-300 ${
              light === 'RED'
                ? 'signal-lamp-red ring-1 ring-white/60 scale-105'
                : 'bg-[#3A2A28] opacity-25'
            }`}
          />

          {/* YELLOW */}
          <div
            className={`w-4 h-4 rounded-full transition-all duration-300 ${
              light === 'YELLOW'
                ? 'signal-lamp-yellow ring-1 ring-white/60 scale-105'
                : 'bg-[#3A3528] opacity-25'
            }`}
          />

          {/* GREEN */}
          <div
            className={`w-4 h-4 rounded-full transition-all duration-300 ${
              light === 'GREEN'
                ? 'signal-lamp-green ring-1 ring-white/60 scale-105'
                : 'bg-[#283A2E] opacity-25'
            }`}
          />
        </div>
      </div>
    );
  };

  // Render stylized vehicles in lanes
  const renderVehicleQueue = (direction: Direction, count: number) => {
    const maxVisible = 10;
    const items = [];
    const displayCount = Math.min(count, maxVisible);

    for (let i = 0; i < displayCount; i++) {
      const isEmergency =
        intersection.emergencyDirection === direction && i === 0;

      items.push(
        <div
          key={i}
          className={`rounded transition-all ${
            isEmergency
              ? 'w-4 h-6 bg-amber ring-2 ring-white shadow-sm'
              : 'w-3.5 h-5 bg-[#F0F2EE] border border-[#C5CBC2] shadow-xs'
          }`}
          title={
            isEmergency
              ? 'Emergency Priority Vehicle'
              : `Vehicle in Queue #${i + 1}`
          }
        />
      );
    }

    return (
      <div className="flex flex-wrap items-center justify-center gap-1">
        {items}

        {count > maxVisible && (
          <span className="text-[10px] font-mono font-bold text-amber-dark bg-amber-light px-1.5 py-0.5 rounded border border-amber-border">
            +{count - maxVisible}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="w-full bg-white rounded-2xl border border-surface-border p-5 shadow-card flex flex-col items-center justify-center min-h-[500px] relative overflow-hidden">
      {/* Header bar */}
      <div className="w-full flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-surface-border text-xs">
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-sage" />

          <span className="font-bold text-content-primary">
            4-Way Junction Visualizer
          </span>

          <span className="text-content-muted">•</span>

          <span className="text-content-secondary">
            Main St &amp; Metropolitan Ave
          </span>
        </div>

        {intersection.activeClearance && (
          <span className="px-2.5 py-0.5 rounded-full bg-traffic-yellow-light text-traffic-yellow border border-amber-border text-[11px] font-semibold">
            Clearance Interval Active
          </span>
        )}
      </div>

      {/* Main Intersection Diagram */}
      <div className="w-full overflow-x-auto">
        <div className="relative w-full min-w-[480px] max-w-[560px] aspect-square flex items-center justify-center my-6 mx-auto">
          {/* Intersection Surrounding Surface */}
          <div className="absolute inset-0 bg-[#F0F3EE] rounded-2xl border border-surface-border overflow-hidden pointer-events-none" />

          {/* Road Cross Overlay */}
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            {/* North-South Road */}
            <div className="w-36 h-full bg-[#3D4540] mx-auto relative flex justify-center border-x-2 border-[#545E58]">
              {/* Center Dashed Divider Line */}
              <div className="w-0.5 h-full border-r-2 border-dashed border-[#E5B34F]/80" />

              {/* Crosswalk North */}
              <div className="absolute top-20 w-full h-7 flex justify-around px-2 border-y border-white/20">
                {[...Array(6)].map((_, i) => (
                  <div
                    key={i}
                    className="w-2.5 h-full bg-white/80 rounded-xs"
                  />
                ))}
              </div>

              {/* Crosswalk South */}
              <div className="absolute bottom-20 w-full h-7 flex justify-around px-2 border-y border-white/20">
                {[...Array(6)].map((_, i) => (
                  <div
                    key={i}
                    className="w-2.5 h-full bg-white/80 rounded-xs"
                  />
                ))}
              </div>
            </div>

            {/* East-West Road */}
            <div className="h-36 w-full bg-[#3D4540] absolute top-1/2 -translate-y-1/2 flex items-center justify-center border-y-2 border-[#545E58]">
              {/* Center Dashed Divider Line */}
              <div className="h-0.5 w-full border-b-2 border-dashed border-[#E5B34F]/80" />

              {/* Crosswalk West */}
              <div className="absolute left-20 h-full w-7 flex flex-col justify-around py-2 border-x border-white/20">
                {[...Array(6)].map((_, i) => (
                  <div
                    key={i}
                    className="h-2.5 w-full bg-white/80 rounded-xs"
                  />
                ))}
              </div>

              {/* Crosswalk East */}
              <div className="absolute right-20 h-full w-7 flex flex-col justify-around py-2 border-x border-white/20">
                {[...Array(6)].map((_, i) => (
                  <div
                    key={i}
                    className="h-2.5 w-full bg-white/80 rounded-xs"
                  />
                ))}
              </div>
            </div>

            {/* Center Junction Box */}
            <div className="w-36 h-36 bg-[#323935] z-10 absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center justify-center border border-[#525C56] shadow-inner">
              <span className="text-[9px] font-mono text-[#A5ADA4] uppercase tracking-wider">
                {intersection.currentPhase.includes('NORTH_SOUTH')
                  ? 'N-S Active'
                  : intersection.currentPhase.includes('EAST_WEST')
                    ? 'E-W Active'
                    : 'Clearance'}
              </span>

              <div className="text-2xl font-black font-mono text-white mt-0.5 tracking-tight">
                {intersection.countdown}s
              </div>

              <span className="text-[10px] font-bold text-sage-light bg-sage/40 px-2 py-0.5 rounded-full mt-1">
                Phase Flow
              </span>
            </div>
          </div>

          {/* Northbound (Top) Approach */}
          <div className="absolute top-2 flex flex-col items-center gap-1.5 z-20">
            <div className="flex items-center gap-2">
              <button
                onClick={() => triggerEmergency('north')}
                className="px-2 py-0.5 rounded-lg bg-white hover:bg-amber-light text-content-primary hover:text-amber-dark border border-surface-border text-[10px] font-semibold flex items-center gap-1 shadow-xs transition-colors"
                title="Inject Emergency Priority Vehicle on North Approach"
              >
                <Siren className="w-3 h-3 text-amber" />
                <span>Priority</span>
              </button>

              <span className="text-xs font-mono font-bold text-content-primary bg-white/90 px-2 py-0.5 rounded-md border border-surface-border">
                North: {approaches.north.vehicleCount}
              </span>
            </div>

            <div className="h-16 flex items-end justify-center">
              {renderVehicleQueue(
                'north',
                approaches.north.vehicleCount
              )}
            </div>
          </div>

          {/* Southbound (Bottom) Approach */}
          <div className="absolute bottom-2 flex flex-col items-center gap-1.5 z-20">
            <div className="h-16 flex items-start justify-center">
              {renderVehicleQueue(
                'south',
                approaches.south.vehicleCount
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => triggerEmergency('south')}
                className="px-2 py-0.5 rounded-lg bg-white hover:bg-amber-light text-content-primary hover:text-amber-dark border border-surface-border text-[10px] font-semibold flex items-center gap-1 shadow-xs transition-colors"
                title="Inject Emergency Priority Vehicle on South Approach"
              >
                <Siren className="w-3 h-3 text-amber" />
                <span>Priority</span>
              </button>

              <span className="text-xs font-mono font-bold text-content-primary bg-white/90 px-2 py-0.5 rounded-md border border-surface-border">
                South: {approaches.south.vehicleCount}
              </span>
            </div>
          </div>

          {/* Westbound (Left) Approach */}
          <div className="absolute left-2 flex flex-col items-center gap-1.5 z-20 max-w-[120px]">
            <span className="text-xs font-mono font-bold text-content-primary bg-white/90 px-2 py-0.5 rounded-md border border-surface-border">
              West: {approaches.west.vehicleCount}
            </span>

            <div className="w-20 flex items-center justify-center">
              {renderVehicleQueue(
                'west',
                approaches.west.vehicleCount
              )}
            </div>

            <button
              onClick={() => triggerEmergency('west')}
              className="px-2 py-0.5 rounded-lg bg-white hover:bg-amber-light text-content-primary hover:text-amber-dark border border-surface-border text-[10px] font-semibold flex items-center gap-1 shadow-xs transition-colors"
              title="Inject Emergency Priority Vehicle on West Approach"
            >
              <Siren className="w-2.5 h-2.5 text-amber" />
              <span>Priority</span>
            </button>
          </div>

          {/* Eastbound (Right) Approach */}
          <div className="absolute right-2 flex flex-col items-center gap-1.5 z-20 max-w-[120px]">
            <span className="text-xs font-mono font-bold text-content-primary bg-white/90 px-2 py-0.5 rounded-md border border-surface-border">
              East: {approaches.east.vehicleCount}
            </span>

            <div className="w-20 flex items-center justify-center">
              {renderVehicleQueue(
                'east',
                approaches.east.vehicleCount
              )}
            </div>

            <button
              onClick={() => triggerEmergency('east')}
              className="px-2 py-0.5 rounded-lg bg-white hover:bg-amber-light text-content-primary hover:text-amber-dark border border-surface-border text-[10px] font-semibold flex items-center gap-1 shadow-xs transition-colors"
              title="Inject Emergency Priority Vehicle on East Approach"
            >
              <Siren className="w-2.5 h-2.5 text-amber" />
              <span>Priority</span>
            </button>
          </div>

          {/* Four Corner Traffic Light Signal Heads */}
          <SignalHead
            direction="north"
            light={approaches.north.signalLight}
            label="North"
            className="absolute top-14 left-16 z-30"
          />

          <SignalHead
            direction="south"
            light={approaches.south.signalLight}
            label="South"
            className="absolute bottom-14 right-16 z-30"
          />

          <SignalHead
            direction="east"
            light={approaches.east.signalLight}
            label="East"
            className="absolute top-14 right-16 z-30"
          />

          <SignalHead
            direction="west"
            light={approaches.west.signalLight}
            label="West"
            className="absolute bottom-14 left-16 z-30"
          />
        </div>
      </div>

      {/* Safety Interlock Guarantee Banner */}
      <div className="w-full mt-2 pt-3 border-t border-surface-border flex flex-wrap items-center justify-between gap-3 text-xs text-content-secondary">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-sage" />

          <span className="text-content-primary font-medium">
            Interlock Guarantee:
          </span>

          <span>
            Hardware Lockout Prevents Conflicting Greens
          </span>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px] text-content-muted">
          <span>
            Phase Elapsed: {intersection.phaseTimeElapsed}s
          </span>

          <span>•</span>

          <span>
            Target Window: {intersection.phaseTimeTotal}s
          </span>
        </div>
      </div>
    </div>
  );
};

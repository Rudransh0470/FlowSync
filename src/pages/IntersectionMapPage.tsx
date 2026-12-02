import React from 'react';
import { ArrowRight, Layers, MapPin, Radio, ShieldCheck, Zap } from 'lucide-react';
import { IntersectionCanvas } from '../components/intersection/IntersectionCanvas';
import { useTraffic } from '../context/TrafficContext';

export const IntersectionMapPage: React.FC = () => {
  const { intersection } = useTraffic();

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-5 rounded-2xl bg-white border border-surface-border shadow-card">
        <div>
          <h1 className="text-xl font-bold text-content-primary tracking-tight">
            Urban Corridor Network Map
          </h1>
          <p className="text-xs text-content-secondary mt-0.5">
            Arterial progression synchronization with hardware safety clearance guarantees
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-sage-light border border-sage-border text-sage text-xs font-semibold">
            <Radio className="w-3.5 h-3.5" />
            <span>Node 01: Fully Synchronized</span>
          </span>
        </div>
      </div>

      {/* Main Interactive Map Canvas */}
      <IntersectionCanvas />

      {/* Corridor Intersections Overview Grid */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-content-primary uppercase tracking-wider">
            Corridor Network Nodes
          </h2>
          <span className="text-xs text-content-muted">Coordinated Progression Wave (30 km/h)</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Node 1: Main & Metro (Primary Simulated Node) */}
          <div className="p-4 rounded-2xl bg-white border border-sage-border shadow-card space-y-3 relative overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-sage uppercase tracking-wider">Primary Node (Simulated)</span>
              <span className="w-2 h-2 rounded-full bg-sage" />
            </div>
            <div className="font-bold text-content-primary text-sm">Main St & Metropolitan Ave</div>
            <div className="text-xs text-content-secondary space-y-1.5 font-mono">
              <div className="flex justify-between">
                <span>Signal Phase:</span>
                <span className="text-sage font-bold">{intersection.currentPhase}</span>
              </div>
              <div className="flex justify-between">
                <span>Queued Vehicles:</span>
                <span className="text-content-primary font-bold">{intersection.totalVehiclesQueued}</span>
              </div>
              <div className="flex justify-between">
                <span>Clearance State:</span>
                <span className="text-content-secondary font-semibold">
                  {intersection.activeClearance ? 'CLEARANCE RUNNING' : 'STEADY INTERVAL'}
                </span>
              </div>
            </div>
          </div>

          {/* Node 2: Upstream Corridor (Main & 1st St) */}
          <div className="p-4 rounded-2xl bg-white border border-surface-border shadow-card space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-content-muted uppercase tracking-wider">Upstream Node</span>
              <span className="w-2 h-2 rounded-full bg-content-muted" />
            </div>
            <div className="font-bold text-content-primary text-sm">Main St & 1st Avenue</div>
            <div className="text-xs text-content-secondary space-y-1.5 font-mono">
              <div className="flex justify-between">
                <span>Progression:</span>
                <span className="text-sage font-semibold">Green Wave</span>
              </div>
              <div className="flex justify-between">
                <span>Offset Delay:</span>
                <span className="text-content-primary">+12s offset</span>
              </div>
              <div className="flex justify-between">
                <span>Link Health:</span>
                <span className="text-content-primary">Linked</span>
              </div>
            </div>
          </div>

          {/* Node 3: Downstream Corridor (Main & 2nd St) */}
          <div className="p-4 rounded-2xl bg-white border border-surface-border shadow-card space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-content-muted uppercase tracking-wider">Downstream Node</span>
              <span className="w-2 h-2 rounded-full bg-content-muted" />
            </div>
            <div className="font-bold text-content-primary text-sm">Main St & 2nd Avenue</div>
            <div className="text-xs text-content-secondary space-y-1.5 font-mono">
              <div className="flex justify-between">
                <span>Progression:</span>
                <span className="text-sage font-semibold">Green Wave</span>
              </div>
              <div className="flex justify-between">
                <span>Offset Delay:</span>
                <span className="text-content-primary">+24s offset</span>
              </div>
              <div className="flex justify-between">
                <span>Link Health:</span>
                <span className="text-content-primary">Linked</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

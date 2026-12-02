import React from 'react';
import { Cpu } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';

export const RuleEngineInspector: React.FC = () => {
  const { intersection, config, optimizationHistory } = useTraffic();
  const latestOpt = optimizationHistory[0];

  const approaches = intersection.approaches;
  const nsVehicles = approaches.north.vehicleCount + approaches.south.vehicleCount;
  const ewVehicles = approaches.east.vehicleCount + approaches.west.vehicleCount;

  const nsDensity = Math.round((approaches.north.trafficDensity + approaches.south.trafficDensity) / 2);
  const ewDensity = Math.round((approaches.east.trafficDensity + approaches.west.trafficDensity) / 2);

  const nsMaxWait = Math.max(approaches.north.currentWaitTime, approaches.south.currentWaitTime);
  const ewMaxWait = Math.max(approaches.east.currentWaitTime, approaches.west.currentWaitTime);

  const nsScore = Math.round(nsVehicles * 2.0 + nsDensity * 0.5 + nsMaxWait * 1.5);
  const ewScore = Math.round(ewVehicles * 2.0 + ewDensity * 0.5 + ewMaxWait * 1.5);

  return (
    <div className="rounded-2xl bg-white border border-surface-border p-5 space-y-5 shadow-card">
      {/* Disclaimer Box */}
      <div className="p-4 rounded-xl bg-sage-light border border-sage-border flex items-start gap-3">
        <Cpu className="w-5 h-5 text-sage shrink-0 mt-0.5" />
        <div className="text-xs space-y-1">
          <div className="font-bold text-sage">
            Deterministic Rule-Based Optimization Engine
          </div>
          <p className="text-content-secondary leading-relaxed">
            FlowSync uses an open, auditable delay-minimization heuristic combining Webster's saturation flow equations,
            queue-weighted priority scoring, and starvation thresholds.
            <strong className="text-content-primary ml-1">No machine learning models or black-box neural networks are used.</strong>
          </p>
        </div>
      </div>

      {/* Real-time Mathematical Inputs vs Outputs */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* North-South Corridor Analysis */}
        <div className="p-4 rounded-xl bg-surface-ground border border-surface-border space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-content-primary uppercase">North-South Arterial</span>
            <span className="text-xs font-mono font-bold text-sage bg-white px-2 py-0.5 rounded-md border border-surface-border">
              Demand Score: {nsScore}
            </span>
          </div>

          <div className="space-y-1.5 text-xs text-content-secondary font-mono">
            <div className="flex justify-between">
              <span>Queue Count (2.0x):</span>
              <span className="text-content-primary font-bold">{nsVehicles} veh ({Math.round(nsVehicles * 2.0)} pts)</span>
            </div>
            <div className="flex justify-between">
              <span>Avg Density (0.5x):</span>
              <span className="text-content-primary font-bold">{nsDensity}% ({Math.round(nsDensity * 0.5)} pts)</span>
            </div>
            <div className="flex justify-between">
              <span>Max Wait Time (1.5x):</span>
              <span className={`font-bold ${nsMaxWait >= config.starvationThreshold ? 'text-amber-dark' : 'text-content-primary'}`}>
                {nsMaxWait}s ({Math.round(nsMaxWait * 1.5)} pts)
              </span>
            </div>
          </div>
        </div>

        {/* East-West Corridor Analysis */}
        <div className="p-4 rounded-xl bg-surface-ground border border-surface-border space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-content-primary uppercase">East-West Cross-Street</span>
            <span className="text-xs font-mono font-bold text-[#5C899B] bg-white px-2 py-0.5 rounded-md border border-surface-border">
              Demand Score: {ewScore}
            </span>
          </div>

          <div className="space-y-1.5 text-xs text-content-secondary font-mono">
            <div className="flex justify-between">
              <span>Queue Count (2.0x):</span>
              <span className="text-content-primary font-bold">{ewVehicles} veh ({Math.round(ewVehicles * 2.0)} pts)</span>
            </div>
            <div className="flex justify-between">
              <span>Avg Density (0.5x):</span>
              <span className="text-content-primary font-bold">{ewDensity}% ({Math.round(ewDensity * 0.5)} pts)</span>
            </div>
            <div className="flex justify-between">
              <span>Max Wait Time (1.5x):</span>
              <span className={`font-bold ${ewMaxWait >= config.starvationThreshold ? 'text-amber-dark' : 'text-content-primary'}`}>
                {ewMaxWait}s ({Math.round(ewMaxWait * 1.5)} pts)
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Latest Decision Snapshot */}
      {latestOpt && (
        <div className="p-4 rounded-xl bg-surface-ground border border-surface-border space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-content-secondary uppercase tracking-wider">
              Latest Decision Rationale
            </span>
            <span className="text-[11px] font-mono text-content-muted">{latestOpt.timestamp}</span>
          </div>

          <div className="text-xs font-medium text-content-primary bg-white p-3 rounded-xl border border-surface-border leading-relaxed">
            {latestOpt.reason}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-content-secondary">
            <div>
              <span>Recommended Phase: </span>
              <span className="font-bold text-sage">{latestOpt.selectedPhase}</span>
            </div>
            <div>
              <span>Green Duration: </span>
              <span className="font-bold text-content-primary font-mono">{latestOpt.recommendedGreenDuration}s</span>
            </div>
            <div>
              <span>Congestion Level: </span>
              <span className="font-bold text-amber-dark">{latestOpt.congestionStatus}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

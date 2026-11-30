import React from 'react';
import { ArrowRight, Calculator, CheckCircle2, Cpu, HelpCircle, ShieldAlert, Sparkles } from 'lucide-react';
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

  const isStarving = nsMaxWait >= config.starvationThreshold || ewMaxWait >= config.starvationThreshold;

  return (
    <div className="rounded-xl bg-slate-900 border border-slate-800 p-5 space-y-5">
      {/* Disclaimer Box */}
      <div className="p-3.5 rounded-xl bg-cyan-950/30 border border-cyan-800/40 flex items-start gap-3">
        <Cpu className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
        <div className="text-xs space-y-1">
          <div className="font-bold text-cyan-300">
            Deterministic Rule-Based Heuristic Optimization
          </div>
          <p className="text-slate-300 leading-relaxed">
            FlowSync uses an open, auditable delay-minimization heuristic combining Webster's saturation flow equations,
            queue-weighted priority scoring, and starvation thresholds.
            <strong className="text-cyan-200 ml-1">No machine learning models or black-box neural networks are used.</strong>
          </p>
        </div>
      </div>

      {/* Real-time Mathematical Inputs vs Outputs */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* North-South Corridor Analysis */}
        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300 uppercase">North-South Arterial</span>
            <span className="text-xs font-mono font-bold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
              Demand Score: {nsScore}
            </span>
          </div>

          <div className="space-y-1.5 text-xs text-slate-400 font-mono">
            <div className="flex justify-between">
              <span>Queue Count (2.0x):</span>
              <span className="text-white font-bold">{nsVehicles} veh ({Math.round(nsVehicles * 2.0)} pts)</span>
            </div>
            <div className="flex justify-between">
              <span>Avg Density (0.5x):</span>
              <span className="text-white font-bold">{nsDensity}% ({Math.round(nsDensity * 0.5)} pts)</span>
            </div>
            <div className="flex justify-between">
              <span>Max Wait Time (1.5x):</span>
              <span className={`font-bold ${nsMaxWait >= config.starvationThreshold ? 'text-amber-400' : 'text-white'}`}>
                {nsMaxWait}s ({Math.round(nsMaxWait * 1.5)} pts)
              </span>
            </div>
          </div>
        </div>

        {/* East-West Corridor Analysis */}
        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300 uppercase">East-West Cross-Street</span>
            <span className="text-xs font-mono font-bold text-cyan-400 bg-cyan-500/10 px-2 py-0.5 rounded border border-cyan-500/20">
              Demand Score: {ewScore}
            </span>
          </div>

          <div className="space-y-1.5 text-xs text-slate-400 font-mono">
            <div className="flex justify-between">
              <span>Queue Count (2.0x):</span>
              <span className="text-white font-bold">{ewVehicles} veh ({Math.round(ewVehicles * 2.0)} pts)</span>
            </div>
            <div className="flex justify-between">
              <span>Avg Density (0.5x):</span>
              <span className="text-white font-bold">{ewDensity}% ({Math.round(ewDensity * 0.5)} pts)</span>
            </div>
            <div className="flex justify-between">
              <span>Max Wait Time (1.5x):</span>
              <span className={`font-bold ${ewMaxWait >= config.starvationThreshold ? 'text-amber-400' : 'text-white'}`}>
                {ewMaxWait}s ({Math.round(ewMaxWait * 1.5)} pts)
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Latest Decision Snapshot */}
      {latestOpt && (
        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
              Latest Decision Rationale
            </span>
            <span className="text-[11px] font-mono text-slate-500">{latestOpt.timestamp}</span>
          </div>

          <div className="text-xs font-medium text-slate-200 bg-slate-900 p-3 rounded-lg border border-slate-800 leading-relaxed">
            {latestOpt.reason}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-slate-400">
            <div>
              <span>Recommended Phase: </span>
              <span className="font-bold text-emerald-400">{latestOpt.selectedPhase}</span>
            </div>
            <div>
              <span>Green Duration: </span>
              <span className="font-bold text-white font-mono">{latestOpt.recommendedGreenDuration}s</span>
            </div>
            <div>
              <span>Congestion Level: </span>
              <span className="font-bold text-amber-400">{latestOpt.congestionStatus}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

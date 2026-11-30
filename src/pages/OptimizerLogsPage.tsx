import React from 'react';
import { Cpu, ScrollText } from 'lucide-react';
import { OptimizationLog } from '../components/optimizer/OptimizationLog';
import { RuleEngineInspector } from '../components/optimizer/RuleEngineInspector';

export const OptimizerLogsPage: React.FC = () => {
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-slate-900 border border-slate-800">
        <div>
          <h2 className="text-base font-bold text-white">Rule-Based Optimization Engine & AI Activity Log</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Real-time inspection of deterministic heuristic scoring, anti-starvation thresholds, and decision telemetry
          </p>
        </div>

        <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-cyan-400 text-xs font-semibold">
          <Cpu className="w-3.5 h-3.5" />
          <span>Rule Engine: Deterministic</span>
        </div>
      </div>

      {/* Mathematical Breakdown of Current Rules */}
      <RuleEngineInspector />

      {/* Decision Activity Feed */}
      <OptimizationLog />
    </div>
  );
};

import React from 'react';
import { Cpu } from 'lucide-react';
import { OptimizationLog } from '../components/optimizer/OptimizationLog';
import { RuleEngineInspector } from '../components/optimizer/RuleEngineInspector';

export const OptimizerLogsPage: React.FC = () => {
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-5 rounded-2xl bg-white border border-surface-border shadow-card">
        <div>
          <h1 className="text-xl font-bold text-content-primary tracking-tight">
            Optimizer Rules & Decision Log
          </h1>
          <p className="text-xs text-content-secondary mt-0.5">
            Real-time telemetry of heuristic scoring, anti-starvation thresholds, and clearance intervals
          </p>
        </div>

        <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-sage-light border border-sage-border text-sage text-xs font-semibold">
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

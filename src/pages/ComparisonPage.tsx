import React from 'react';
import { GitCompare, HelpCircle, ShieldCheck } from 'lucide-react';
import { FixedVsAdaptiveComparison } from '../components/comparison/FixedVsAdaptiveComparison';

export const ComparisonPage: React.FC = () => {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-slate-900 border border-slate-800">
        <div>
          <h2 className="text-base font-bold text-white">Comparative Traffic Control Benchmark</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Pre-Timed Fixed Signal Control vs FlowSync Adaptive Heuristic
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-400">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          <span>Synchronized Arrival Seeds</span>
        </div>
      </div>

      {/* Main Comparison Component */}
      <FixedVsAdaptiveComparison />

      {/* Methodology Description */}
      <div className="rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-3">
        <h4 className="text-sm font-bold text-white flex items-center gap-2">
          <HelpCircle className="w-4 h-4 text-cyan-400" />
          <span>Evaluation Methodology & Simulation Principles</span>
        </h4>

        <div className="text-xs text-slate-300 leading-relaxed space-y-2">
          <p>
            Traditional traffic signal systems operate on rigid time-of-day tables (Fixed-Time Control), allocating invariant
            green phase durations regardless of whether approaches are vacant or congested. This causes unnecessary idling on
            empty approaches and spillback on loaded approaches.
          </p>
          <p>
            FlowSync uses deterministic rule-based optimization that continuously monitors queues, vehicle wait durations, and
            approach densities. It calculates dynamic phase extensions bounded by strict safety clearance intervals and minimum/maximum
            green constraints, preventing corridor starvation while maximizing intersection throughput.
          </p>
          <p className="text-slate-400 italic">
            * Note: All metrics reported on this page represent simulated outcomes generated via synchronized Poisson arrival models.
          </p>
        </div>
      </div>
    </div>
  );
};

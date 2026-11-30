import React from 'react';
import { HelpCircle, ShieldCheck } from 'lucide-react';
import { FixedVsAdaptiveComparison } from '../components/comparison/FixedVsAdaptiveComparison';

export const ComparisonPage: React.FC = () => {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-5 rounded-2xl bg-white border border-surface-border shadow-card">
        <div>
          <h1 className="text-xl font-bold text-content-primary tracking-tight">
            Fixed vs Adaptive Control Benchmark
          </h1>
          <p className="text-xs text-content-secondary mt-0.5">
            Pre-timed cycle plan vs FlowSync adaptive delay-minimization heuristic
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs text-content-secondary">
          <ShieldCheck className="w-4 h-4 text-sage" />
          <span>Synchronized Arrival Seeds</span>
        </div>
      </div>

      {/* Main Comparison Component */}
      <FixedVsAdaptiveComparison />

      {/* Methodology Description */}
      <div className="rounded-2xl bg-white border border-surface-border p-5 space-y-3 shadow-card">
        <h3 className="text-sm font-bold text-content-primary flex items-center gap-2">
          <HelpCircle className="w-4 h-4 text-sage" />
          <span>Benchmark Methodology & Evaluation Principles</span>
        </h3>

        <div className="text-xs text-content-secondary leading-relaxed space-y-2">
          <p>
            Traditional traffic signal systems operate on fixed time-of-day tables, allocating static green phase durations
            regardless of whether approaches are vacant or congested. This leads to avoidable idling on empty approaches and queue
            overflows on loaded approaches.
          </p>
          <p>
            FlowSync uses deterministic rule-based optimization that continuously monitors queues, vehicle wait durations, and
            approach densities. It calculates dynamic phase extensions bounded by strict safety clearance intervals and minimum/maximum
            green constraints, preventing corridor starvation while maximizing intersection throughput.
          </p>
          <p className="text-content-muted italic">
            * Note: All metrics reported on this page represent simulated outcomes generated via synchronized Poisson arrival models.
          </p>
        </div>
      </div>
    </div>
  );
};

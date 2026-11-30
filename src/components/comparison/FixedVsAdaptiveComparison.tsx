import React, { useState } from 'react';
import {
  Clock,
  GitCompare,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';

export const FixedVsAdaptiveComparison: React.FC = () => {
  const { comparisonData, config, setArrivalRateLevel } = useTraffic();

  const fixed = comparisonData.fixedTime;
  const adaptive = comparisonData.adaptive;
  const history = comparisonData.history;

  // Compute delta metrics
  const waitTimeReduction =
    fixed.averageWaitTime > 0
      ? Math.round(((fixed.averageWaitTime - adaptive.averageWaitTime) / fixed.averageWaitTime) * 100)
      : 0;

  const throughputGain =
    fixed.totalProcessed > 0
      ? Math.round(((adaptive.totalProcessed - fixed.totalProcessed) / fixed.totalProcessed) * 100)
      : 0;

  const queueReduction =
    fixed.averageQueueLength > 0
      ? Math.round(((fixed.averageQueueLength - adaptive.averageQueueLength) / fixed.averageQueueLength) * 100)
      : 0;

  const [activeTab, setActiveTab] = useState<'waitTime' | 'queueLength' | 'throughput'>('waitTime');

  // SVG Chart rendering helper
  const renderChart = () => {
    if (history.length < 2) {
      return (
        <div className="h-56 flex flex-col items-center justify-center text-content-muted text-xs gap-2 bg-surface-ground rounded-xl border border-surface-border">
          <Clock className="w-5 h-5 text-content-secondary" />
          <span>Collecting synchronized simulation metrics (Run the simulation to view telemetry)...</span>
        </div>
      );
    }

    const width = 680;
    const height = 190;
    const padding = 38;

    let fixedVals: number[] = [];
    let adaptiveVals: number[] = [];

    if (activeTab === 'waitTime') {
      fixedVals = history.map((h) => h.fixedWait);
      adaptiveVals = history.map((h) => h.adaptiveWait);
    } else if (activeTab === 'queueLength') {
      fixedVals = history.map((h) => h.fixedQueue);
      adaptiveVals = history.map((h) => h.adaptiveQueue);
    } else {
      fixedVals = history.map((h) => h.fixedThroughput);
      adaptiveVals = history.map((h) => h.adaptiveThroughput);
    }

    const maxVal = Math.max(10, ...fixedVals, ...adaptiveVals) * 1.15;
    const minVal = 0;

    const getX = (index: number) => padding + (index / (history.length - 1)) * (width - padding * 2);
    const getY = (val: number) => height - padding - ((val - minVal) / (maxVal - minVal)) * (height - padding * 2);

    const makePath = (vals: number[]) => {
      return vals.map((v, i) => `${i === 0 ? 'M' : 'L'} ${getX(i)} ${getY(v)}`).join(' ');
    };

    return (
      <div className="w-full overflow-x-auto">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-56">
          {/* Horizontal Grid lines */}
          {[0, 0.25, 0.5, 0.75, 1].map((pct) => {
            const y = height - padding - pct * (height - padding * 2);
            const labelVal = Math.round(minVal + pct * (maxVal - minVal));
            return (
              <g key={pct}>
                <line x1={padding} y1={y} x2={width - padding} y2={y} stroke="#EAECE6" strokeDasharray="3 3" />
                <text x={padding - 8} y={y + 3} fill="#858D84" fontSize="9" textAnchor="end" fontFamily="monospace">
                  {labelVal}
                </text>
              </g>
            );
          })}

          {/* Fixed-time Baseline Line (Warm Coral Red #D96A60) */}
          <path d={makePath(fixedVals)} fill="none" stroke="#D96A60" strokeWidth="2.2" strokeLinecap="round" />

          {/* Adaptive Line (Sage Green #527C65) */}
          <path d={makePath(adaptiveVals)} fill="none" stroke="#527C65" strokeWidth="2.5" strokeLinecap="round" />

          {/* Axis Labels */}
          <text x={width - padding} y={height - 8} fill="#858D84" fontSize="9" textAnchor="end">
            Simulation Timeline (seconds)
          </text>
        </svg>

        <div className="flex items-center justify-center gap-8 mt-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="w-3.5 h-1 bg-traffic-red rounded-full" />
            <span className="text-content-secondary font-medium">Pre-Timed Fixed Baseline</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="w-3.5 h-1 bg-sage rounded-full" />
            <span className="text-content-primary font-bold">FlowSync Adaptive Heuristic</span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Simulation Disclaimer Banner */}
      <div className="p-5 rounded-2xl bg-white border border-surface-border shadow-card flex items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="p-2.5 rounded-xl bg-sage-light text-sage border border-sage-border shrink-0">
            <GitCompare className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-content-primary">
                Fixed-Time vs Adaptive Control Benchmark
              </h2>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-sage-light text-sage border border-sage-border uppercase tracking-wider">
                Identical Traffic Feed
              </span>
            </div>
            <p className="text-xs text-content-secondary mt-1 leading-relaxed">
              Both signal control models are fed identical deterministic pseudo-random Poisson vehicle arrivals
              second-by-second to provide an impartial, scientifically repeatable evaluation.
            </p>
          </div>
        </div>

        <div className="shrink-0 hidden md:block text-right">
          <span className="inline-block px-3 py-1 rounded-full bg-surface-ground text-content-secondary border border-surface-border text-[11px] font-mono">
            STATUS: SIMULATED ENVIRONMENT
          </span>
        </div>
      </div>

      {/* Side-by-Side Metric Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Fixed-Time Control Card */}
        <div className="rounded-2xl bg-white border border-surface-border p-5 space-y-4 shadow-card">
          <div className="flex items-center justify-between pb-3 border-b border-surface-border">
            <div>
              <span className="text-[10px] uppercase font-bold text-content-muted tracking-wider">Baseline Strategy</span>
              <h3 className="text-base font-bold text-content-primary mt-0.5">Fixed-Time Control</h3>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-surface-ground text-content-secondary border border-surface-border text-xs font-medium">
              Static Cycle (40s / 30s)
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-surface-ground border border-surface-border">
              <div className="text-content-secondary text-xs">Avg Wait Time</div>
              <div className="text-2xl font-bold font-mono text-content-primary mt-1">
                {fixed.averageWaitTime} <span className="text-xs font-normal text-content-muted">sec</span>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-surface-ground border border-surface-border">
              <div className="text-content-secondary text-xs">Total Processed</div>
              <div className="text-2xl font-bold font-mono text-content-primary mt-1">
                {fixed.totalProcessed} <span className="text-xs font-normal text-content-muted">veh</span>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-surface-ground border border-surface-border">
              <div className="text-content-secondary text-xs">Avg Queue Length</div>
              <div className="text-2xl font-bold font-mono text-content-primary mt-1">
                {fixed.averageQueueLength} <span className="text-xs font-normal text-content-muted">veh</span>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-surface-ground border border-surface-border">
              <div className="text-content-secondary text-xs">Traffic Efficiency</div>
              <div className="text-2xl font-bold font-mono text-content-secondary mt-1">
                {fixed.trafficEfficiency}%
              </div>
            </div>
          </div>

          <div className="pt-2 text-[11px] text-content-secondary space-y-1">
            <div className="flex justify-between">
              <span>Peak Observed Queue:</span>
              <span className="font-mono font-bold text-content-primary">{fixed.peakQueueLength} vehicles</span>
            </div>
            <div className="flex justify-between">
              <span>Cycle Strategy:</span>
              <span className="font-mono text-content-muted">Pre-Timed Time-of-Day Plan</span>
            </div>
          </div>
        </div>

        {/* Adaptive Control Card */}
        <div className="rounded-2xl bg-white border-2 border-sage/40 p-5 space-y-4 shadow-card">
          <div className="flex items-center justify-between pb-3 border-b border-surface-border">
            <div>
              <span className="text-[10px] uppercase font-bold text-sage tracking-wider">FlowSync Strategy</span>
              <h3 className="text-base font-bold text-content-primary mt-0.5">Adaptive Signal Control</h3>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-sage-light text-sage border border-sage-border text-xs font-bold flex items-center gap-1">
              <Zap className="w-3 h-3" />
              Dynamic Heuristic
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-surface-ground border border-surface-border relative">
              <div className="text-content-secondary text-xs">Avg Wait Time</div>
              <div className="text-2xl font-bold font-mono text-sage mt-1">
                {adaptive.averageWaitTime} <span className="text-xs font-normal text-content-muted">sec</span>
              </div>
              {waitTimeReduction > 0 && (
                <div className="absolute top-3 right-3 text-[10px] font-bold text-sage bg-sage-light px-2 py-0.5 rounded-full flex items-center gap-0.5 border border-sage-border">
                  <TrendingDown className="w-3 h-3" />
                  <span>-{waitTimeReduction}%</span>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-surface-ground border border-surface-border relative">
              <div className="text-content-secondary text-xs">Total Processed</div>
              <div className="text-2xl font-bold font-mono text-sage mt-1">
                {adaptive.totalProcessed} <span className="text-xs font-normal text-content-muted">veh</span>
              </div>
              {throughputGain > 0 && (
                <div className="absolute top-3 right-3 text-[10px] font-bold text-sage bg-sage-light px-2 py-0.5 rounded-full flex items-center gap-0.5 border border-sage-border">
                  <TrendingUp className="w-3 h-3" />
                  <span>+{throughputGain}%</span>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-surface-ground border border-surface-border relative">
              <div className="text-content-secondary text-xs">Avg Queue Length</div>
              <div className="text-2xl font-bold font-mono text-sage mt-1">
                {adaptive.averageQueueLength} <span className="text-xs font-normal text-content-muted">veh</span>
              </div>
              {queueReduction > 0 && (
                <div className="absolute top-3 right-3 text-[10px] font-bold text-sage bg-sage-light px-2 py-0.5 rounded-full flex items-center gap-0.5 border border-sage-border">
                  <TrendingDown className="w-3 h-3" />
                  <span>-{queueReduction}%</span>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-surface-ground border border-surface-border">
              <div className="text-content-secondary text-xs">Traffic Efficiency</div>
              <div className="text-2xl font-bold font-mono text-sage mt-1">
                {adaptive.trafficEfficiency}%
              </div>
            </div>
          </div>

          <div className="pt-2 text-[11px] text-content-secondary space-y-1">
            <div className="flex justify-between">
              <span>Peak Observed Queue:</span>
              <span className="font-mono font-bold text-content-primary">{adaptive.peakQueueLength} vehicles</span>
            </div>
            <div className="flex justify-between">
              <span>Optimization Basis:</span>
              <span className="font-mono text-sage font-medium">Webster Delay + Anti-Starvation Guard</span>
            </div>
          </div>
        </div>
      </div>

      {/* Synchronized Real-time Visualizer Chart */}
      <div className="rounded-2xl bg-white border border-surface-border p-5 space-y-4 shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-content-primary">Comparative Performance Timeline</h3>
            <p className="text-xs text-content-secondary">
              Continuous side-by-side progression across the simulation timeline
            </p>
          </div>

          <div className="flex items-center gap-1 bg-surface-ground p-1 rounded-xl border border-surface-border text-xs">
            <button
              onClick={() => setActiveTab('waitTime')}
              className={`px-3 py-1 rounded-lg font-semibold transition-all ${
                activeTab === 'waitTime'
                  ? 'bg-white text-sage shadow-xs border border-surface-border'
                  : 'text-content-secondary hover:text-content-primary'
              }`}
            >
              Wait Time (s)
            </button>
            <button
              onClick={() => setActiveTab('queueLength')}
              className={`px-3 py-1 rounded-lg font-semibold transition-all ${
                activeTab === 'queueLength'
                  ? 'bg-white text-sage shadow-xs border border-surface-border'
                  : 'text-content-secondary hover:text-content-primary'
              }`}
            >
              Queue Count
            </button>
            <button
              onClick={() => setActiveTab('throughput')}
              className={`px-3 py-1 rounded-lg font-semibold transition-all ${
                activeTab === 'throughput'
                  ? 'bg-white text-sage shadow-xs border border-surface-border'
                  : 'text-content-secondary hover:text-content-primary'
              }`}
            >
              Throughput
            </button>
          </div>
        </div>

        {renderChart()}
      </div>

      {/* Scenario Ingestion Toggles */}
      <div className="rounded-2xl bg-white border border-surface-border p-4 flex flex-wrap items-center justify-between gap-3 shadow-card">
        <div className="text-xs">
          <span className="font-bold text-content-primary">Simulated Pattern: </span>
          <span className="text-content-secondary">Switch arrival flow pattern to test both control algorithms</span>
        </div>

        <div className="flex flex-wrap gap-2">
          {(
            [
              { key: 'light', label: 'Light Off-Peak' },
              { key: 'moderate', label: 'Moderate Normal' },
              { key: 'rush_hour', label: 'Rush Hour Surge' },
              { key: 'incident', label: 'Incident Congestion' },
            ] as const
          ).map((s) => (
            <button
              key={s.key}
              onClick={() => setArrivalRateLevel(s.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                config.arrivalRateLevel === s.key
                  ? 'bg-sage text-white border-sage shadow-xs'
                  : 'bg-surface-ground text-content-secondary border-surface-border hover:bg-white'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart2,
  CheckCircle2,
  Clock,
  Cpu,
  GitCompare,
  Percent,
  Play,
  RotateCcw,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Users,
  Zap,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';

export const FixedVsAdaptiveComparison: React.FC = () => {
  const { comparisonData, simulationSecond, isRunning, startSimulation, pauseSimulation, resetSimulation, config, setArrivalRateLevel } = useTraffic();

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
        <div className="h-56 flex flex-col items-center justify-center text-slate-500 text-xs gap-2 bg-slate-950/60 rounded-xl border border-slate-800">
          <Clock className="w-6 h-6 text-slate-600 animate-spin" />
          <span>Collecting synchronized simulation metrics (Run simulation for a few seconds)...</span>
        </div>
      );
    }

    const width = 650;
    const height = 180;
    const padding = 35;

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
                <line x1={padding} y1={y} x2={width - padding} y2={y} stroke="#334155" strokeDasharray="3 3" />
                <text x={padding - 6} y={y + 3} fill="#64748b" fontSize="9" textAnchor="end" fontFamily="monospace">
                  {labelVal}
                </text>
              </g>
            );
          })}

          {/* Fixed-time Baseline Curve (Rose/Red) */}
          <path d={makePath(fixedVals)} fill="none" stroke="#F43F5E" strokeWidth="2.5" strokeLinecap="round" />

          {/* Adaptive Control Curve (Emerald/Green) */}
          <path d={makePath(adaptiveVals)} fill="none" stroke="#10B981" strokeWidth="2.5" strokeLinecap="round" />

          {/* Axis Labels */}
          <text x={width - padding} y={height - 10} fill="#94a3b8" fontSize="9" textAnchor="end">
            Time (Sim Sec)
          </text>
        </svg>

        <div className="flex items-center justify-center gap-6 mt-1 text-xs">
          <div className="flex items-center gap-2">
            <span className="w-3 h-1 bg-rose-500 rounded" />
            <span className="text-slate-300 font-medium">Fixed-Time Baseline</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="w-3 h-1 bg-emerald-500 rounded" />
            <span className="text-slate-300 font-medium">FlowSync Adaptive Controller</span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Simulation Disclaimer Banner */}
      <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 shrink-0">
            <GitCompare className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-white">Fixed-Time vs Adaptive Signal Benchmark</h3>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 uppercase tracking-wide">
                Identical Traffic Arrival Stream
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1 leading-relaxed">
              To ensure an impartial, scientifically valid evaluation, both signal control strategies are fed the exact same
              deterministic pseudo-random vehicle arrivals second-by-second.
            </p>
          </div>
        </div>

        {/* Disclaimer Tag */}
        <div className="shrink-0 hidden md:block text-right">
          <span className="inline-block px-2.5 py-1 rounded bg-slate-950 text-slate-400 border border-slate-800 text-[11px] font-mono">
            STATUS: SIMULATED ENVIRONMENT
          </span>
        </div>
      </div>

      {/* Main Side-by-Side Metric Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Fixed-Time Control Card */}
        <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-5 space-y-4 relative overflow-hidden">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-500 tracking-wider">Baseline Method</span>
              <h4 className="text-base font-extrabold text-white mt-0.5">Fixed-Time Signal Control</h4>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-slate-800 text-slate-300 border border-slate-700 text-xs font-semibold">
              Pre-Timed 40s/30s
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="text-slate-400 text-xs">Avg Wait Time</div>
              <div className="text-2xl font-black font-mono text-white mt-1">
                {fixed.averageWaitTime} <span className="text-xs font-normal text-slate-500">sec</span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="text-slate-400 text-xs">Total Processed</div>
              <div className="text-2xl font-black font-mono text-white mt-1">
                {fixed.totalProcessed} <span className="text-xs font-normal text-slate-500">veh</span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="text-slate-400 text-xs">Avg Queue Length</div>
              <div className="text-2xl font-black font-mono text-white mt-1">
                {fixed.averageQueueLength} <span className="text-xs font-normal text-slate-500">veh</span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="text-slate-400 text-xs">Traffic Efficiency</div>
              <div className="text-2xl font-black font-mono text-slate-300 mt-1">
                {fixed.trafficEfficiency}%
              </div>
            </div>
          </div>

          <div className="pt-2 text-[11px] text-slate-400 space-y-1">
            <div className="flex justify-between">
              <span>Peak Queue Seen:</span>
              <span className="font-mono font-bold text-white">{fixed.peakQueueLength} vehicles</span>
            </div>
            <div className="flex justify-between">
              <span>Cycle Strategy:</span>
              <span className="font-mono text-slate-300">Static Phase Windows</span>
            </div>
          </div>
        </div>

        {/* Adaptive Signal Control Card */}
        <div className="rounded-2xl bg-gradient-to-b from-slate-900 to-slate-900/90 border border-emerald-500/40 p-5 space-y-4 relative overflow-hidden shadow-xl shadow-emerald-950/20">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <div>
              <span className="text-[10px] uppercase font-bold text-emerald-400 tracking-wider">FlowSync Solution</span>
              <h4 className="text-base font-extrabold text-white mt-0.5">Adaptive Signal Control</h4>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 text-xs font-bold flex items-center gap-1">
              <Zap className="w-3 h-3 fill-current" />
              Rule-Based Adaptive
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 relative">
              <div className="text-slate-400 text-xs">Avg Wait Time</div>
              <div className="text-2xl font-black font-mono text-emerald-400 mt-1">
                {adaptive.averageWaitTime} <span className="text-xs font-normal text-slate-500">sec</span>
              </div>
              {waitTimeReduction > 0 && (
                <div className="absolute top-2 right-2 text-[10px] font-bold text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                  <TrendingDown className="w-3 h-3" />
                  <span>-{waitTimeReduction}%</span>
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 relative">
              <div className="text-slate-400 text-xs">Total Processed</div>
              <div className="text-2xl font-black font-mono text-emerald-400 mt-1">
                {adaptive.totalProcessed} <span className="text-xs font-normal text-slate-500">veh</span>
              </div>
              {throughputGain > 0 && (
                <div className="absolute top-2 right-2 text-[10px] font-bold text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                  <TrendingUp className="w-3 h-3" />
                  <span>+{throughputGain}%</span>
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 relative">
              <div className="text-slate-400 text-xs">Avg Queue Length</div>
              <div className="text-2xl font-black font-mono text-emerald-400 mt-1">
                {adaptive.averageQueueLength} <span className="text-xs font-normal text-slate-500">veh</span>
              </div>
              {queueReduction > 0 && (
                <div className="absolute top-2 right-2 text-[10px] font-bold text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                  <TrendingDown className="w-3 h-3" />
                  <span>-{queueReduction}%</span>
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="text-slate-400 text-xs">Traffic Efficiency</div>
              <div className="text-2xl font-black font-mono text-emerald-400 mt-1">
                {adaptive.trafficEfficiency}%
              </div>
            </div>
          </div>

          <div className="pt-2 text-[11px] text-slate-400 space-y-1">
            <div className="flex justify-between">
              <span>Peak Queue Seen:</span>
              <span className="font-mono font-bold text-white">{adaptive.peakQueueLength} vehicles</span>
            </div>
            <div className="flex justify-between">
              <span>Optimization Basis:</span>
              <span className="font-mono text-emerald-300">Webster Delay + Anti-Starvation</span>
            </div>
          </div>
        </div>
      </div>

      {/* Synchronized Real-time Visualizer Chart */}
      <div className="rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-bold text-white">Live Benchmark Timeline</h4>
            <p className="text-xs text-slate-400">
              Continuous side-by-side progression over the simulation lifecycle
            </p>
          </div>

          <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 text-xs">
            <button
              onClick={() => setActiveTab('waitTime')}
              className={`px-3 py-1 rounded font-semibold transition-all ${
                activeTab === 'waitTime' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Wait Time (s)
            </button>
            <button
              onClick={() => setActiveTab('queueLength')}
              className={`px-3 py-1 rounded font-semibold transition-all ${
                activeTab === 'queueLength' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Queue Count
            </button>
            <button
              onClick={() => setActiveTab('throughput')}
              className={`px-3 py-1 rounded font-semibold transition-all ${
                activeTab === 'throughput' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Throughput
            </button>
          </div>
        </div>

        {renderChart()}
      </div>

      {/* Simulated Traffic Pattern Controller */}
      <div className="rounded-2xl bg-slate-900/60 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs">
          <span className="font-bold text-white">Test Scenario Ingestion: </span>
          <span className="text-slate-400">Switch traffic arrival pattern to evaluate both algorithms</span>
        </div>

        <div className="flex flex-wrap gap-2">
          {(
            [
              { key: 'light', label: 'Light Off-Peak' },
              { key: 'moderate', label: 'Moderate Normal' },
              { key: 'rush_hour', label: 'Morning Rush Surge' },
              { key: 'incident', label: 'Incident Congestion' },
            ] as const
          ).map((s) => (
            <button
              key={s.key}
              onClick={() => setArrivalRateLevel(s.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                config.arrivalRateLevel === s.key
                  ? 'bg-emerald-600 text-white border-emerald-500 shadow'
                  : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-700'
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

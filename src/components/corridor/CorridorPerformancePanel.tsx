import React, { useMemo, useState } from 'react';
import {
  Activity,
  Award,
  BarChart3,
  Filter,
  FlaskConical,
  Gauge,
  Play,
  Radio,
  Server,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import {
  BenchmarkConfigSpec,
  BenchmarkScenarioProfile,
  BenchmarkSuiteResult,
  OptimizationStrategy,
  PerformanceAnalyticsSnapshot,
  PerformanceMetricKey,
  StrategyPerformanceReport,
} from '../../types/traffic';

const METRIC_LABELS: Record<
  PerformanceMetricKey,
  { label: string; unit: string; extract: (r: StrategyPerformanceReport) => number }
> = {
  throughput: {
    label: 'Unique Corridor Throughput',
    unit: 'veh',
    extract: (r) => r.efficiency.uniqueCorridorVehiclesServed,
  },
  avgWait: {
    label: 'Average Waiting Time',
    unit: 's',
    extract: (r) => r.efficiency.avgWaitTimeSec,
  },
  avgQueue: {
    label: 'Average Queue Length',
    unit: 'veh',
    extract: (r) => r.efficiency.avgQueueLength,
  },
  congestionFreq: {
    label: 'Congestion Frequency',
    unit: '%',
    extract: (r) => r.congestion.congestionFrequencyPct,
  },
};

export interface CorridorPerformancePanelViewProps {
  snapshot: PerformanceAnalyticsSnapshot | null | undefined;
  selectedStrategy?: 'all' | OptimizationStrategy;
  selectedIntersection?: 'all' | 'int-01' | 'int-02' | 'int-03';
  selectedScenario?: BenchmarkScenarioProfile;
  selectedBenchmarkId?: string;
  selectedMetric?: PerformanceMetricKey;
  onChangeStrategy?: (s: 'all' | OptimizationStrategy) => void;
  onChangeIntersection?: (n: 'all' | 'int-01' | 'int-02' | 'int-03') => void;
  onChangeScenario?: (sc: BenchmarkScenarioProfile) => void;
  onChangeBenchmarkId?: (id: string) => void;
  onChangeMetric?: (m: PerformanceMetricKey) => void;
  onRunBenchmark?: (cfg: Partial<BenchmarkConfigSpec>) => void;
}

export const CorridorPerformancePanelView: React.FC<CorridorPerformancePanelViewProps> = ({
  snapshot,
  selectedStrategy = 'all',
  selectedIntersection = 'all',
  selectedScenario = 'moderate',
  selectedBenchmarkId,
  selectedMetric = 'throughput',
  onChangeStrategy,
  onChangeIntersection,
  onChangeScenario,
  onChangeBenchmarkId,
  onChangeMetric,
  onRunBenchmark,
}) => {
  if (!snapshot) {
    return (
      <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm text-xs text-[#858D84]">
        Stage 7.4 Performance Analytics initializing. Step the simulation or launch a matched-seed benchmark.
      </div>
    );
  }

  const syncBadge =
    snapshot.syncStatus === 'synced'
      ? {
          label: 'Backend Synced',
          cls: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
          icon: <Server className="w-3 h-3" />,
        }
      : snapshot.syncStatus === 'offline'
      ? {
          label: 'Backend Offline — Local Fallback Active',
          cls: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
          icon: <WifiOff className="w-3 h-3" />,
        }
      : {
          label: 'Local Performance Engine Active',
          cls: 'bg-[#F7F7F2] text-[#292E2A] border-[#EAECE6]',
          icon: <Radio className="w-3 h-3" />,
        };

  const { liveObservation, benchmarkRuns } = snapshot;

  const filteredIntersections = useMemo(
    () =>
      liveObservation.intersections.filter(
        (i) => selectedIntersection === 'all' || i.intersectionId === selectedIntersection
      ),
    [liveObservation.intersections, selectedIntersection]
  );

  const scenarioRuns = useMemo(
    () =>
      benchmarkRuns.filter((b) =>
        selectedBenchmarkId ? b.benchmarkId === selectedBenchmarkId : b.config.scenario === selectedScenario
      ),
    [benchmarkRuns, selectedBenchmarkId, selectedScenario]
  );

  const activeBenchmark: BenchmarkSuiteResult | null =
    scenarioRuns[0] ?? snapshot.latestBenchmark ?? null;

  const visibleBenchStrategies = useMemo(() => {
    if (!activeBenchmark) return [];
    return activeBenchmark.strategyReports.filter(
      (r) => selectedStrategy === 'all' || r.strategy === selectedStrategy
    );
  }, [activeBenchmark, selectedStrategy]);

  const metricSpec = METRIC_LABELS[selectedMetric];
  const maxBarVal =
    visibleBenchStrategies.length > 0
      ? Math.max(1, ...visibleBenchStrategies.map(metricSpec.extract))
      : 1;

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <Award className="w-4 h-4 text-[#527C65]" />
              <span>Performance Analytics &amp; Strategy Comparison</span>
            </h3>
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${syncBadge.cls}`}
            >
              {syncBadge.icon}
              <span>{syncBadge.label}</span>
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-[#FAFBF8] border border-[#EAECE6] text-[11px] font-mono text-[#858D84]">
              Read-Only Analytics
            </span>
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            Separates live observational telemetry from controlled matched-seed strategy &amp; feature-impact benchmarks while keeping all safety interlocks untouched.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onRunBenchmark && (
            <button
              type="button"
              onClick={() =>
                onRunBenchmark({
                  scenario: selectedScenario,
                  durationSec: 120,
                  repeatedRuns: 2,
                })
              }
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#527C65] hover:bg-[#416350] text-white text-xs font-semibold transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Run Matched Benchmark (2×120s)</span>
            </button>
          )}
        </div>
      </div>

      {/* Filters Bar */}
      <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] flex flex-wrap items-center gap-3 text-xs">
        <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-[#858D84]">
          <Filter className="w-3.5 h-3.5" />
          <span>Filters:</span>
        </span>

        <label className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#858D84]">Strategy</span>
          <select
            aria-label="Filter Strategy"
            value={selectedStrategy}
            onChange={(e) => onChangeStrategy?.(e.target.value as 'all' | OptimizationStrategy)}
            className="px-2 py-1 rounded-lg bg-white border border-[#EAECE6] text-xs font-medium text-[#292E2A]"
          >
            <option value="all">All Strategies</option>
            <option value="fixed">Fixed</option>
            <option value="webster">Webster</option>
            <option value="predictive">Predictive</option>
          </select>
        </label>

        <label className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#858D84]">Intersection</span>
          <select
            aria-label="Filter Performance Intersection"
            value={selectedIntersection}
            onChange={(e) =>
              onChangeIntersection?.(e.target.value as 'all' | 'int-01' | 'int-02' | 'int-03')
            }
            className="px-2 py-1 rounded-lg bg-white border border-[#EAECE6] text-xs font-medium text-[#292E2A]"
          >
            <option value="all">Corridor (INT-01..03)</option>
            <option value="int-01">INT-01</option>
            <option value="int-02">INT-02</option>
            <option value="int-03">INT-03</option>
          </select>
        </label>

        <label className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#858D84]">Scenario</span>
          <select
            aria-label="Benchmark Scenario"
            value={selectedScenario}
            onChange={(e) => onChangeScenario?.(e.target.value as BenchmarkScenarioProfile)}
            className="px-2 py-1 rounded-lg bg-white border border-[#EAECE6] text-xs font-medium text-[#292E2A]"
          >
            <option value="moderate">Moderate Demand</option>
            <option value="rush_hour">Rush Hour</option>
            <option value="high_congestion">High Congestion</option>
          </select>
        </label>

        <label className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#858D84]">Metric</span>
          <select
            aria-label="Comparison Metric"
            value={selectedMetric}
            onChange={(e) => onChangeMetric?.(e.target.value as PerformanceMetricKey)}
            className="px-2 py-1 rounded-lg bg-white border border-[#EAECE6] text-xs font-medium text-[#292E2A]"
          >
            <option value="throughput">Throughput (veh)</option>
            <option value="avgWait">Avg Wait (s)</option>
            <option value="avgQueue">Avg Queue (veh)</option>
            <option value="congestionFreq">Congestion %</option>
          </select>
        </label>

        {benchmarkRuns.length > 0 && (
          <label className="flex items-center gap-1.5">
            <span className="text-[11px] text-[#858D84]">Run</span>
            <select
              aria-label="Benchmark Run"
              value={activeBenchmark?.benchmarkId ?? ''}
              onChange={(e) => onChangeBenchmarkId?.(e.target.value)}
              className="px-2 py-1 rounded-lg bg-white border border-[#EAECE6] text-xs font-mono text-[#292E2A]"
            >
              {benchmarkRuns.map((run) => (
                <option key={run.benchmarkId} value={run.benchmarkId}>
                  {run.config.scenario} · s{run.config.baseSeed} ({run.config.repeatedRuns}×{run.config.durationSec}s)
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* SECTION A: Live Observational Summary (Distinct from Benchmark) */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-[#292E2A] flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-[#527C65]" />
            <span>Live Corridor Observation (Epoch {snapshot.simulationEpoch} · Non-Experimental)</span>
          </span>
          <span className="text-[10px] font-mono text-[#858D84]">
            Sim Clock T+{snapshot.simulationSecond}s · Safety Faults: {liveObservation.emergency.safetyInvariantViolations}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-xs">
          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
            <div className="text-[10px] uppercase text-[#858D84] font-semibold">Unique Served</div>
            <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">
              {liveObservation.efficiency.uniqueCorridorVehiclesServed}
            </div>
            <div className="text-[10px] text-[#858D84]">{liveObservation.efficiency.avgThroughputPerMin} veh/m</div>
          </div>
          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
            <div className="text-[10px] uppercase text-[#858D84] font-semibold">Avg / Max Wait</div>
            <div className="text-lg font-black font-mono text-[#B88322] mt-0.5">
              {liveObservation.efficiency.avgWaitTimeSec}s
            </div>
            <div className="text-[10px] text-[#858D84]">Max {liveObservation.efficiency.maxWaitTimeSec}s</div>
          </div>
          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
            <div className="text-[10px] uppercase text-[#858D84] font-semibold">Avg / Max Queue</div>
            <div className="text-lg font-black font-mono text-[#527C65] mt-0.5">
              {liveObservation.efficiency.avgQueueLength}
            </div>
            <div className="text-[10px] text-[#858D84]">Max {liveObservation.efficiency.maxQueueLength} veh</div>
          </div>
          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
            <div className="text-[10px] uppercase text-[#858D84] font-semibold">Congestion / Spill</div>
            <div className="text-lg font-black font-mono text-[#D96A60] mt-0.5">
              {liveObservation.congestion.congestionFrequencyPct}%
            </div>
            <div className="text-[10px] text-[#858D84]">
              {liveObservation.congestion.spillbackIncidents} spill · Sat {liveObservation.congestion.downstreamSaturationDurationSec}s
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
            <div className="text-[10px] uppercase text-[#858D84] font-semibold">Corridor Travel</div>
            <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">
              {liveObservation.corridor.avgCorridorTravelTimeSec !== null
                ? `${liveObservation.corridor.avgCorridorTravelTimeSec}s`
                : 'N/A'}
            </div>
            <div className="text-[10px] text-[#858D84]">
              Stops/veh:{' '}
              {liveObservation.corridor.stopsPerVehicle !== null
                ? liveObservation.corridor.stopsPerVehicle
                : 'Unavailable'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
            <div className="text-[10px] uppercase text-[#858D84] font-semibold">Emergency Resp</div>
            <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">
              {liveObservation.emergency.avgEmergencyResponseTimeSec !== null
                ? `${liveObservation.emergency.avgEmergencyResponseTimeSec}s`
                : 'N/A'}
            </div>
            <div className="text-[10px] text-[#858D84]">
              Cleared:{' '}
              {liveObservation.emergency.emergencyCompletionRatePct !== null
                ? `${liveObservation.emergency.emergencyCompletionRatePct}%`
                : '0 units'}
            </div>
          </div>
        </div>

        {/* Per-Intersection Queue Distribution & Roles */}
        <div className="p-4 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold uppercase tracking-wider text-[#292E2A] flex items-center gap-1.5">
              <Gauge className="w-3.5 h-3.5 text-[#527C65]" />
              <span>Intersection Performance &amp; Bottlenecks</span>
            </span>
            <span className="text-[10px] font-mono text-[#858D84]">
              Bottleneck Node: <strong className="uppercase text-[#D96A60]">{liveObservation.bottleneckIntersectionId ?? 'N/A'}</strong>
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
            {filteredIntersections.map((node) => (
              <div key={node.intersectionId} className="p-3 rounded-lg bg-white border border-[#EAECE6] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-bold uppercase text-[#292E2A]">{node.intersectionId}</span>
                  <span className="text-[10px] font-mono text-[#858D84]">
                    Bottleneck Score: {node.bottleneckScore}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 text-[10px] font-mono">
                  <div>Tp: <strong>{node.totalServed}</strong></div>
                  <div>Q: <strong>{node.avgQueueLength}</strong></div>
                  <div>Wait: <strong>{node.avgWaitTimeSec}s</strong></div>
                </div>
                <div className="space-y-0.5">
                  <div className="flex justify-between text-[10px] text-[#858D84]">
                    <span>Queue Share</span>
                    <span className="font-mono">{node.queueSharePct}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#EAECE6] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#527C65]"
                      style={{ width: `${Math.min(100, Math.max(0, node.queueSharePct))}%` }}
                    />
                  </div>
                </div>
                {node.roles.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {node.roles.map((r) => (
                      <span
                        key={r}
                        className="px-1.5 py-0.5 rounded bg-[#FAF3E8] border border-[#F2DFBE] text-[#B88322] text-[9px] font-semibold"
                      >
                        {r}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* SECTION B: Controlled Matched-Seed Benchmarks */}
      <div className="space-y-3 pt-2 border-t border-[#EAECE6]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-[#292E2A] flex items-center gap-1.5">
            <FlaskConical className="w-3.5 h-3.5 text-[#527C65]" />
            <span>Controlled Matched-Seed Strategy &amp; Feature Benchmark</span>
          </span>
          {activeBenchmark && (
            <span className="inline-flex items-center gap-1 text-[10px] font-mono text-[#527C65]">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>
                {activeBenchmark.safetyInvariantVerified
                  ? 'Safety Invariants: 0 Violations'
                  : 'Safety Warning'}
              </span>
            </span>
          )}
        </div>

        {!activeBenchmark ? (
          <div className="p-4 rounded-xl bg-[#FAFBF8] border border-dashed border-[#EAECE6] text-xs text-[#858D84] flex items-center justify-between gap-3">
            <span>
              No controlled benchmark run recorded yet for this epoch. Click &ldquo;Run Matched Benchmark&rdquo; to evaluate Fixed, Webster, and Predictive strategies under identical seeds without disrupting live signals.
            </span>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] text-[11px] text-[#292E2A] flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[10px] text-[#858D84]">
                ID: <strong className="text-[#292E2A]">{activeBenchmark.benchmarkId}</strong> · Config:{' '}
                {activeBenchmark.config.scenario} · {activeBenchmark.config.repeatedRuns}×{activeBenchmark.config.durationSec}s · Seed{' '}
                {activeBenchmark.config.baseSeed}
              </span>
              <span className="text-[11px] text-[#858D84]">{activeBenchmark.methodologyNote}</span>
            </div>

            {/* Strategy Comparison Chart & Table */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2.5 text-xs">
                <div className="font-bold text-[#292E2A] flex items-center gap-1.5">
                  <BarChart3 className="w-3.5 h-3.5 text-[#527C65]" />
                  <span>{metricSpec.label} ({metricSpec.unit})</span>
                </div>
                <div className="space-y-2">
                  {visibleBenchStrategies.map((rep) => {
                    const val = metricSpec.extract(rep);
                    const pct = Math.round((val / maxBarVal) * 100);
                    return (
                      <div key={rep.strategy} className="space-y-1">
                        <div className="flex justify-between text-[11px] font-mono">
                          <span className="uppercase font-bold text-[#292E2A]">{rep.strategy}</span>
                          <span>
                            {val} {metricSpec.unit}
                            {rep.variability && selectedMetric === 'avgWait'
                              ? ` (±${rep.variability.avgWaitStdDev})`
                              : rep.variability && selectedMetric === 'avgQueue'
                              ? ` (±${rep.variability.avgQueueStdDev})`
                              : ''}
                          </span>
                        </div>
                        <div className="h-2.5 w-full rounded-full bg-white border border-[#EAECE6] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#527C65]"
                            style={{ width: `${Math.max(4, pct)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="p-4 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] overflow-x-auto">
                <table className="w-full text-left border-collapse text-[11px] font-mono">
                  <thead>
                    <tr className="border-b border-[#EAECE6] text-[10px] uppercase text-[#858D84]">
                      <th className="py-1.5 pr-2">Strategy</th>
                      <th className="py-1.5 px-2">Runs</th>
                      <th className="py-1.5 px-2">Served</th>
                      <th className="py-1.5 px-2">Avg Q</th>
                      <th className="py-1.5 px-2">Avg Wait</th>
                      <th className="py-1.5 pl-2">Emg Clear</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleBenchStrategies.map((rep) => (
                      <tr key={rep.strategy} className="border-b border-[#EAECE6]/60 last:border-0">
                        <td className="py-2 pr-2 font-bold uppercase text-[#292E2A]">{rep.strategy}</td>
                        <td className="py-2 px-2 text-[#858D84]">{rep.runCount}</td>
                        <td className="py-2 px-2 text-[#527C65] font-semibold">
                          {rep.efficiency.uniqueCorridorVehiclesServed}
                        </td>
                        <td className="py-2 px-2">{rep.efficiency.avgQueueLength}</td>
                        <td className="py-2 px-2">{rep.efficiency.avgWaitTimeSec}s</td>
                        <td className="py-2 pl-2">
                          {rep.emergency.avgEmergencyClearanceTimeSec !== null
                            ? `${rep.emergency.avgEmergencyClearanceTimeSec}s`
                            : 'N/A'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Feature Impact Cards */}
            {activeBenchmark.featureImpacts.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                {activeBenchmark.featureImpacts.map((fi) => (
                  <div key={fi.featureName} className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-1.5">
                    <div className="font-bold text-[#292E2A] text-[11px]">{fi.label}</div>
                    {fi.available && fi.enabledSummary && fi.disabledSummary && fi.deltas ? (
                      <div className="text-[11px] font-mono space-y-0.5 text-[#292E2A]">
                        <div>
                          Wait Δ: <strong>{fi.deltas.avgWaitDeltaSec > 0 ? `+${fi.deltas.avgWaitDeltaSec}` : fi.deltas.avgWaitDeltaSec}s</strong> · Queue Δ:{' '}
                          <strong>{fi.deltas.avgQueueDelta > 0 ? `+${fi.deltas.avgQueueDelta}` : fi.deltas.avgQueueDelta}</strong>
                        </div>
                        <div className="text-[10px] text-[#858D84]">
                          On: GW {fi.enabledSummary.greenWaveArrivalRatePct ?? 'N/A'}%, Emg Clear {fi.enabledSummary.avgEmergencyClearanceSec ?? 'N/A'}s
                        </div>
                        <div className="text-[10px] text-[#858D84]">
                          Off: GW {fi.disabledSummary.greenWaveArrivalRatePct ?? 'N/A'}%, Emg Clear {fi.disabledSummary.avgEmergencyClearanceSec ?? 'N/A'}s
                        </div>
                      </div>
                    ) : (
                      <div className="text-[11px] text-[#858D84]">
                        {fi.unavailableReason ?? 'Feature comparison unavailable for this scenario.'}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export const CorridorPerformancePanel: React.FC = () => {
  const { corridorState, runMatchedPerformanceBenchmark } = useTraffic();
  const [selectedStrategy, setSelectedStrategy] = useState<'all' | OptimizationStrategy>('all');
  const [selectedIntersection, setSelectedIntersection] = useState<'all' | 'int-01' | 'int-02' | 'int-03'>('all');
  const [selectedScenario, setSelectedScenario] = useState<BenchmarkScenarioProfile>('moderate');
  const [selectedBenchmarkId, setSelectedBenchmarkId] = useState<string | undefined>(undefined);
  const [selectedMetric, setSelectedMetric] = useState<PerformanceMetricKey>('throughput');

  return (
    <CorridorPerformancePanelView
      snapshot={corridorState.performanceAnalytics}
      selectedStrategy={selectedStrategy}
      selectedIntersection={selectedIntersection}
      selectedScenario={selectedScenario}
      selectedBenchmarkId={selectedBenchmarkId}
      selectedMetric={selectedMetric}
      onChangeStrategy={setSelectedStrategy}
      onChangeIntersection={setSelectedIntersection}
      onChangeScenario={(sc) => {
        setSelectedScenario(sc);
        setSelectedBenchmarkId(undefined);
      }}
      onChangeBenchmarkId={setSelectedBenchmarkId}
      onChangeMetric={setSelectedMetric}
      onRunBenchmark={(cfg) => {
        const res = runMatchedPerformanceBenchmark(cfg);
        setSelectedBenchmarkId(res.benchmarkId);
      }}
    />
  );
};

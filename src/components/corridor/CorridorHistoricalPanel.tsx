import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Clock,
  Database,
  Filter,
  History,
  Radio,
  Server,
  TrendingUp,
  WifiOff,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import {
  HistoricalAnalyticsSnapshot,
  HistoricalTimeWindowSec,
  HistoricalTrendBucket,
  HistoricalTrendMetric,
} from '../../types/traffic';

const METRIC_META: Record<
  HistoricalTrendMetric,
  { label: string; unit: string; color: string; extract: (b: HistoricalTrendBucket) => number }
> = {
  queue: {
    label: 'Average Queue Length',
    unit: 'veh',
    color: '#527C65',
    extract: (b) => b.avgQueueLength,
  },
  wait: {
    label: 'Average Waiting Time',
    unit: 's',
    color: '#B88322',
    extract: (b) => b.avgWaitTimeSec,
  },
  throughput: {
    label: 'Vehicle Throughput',
    unit: 'veh',
    color: '#2B5B7A',
    extract: (b) => b.totalThroughput,
  },
  density: {
    label: 'Average Density',
    unit: '%',
    color: '#D96A60',
    extract: (b) => b.avgDensityPct,
  },
};

export interface CorridorHistoricalPanelViewProps {
  snapshot: HistoricalAnalyticsSnapshot | null | undefined;
  selectedIntersection: 'all' | 'int-01' | 'int-02' | 'int-03';
  selectedWindowSec: HistoricalTimeWindowSec;
  selectedEpoch: number;
  selectedMetric: HistoricalTrendMetric;
  onChangeIntersection?: (val: 'all' | 'int-01' | 'int-02' | 'int-03') => void;
  onChangeWindow?: (val: HistoricalTimeWindowSec) => void;
  onChangeEpoch?: (val: number) => void;
  onChangeMetric?: (val: HistoricalTrendMetric) => void;
}

export const CorridorHistoricalPanelView: React.FC<CorridorHistoricalPanelViewProps> = ({
  snapshot,
  selectedIntersection,
  selectedWindowSec,
  selectedEpoch,
  selectedMetric,
  onChangeIntersection,
  onChangeWindow,
  onChangeEpoch,
  onChangeMetric,
}) => {
  if (!snapshot) {
    return (
      <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm text-xs text-[#858D84]">
        Stage 7.3 Historical Traffic Analysis initializing. Advance the simulation to collect interval records.
      </div>
    );
  }

  const metricInfo = METRIC_META[selectedMetric];
  const trends = snapshot.trends;

  const syncPill =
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
      : snapshot.syncStatus === 'syncing'
      ? {
          label: 'Syncing History...',
          cls: 'bg-[#F7F7F2] text-[#292E2A] border-[#EAECE6]',
          icon: <Activity className="w-3 h-3" />,
        }
      : {
          label: 'Local Historical Repository Active',
          cls: 'bg-[#F7F7F2] text-[#292E2A] border-[#EAECE6]',
          icon: <Radio className="w-3 h-3" />,
        };

  // Inline SVG polyline geometry over actual trend buckets (never fabricated)
  const svgWidth = 640;
  const svgHeight = 160;
  const padX = 36;
  const padY = 20;
  const plotW = svgWidth - padX * 2;
  const plotH = svgHeight - padY * 2;

  const chartPoints = useMemo(() => {
    if (trends.length === 0) return [];
    const values = trends.map(metricInfo.extract);
    const maxVal = Math.max(1, ...values);
    return trends.map((b, i) => {
      const x =
        trends.length === 1
          ? padX + plotW / 2
          : padX + (i / (trends.length - 1)) * plotW;
      const y = padY + plotH - (values[i] / maxVal) * plotH;
      return { x, y, val: values[i], label: b.label };
    });
  }, [trends, metricInfo]);

  const polylineStr = chartPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const chartMaxVal =
    trends.length > 0 ? Math.max(1, ...trends.map(metricInfo.extract)) : 0;

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <History className="w-4 h-4 text-[#527C65]" />
              <span>Historical Traffic Analysis</span>
            </h3>
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${syncPill.cls}`}
            >
              {syncPill.icon}
              <span>{syncPill.label}</span>
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-[#FAFBF8] border border-[#EAECE6] text-[11px] font-mono text-[#858D84]">
              Analytics Only
            </span>
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            Stage 7.3 deterministic interval collection every {snapshot.collectionIntervalSec}s simulation time — compares intersections, windows, and strategy history without altering signal control.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] font-mono text-[#292E2A]">
            <Clock className="w-3 h-3 text-[#858D84]" />
            <span>Sim Time: T+{snapshot.simulationSecond}s · Epoch {snapshot.simulationEpoch}</span>
          </span>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] font-mono text-[#292E2A]">
            <Database className="w-3 h-3 text-[#858D84]" />
            <span>Records: {snapshot.retainedRecordsCount}</span>
          </span>
        </div>
      </div>

      {/* Filters */}
      <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] flex flex-wrap items-center gap-3 text-xs">
        <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-[#858D84]">
          <Filter className="w-3.5 h-3.5" />
          <span>Filters:</span>
        </span>

        <label className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#858D84]">Intersection</span>
          <select
            aria-label="Filter Intersection"
            value={selectedIntersection}
            onChange={(e) =>
              onChangeIntersection?.(e.target.value as 'all' | 'int-01' | 'int-02' | 'int-03')
            }
            className="px-2 py-1 rounded-lg bg-white border border-[#EAECE6] text-xs font-medium text-[#292E2A]"
          >
            <option value="all">All Corridor (INT-01..03)</option>
            <option value="int-01">INT-01 (Main &amp; 1st)</option>
            <option value="int-02">INT-02 (Main &amp; Metro)</option>
            <option value="int-03">INT-03 (Main &amp; 2nd)</option>
          </select>
        </label>

        <label className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#858D84]">Window</span>
          <select
            aria-label="Aggregation Window"
            value={selectedWindowSec}
            onChange={(e) =>
              onChangeWindow?.(Number(e.target.value) as HistoricalTimeWindowSec)
            }
            className="px-2 py-1 rounded-lg bg-white border border-[#EAECE6] text-xs font-medium text-[#292E2A]"
          >
            <option value={60}>1 min (60s)</option>
            <option value={300}>5 min (300s)</option>
            <option value={900}>15 min (900s)</option>
          </select>
        </label>

        <label className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#858D84]">Epoch</span>
          <select
            aria-label="Simulation Epoch"
            value={selectedEpoch}
            onChange={(e) => onChangeEpoch?.(Number(e.target.value))}
            className="px-2 py-1 rounded-lg bg-white border border-[#EAECE6] text-xs font-medium text-[#292E2A]"
          >
            {(snapshot.retainedEpochs.length > 0 ? snapshot.retainedEpochs : [snapshot.simulationEpoch]).map(
              (ep) => (
                <option key={ep} value={ep}>
                  Epoch {ep}
                </option>
              )
            )}
          </select>
        </label>

        <label className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#858D84]">Trend Metric</span>
          <select
            aria-label="Trend Metric"
            value={selectedMetric}
            onChange={(e) => onChangeMetric?.(e.target.value as HistoricalTrendMetric)}
            className="px-2 py-1 rounded-lg bg-white border border-[#EAECE6] text-xs font-medium text-[#292E2A]"
          >
            <option value="queue">Queue Length (veh)</option>
            <option value="wait">Waiting Time (s)</option>
            <option value="throughput">Throughput (veh)</option>
            <option value="density">Density (%)</option>
          </select>
        </label>
      </div>

      {/* 1. Overview Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
            Vehicles Served (History)
          </div>
          <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">
            {snapshot.summary.totalVehiclesServed}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
            Historical Avg Wait
          </div>
          <div className="text-lg font-black font-mono text-[#B88322] mt-0.5">
            {snapshot.summary.overallAvgWaitSec}s
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
            Historical Avg Queue
          </div>
          <div className="text-lg font-black font-mono text-[#527C65] mt-0.5">
            {snapshot.summary.overallAvgQueueLength} <span className="text-xs font-normal text-[#858D84]">veh</span>
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
            Congestion Intervals
          </div>
          <div className="text-lg font-black font-mono text-[#D96A60] mt-0.5">
            {snapshot.summary.totalCongestionIncidents}
          </div>
        </div>
      </div>

      {/* 2. Trend Chart (Actual Collected Simulation Buckets) */}
      <div className="p-4 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-[#292E2A] flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-[#527C65]" />
            <span>
              {metricInfo.label} Over Simulation Time ({selectedWindowSec}s windows)
            </span>
          </span>
          <span className="text-[10px] font-mono text-[#858D84]">
            Legend: Solid Line = Measured {metricInfo.label} ({metricInfo.unit}) · Primary axis = Simulation Seconds
          </span>
        </div>

        {trends.length === 0 ? (
          <div className="h-32 flex items-center justify-center rounded-lg bg-white border border-dashed border-[#EAECE6] text-xs text-[#858D84]">
            Insufficient historical intervals collected yet (records appear every {snapshot.collectionIntervalSec}s simulation time).
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <svg
              role="img"
              aria-label={`${metricInfo.label} historical trend chart`}
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="w-full max-w-full h-40 bg-white rounded-lg border border-[#EAECE6]"
            >
              <line x1={padX} y1={padY} x2={svgWidth - padX} y2={padY} stroke="#EAECE6" strokeDasharray="3,3" />
              <line x1={padX} y1={padY + plotH / 2} x2={svgWidth - padX} y2={padY + plotH / 2} stroke="#EAECE6" strokeDasharray="3,3" />
              <line x1={padX} y1={padY + plotH} x2={svgWidth - padX} y2={padY + plotH} stroke="#EAECE6" />
              <text x={4} y={padY + 4} fontSize="10" fill="#858D84">
                {chartMaxVal}
              </text>
              <text x={4} y={padY + plotH} fontSize="10" fill="#858D84">
                0
              </text>
              {chartPoints.length >= 2 && (
                <polyline
                  fill="none"
                  stroke={metricInfo.color}
                  strokeWidth="2.5"
                  points={polylineStr}
                />
              )}
              {chartPoints.map((pt) => (
                <g key={pt.label}>
                  <circle cx={pt.x} cy={pt.y} r="4" fill={metricInfo.color} />
                  <text
                    x={pt.x}
                    y={svgHeight - 4}
                    textAnchor="middle"
                    fontSize="9"
                    fill="#858D84"
                  >
                    {pt.label}
                  </text>
                </g>
              ))}
            </svg>
          </div>
        )}
      </div>

      {/* 3. Intersection Comparison & 4. Peak Analysis */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 p-4 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2.5">
          <div className="text-xs font-bold uppercase tracking-wider text-[#292E2A] flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-[#527C65]" />
            <span>Intersection Historical Comparison (INT-01 vs INT-02 vs INT-03)</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#EAECE6] text-[10px] uppercase text-[#858D84]">
                  <th className="py-1.5 pr-2">Intersection</th>
                  <th className="py-1.5 px-2">Samples</th>
                  <th className="py-1.5 px-2">Avg Queue</th>
                  <th className="py-1.5 px-2">Avg Wait</th>
                  <th className="py-1.5 px-2">Throughput</th>
                  <th className="py-1.5 px-2">Cong %</th>
                  <th className="py-1.5 pl-2">Emg / Spill</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.comparisons.map((c) => (
                  <tr key={c.intersectionId} className="border-b border-[#EAECE6]/60 last:border-0 font-mono">
                    <td className="py-2 pr-2 font-bold text-[#292E2A] uppercase">{c.intersectionId}</td>
                    <td className="py-2 px-2 text-[#858D84]">{c.recordCount}</td>
                    <td className="py-2 px-2 text-[#292E2A]">{c.avgQueueLength}</td>
                    <td className="py-2 px-2 text-[#B88322]">{c.avgWaitTimeSec}s</td>
                    <td className="py-2 px-2 text-[#527C65] font-semibold">{c.totalThroughput}</td>
                    <td className="py-2 px-2 text-[#292E2A]">{c.congestionFrequencyPct}%</td>
                    <td className="py-2 pl-2 text-[#858D84]">
                      {c.emergencyEventCount} / {c.spillbackEventCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Peak Congestion & Narrative Summary */}
        <div className="p-4 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2.5 text-xs">
          <div className="font-bold uppercase tracking-wider text-[#292E2A]">
            Peak Traffic &amp; Summary
          </div>
          <div className="space-y-1.5 text-[11px]">
            <div className="flex justify-between">
              <span className="text-[#858D84]">Peak Node:</span>
              <strong className="font-mono uppercase text-[#292E2A]">
                {snapshot.peakAnalysis.peakTrafficIntersectionId ?? 'N/A'}
              </strong>
            </div>
            <div className="flex justify-between">
              <span className="text-[#858D84]">Peak Queue Window:</span>
              <strong className="font-mono text-[#292E2A]">
                {snapshot.peakAnalysis.highestAvgQueueWindow ?? 'N/A'} ({snapshot.peakAnalysis.highestAvgQueueLength} veh)
              </strong>
            </div>
            <div className="flex justify-between">
              <span className="text-[#858D84]">Longest Wait Window:</span>
              <strong className="font-mono text-[#B88322]">
                {snapshot.peakAnalysis.highestWaitWindow ?? 'N/A'} ({snapshot.peakAnalysis.highestAvgWaitSec}s)
              </strong>
            </div>
          </div>
          <div className="pt-2 border-t border-[#EAECE6] space-y-1 text-[11px] text-[#292E2A]">
            {snapshot.summary.summarySentences.map((s, idx) => (
              <p key={idx}>{s}</p>
            ))}
          </div>
        </div>
      </div>

      {/* 5. Strategy History & 6. Event Timeline */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
        <div className="p-4 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-bold uppercase tracking-wider text-[#292E2A]">
              Strategy Performance History
            </span>
            <span className="text-[10px] font-mono text-[#858D84]">
              {snapshot.summary.comparableStrategiesCount} / 3 comparable
            </span>
          </div>
          <p className="text-[11px] text-[#858D84]">{snapshot.summary.strategyComparisonNote}</p>
          <div className="grid grid-cols-3 gap-2">
            {snapshot.strategyHistory.map((st) => (
              <div key={st.strategy} className="p-2.5 rounded-lg bg-white border border-[#EAECE6] space-y-1">
                <div className="font-bold uppercase text-[11px] text-[#292E2A]">{st.strategy}</div>
                {st.sufficientData ? (
                  <div className="text-[10px] font-mono text-[#292E2A] space-y-0.5">
                    <div>Q: {st.avgQueueLength} veh</div>
                    <div>Wait: {st.avgWaitTimeSec}s</div>
                    <div>Tp: {st.totalThroughput}</div>
                  </div>
                ) : (
                  <div className="text-[10px] text-[#858D84]">
                    Insufficient intervals ({st.distinctSimSeconds}/3)
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="p-4 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-bold uppercase tracking-wider text-[#292E2A]">
              Historical Event Timeline
            </span>
            <span className="text-[10px] font-mono text-[#858D84]">
              {snapshot.eventTimeline.length} events
            </span>
          </div>
          {snapshot.eventTimeline.length === 0 ? (
            <div className="p-3 rounded-lg bg-white border border-[#EAECE6] text-[11px] text-[#858D84]">
              No emergency, spillback, or anomaly events recorded for this filter.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
              {snapshot.eventTimeline.slice(0, 8).map((ev) => (
                <div
                  key={ev.eventId}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-[#EAECE6] flex items-center justify-between gap-2 text-[11px]"
                >
                  <span className="font-mono text-[#292E2A]">
                    <strong className="uppercase">{ev.intersectionId}</strong> · {ev.eventType} — {ev.title}
                  </span>
                  <span className="font-mono text-[10px] text-[#858D84] shrink-0">
                    T+{ev.simulationSecond}s
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const CorridorHistoricalPanel: React.FC = () => {
  const { corridorState, queryHistoricalAnalytics } = useTraffic();
  const [selectedIntersection, setSelectedIntersection] = useState<'all' | 'int-01' | 'int-02' | 'int-03'>('all');
  const [selectedWindowSec, setSelectedWindowSec] = useState<HistoricalTimeWindowSec>(60);
  const [selectedEpoch, setSelectedEpoch] = useState<number>(corridorState.corridorEpoch ?? 0);
  const [selectedMetric, setSelectedMetric] = useState<HistoricalTrendMetric>('queue');

  useEffect(() => {
    const activeEp = corridorState.corridorEpoch ?? 0;
    const retained = corridorState.historicalAnalytics?.retainedEpochs ?? [activeEp];
    if (!retained.includes(selectedEpoch)) {
      setSelectedEpoch(activeEp);
    }
  }, [corridorState.corridorEpoch, corridorState.historicalAnalytics?.retainedEpochs, selectedEpoch]);

  const filteredSnapshot = useMemo(
    () =>
      queryHistoricalAnalytics({
        simulationEpoch: selectedEpoch,
        intersectionId: selectedIntersection,
        windowSec: selectedWindowSec,
      }),
    [corridorState, selectedEpoch, selectedIntersection, selectedWindowSec, queryHistoricalAnalytics]
  );

  return (
    <CorridorHistoricalPanelView
      snapshot={filteredSnapshot}
      selectedIntersection={selectedIntersection}
      selectedWindowSec={selectedWindowSec}
      selectedEpoch={selectedEpoch}
      selectedMetric={selectedMetric}
      onChangeIntersection={setSelectedIntersection}
      onChangeWindow={setSelectedWindowSec}
      onChangeEpoch={setSelectedEpoch}
      onChangeMetric={setSelectedMetric}
    />
  );
};

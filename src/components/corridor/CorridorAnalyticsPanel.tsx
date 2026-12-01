import React, { useMemo } from 'react';
import { Activity, ArrowLeftRight, BarChart3, Clock, Gauge, Layers, Zap } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';

export const CorridorAnalyticsPanel: React.FC = () => {
  const { corridorState, greenWaveActiveTicks } = useTraffic();

  const analytics = useMemo(() => {
    const nodes = corridorState.intersections;
    const nodeCount = Math.max(1, nodes.length);

    let adaptiveTransferred = 0;
    let adaptiveExited = 0;
    let adaptiveLocalGen = 0;
    let fixedTransferred = 0;
    let fixedExited = 0;
    let fixedServed = 0;
    let maxDensity = 0;

    const waitBreakdown = nodes.map((node) => {
      const approaches = Object.values(node.intersection.approaches);
      const nodeMaxWait = Math.max(0, ...approaches.map((a) => a.currentWaitTime));
      const nodeMaxDens = Math.max(0, ...approaches.map((a) => a.trafficDensity));
      if (nodeMaxDens > maxDensity) maxDensity = nodeMaxDens;

      const tb = node.trafficBreakdown;
      if (tb) {
        adaptiveTransferred += tb.adaptive.transferredOut;
        adaptiveExited += tb.adaptive.corridorExited;
        adaptiveLocalGen += tb.adaptive.localGenerated;
        fixedTransferred += tb.fixed.transferredOut;
        fixedExited += tb.fixed.corridorExited;
      }
      fixedServed += node.comparisonData.fixedTime.totalProcessed;

      return {
        id: node.id,
        name: node.name,
        avgWait: node.intersection.averageWaitTimeOverall,
        maxWait: nodeMaxWait,
        localArrivals: tb?.adaptive.localGenerated ?? 0,
        transferredIn: tb?.adaptive.transferredIn ?? 0,
      };
    });

    const adaptiveTotalInCorridor = corridorState.totalVehiclesQueued + corridorState.totalAdaptiveInTransit;
    const fixedTotalInCorridor = corridorState.totalFixedVehiclesQueued + corridorState.totalFixedInTransit;

    return {
      adaptiveTotalInCorridor,
      adaptiveQueued: corridorState.totalVehiclesQueued,
      adaptiveInTransit: corridorState.totalAdaptiveInTransit,
      adaptiveServed: corridorState.totalVehiclesServed,
      adaptiveTransferred,
      adaptiveExited,
      adaptiveLocalGen,
      adaptiveAvgQueue: (corridorState.totalVehiclesQueued / nodeCount).toFixed(1),

      fixedTotalInCorridor,
      fixedQueued: corridorState.totalFixedVehiclesQueued,
      fixedInTransit: corridorState.totalFixedInTransit,
      fixedServed,
      fixedTransferred,
      fixedExited,
      fixedAvgQueue: (corridorState.totalFixedVehiclesQueued / nodeCount).toFixed(1),

      maxDensity,
      avgCorridorWait: corridorState.averageWaitTimeOverall,
      waitBreakdown,
    };
  }, [corridorState]);

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#527C65]" />
            <span>Corridor Network Analytics</span>
          </h3>
          <p className="text-xs text-[#858D84] mt-0.5">
            Real-time aggregate flow metrics with strictly separated Adaptive and Fixed-Time populations
          </p>
        </div>

        <span className="px-2.5 py-1 rounded-full bg-[#EAF3EB] border border-[#CDE3D2] text-[#527C65] text-[11px] font-semibold font-mono">
          Coordinated GW Ticks: {greenWaveActiveTicks}
        </span>
      </div>

      {/* Separated Adaptive vs Fixed-Time Corridor Summaries */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Adaptive Corridor Group */}
        <div className="p-4 rounded-xl bg-[#FAFBF8] border border-[#CDE3D2] space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#527C65] uppercase tracking-wider flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5" />
              Adaptive Corridor Population
            </span>
            <span className="text-[11px] font-mono text-[#527C65] font-semibold">
              Avg Wait: {analytics.avgCorridorWait}s • Max Density: {analytics.maxDensity}%
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
            <div className="p-2.5 rounded-lg bg-white border border-[#EAECE6]">
              <div className="text-[10px] text-[#858D84]">In Corridor (Active)</div>
              <div className="text-lg font-black font-mono text-[#292E2A]">{analytics.adaptiveTotalInCorridor}</div>
              <div className="text-[10px] text-[#858D84]">
                {analytics.adaptiveQueued} queued + {analytics.adaptiveInTransit} transit
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-white border border-[#EAECE6]">
              <div className="text-[10px] text-[#858D84]">Transfers / Exits</div>
              <div className="text-lg font-black font-mono text-[#527C65]">
                {analytics.adaptiveTransferred} / {analytics.adaptiveExited}
              </div>
              <div className="text-[10px] text-[#858D84]">handoffs / exited</div>
            </div>
            <div className="p-2.5 rounded-lg bg-white border border-[#EAECE6]">
              <div className="text-[10px] text-[#858D84]">Avg Queue / Node</div>
              <div className="text-lg font-black font-mono text-[#292E2A]">{analytics.adaptiveAvgQueue}</div>
              <div className="text-[10px] text-[#858D84]">{analytics.adaptiveServed} served total</div>
            </div>
          </div>
        </div>

        {/* Fixed-Time Benchmark Group */}
        <div className="p-4 rounded-xl bg-[#F7F7F2] border border-[#EAECE6] space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#858D84] uppercase tracking-wider flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5" />
              Fixed-Time Corridor Baseline
            </span>
            <span className="text-[11px] font-mono text-[#858D84]">Isolated Transit & Queues</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
            <div className="p-2.5 rounded-lg bg-white border border-[#EAECE6]">
              <div className="text-[10px] text-[#858D84]">In Corridor (Active)</div>
              <div className="text-lg font-black font-mono text-[#292E2A]">{analytics.fixedTotalInCorridor}</div>
              <div className="text-[10px] text-[#858D84]">
                {analytics.fixedQueued} queued + {analytics.fixedInTransit} transit
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-white border border-[#EAECE6]">
              <div className="text-[10px] text-[#858D84]">Transfers / Exits</div>
              <div className="text-lg font-black font-mono text-[#292E2A]">
                {analytics.fixedTransferred} / {analytics.fixedExited}
              </div>
              <div className="text-[10px] text-[#858D84]">handoffs / exited</div>
            </div>
            <div className="p-2.5 rounded-lg bg-white border border-[#EAECE6]">
              <div className="text-[10px] text-[#858D84]">Avg Queue / Node</div>
              <div className="text-lg font-black font-mono text-[#292E2A]">{analytics.fixedAvgQueue}</div>
              <div className="text-[10px] text-[#858D84]">{analytics.fixedServed} served total</div>
            </div>
          </div>
        </div>
      </div>

      {/* Intersection-Level Wait Times & Arrival Sources */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {analytics.waitBreakdown.map((item) => (
          <div key={item.id} className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-1.5 text-xs">
            <div className="flex items-center justify-between font-bold text-[#292E2A]">
              <span>{item.id}</span>
              <span className="text-[11px] font-mono text-[#527C65] flex items-center gap-1">
                <Clock className="w-3 h-3" />
                Avg {item.avgWait}s / Max {item.maxWait}s
              </span>
            </div>
            <div className="text-[11px] text-[#858D84] truncate">{item.name}</div>
            <div className="flex justify-between pt-1 text-[10.5px] font-mono text-[#858D84]">
              <span>Local Spawned: {item.localArrivals}</span>
              <span className="text-[#527C65] font-semibold">Link Arrived: {item.transferredIn}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

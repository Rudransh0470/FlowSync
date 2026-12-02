import React from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Gauge,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import {
  CorridorSpillbackSnapshot,
  DownstreamCapacityStatus,
  SpillbackRiskLevel,
} from '../../types/traffic';

const CAPACITY_STATUS_STYLES: Record<DownstreamCapacityStatus, string> = {
  AVAILABLE: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  CONSTRAINED: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  RECOVERING: 'bg-[#EDF3F8] text-[#2B5B7A] border-[#C6D8E8]',
  SATURATED: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
  UNAVAILABLE: 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]',
};

const RISK_STYLES: Record<SpillbackRiskLevel, string> = {
  NONE: 'text-[#527C65]',
  ELEVATED: 'text-[#B88322]',
  HIGH: 'text-[#C86428]',
  CRITICAL: 'text-[#D96A60]',
  UNKNOWN: 'text-[#858D84]',
};

export interface DownstreamCongestionPanelViewProps {
  spillbackSummary: CorridorSpillbackSnapshot | null | undefined;
}

export const DownstreamCongestionPanelView: React.FC<DownstreamCongestionPanelViewProps> = ({
  spillbackSummary,
}) => {
  if (!spillbackSummary) {
    return (
      <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm text-xs text-[#858D84]">
        Stage 5.4 downstream capacity and spillback monitor standing by. Step simulation to collect corridor link telemetry.
      </div>
    );
  }

  const {
    protectionEnabled,
    simulationSecond,
    linkEstimates,
    saturatedLinkCount,
    recoveringLinkCount,
    totalSpillbackBlocks,
    spillbackIncidentsObserved,
    circularWaitPreventionCount,
  } = spillbackSummary;

  const headerPill = !protectionEnabled
    ? {
        label: 'Protection Disabled (Advisory Only)',
        cls: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
      }
    : saturatedLinkCount > 0
    ? {
        label: `${saturatedLinkCount} Link${saturatedLinkCount > 1 ? 's' : ''} Saturated — Upstream Hold Active`,
        cls: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
      }
    : recoveringLinkCount > 0
    ? {
        label: `${recoveringLinkCount} Link${recoveringLinkCount > 1 ? 's' : ''} Recovering (Hysteresis Guard)`,
        cls: 'bg-[#EDF3F8] text-[#2B5B7A] border-[#C6D8E8]',
      }
    : {
        label: 'Corridor Capacity Healthy',
        cls: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
      };

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#527C65]" />
              <span>Downstream Capacity & Spillback Protection</span>
            </h3>
            <span className={`px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${headerPill.cls}`}>
              {headerPill.label}
            </span>
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            Monitors real downstream queues and predicted platoon arrivals before releasing upstream green waves.{' '}
            <strong>Measured values</strong> come from fresh telemetry; <strong>Estimated values</strong> project arrivals and net available capacity.
          </p>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <span className="px-2.5 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] font-mono text-[#292E2A]">
            Sim T+{simulationSecond}s · Nominal Cap: <strong>{spillbackSummary.config.nominalApproachCapacityVehicles} veh</strong>
          </span>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Saturated Links</div>
          <div className={`text-lg font-black font-mono mt-0.5 ${saturatedLinkCount > 0 ? 'text-[#D96A60]' : 'text-[#527C65]'}`}>
            {saturatedLinkCount}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Recovering Links</div>
          <div className={`text-lg font-black font-mono mt-0.5 ${recoveringLinkCount > 0 ? 'text-[#2B5B7A]' : 'text-[#292E2A]'}`}>
            {recoveringLinkCount}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Waves Held (Spillback)</div>
          <div className={`text-lg font-black font-mono mt-0.5 ${totalSpillbackBlocks > 0 ? 'text-[#B88322]' : 'text-[#292E2A]'}`}>
            {totalSpillbackBlocks}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Spillback Events</div>
          <div className={`text-lg font-black font-mono mt-0.5 ${spillbackIncidentsObserved > 0 ? 'text-[#D96A60]' : 'text-[#527C65]'}`}>
            {spillbackIncidentsObserved}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Circular-Wait Guards</div>
          <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">
            {circularWaitPreventionCount}
          </div>
        </div>
      </div>

      {/* Per-Link Telemetry & Capacity Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {linkEstimates.map((link) => {
          const StatusIcon =
            link.capacityStatus === 'AVAILABLE'
              ? CheckCircle2
              : link.capacityStatus === 'SATURATED'
              ? AlertOctagon
              : link.capacityStatus === 'RECOVERING'
              ? RefreshCw
              : link.capacityStatus === 'CONSTRAINED'
              ? AlertTriangle
              : Activity;

          const occupancyPctDisplay =
            link.projectedOccupancyPct !== null ? Math.min(100, Math.round(link.projectedOccupancyPct)) : null;

          return (
            <div
              key={link.linkId}
              className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2.5 text-xs"
            >
              {/* Route & Status */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-mono font-bold text-[#292E2A]">
                  <span>{link.originIntersectionId}</span>
                  <ArrowRight className="w-3 h-3 text-[#527C65]" />
                  <span>{link.destinationIntersectionId}</span>
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white border border-[#EAECE6] uppercase">
                    {link.direction}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {link.circularWaitDetected && (
                    <span className="px-2 py-0.5 rounded-full border border-[#C6D8E8] bg-[#EDF3F8] text-[#2B5B7A] text-[10px] font-bold">
                      Circular-Wait Guard
                    </span>
                  )}
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                      CAPACITY_STATUS_STYLES[link.capacityStatus]
                    }`}
                  >
                    <StatusIcon className="w-3 h-3" />
                    <span>{link.capacityStatus}</span>
                  </span>
                </div>
              </div>

              {/* Measured vs Estimated Columns */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1.5 border-t border-[#EAECE6]">
                <div className="p-2.5 rounded-lg bg-white border border-[#EAECE6] space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#527C65] flex items-center justify-between">
                    <span>Measured (Telemetry)</span>
                    <span className="font-mono font-normal text-[#858D84]">
                      {link.telemetryFresh && link.telemetryAgeSec !== null
                        ? `Age ${link.telemetryAgeSec}s`
                        : 'Stale / Missing'}
                    </span>
                  </div>
                  <div className="flex justify-between font-mono text-[11px] text-[#292E2A]">
                    <span className="text-[#858D84] font-sans">Downstream Queue:</span>
                    <strong>
                      {link.measuredQueueVehicles !== null
                        ? `${link.measuredQueueVehicles}/${link.nominalCapacityVehicles} veh`
                        : 'Unavailable'}
                    </strong>
                  </div>
                  <div className="flex justify-between font-mono text-[11px] text-[#292E2A]">
                    <span className="text-[#858D84] font-sans">Density / In-Transit:</span>
                    <strong>
                      {link.measuredDensityPct !== null ? `${link.measuredDensityPct}%` : '—'} · {link.inTransitVehicles} veh
                    </strong>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-white border border-[#EAECE6] space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#2B5B7A] flex items-center justify-between">
                    <span>Estimated (Projection)</span>
                    <span className={`font-bold inline-flex items-center gap-1 ${RISK_STYLES[link.spillbackRisk]}`}>
                      <Gauge className="w-2.5 h-2.5" />
                      <span>Risk: {link.spillbackRisk}</span>
                    </span>
                  </div>
                  <div className="flex justify-between font-mono text-[11px] text-[#292E2A]">
                    <span className="text-[#858D84] font-sans">Available Capacity:</span>
                    <strong>
                      {link.availableCapacityVehicles !== null
                        ? `${link.availableCapacityVehicles.toFixed(1)} veh`
                        : 'Unknown'}
                    </strong>
                  </div>
                  <div className="flex justify-between font-mono text-[11px] text-[#292E2A]">
                    <span className="text-[#858D84] font-sans">Proj. Load (+Arr / -Dis):</span>
                    <strong>
                      {occupancyPctDisplay !== null ? `${occupancyPctDisplay}%` : '—'} (+{link.estimatedArrivingVehicles.toFixed(1)} / -{link.estimatedDischargeVehicles.toFixed(1)})
                    </strong>
                  </div>
                </div>
              </div>

              {/* Capacity Progress Bar */}
              <div className="space-y-1">
                <div className="h-1.5 w-full rounded-full bg-[#EAECE6] overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      link.capacityStatus === 'SATURATED'
                        ? 'bg-[#D96A60]'
                        : link.capacityStatus === 'CONSTRAINED' || link.capacityStatus === 'RECOVERING'
                        ? 'bg-[#B88322]'
                        : link.capacityStatus === 'UNAVAILABLE'
                        ? 'bg-[#858D84]'
                        : 'bg-[#527C65]'
                    }`}
                    style={{ width: `${occupancyPctDisplay ?? 0}%` }}
                  />
                </div>
                <div className="text-[11px] text-[#697268] leading-snug flex items-start gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#527C65] shrink-0 mt-0.5" />
                  <span>{link.decisionReason}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const DownstreamCongestionPanel: React.FC = () => {
  const { corridorState } = useTraffic();
  return <DownstreamCongestionPanelView spillbackSummary={corridorState.spillbackSummary} />;
};

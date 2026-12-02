import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Gauge,
  Radio,
  ShieldCheck,
  XCircle,
  Zap,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import {
  CorridorGreenWaveSyncSummary,
  GreenWaveRecommendationStatus,
} from '../../types/traffic';

const REC_STATUS_STYLES: Record<GreenWaveRecommendationStatus, string> = {
  applied: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  pending: 'bg-[#EDF3F8] text-[#2B5B7A] border-[#C6D8E8]',
  rejected: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
  rejected_congestion: 'bg-[#FCEEED] text-[#B54338] border-[#F4C7C3]',
  pending_recovery: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  expired: 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]',
};

const REC_STATUS_LABELS: Record<GreenWaveRecommendationStatus, string> = {
  applied: 'Applied (Controller Confirmed)',
  pending: 'Pending Evaluation',
  rejected: 'Rejected (Safety / Policy)',
  rejected_congestion: 'Rejected (Downstream Congestion)',
  pending_recovery: 'Pending Capacity Recovery',
  expired: 'Expired',
};

export interface GreenWaveSyncPanelViewProps {
  greenWaveSync: CorridorGreenWaveSyncSummary | null | undefined;
  greenWaveEnabled: boolean;
  onToggleGreenWave?: (enabled: boolean) => void;
}

export const GreenWaveSyncPanelView: React.FC<GreenWaveSyncPanelViewProps> = ({
  greenWaveSync,
  greenWaveEnabled,
  onToggleGreenWave,
}) => {
  if (!greenWaveSync) {
    return (
      <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm text-xs text-[#858D84]">
        Stage 5.3 Green-Wave synchronization engine standing by. Enable Green-Wave Sync and step simulation to evaluate platoon arrivals.
      </div>
    );
  }

  const {
    activeRecommendations,
    recentRecommendations,
    totalApplied,
    totalRejected,
    totalRejectedCongestion = 0,
    totalPendingRecovery = 0,
    totalExpired,
    platoonVehiclesArrivedOnGreen,
    platoonVehiclesArrivedTotal,
    communicationHealthy,
    lastSyncSimSec,
  } = greenWaveSync;

  const greenArrivalPct =
    platoonVehiclesArrivedTotal > 0
      ? Math.round((platoonVehiclesArrivedOnGreen / platoonVehiclesArrivedTotal) * 100)
      : null;

  const statusPill = !greenWaveEnabled
    ? {
        label: 'Coordination Disabled',
        cls: 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]',
      }
    : !communicationHealthy
    ? {
        label: 'Comm Unavailable — Local Fallback',
        cls: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
      }
    : activeRecommendations.some((r) => r.appliedToController)
    ? {
        label: `Synchronizing (${activeRecommendations.filter((r) => r.appliedToController).length} Active Grant)`,
        cls: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
      }
    : {
        label: 'Armed — Monitoring Tracked Platoons',
        cls: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
      };

  const displayList = recentRecommendations.slice(0, 6);

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <Zap className="w-4 h-4 text-[#527C65]" />
              <span>Intelligent Green-Wave Synchronization</span>
            </h3>
            <span className={`px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${statusPill.cls}`}>
              {statusPill.label}
            </span>
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            Coordinates green arrival windows from verified platoon ETAs. Controllers independently validate every recommendation against emergency, starvation, spillback, and clearance rules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="px-2.5 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] font-mono text-[#292E2A]">
            Last Sync: <strong>{lastSyncSimSec !== null ? `T+${lastSyncSimSec}s` : 'None'}</strong>
          </span>
          {onToggleGreenWave && (
            <button
              type="button"
              onClick={() => onToggleGreenWave(!greenWaveEnabled)}
              className={`px-3 py-1 rounded-lg border font-semibold transition-colors ${
                greenWaveEnabled
                  ? 'bg-[#527C65] text-white border-[#527C65] hover:bg-[#416350]'
                  : 'bg-[#F7F7F2] text-[#292E2A] border-[#EAECE6] hover:bg-[#EAF3EB]'
              }`}
            >
              {greenWaveEnabled ? 'Sync Enabled' : 'Enable Sync'}
            </button>
          )}
        </div>
      </div>

      {/* Summary Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-xs">
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Active Grants</div>
          <div className="text-lg font-black font-mono text-[#527C65] mt-0.5">
            {activeRecommendations.filter((r) => r.appliedToController).length}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Applied Total</div>
          <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">{totalApplied}</div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Rejected (Safety)</div>
          <div className={`text-lg font-black font-mono mt-0.5 ${totalRejected > 0 ? 'text-[#D96A60]' : 'text-[#292E2A]'}`}>
            {totalRejected}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Congestion Hold</div>
          <div className={`text-lg font-black font-mono mt-0.5 ${totalRejectedCongestion + totalPendingRecovery > 0 ? 'text-[#B88322]' : 'text-[#292E2A]'}`}>
            {totalRejectedCongestion + totalPendingRecovery}
            <span className="text-[10px] font-normal text-[#858D84] ml-1">
              ({totalRejectedCongestion} rej / {totalPendingRecovery} rec)
            </span>
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Expired</div>
          <div className="text-lg font-black font-mono text-[#858D84] mt-0.5">{totalExpired}</div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Arrived on Green</div>
          <div className="text-lg font-black font-mono text-[#527C65] mt-0.5">
            {greenArrivalPct !== null ? `${greenArrivalPct}%` : '—'}
            <span className="text-[10px] font-normal text-[#858D84] ml-1">
              ({platoonVehiclesArrivedOnGreen}/{platoonVehiclesArrivedTotal})
            </span>
          </div>
        </div>
      </div>

      {/* Recommendations Lifecycle Feed */}
      {displayList.length === 0 ? (
        <div className="p-4 rounded-xl bg-[#F7F7F2] border border-[#EAECE6] text-xs text-[#697268] flex flex-wrap items-center justify-between gap-2">
          <span>
            {greenWaveEnabled
              ? 'No green-wave recommendations evaluated yet. Waiting for qualifying tracked platoons within lookahead horizon.'
              : 'Green-Wave Synchronization is disabled. All intersections optimize independently under local strategies.'}
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#527C65]">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Safety Interlocks Primary</span>
          </span>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-[#858D84]">
            <span className="flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-[#527C65]" />
              <span>Coordination Advisories vs Controller Confirmations</span>
            </span>
            <span className="font-normal normal-case text-[#697268]">
              Recommendations apply only when controller confirmation succeeds
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            {displayList.map((rec) => {
              const Icon =
                rec.status === 'applied' && rec.appliedToController
                  ? CheckCircle2
                  : rec.status === 'rejected' || rec.status === 'rejected_congestion'
                  ? XCircle
                  : rec.status === 'pending_recovery'
                  ? AlertTriangle
                  : rec.status === 'expired'
                  ? Clock
                  : AlertTriangle;

              const label =
                rec.status === 'applied' && !rec.appliedToController
                  ? REC_STATUS_LABELS.pending
                  : REC_STATUS_LABELS[rec.status];

              return (
                <div
                  key={rec.recommendationId}
                  className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-mono font-bold text-[#292E2A]">
                      <span>{rec.originIntersectionId}</span>
                      <ArrowRight className="w-3 h-3 text-[#527C65]" />
                      <span>{rec.targetIntersectionId}</span>
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white border border-[#EAECE6] uppercase">
                        {rec.direction} · {rec.targetPhase}
                      </span>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                        REC_STATUS_STYLES[rec.status]
                      }`}
                    >
                      <Icon className="w-3 h-3" />
                      <span>{label}</span>
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-[11px] font-mono pt-1 border-t border-[#EAECE6]">
                    <div>
                      <div className="text-[10px] font-sans text-[#858D84]">Platoon ETA</div>
                      <div className="font-bold text-[#292E2A]">T+{rec.expectedArrivalSecond}s</div>
                    </div>
                    <div>
                      <div className="text-[10px] font-sans text-[#858D84]">Green Window</div>
                      <div className="font-bold text-[#527C65]">
                        T+{rec.recommendedGreenStartSec}..{rec.recommendedGreenEndSec}s ({rec.recommendedGreenDurationSec}s)
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] font-sans text-[#858D84] inline-flex items-center gap-1">
                        <Gauge className="w-2.5 h-2.5" />
                        <span>Confidence</span>
                      </div>
                      <div className="font-bold text-[#292E2A]">
                        {rec.confidenceLevel.toUpperCase()} ({Math.round(rec.confidenceScore * 100)}%)
                      </div>
                    </div>
                  </div>

                  <div className="text-[11px] text-[#697268] bg-white border border-[#EAECE6] rounded-lg px-2.5 py-1.5 leading-snug">
                    <strong className="text-[#292E2A]">
                      {rec.appliedToController ? 'Controller Confirmed:' : 'Advisory Status:'}
                    </strong>{' '}
                    {rec.statusReason}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export const GreenWaveSyncPanel: React.FC = () => {
  const { corridorState, setGreenWaveEnabled } = useTraffic();
  return (
    <GreenWaveSyncPanelView
      greenWaveSync={corridorState.greenWaveSync}
      greenWaveEnabled={corridorState.greenWaveEnabled}
      onToggleGreenWave={setGreenWaveEnabled}
    />
  );
};

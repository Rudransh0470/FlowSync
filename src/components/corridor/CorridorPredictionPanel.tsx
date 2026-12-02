import React from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Clock,
  Radio,
  Server,
  ShieldAlert,
  TrendingUp,
  WifiOff,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import {
  AdvancedCorridorPredictionSnapshot,
  AdvancedIntersectionPrediction,
  CorridorCongestionTrend,
  ForecastRiskLevel,
  SpillbackRiskLevel,
  TelemetryFreshnessStatus,
} from '../../types/traffic';

const CONGESTION_BADGE_STYLES: Record<ForecastRiskLevel, string> = {
  LOW: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  MEDIUM: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  HIGH: 'bg-[#FDF0E6] text-[#C46B1E] border-[#F3CFAA]',
  CRITICAL: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
};

const SPILLBACK_BADGE_STYLES: Record<SpillbackRiskLevel, string> = {
  NONE: 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]',
  UNKNOWN: 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]',
  ELEVATED: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  HIGH: 'bg-[#FDF0E6] text-[#C46B1E] border-[#F3CFAA]',
  CRITICAL: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
};

const TELEMETRY_BADGE_STYLES: Record<TelemetryFreshnessStatus, { label: string; cls: string }> = {
  fresh: { label: 'Fresh', cls: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]' },
  stale: { label: 'Stale', cls: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]' },
  missing: { label: 'Missing', cls: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]' },
};

const NODE_TITLES: Record<string, string> = {
  'int-01': 'INT-01 · Main St & 1st Ave',
  'int-02': 'INT-02 · Main St & Metro',
  'int-03': 'INT-03 · Main St & 2nd Ave',
};

function renderTrendBadge(trend: CorridorCongestionTrend) {
  if (trend === 'increasing') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#D96A60]">
        <ArrowUpRight className="w-3.5 h-3.5" />
        <span>Increasing</span>
      </span>
    );
  }
  if (trend === 'decreasing') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#527C65]">
        <ArrowDownRight className="w-3.5 h-3.5" />
        <span>Decreasing</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#858D84]">
      <ArrowRight className="w-3.5 h-3.5" />
      <span>Stable</span>
    </span>
  );
}

function formatDelta(delta: number): string {
  if (delta > 0) return `+${delta}`;
  return String(delta);
}

export interface CorridorPredictionPanelViewProps {
  prediction: AdvancedCorridorPredictionSnapshot | null | undefined;
}

export const CorridorPredictionPanelView: React.FC<CorridorPredictionPanelViewProps> = ({
  prediction,
}) => {
  if (!prediction) {
    return (
      <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm text-xs text-[#858D84]">
        Stage 7.1 Advanced Corridor Prediction initializing. Step the simulation to collect rolling telemetry.
      </div>
    );
  }

  const orderedIds = ['int-01', 'int-02', 'int-03'];
  const nodeList: AdvancedIntersectionPrediction[] = orderedIds
    .map((id) => prediction.nodePredictions[id])
    .filter((p): p is AdvancedIntersectionPrediction => Boolean(p));

  const syncPill =
    prediction.syncStatus === 'synced'
      ? {
          label: 'Backend Synced',
          cls: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
          icon: <Server className="w-3 h-3" />,
        }
      : prediction.syncStatus === 'offline'
      ? {
          label: 'Backend Offline — Local Fallback Active',
          cls: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
          icon: <WifiOff className="w-3 h-3" />,
        }
      : {
          label: 'Local Deterministic Forecast Active',
          cls: 'bg-[#F7F7F2] text-[#292E2A] border-[#EAECE6]',
          icon: <Radio className="w-3 h-3" />,
        };

  const hasStaleOrMissing = prediction.staleNodeIds.length > 0 || prediction.missingNodeIds.length > 0;

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#527C65]" />
              <span>Advanced Corridor Congestion Prediction</span>
            </h3>
            <span
              className={`px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${CONGESTION_BADGE_STYLES[prediction.corridorCongestionLevel]}`}
            >
              Corridor {prediction.corridorCongestionLevel}
            </span>
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${syncPill.cls}`}
            >
              {syncPill.icon}
              <span>{syncPill.label}</span>
            </span>
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            Stage 7.1 deterministic multi-horizon forecast (30s / 60s / 120s) combining rolling queue slopes, platoons, green-wave progression, and downstream spillback — advisory only.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] font-mono text-[#292E2A]">
            <Clock className="w-3 h-3 text-[#858D84]" />
            <span>
              Updated: <strong>T+{prediction.simulationSecond}s</strong>
              {prediction.lastBackendSyncSimSec !== null
                ? ` · Sync: T+${prediction.lastBackendSyncSimSec}s`
                : ''}
            </span>
          </span>
          <span
            className={`px-2.5 py-1 rounded-lg border font-semibold ${
              hasStaleOrMissing
                ? 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]'
                : 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]'
            }`}
          >
            {hasStaleOrMissing
              ? `Degraded Telemetry (${prediction.staleNodeIds.length} stale / ${prediction.missingNodeIds.length} missing)`
              : 'All Node Telemetry Fresh'}
          </span>
        </div>
      </div>

      {/* Corridor Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-xs">
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
            Corridor Queue Now
          </div>
          <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">
            {prediction.totalCurrentQueue} <span className="text-xs font-normal text-[#858D84]">veh</span>
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
            30s / 60s / 120s Total
          </div>
          <div className="text-[13px] font-black font-mono text-[#292E2A] mt-1">
            {prediction.predictedTotalQueue30s} · {prediction.predictedTotalQueue60s} · {prediction.predictedTotalQueue120s}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
            Corridor Trend
          </div>
          <div className="mt-1.5">{renderTrendBadge(prediction.corridorTrend)}</div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
            Spillback Risk
          </div>
          <div className="mt-1">
            <span
              className={`inline-block px-2 py-0.5 rounded-full border text-[11px] font-bold ${SPILLBACK_BADGE_STYLES[prediction.corridorSpillbackRisk]}`}
            >
              {prediction.corridorSpillbackRisk}
            </span>
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
            Mean Confidence
          </div>
          <div className="text-lg font-black font-mono text-[#527C65] mt-0.5">
            {Math.round(prediction.averageConfidence * 100)}%
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
            Highest Risk Node
          </div>
          <div className="text-xs font-mono font-bold text-[#292E2A] mt-1.5 uppercase">
            {prediction.highestRiskIntersectionId ?? 'None'}
          </div>
        </div>
      </div>

      {/* Three Intersection Prediction Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {nodeList.map((node) => {
          const telemBadge = TELEMETRY_BADGE_STYLES[node.telemetryStatus];
          const confPct = Math.round(node.confidence * 100);
          return (
            <div
              key={node.intersectionId}
              className="p-4 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-3 flex flex-col justify-between"
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-bold text-[#292E2A]">
                    {NODE_TITLES[node.intersectionId] ?? node.intersectionId.toUpperCase()}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${CONGESTION_BADGE_STYLES[node.predictedCongestionLevel]}`}>
                      {node.predictedCongestionLevel}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${telemBadge.cls}`}>
                      {telemBadge.label}
                      {node.telemetryAgeSec !== null && node.telemetryStatus === 'stale'
                        ? ` (${node.telemetryAgeSec}s)`
                        : ''}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs">
                  <div>
                    <span className="text-[#858D84]">Queue: </span>
                    <strong className="font-mono text-[#292E2A]">{node.currentQueueLength} veh</strong>
                    <span className="text-[#858D84] ml-1.5">({node.currentDensityPct}% dens)</span>
                  </div>
                  {renderTrendBadge(node.congestionTrend)}
                </div>

                {/* 30s / 60s / 120s Horizons */}
                <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                  {([30, 60, 120] as const).map((h) => {
                    const hf = node.horizons[h];
                    return (
                      <div
                        key={h}
                        className="p-2 rounded-lg bg-white border border-[#EAECE6] text-center space-y-0.5"
                      >
                        <div className="text-[10px] font-semibold text-[#858D84]">T+{h}s</div>
                        <div className="font-mono font-bold text-[#292E2A]">
                          {hf.predictedQueueLength} veh
                        </div>
                        <div
                          className={`text-[10px] font-mono font-semibold ${
                            hf.queueChangeFromCurrent > 0
                              ? 'text-[#D96A60]'
                              : hf.queueChangeFromCurrent < 0
                              ? 'text-[#527C65]'
                              : 'text-[#858D84]'
                          }`}
                        >
                          ({formatDelta(hf.queueChangeFromCurrent)})
                        </div>
                        <div className={`text-[9px] font-bold uppercase px-1 py-0.5 rounded border ${CONGESTION_BADGE_STYLES[hf.predictedCongestionLevel]}`}>
                          {hf.predictedCongestionLevel}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Demand vs Capacity, Wait Time, Spillback */}
                <div className="grid grid-cols-2 gap-1.5 text-[11px] pt-1">
                  <div className="p-2 rounded-lg bg-white border border-[#EAECE6]">
                    <div className="text-[10px] text-[#858D84]">Demand / Capacity</div>
                    <div className="font-mono font-bold text-[#292E2A]">
                      {node.estimatedDemandPerMin} / {node.estimatedDischargeCapacityPerMin}{' '}
                      <span className="text-[10px] font-normal text-[#858D84]">veh/m</span>
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-white border border-[#EAECE6]">
                    <div className="text-[10px] text-[#858D84]">Pred Wait (60s)</div>
                    <div className="font-mono font-bold text-[#292E2A]">
                      {node.predictedWaitTimeSec}s{' '}
                      <span className="text-[10px] font-normal text-[#858D84]">
                        (now {node.currentAverageWaitSec}s)
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Footer: Spillback warning, Confidence bar, Context flags */}
              <div className="space-y-2 pt-2 border-t border-[#EAECE6]">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1 text-[#858D84]">
                    {node.predictedSpillbackRisk === 'CRITICAL' || node.predictedSpillbackRisk === 'HIGH' ? (
                      <AlertOctagon className="w-3.5 h-3.5 text-[#D96A60]" />
                    ) : node.predictedSpillbackRisk === 'ELEVATED' ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-[#B88322]" />
                    ) : (
                      <ShieldAlert className="w-3.5 h-3.5 text-[#858D84]" />
                    )}
                    <span>Spillback:</span>
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${SPILLBACK_BADGE_STYLES[node.predictedSpillbackRisk]}`}
                  >
                    {node.predictedSpillbackRisk}
                  </span>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-[#858D84] inline-flex items-center gap-1">
                      <Activity className="w-3 h-3" />
                      <span>Confidence ({node.windowSamples}s samples)</span>
                    </span>
                    <span className="font-mono font-bold text-[#292E2A]">{confPct}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#EAECE6] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#527C65] transition-all"
                      style={{ width: `${Math.min(100, Math.max(0, confPct))}%` }}
                    />
                  </div>
                </div>

                {(node.inboundPlatoonVehicles > 0 ||
                  node.greenWaveBoostActive ||
                  node.spillbackThrottleActive ||
                  node.emergencyPreemptionActive) && (
                  <div className="flex flex-wrap gap-1 text-[10px]">
                    {node.inboundPlatoonVehicles > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-white border border-[#EAECE6] text-[#292E2A]">
                        Platoon +{node.inboundPlatoonVehicles}
                      </span>
                    )}
                    {node.greenWaveBoostActive && (
                      <span className="px-1.5 py-0.5 rounded bg-[#EAF3EB] border border-[#CDE3D2] text-[#527C65]">
                        Green-Wave
                      </span>
                    )}
                    {node.spillbackThrottleActive && (
                      <span className="px-1.5 py-0.5 rounded bg-[#FCEEED] border border-[#F4C7C3] text-[#D96A60]">
                        Spillback Throttle
                      </span>
                    )}
                    {node.emergencyPreemptionActive && (
                      <span className="px-1.5 py-0.5 rounded bg-[#FCEEED] border border-[#F4C7C3] text-[#D96A60]">
                        Emergency Active
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const CorridorPredictionPanel: React.FC = () => {
  const { corridorState } = useTraffic();
  return <CorridorPredictionPanelView prediction={corridorState.advancedPrediction} />;
};

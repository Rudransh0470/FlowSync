import React from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  Radio,
  Server,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import {
  AnomalyLifecycleStatus,
  AnomalySeverity,
  CorridorAnomalySnapshot,
} from '../../types/traffic';

const SEVERITY_BADGE_STYLES: Record<AnomalySeverity, string> = {
  LOW: 'bg-[#F7F7F2] text-[#292E2A] border-[#EAECE6]',
  MEDIUM: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  HIGH: 'bg-[#FDF0E6] text-[#C46B1E] border-[#F3CFAA]',
  CRITICAL: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
};

const LIFECYCLE_BADGE_STYLES: Record<AnomalyLifecycleStatus, string> = {
  DETECTED: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  ACTIVE: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
  RESOLVING: 'bg-[#EDF3F8] text-[#2B5B7A] border-[#C6D8E8]',
  RESOLVED: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
};

export interface CorridorAnomalyPanelViewProps {
  snapshot: CorridorAnomalySnapshot | null | undefined;
}

export const CorridorAnomalyPanelView: React.FC<CorridorAnomalyPanelViewProps> = ({
  snapshot,
}) => {
  if (!snapshot) {
    return (
      <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm text-xs text-[#858D84]">
        Stage 7.2 Intelligent Traffic Anomaly Monitor standing by. Step the simulation to establish baselines.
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
          label: 'Local Detector Active',
          cls: 'bg-[#F7F7F2] text-[#292E2A] border-[#EAECE6]',
          icon: <Radio className="w-3 h-3" />,
        };

  const hasActive = snapshot.activeCount > 0;

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              {hasActive ? (
                <AlertOctagon className="w-4 h-4 text-[#D96A60]" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-[#527C65]" />
              )}
              <span>Intelligent Traffic Anomaly Monitor</span>
            </h3>
            <span
              className={`px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${
                hasActive
                  ? 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]'
                  : 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]'
              }`}
            >
              {hasActive ? `${snapshot.activeCount} Active Anomal${snapshot.activeCount === 1 ? 'y' : 'ies'}` : 'Nominal — No Active Anomalies'}
            </span>
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${syncBadge.cls}`}
            >
              {syncBadge.icon}
              <span>{syncBadge.label}</span>
            </span>
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            Stage 7.2 baseline-aware anomaly monitor (EMA + hysteresis lifecycle + cooldowns + emergency/green-wave false-positive suppression) — advisory only.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="px-2.5 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] font-mono text-[#292E2A]">
            Clock: <strong>T+{snapshot.simulationSecond}s</strong>
            {snapshot.lastBackendSyncSimSec !== null ? ` · Sync: T+${snapshot.lastBackendSyncSimSec}s` : ''}
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] font-mono text-[#858D84]">
            FP Suppressed: <strong className="text-[#292E2A]">{snapshot.suppressedFalsePositivesCount}</strong>
          </span>
        </div>
      </div>

      {/* Severity Distribution Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Critical</div>
          <div className="text-lg font-black font-mono text-[#D96A60] mt-0.5">
            {snapshot.severityDistribution.CRITICAL}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">High</div>
          <div className="text-lg font-black font-mono text-[#C46B1E] mt-0.5">
            {snapshot.severityDistribution.HIGH}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Medium</div>
          <div className="text-lg font-black font-mono text-[#B88322] mt-0.5">
            {snapshot.severityDistribution.MEDIUM}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Low</div>
          <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">
            {snapshot.severityDistribution.LOW}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Corridor Events</div>
          <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">
            {snapshot.corridorEvents.length}
          </div>
        </div>
      </div>

      {/* Correlated Corridor Events */}
      {snapshot.corridorEvents.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#292E2A] flex items-center gap-1.5">
            <GitBranch className="w-3.5 h-3.5 text-[#D96A60]" />
            <span>Correlated Corridor-Level Anomalies</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {snapshot.corridorEvents.map((cevt) => (
              <div
                key={cevt.corridorEventId}
                className="p-3 rounded-xl bg-[#FCEEED]/40 border border-[#F4C7C3] space-y-1 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-bold text-[#292E2A] text-[11px]">
                    {cevt.pattern}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${SEVERITY_BADGE_STYLES[cevt.severity]}`}>
                      {cevt.severity}
                    </span>
                    <span className="text-[10px] font-mono text-[#858D84]">
                      {Math.round(cevt.confidence * 100)}% conf
                    </span>
                  </div>
                </div>
                <div className="text-[11px] text-[#292E2A]">{cevt.explanation}</div>
                <div className="text-[10px] font-mono text-[#858D84]">
                  Nodes: {cevt.affectedIntersectionIds.map((id) => id.toUpperCase()).join(' -> ')} · Detected T+{cevt.detectedAtSimSec}s
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Active Node Anomalies */}
      {snapshot.activeAnomalies.length > 0 ? (
        <div className="space-y-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#292E2A] flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-[#B88322]" />
            <span>Active Intersection Anomalies</span>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            {snapshot.activeAnomalies.slice(0, 6).map((anom) => (
              <div
                key={anom.anomalyId}
                className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded bg-white border border-[#EAECE6] font-mono font-bold text-[10px] text-[#292E2A] uppercase">
                      {anom.intersectionId}
                    </span>
                    <span className="font-mono font-bold text-[#292E2A] text-[11px]">
                      {anom.category}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${SEVERITY_BADGE_STYLES[anom.severity]}`}>
                      {anom.severity}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${LIFECYCLE_BADGE_STYLES[anom.lifecycleStatus]}`}>
                      {anom.lifecycleStatus}
                    </span>
                  </div>
                </div>

                <p className="text-[11px] text-[#292E2A]">{anom.explanation}</p>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#EAECE6] text-[10px] font-mono text-[#858D84]">
                  <span>
                    Measured <strong className="text-[#292E2A]">{anom.measuredValue} {anom.unit}</strong> vs Baseline{' '}
                    <strong className="text-[#292E2A]">{anom.expectedValue} {anom.unit}</strong> (Δ {anom.deviationMagnitude})
                  </span>
                  <span>
                    Conf {Math.round(anom.confidence * 100)}% · T+{anom.detectedAtSimSec}s
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] flex items-center gap-2 text-xs text-[#527C65]">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>
            All three corridor intersections are operating within expected adaptive baselines. Normal rush-hour loads, emergency holds, and coordinated platoons remain suppressed from false alarms.
          </span>
        </div>
      )}

      {/* Compact Recent Resolved History */}
      {snapshot.recentHistory.length > 0 && (
        <div className="pt-2 border-t border-[#EAECE6] space-y-1.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-[#858D84]">
            Recently Resolved Anomalies ({snapshot.recentHistory.length})
          </div>
          <div className="flex flex-wrap gap-1.5 text-[10px]">
            {snapshot.recentHistory.slice(0, 4).map((hist) => (
              <span
                key={hist.anomalyId}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] font-mono text-[#292E2A]"
              >
                <span className="uppercase font-bold">{hist.intersectionId}</span>
                <span>{hist.category}</span>
                <span className="text-[#527C65]">
                  (T+{hist.detectedAtSimSec}s→T+{hist.resolvedAtSimSec ?? hist.lastUpdatedSimSec}s)
                </span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export const CorridorAnomalyPanel: React.FC = () => {
  const { corridorState } = useTraffic();
  return <CorridorAnomalyPanelView snapshot={corridorState.anomalySnapshot} />;
};

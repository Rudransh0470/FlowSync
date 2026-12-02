import React from 'react';
import { Activity, AlertTriangle, CheckCircle2, Radio, Send, ShieldCheck, WifiOff } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import {
  CORRIDOR_BROADCAST_TARGET,
  CorridorCommunicationSnapshot,
  NodeConnectivityStatus,
} from '../../types/traffic';

const STATUS_BADGE_CLASSES: Record<NodeConnectivityStatus, string> = {
  connected: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  degraded: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  offline: 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]',
};

const STATUS_LABELS: Record<NodeConnectivityStatus, string> = {
  connected: 'Connected',
  degraded: 'Degraded',
  offline: 'Standby / Offline',
};

export interface CorridorCommunicationPanelViewProps {
  communication: CorridorCommunicationSnapshot | null | undefined;
  intersectionIds: string[];
}

export const CorridorCommunicationPanelView: React.FC<CorridorCommunicationPanelViewProps> = ({
  communication,
  intersectionIds,
}) => {
  if (!communication) {
    return (
      <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm text-xs text-[#858D84]">
        Corridor communication service initializing. Step or start simulation to begin structured telemetry exchange.
      </div>
    );
  }

  const { metrics, connectedIntersectionIds, recentMessages } = communication;
  const totalNodes = Math.max(intersectionIds.length, Object.keys(metrics.nodeHealth).length);
  const connectedCount = connectedIntersectionIds.length;
  const latestFeed = [...recentMessages].reverse().slice(0, 5);

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-4">
      {/* Header & Overall Transport Status */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#527C65]" />
              <span>Corridor Communication Bus</span>
            </h3>
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${
                !metrics.serviceAvailable
                  ? 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]'
                  : connectedCount === totalNodes && totalNodes > 0
                  ? 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]'
                  : connectedCount > 0
                  ? 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]'
                  : 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]'
              }`}
            >
              {metrics.serviceAvailable ? (
                connectedCount > 0 ? (
                  <CheckCircle2 className="w-3 h-3" />
                ) : (
                  <Activity className="w-3 h-3" />
                )
              ) : (
                <WifiOff className="w-3 h-3" />
              )}
              <span>
                {!metrics.serviceAvailable
                  ? 'Transport Unavailable (Simulation Normal)'
                  : `${connectedCount}/${totalNodes} Intersections Connected`}
              </span>
            </span>
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            Structured simulation-time exchange (`v{communication.schemaVersion}`) — informational telemetry only; signal control and safety gates remain autonomous.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="px-2.5 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] font-mono text-[#292E2A]">
            Last Comm:{' '}
            <strong>
              {metrics.lastSuccessfulCommSimSec !== null
                ? `T+${metrics.lastSuccessfulCommSimSec}s`
                : 'None yet'}
            </strong>
          </span>
        </div>
      </div>

      {!metrics.serviceAvailable && (
        <div className="p-3 rounded-xl bg-[#FCEEED] border border-[#F4C7C3] flex items-start gap-2 text-xs text-[#D96A60]">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Communication Bus Unavailable:</span>{' '}
            {metrics.lastError ?? 'Transport disabled'}. Traffic intersections continue running safely on local deterministic rules.
          </div>
        </div>
      )}

      {/* Delivery & Validation Metrics Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Published</div>
          <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">{metrics.messagesPublished}</div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Delivered</div>
          <div className="text-lg font-black font-mono text-[#527C65] mt-0.5">{metrics.messagesDelivered}</div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Rejected</div>
          <div
            className={`text-lg font-black font-mono mt-0.5 ${
              metrics.messagesRejected > 0 ? 'text-[#D96A60]' : 'text-[#292E2A]'
            }`}
          >
            {metrics.messagesRejected}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Stale</div>
          <div
            className={`text-lg font-black font-mono mt-0.5 ${
              metrics.staleMessages > 0 ? 'text-[#B88322]' : 'text-[#292E2A]'
            }`}
          >
            {metrics.staleMessages}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Duplicates</div>
          <div
            className={`text-lg font-black font-mono mt-0.5 ${
              metrics.duplicateMessages > 0 ? 'text-[#B88322]' : 'text-[#292E2A]'
            }`}
          >
            {metrics.duplicateMessages}
          </div>
        </div>
      </div>

      {/* Per-Intersection Communication Health */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {intersectionIds.map((id) => {
          const health = metrics.nodeHealth[id];
          if (!health) return null;
          return (
            <div key={id} className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-bold text-[#292E2A]">{id}</span>
                <span
                  className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                    STATUS_BADGE_CLASSES[health.status]
                  }`}
                >
                  {STATUS_LABELS[health.status]}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-y-1 text-[11px] font-mono text-[#697268]">
                <span>Seq #{health.lastSequenceNumber}</span>
                <span className="text-right">
                  {health.lastPublishedSimSec !== null ? `T+${health.lastPublishedSimSec}s` : '—'}
                </span>
                <span>Tx: {health.messagesPublished}</span>
                <span className="text-right">Rx: {health.messagesDelivered}</span>
                <span>Rejected: {health.messagesRejected}</span>
                <span className="text-right">Stale: {health.staleMessages}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Compact Recent Message Log */}
      {latestFeed.length > 0 && (
        <div className="pt-2 border-t border-[#EAECE6] space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#858D84]">
            <span className="flex items-center gap-1.5">
              <Send className="w-3 h-3 text-[#527C65]" />
              <span>Recent Bounded Message Log</span>
            </span>
            <span className="inline-flex items-center gap-1 font-normal normal-case text-[#527C65]">
              <ShieldCheck className="w-3 h-3" />
              <span>Read-Only Telemetry</span>
            </span>
          </div>
          <div className="space-y-1">
            {latestFeed.map((receipt) => {
              const m = receipt.message;
              const destLabel =
                m.destination === CORRIDOR_BROADCAST_TARGET
                  ? 'ALL_PEERS'
                  : m.destination;
              return (
                <div
                  key={`${m.messageId}-${receipt.accepted ? 'ok' : receipt.rejectionReason}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#F7F7F2] border border-[#EAECE6] text-[11px] font-mono"
                >
                  <div className="flex flex-wrap items-center gap-2 text-[#292E2A]">
                    <span className="text-[#858D84]">T+{m.simulationSecond}s</span>
                    <span className="font-bold">{m.messageType}</span>
                    <span>
                      {m.sourceIntersectionId} → {destLabel}
                    </span>
                    <span className="text-[#858D84]">#{m.sequenceNumber}</span>
                  </div>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      receipt.accepted
                        ? 'bg-[#EAF3EB] text-[#527C65]'
                        : 'bg-[#FCEEED] text-[#D96A60]'
                    }`}
                  >
                    {receipt.accepted
                      ? `Delivered (${receipt.deliveredTo.length})`
                      : `Rejected: ${receipt.rejectionReason}`}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export const CorridorCommunicationPanel: React.FC = () => {
  const { corridorState } = useTraffic();
  const intersectionIds = corridorState.intersections.map((n) => n.id);

  return (
    <CorridorCommunicationPanelView
      communication={corridorState.communication}
      intersectionIds={intersectionIds}
    />
  );
};

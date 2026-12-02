import React, { useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Clock,
  Flame,
  Navigation,
  Radio,
  Send,
  Server,
  Shield,
  Siren,
  Truck,
  WifiOff,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import {
  BackendEmergencyStatusSnapshot,
  BackendEmergencySyncStatus,
  CorridorEmergencyPrioritySnapshot,
  CorridorEmergencyTrackingSnapshot,
  Direction,
  EmergencyPriorityLifecycleStatus,
  EmergencyTrackingStatus,
  EmergencyVehicleCategory,
  OperatorEmergencyDispatchResult,
  OperatorEmergencyRequestInput,
} from '../../types/traffic';

const CATEGORY_LABELS: Record<EmergencyVehicleCategory, string> = {
  ambulance: 'Ambulance',
  fire_truck: 'Fire Truck',
  police: 'Police Vehicle',
};

const CATEGORY_STYLES: Record<EmergencyVehicleCategory, string> = {
  ambulance: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
  fire_truck: 'bg-[#FDF0E6] text-[#C86428] border-[#F3CFAA]',
  police: 'bg-[#EDF3F8] text-[#2B5B7A] border-[#C6D8E8]',
};

const STATUS_STYLES: Record<EmergencyTrackingStatus, string> = {
  detected: 'bg-[#EDF3F8] text-[#2B5B7A] border-[#C6D8E8]',
  approaching: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
  in_transit: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  arrived: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  cleared: 'bg-[#F7F7F2] text-[#527C65] border-[#CDE3D2]',
  expired: 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]',
};

const STATUS_LABELS: Record<EmergencyTrackingStatus, string> = {
  detected: 'Detected',
  approaching: 'Approaching',
  in_transit: 'In Transit',
  arrived: 'Arrived',
  cleared: 'Cleared',
  expired: 'Expired',
};

const PRIORITY_STATUS_STYLES: Record<EmergencyPriorityLifecycleStatus, string> = {
  active: 'bg-[#EDF3F8] text-[#2B5B7A] border-[#C6D8E8]',
  preparing: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  serving: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
  passed: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  completed: 'bg-[#F7F7F2] text-[#527C65] border-[#CDE3D2]',
  released_timeout: 'bg-[#FAF3E8] text-[#858D84] border-[#F2DFBE]',
  rejected: 'bg-[#FCEEED] text-[#B54338] border-[#F4C7C3]',
};

const SYNC_STATUS_PILLS: Record<
  BackendEmergencySyncStatus,
  { label: string; cls: string }
> = {
  synced: {
    label: 'Backend Synced',
    cls: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  },
  syncing: {
    label: 'Syncing with Backend...',
    cls: 'bg-[#EDF3F8] text-[#2B5B7A] border-[#C6D8E8]',
  },
  fallback_local: {
    label: 'Local Fallback Active (Authoritative)',
    cls: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  },
  offline: {
    label: 'Backend Offline — Local Fallback Active',
    cls: 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]',
  },
};

export interface EmergencyTrackingPanelViewProps {
  emergencyTracking: CorridorEmergencyTrackingSnapshot | null | undefined;
  emergencyPriority?: CorridorEmergencyPrioritySnapshot | null;
  backendEmergencySync?: BackendEmergencyStatusSnapshot | null;
  intersectionIds?: string[];
  onDispatchOperatorEmergency?: (input: OperatorEmergencyRequestInput) => OperatorEmergencyDispatchResult;
}

export const EmergencyTrackingPanelView: React.FC<EmergencyTrackingPanelViewProps> = ({
  emergencyTracking,
  emergencyPriority,
  backendEmergencySync,
  intersectionIds = ['int-01', 'int-02', 'int-03'],
  onDispatchOperatorEmergency,
}) => {
  const [opCategory, setOpCategory] = useState<EmergencyVehicleCategory>('ambulance');
  const [opIntersection, setOpIntersection] = useState<string>(intersectionIds[0] ?? 'int-01');
  const [opDirection, setOpDirection] = useState<Direction>('south');
  const [opVehicleId, setOpVehicleId] = useState<string>('');
  const [dispatchFeedback, setDispatchFeedback] = useState<OperatorEmergencyDispatchResult | null>(null);

  if (!emergencyTracking) {
    return (
      <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm text-xs text-[#858D84]">
        Stage 6 Emergency Vehicle Tracking standing by. Step simulation to monitor corridor emergency telemetry.
      </div>
    );
  }

  const {
    simulationSecond,
    activeVehicles,
    recentVehicles,
    totalDetectedCount,
    totalArrivedCount,
    totalClearedCount,
    totalExpiredCount,
    rejectedUpdateCount,
  } = emergencyTracking;

  const displayVehicles = activeVehicles.length > 0 ? activeVehicles.slice(0, 6) : recentVehicles.slice(0, 4);
  const ambulanceCount = activeVehicles.filter((v) => v.category === 'ambulance').length;
  const fireCount = activeVehicles.filter((v) => v.category === 'fire_truck').length;
  const policeCount = activeVehicles.filter((v) => v.category === 'police').length;

  const syncMode: BackendEmergencySyncStatus = backendEmergencySync?.syncStatus ?? 'fallback_local';
  const syncPill = SYNC_STATUS_PILLS[syncMode];

  const completedOrExpiredHistory = (emergencyPriority?.recentRequests ?? [])
    .filter((r) => r.status === 'completed' || r.status === 'released_timeout' || r.status === 'rejected')
    .slice(0, 4);

  const handleOperatorSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onDispatchOperatorEmergency) return;
    const res = onDispatchOperatorEmergency({
      vehicleId: opVehicleId.trim() || undefined,
      category: opCategory,
      intersectionId: opIntersection,
      travelDirection: opDirection,
    });
    setDispatchFeedback(res);
    if (res.accepted) {
      setOpVehicleId('');
    }
  };

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-4">
      {/* Header & Sync Status */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <Siren className="w-4 h-4 text-[#D96A60]" />
              <span>Emergency Vehicle Detection &amp; Tracking</span>
            </h3>
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${
                activeVehicles.length > 0
                  ? 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]'
                  : 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]'
              }`}
            >
              <Activity className="w-3 h-3" />
              <span>
                {activeVehicles.length > 0
                  ? `${activeVehicles.length} Emergency Tracked`
                  : 'Standby — No Active Units'}
              </span>
            </span>
            <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${syncPill.cls}`}>
              {syncMode === 'synced' ? <Server className="w-3 h-3" /> : syncMode === 'offline' ? <WifiOff className="w-3 h-3" /> : <Radio className="w-3 h-3" />}
              <span>{syncPill.label}</span>
            </span>
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            Stage 6.3 Synchronized Emergency Corridor (`v1.0.0`) — FastAPI telemetry mirrored under frontend coordinator &amp; authoritative{' '}
            <code>safetyStateMachine</code> clearances.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="px-2.5 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] font-mono text-[#292E2A]">
            Clock: <strong>T+{simulationSecond}s</strong>
            {backendEmergencySync?.lastSyncSimSec !== null && backendEmergencySync?.lastSyncSimSec !== undefined
              ? ` · Last Sync: T+${backendEmergencySync.lastSyncSimSec}s`
              : ''}
          </span>
        </div>
      </div>

      {/* Summary Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-xs">
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Active Units</div>
          <div className={`text-lg font-black font-mono mt-0.5 ${activeVehicles.length > 0 ? 'text-[#D96A60]' : 'text-[#292E2A]'}`}>
            {activeVehicles.length}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Categories (Act)</div>
          <div className="text-[11px] font-mono font-bold text-[#292E2A] mt-1">
            Amb {ambulanceCount} · Fire {fireCount} · Pol {policeCount}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Total Detected</div>
          <div className="text-lg font-black font-mono text-[#292E2A] mt-0.5">{totalDetectedCount}</div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Arrived / Cleared</div>
          <div className="text-lg font-black font-mono text-[#527C65] mt-0.5">
            {totalArrivedCount} <span className="text-xs font-normal text-[#858D84]">/ {totalClearedCount}</span>
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Expired / Rejected</div>
          <div className="text-lg font-black font-mono text-[#858D84] mt-0.5">
            {totalExpiredCount} <span className="text-xs font-normal">/ {rejectedUpdateCount}</span>
          </div>
        </div>
        <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
          <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">Sync Guard</div>
          <div className="text-[11px] font-mono font-bold text-[#292E2A] mt-1">
            Stale {backendEmergencySync?.staleRejections ?? 0} · Dup {backendEmergencySync?.duplicateRejections ?? 0}
          </div>
        </div>
      </div>

      {/* Operator Validated Emergency Dispatch Bar */}
      {onDispatchOperatorEmergency && (
        <form
          onSubmit={handleOperatorSubmit}
          className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#292E2A]">
              Operator Emergency Priority Dispatch (Safety-Validated)
            </span>
            <span className="text-[10px] text-[#858D84]">
              Enforces route, epoch, duplicate &amp; Yellow/All-Red safety checks
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-center">
            <select
              aria-label="Emergency Category"
              value={opCategory}
              onChange={(e) => setOpCategory(e.target.value as EmergencyVehicleCategory)}
              className="px-2.5 py-1.5 rounded-lg bg-white border border-[#EAECE6] text-xs font-semibold text-[#292E2A]"
            >
              <option value="ambulance">Ambulance</option>
              <option value="fire_truck">Fire Truck</option>
              <option value="police">Police Vehicle</option>
            </select>
            <select
              aria-label="Target Intersection"
              value={opIntersection}
              onChange={(e) => setOpIntersection(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-white border border-[#EAECE6] text-xs font-semibold text-[#292E2A]"
            >
              {intersectionIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
            <select
              aria-label="Travel Direction"
              value={opDirection}
              onChange={(e) => setOpDirection(e.target.value as Direction)}
              className="px-2.5 py-1.5 rounded-lg bg-white border border-[#EAECE6] text-xs font-semibold text-[#292E2A]"
            >
              <option value="south">Southbound</option>
              <option value="north">Northbound</option>
              <option value="east">Eastbound</option>
              <option value="west">Westbound</option>
            </select>
            <input
              type="text"
              aria-label="Vehicle ID Optional"
              placeholder="Vehicle ID (auto if blank)"
              value={opVehicleId}
              onChange={(e) => setOpVehicleId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-white border border-[#EAECE6] text-xs font-mono text-[#292E2A]"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#527C65] hover:bg-[#416350] text-white text-xs font-semibold transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Dispatch Validated</span>
            </button>
          </div>
          {dispatchFeedback && (
            <div
              className={`px-2.5 py-1 rounded-lg border text-[11px] ${
                dispatchFeedback.accepted
                  ? 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]'
                  : 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]'
              }`}
            >
              {dispatchFeedback.reason}
            </div>
          )}
        </form>
      )}

      {/* Tracked Emergency Vehicle Cards */}
      {displayVehicles.length === 0 ? (
        <div className="p-4 rounded-xl bg-[#F7F7F2] border border-[#EAECE6] text-xs text-[#697268] flex flex-wrap items-center justify-between gap-2">
          <span>No emergency vehicles detected in corridor queues or transit links yet.</span>
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#527C65]">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>Tracker Ready</span>
          </span>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
          {displayVehicles.map((v) => {
            const CatIcon =
              v.category === 'ambulance'
                ? Siren
                : v.category === 'fire_truck'
                ? Flame
                : Shield;

            return (
              <div
                key={v.vehicleId}
                className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                        CATEGORY_STYLES[v.category]
                      }`}
                    >
                      <CatIcon className="w-3 h-3" />
                      <span>{CATEGORY_LABELS[v.category]}</span>
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold ${
                        v.categorySource === 'explicit'
                          ? 'border-[#CDE3D2] bg-[#EAF3EB] text-[#527C65]'
                          : 'border-[#EAECE6] bg-white text-[#858D84]'
                      }`}
                      title={
                        v.categorySource === 'explicit'
                          ? 'Explicit verified category metadata'
                          : 'Deterministic simulation fallback classification (not verified external sensor class)'
                      }
                    >
                      {v.categorySource === 'explicit' ? 'Explicit Class' : 'Inferred ID'}
                    </span>
                    <span className="font-mono font-bold text-[#292E2A]">{v.vehicleId}</span>
                  </div>

                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                      STATUS_STYLES[v.status]
                    }`}
                  >
                    {STATUS_LABELS[v.status]}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-1.5 border-t border-[#EAECE6] text-[11px] font-mono">
                  <div>
                    <div className="text-[10px] font-sans text-[#858D84] inline-flex items-center gap-1">
                      <Navigation className="w-2.5 h-2.5" />
                      <span>Route</span>
                    </div>
                    <div className="font-bold text-[#292E2A] flex items-center gap-1">
                      <span>{v.currentIntersectionId}</span>
                      <span className="text-[10px] uppercase text-[#527C65]">({v.travelDirection})</span>
                      {v.intendedNextIntersectionId && (
                        <>
                          <ArrowRight className="w-2.5 h-2.5 text-[#527C65]" />
                          <span>{v.intendedNextIntersectionId}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="text-[10px] font-sans text-[#858D84] inline-flex items-center gap-1">
                      <Clock className="w-2.5 h-2.5" />
                      <span>Timestamps</span>
                    </div>
                    <div className="font-bold text-[#292E2A]">
                      Det T+{v.detectedAtSecond}s · Upd T+{v.lastUpdatedSecond}s
                    </div>
                  </div>

                  <div className="text-right">
                    <div className="text-[10px] font-sans text-[#858D84] inline-flex items-center gap-1">
                      <Truck className="w-2.5 h-2.5" />
                      <span>Arrival ETA</span>
                    </div>
                    <div className="font-bold text-[#527C65]">
                      {v.estimatedArrivalSecond !== null
                        ? `T+${v.estimatedArrivalSecond}s (${v.remainingTravelTimeSec ?? 0}s)`
                        : 'Pending'}
                    </div>
                  </div>
                </div>

                <div className="text-[11px] text-[#697268] bg-white border border-[#EAECE6] rounded-lg px-2.5 py-1">
                  {v.statusReason}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Priority Requests Lifecycle (Active & Completed / Expired) */}
      {emergencyPriority &&
        (emergencyPriority.activeRequests.length > 0 || emergencyPriority.recentRequests.length > 0) && (
          <div className="pt-2 border-t border-[#EAECE6] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#697268]">
              <span className="font-bold uppercase tracking-wider text-[#292E2A]">
                Stage 6.2 Controlled Corridor Priority Requests &amp; Recovery History
              </span>
              <span className="font-mono">
                Served: {emergencyPriority.totalServedCount} · Completed: {emergencyPriority.totalCompletedCount} · Timed Out: {emergencyPriority.totalTimedOutCount} · Rejected: {emergencyPriority.totalRejectedCount}
              </span>
            </div>

            {emergencyPriority.activeRequests.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                {emergencyPriority.activeRequests.slice(0, 4).map((req) => (
                  <div
                    key={req.requestId}
                    className="p-2.5 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-mono font-bold text-[#292E2A] truncate">
                        {req.targetIntersectionId} · {req.requestedAxis} · {req.vehicleId}
                      </div>
                      <div className="text-[10px] text-[#697268] truncate">{req.reason}</div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase shrink-0 ${
                        PRIORITY_STATUS_STYLES[req.status]
                      }`}
                    >
                      {req.status}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {completedOrExpiredHistory.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                {completedOrExpiredHistory.map((req) => (
                  <div
                    key={`hist-${req.requestId}`}
                    className="p-2 rounded-lg bg-[#F7F7F2] border border-[#EAECE6] flex items-center justify-between gap-2 text-[#697268]"
                  >
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-[#292E2A] truncate">
                        {req.targetIntersectionId} · {req.vehicleId}
                      </div>
                      <div className="text-[10px] truncate">{req.reason}</div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase shrink-0 ${
                        PRIORITY_STATUS_STYLES[req.status]
                      }`}
                    >
                      {req.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
    </div>
  );
};

export const EmergencyTrackingPanel: React.FC = () => {
  const { corridorState, submitOperatorEmergencyRequest } = useTraffic();
  return (
    <EmergencyTrackingPanelView
      emergencyTracking={corridorState.emergencyTracking}
      emergencyPriority={corridorState.emergencyPriority}
      backendEmergencySync={corridorState.backendEmergencySync}
      intersectionIds={corridorState.intersections.map((n) => n.id)}
      onDispatchOperatorEmergency={submitOperatorEmergencyRequest}
    />
  );
};

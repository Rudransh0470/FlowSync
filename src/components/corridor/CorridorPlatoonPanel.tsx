import React from 'react';
import { ArrowRight, Clock, Gauge, Layers, ShieldCheck, Siren, Users } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import {
  CorridorPlatoonSnapshot,
  PlatoonConfidenceLevel,
  PlatoonStatus,
} from '../../types/traffic';

const STATUS_STYLES: Record<PlatoonStatus, string> = {
  detected: 'bg-[#EDF3F8] text-[#2B5B7A] border-[#C6D8E8]',
  in_transit: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  approaching: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  arrived: 'bg-[#EAF3EB] text-[#416350] border-[#B7D7BF]',
  expired: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
};

const STATUS_LABELS: Record<PlatoonStatus, string> = {
  detected: 'Detected',
  in_transit: 'In Transit',
  approaching: 'Approaching',
  arrived: 'Arrived',
  expired: 'Expired',
};

const CONFIDENCE_STYLES: Record<PlatoonConfidenceLevel, string> = {
  high: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  medium: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  low: 'bg-[#FDF0E6] text-[#C46B1E] border-[#F3CFAA]',
  unavailable: 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]',
};

export interface CorridorPlatoonPanelViewProps {
  platoonSummary: CorridorPlatoonSnapshot | null | undefined;
}

export const CorridorPlatoonPanelView: React.FC<CorridorPlatoonPanelViewProps> = ({
  platoonSummary,
}) => {
  if (!platoonSummary) {
    return (
      <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm text-xs text-[#858D84]">
        Vehicle platoon tracking initializes as vehicles traverse corridor links.
      </div>
    );
  }

  const { activePlatoons, recentPlatoons, config } = platoonSummary;
  const completedHistory = recentPlatoons
    .filter((p) => p.status === 'arrived' || p.status === 'expired')
    .slice(0, 4);

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-4">
      {/* Header & Summary Counters */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#527C65]" />
              <span>Vehicle Platoon Monitoring</span>
            </h3>
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${
                activePlatoons.length > 0
                  ? 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]'
                  : 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]'
              }`}
            >
              <span>{activePlatoons.length} Active Platoon{activePlatoons.length === 1 ? '' : 's'}</span>
            </span>
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            Clusters &ge;{config.minPlatoonSize} vehicles within a {config.departureWindowSec}s window ({config.maxGapSec}s max gap) across corridor links. Observational tracking only.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
          <span className="px-2 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] text-[#292E2A]">
            Detected: <strong>{platoonSummary.totalDetectedCount}</strong>
          </span>
          <span className="px-2 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] text-[#527C65]">
            Arrived: <strong>{platoonSummary.totalArrivedCount}</strong>
          </span>
          <span className="px-2 py-1 rounded-lg bg-[#FAFBF8] border border-[#EAECE6] text-[#858D84]">
            Expired: <strong>{platoonSummary.totalExpiredCount}</strong>
          </span>
        </div>
      </div>

      {/* Empty State vs Active Platoons */}
      {activePlatoons.length === 0 ? (
        <div className="p-4 rounded-xl bg-[#F7F7F2] border border-[#EAECE6] flex flex-wrap items-center justify-between gap-2 text-xs text-[#697268]">
          <span>
            No active vehicle platoons detected on corridor links at <strong className="font-mono text-[#292E2A]">T+{platoonSummary.simulationSecond}s</strong>. Single sparse departures do not trigger platoon alerts.
          </span>
          <span className="text-[11px] font-mono text-[#858D84]">
            {platoonSummary.lastDetectionSecond !== null
              ? `Last detection: T+${platoonSummary.lastDetectionSecond}s`
              : 'Awaiting qualifying vehicle group'}
          </span>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {activePlatoons.map((platoon) => {
            const confLabel =
              platoon.confidenceScore !== null
                ? `${platoon.confidenceLevel.toUpperCase()} (${Math.round(platoon.confidenceScore * 100)}%)`
                : 'UNAVAILABLE';
            return (
              <div
                key={platoon.platoonId}
                className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-mono font-bold text-[#292E2A]">
                    <span>{platoon.originIntersectionId}</span>
                    <ArrowRight className="w-3 h-3 text-[#527C65]" />
                    <span>{platoon.destinationIntersectionId}</span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                      STATUS_STYLES[platoon.status]
                    }`}
                  >
                    {STATUS_LABELS[platoon.status]}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#697268]">
                  <span className="uppercase font-semibold">Dir: {platoon.direction}</span>
                  <span className="inline-flex items-center gap-1 font-mono font-bold text-[#292E2A]">
                    <Users className="w-3 h-3 text-[#527C65]" />
                    <span>{platoon.estimatedVehicleCount} veh</span>
                    {platoon.hasEmergency && (
                      <Siren className="w-3 h-3 text-[#D96A60] ml-0.5" aria-label="Emergency vehicle in platoon" />
                    )}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-[#EAECE6] text-[11px] font-mono">
                  <div>
                    <div className="text-[10px] font-sans text-[#858D84]">Expected Arrival</div>
                    <div className="font-bold text-[#292E2A]">
                      {platoon.expectedArrivalSecond !== null ? `T+${platoon.expectedArrivalSecond}s` : 'Unavailable'}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] font-sans text-[#858D84] inline-flex items-center gap-1">
                      <Clock className="w-2.5 h-2.5" />
                      <span>Remaining</span>
                    </div>
                    <div className="font-bold text-[#527C65]">
                      {platoon.remainingTravelTimeSec !== null ? `${platoon.remainingTravelTimeSec}s` : 'Unavailable'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1 text-[10px]">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-semibold ${
                      CONFIDENCE_STYLES[platoon.confidenceLevel]
                    }`}
                  >
                    <Gauge className="w-2.5 h-2.5" />
                    <span>{confLabel}</span>
                  </span>
                  <span className="font-mono text-[#858D84] truncate" title={platoon.platoonId}>
                    Dep: T+{platoon.firstDepartureSecond}s
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Compact Recent Completed / Expired Summary */}
      {completedHistory.length > 0 && (
        <div className="pt-2 border-t border-[#EAECE6] space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#858D84]">
            <span>Recent Completed / Expired Platoons</span>
            <span className="inline-flex items-center gap-1 font-normal normal-case text-[#527C65]">
              <ShieldCheck className="w-3 h-3" />
              <span>Signal Timing Unchanged</span>
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {completedHistory.map((p) => (
              <div
                key={p.platoonId}
                className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg bg-[#F7F7F2] border border-[#EAECE6] text-[11px] font-mono"
              >
                <span className="text-[#292E2A]">
                  {p.originIntersectionId} → {p.destinationIntersectionId} ({p.direction.toUpperCase()}) ·{' '}
                  {p.estimatedVehicleCount} veh
                </span>
                <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${STATUS_STYLES[p.status]}`}>
                  {STATUS_LABELS[p.status]}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export const CorridorPlatoonPanel: React.FC = () => {
  const { corridorState } = useTraffic();
  return <CorridorPlatoonPanelView platoonSummary={corridorState.platoonSummary} />;
};

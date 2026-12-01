import React, { useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Gauge,
  Radio,
  ServerOff,
  Sliders,
  Zap,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import { InteriorDemandMode } from '../../types/traffic';

export const GreenWaveControlPanel: React.FC = () => {
  const {
    corridorState,
    backendStatus,
    useBackendOptimizer,
    setGreenWaveEnabled,
    updateGreenWaveConfig,
    setInteriorDemandPolicy,
  } = useTraffic();

  const gwCfg = corridorState.greenWaveConfig ?? {
    enabled: corridorState.greenWaveEnabled,
    progressionSpeedMps: 12.5,
    platoonDetectionWindowSec: 8,
    minPlatoonSize: 2,
    maxGreenWaveBonus: 24,
    spillbackDensityThreshold: 85,
    minDownstreamCapacityPct: 15,
  };

  const offsets = corridorState.progressionOffsetsSec ?? { 'int-01': 0, 'int-02': 12, 'int-03': 24 };
  const demandPolicy = corridorState.demandPolicy ?? {
    interiorDemandMode: 'full_local' as InteriorDemandMode,
    interiorCorridorScale: 1.0,
  };

  const isBackendOnlineAndEnabled = backendStatus === 'connected' && useBackendOptimizer;
  const anyEmergency = corridorState.intersections.some((n) => n.intersection.emergencyActive);
  const anySpillback = corridorState.intersections.some(
    (n) => Boolean(n.optimizationHistory[0]?.greenWave?.spillbackThrottled)
  );

  // Per-node live platoon & ETA telemetry derived deterministically from real corridor snapshots
  const nodeDiagnostics = useMemo(() => {
    const simSec = corridorState.simulationSecond;
    return corridorState.intersections.map((node) => {
      const incomingLinks = corridorState.links.filter((l) => l.toIntersectionId === node.id);
      const livePlatoonSize = incomingLinks.reduce((acc, l) => acc + l.arrivingSoonCount, 0);

      const incomingTransit = corridorState.adaptiveVehiclesInTransit.filter(
        (r) =>
          r.destinationIntersectionId === node.id &&
          r.expectedArrivalSecond > simSec &&
          r.expectedArrivalSecond <= simSec + gwCfg.platoonDetectionWindowSec
      );
      const earliestEtaOffset =
        incomingTransit.length > 0
          ? Math.min(...incomingTransit.map((r) => Math.max(1, r.expectedArrivalSecond - simSec)))
          : null;

      const latestOpt = node.optimizationHistory[0];
      const gw = latestOpt?.greenWave;

      let suppressionText = gw?.suppressionReason ?? null;
      if (!corridorState.greenWaveEnabled) {
        suppressionText = 'Green-wave disabled';
      } else if (!isBackendOnlineAndEnabled) {
        suppressionText = 'Backend unavailable (local deterministic fallback active)';
      } else if (node.intersection.emergencyActive) {
        suppressionText = `Emergency override active (${node.intersection.emergencyDirection?.toUpperCase()})`;
      }

      return {
        id: node.id,
        name: node.name,
        approachingPlatoonSize: gw?.approachingPlatoonSize ?? livePlatoonSize,
        livePlatoonSize,
        earliestEtaOffset,
        targetArrivalOffsetSec: gw?.targetArrivalOffsetSec ?? offsets[node.id] ?? 0,
        appliedBonus: isBackendOnlineAndEnabled && corridorState.greenWaveEnabled ? gw?.appliedBonus ?? 0 : 0,
        eligible:
          isBackendOnlineAndEnabled &&
          corridorState.greenWaveEnabled &&
          !node.intersection.emergencyActive &&
          Boolean(gw?.eligible),
        applied:
          isBackendOnlineAndEnabled &&
          corridorState.greenWaveEnabled &&
          !node.intersection.emergencyActive &&
          (corridorState.coordinatedNodes.includes(node.id) || Boolean(gw?.applied)),
        spillbackThrottled: Boolean(gw?.spillbackThrottled),
        suppressionReason: suppressionText,
      };
    });
  }, [corridorState, gwCfg.platoonDetectionWindowSec, isBackendOnlineAndEnabled, offsets]);

  const statusSummary = useMemo(() => {
    if (!corridorState.greenWaveEnabled) {
      return {
        label: 'Disabled',
        badgeStyle: 'bg-[#F7F7F2] text-[#858D84] border-[#EAECE6]',
        detail: 'Signals optimize locally without arterial progression offsets.',
      };
    }
    if (!isBackendOnlineAndEnabled) {
      if (corridorState.greenWaveSync?.communicationHealthy) {
        return {
          label:
            corridorState.coordinatedNodes.length > 0
              ? `Local Sync Active (${corridorState.coordinatedNodes.join(', ')})`
              : 'Local Platoon Sync Armed',
          badgeStyle: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
          detail:
            'FastAPI backend offline; Stage 5.3 deterministic platoon Green-Wave synchronization running via local corridor bus.',
        };
      }
      return {
        label: 'Unavailable (Local Fallback Active)',
        badgeStyle: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
        detail:
          'FastAPI backend and corridor sync bus unavailable. Each intersection runs local fallback rules.',
      };
    }
    if (anyEmergency) {
      return {
        label: 'Emergency Priority Override',
        badgeStyle: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
        detail: 'Emergency preemption immediately suppresses green-wave on affected intersections.',
      };
    }
    if (anySpillback) {
      return {
        label: 'Spillback Suppression Active',
        badgeStyle: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
        detail: 'Downstream density exceeded spillback threshold; progression paused for safety.',
      };
    }
    if (corridorState.coordinatedNodes.length > 0) {
      return {
        label: `Active (${corridorState.coordinatedNodes.join(', ')})`,
        badgeStyle: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
        detail: 'Coordinated progression bonuses active along Main Street.',
      };
    }
    return {
      label: 'Armed — Monitoring Platoons',
      badgeStyle: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
      detail: 'Monitoring transit buffers for approaching vehicle platoons.',
    };
  }, [anyEmergency, anySpillback, corridorState.coordinatedNodes, corridorState.greenWaveEnabled, corridorState.greenWaveSync?.communicationHealthy, isBackendOnlineAndEnabled]);

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-5">
      {/* Header & Main Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <Zap className="w-4 h-4 text-[#527C65]" />
              <span>Green-Wave Coordination & Platoon Diagnostics</span>
            </h3>
            <span className={`px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${statusSummary.badgeStyle}`}>
              {statusSummary.label}
            </span>
          </div>
          <p className="text-xs text-[#858D84]">{statusSummary.detail}</p>
        </div>

        {/* Real Green-Wave Toggle */}
        <div className="flex items-center gap-3 px-3.5 py-2 rounded-xl bg-[#F7F7F2] border border-[#EAECE6]">
          <span className="text-xs font-bold text-[#292E2A]">Green-Wave Sync</span>
          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              checked={corridorState.greenWaveEnabled}
              onChange={(e) => setGreenWaveEnabled(e.target.checked)}
              aria-label="Enable green-wave coordination"
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-[#D5DAD2] rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[#527C65]" />
          </label>
        </div>
      </div>

      {/* Offline Warning Banner when enabled but backend unavailable */}
      {corridorState.greenWaveEnabled && !isBackendOnlineAndEnabled && (
        <div className="p-3 rounded-xl bg-[#FAF3E8] border border-[#F2DFBE] flex items-start gap-2.5 text-xs text-[#8A5F14]">
          <ServerOff className="w-4 h-4 shrink-0 mt-0.5 text-[#DDA65A]" />
          <div>
            <span className="font-bold">Coordinated Backend Optimization Unavailable:</span> FastAPI{' '}
            <code>/api/corridor/optimize</code> is offline or disabled. Each intersection is operating under
            deterministic local fallback without coordinated green-wave bonuses.
          </div>
        </div>
      )}

      {/* Configurable Parameters + Node Progression Offsets */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Editable Config Sliders */}
        <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-1.5">
            <div className="flex justify-between text-[11px]">
              <span className="font-semibold text-[#858D84]">Progression Speed</span>
              <span className="font-mono font-bold text-[#292E2A]">{gwCfg.progressionSpeedMps.toFixed(1)} m/s</span>
            </div>
            <input
              type="range"
              min="5"
              max="20"
              step="0.5"
              value={gwCfg.progressionSpeedMps}
              onChange={(e) => updateGreenWaveConfig({ progressionSpeedMps: Number(e.target.value) })}
              className="w-full accent-[#527C65] cursor-pointer"
            />
          </div>

          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-1.5">
            <div className="flex justify-between text-[11px]">
              <span className="font-semibold text-[#858D84]">Platoon Window</span>
              <span className="font-mono font-bold text-[#292E2A]">{gwCfg.platoonDetectionWindowSec}s</span>
            </div>
            <input
              type="range"
              min="4"
              max="16"
              step="1"
              value={gwCfg.platoonDetectionWindowSec}
              onChange={(e) => updateGreenWaveConfig({ platoonDetectionWindowSec: Number(e.target.value) })}
              className="w-full accent-[#527C65] cursor-pointer"
            />
          </div>

          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-1.5">
            <div className="flex justify-between text-[11px]">
              <span className="font-semibold text-[#858D84]">Min Platoon Size</span>
              <span className="font-mono font-bold text-[#292E2A]">{gwCfg.minPlatoonSize} veh</span>
            </div>
            <input
              type="range"
              min="1"
              max="6"
              step="1"
              value={gwCfg.minPlatoonSize}
              onChange={(e) => updateGreenWaveConfig({ minPlatoonSize: Number(e.target.value) })}
              className="w-full accent-[#527C65] cursor-pointer"
            />
          </div>

          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-1.5">
            <div className="flex justify-between text-[11px]">
              <span className="font-semibold text-[#858D84]">Max GW Bonus</span>
              <span className="font-mono font-bold text-[#527C65]">+{gwCfg.maxGreenWaveBonus} pts</span>
            </div>
            <input
              type="range"
              min="4"
              max="40"
              step="2"
              value={gwCfg.maxGreenWaveBonus}
              onChange={(e) => updateGreenWaveConfig({ maxGreenWaveBonus: Number(e.target.value) })}
              className="w-full accent-[#527C65] cursor-pointer"
            />
          </div>

          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-1.5">
            <div className="flex justify-between text-[11px]">
              <span className="font-semibold text-[#858D84]">Spillback Threshold</span>
              <span className="font-mono font-bold text-[#B88322]">{gwCfg.spillbackDensityThreshold}%</span>
            </div>
            <input
              type="range"
              min="50"
              max="95"
              step="5"
              value={gwCfg.spillbackDensityThreshold}
              onChange={(e) => updateGreenWaveConfig({ spillbackDensityThreshold: Number(e.target.value) })}
              className="w-full accent-[#DDA65A] cursor-pointer"
            />
          </div>

          <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-1.5">
            <div className="flex justify-between text-[11px]">
              <span className="font-semibold text-[#858D84]">Interior Demand</span>
              <span className="font-mono font-bold text-[#292E2A]">
                {Math.round(demandPolicy.interiorCorridorScale * 100)}%
              </span>
            </div>
            <select
              value={demandPolicy.interiorDemandMode}
              onChange={(e) => setInteriorDemandPolicy(e.target.value as InteriorDemandMode)}
              className="w-full bg-white border border-[#EAECE6] rounded-lg px-2 py-1 text-[11px] font-medium text-[#292E2A] focus:outline-none focus:border-[#527C65]"
            >
              <option value="full_local">Full Local (100%)</option>
              <option value="attenuated_corridor">Attenuated (35%)</option>
              <option value="cross_street_only">Cross-Street Only (0%)</option>
            </select>
          </div>
        </div>

        {/* Computed Progression Offsets & Coordinated Nodes */}
        <div className="p-3.5 rounded-xl bg-[#F7F7F2] border border-[#EAECE6] flex flex-col justify-between space-y-3">
          <div className="flex items-center justify-between text-xs font-bold text-[#292E2A]">
            <span className="flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-[#527C65]" />
              <span>Progression Offsets</span>
            </span>
            <span className="text-[10px] font-mono text-[#858D84]">Live Travel-Time Sync</span>
          </div>

          <div className="space-y-1.5 text-xs font-mono">
            {corridorState.intersections.map((node) => (
              <div
                key={node.id}
                className="flex items-center justify-between px-2.5 py-1 rounded-lg bg-white border border-[#EAECE6]"
              >
                <span className="text-[#858D84]">{node.id}</span>
                <span className="font-bold text-[#527C65]">+{offsets[node.id] ?? 0}s offset</span>
              </div>
            ))}
          </div>

          <div className="pt-2 border-t border-[#EAECE6] text-[11px] flex items-center justify-between">
            <span className="text-[#858D84] font-semibold">Coordinated Nodes:</span>
            <span className="font-mono font-bold text-[#292E2A]">
              {corridorState.greenWaveEnabled && isBackendOnlineAndEnabled && corridorState.coordinatedNodes.length > 0
                ? corridorState.coordinatedNodes.join(', ')
                : 'None'}
            </span>
          </div>
        </div>
      </div>

      {/* Live Per-Node Green-Wave Diagnostics */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-[#EAECE6] text-[10px] uppercase tracking-wider text-[#858D84]">
              <th className="py-2 pr-3 font-semibold">Intersection</th>
              <th className="py-2 px-3 font-semibold">Platoon Size</th>
              <th className="py-2 px-3 font-semibold">Earliest ETA</th>
              <th className="py-2 px-3 font-semibold">Target Offset</th>
              <th className="py-2 px-3 font-semibold">Bonus</th>
              <th className="py-2 px-3 font-semibold">Eligible</th>
              <th className="py-2 px-3 font-semibold">Applied</th>
              <th className="py-2 pl-3 font-semibold">Diagnostic / Suppression Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAECE6]">
            {nodeDiagnostics.map((row) => (
              <tr key={row.id} className="hover:bg-[#FAFBF8]">
                <td className="py-2.5 pr-3 font-semibold text-[#292E2A] font-mono">{row.id}</td>
                <td className="py-2.5 px-3 font-mono text-[#292E2A]">
                  {row.livePlatoonSize} veh
                </td>
                <td className="py-2.5 px-3 font-mono text-[#858D84]">
                  {row.earliestEtaOffset !== null ? `${row.earliestEtaOffset}s` : '—'}
                </td>
                <td className="py-2.5 px-3 font-mono text-[#527C65] font-semibold">+{row.targetArrivalOffsetSec}s</td>
                <td className="py-2.5 px-3 font-mono font-bold text-[#527C65]">
                  {row.appliedBonus > 0 ? `+${row.appliedBonus}` : '0'}
                </td>
                <td className="py-2.5 px-3">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      row.eligible
                        ? 'bg-[#EAF3EB] text-[#527C65]'
                        : 'bg-[#F7F7F2] text-[#858D84]'
                    }`}
                  >
                    {row.eligible ? 'Yes' : 'No'}
                  </span>
                </td>
                <td className="py-2.5 px-3">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      row.applied
                        ? 'bg-[#527C65] text-white'
                        : 'bg-[#F7F7F2] text-[#858D84]'
                    }`}
                  >
                    {row.applied ? 'Active' : 'No'}
                  </span>
                </td>
                <td className="py-2.5 pl-3 text-[11px] text-[#858D84]">
                  {row.applied ? (
                    <span className="text-[#527C65] font-medium">Progression coordination applied</span>
                  ) : (
                    <span>{row.suppressionReason ?? 'Awaiting evaluation'}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

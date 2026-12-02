import React from 'react';
import { AlertTriangle, CheckCircle2, Lock, ShieldAlert, ShieldCheck, Siren } from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';

export const CorridorSafetyMonitor: React.FC = () => {
  const {
    corridorState,
    selectedCorridorNodeId,
    config,
    forceCorridorNodeTransition,
    clearCorridorEmergency,
  } = useTraffic();

  const selectedNode =
    corridorState.intersections.find((n) => n.id === selectedCorridorNodeId) ??
    corridorState.intersections[0];

  const anyFault = corridorState.intersections.some((n) => n.intersection.safetyViolationDetected);
  const emergencyNodes = corridorState.intersections.filter((n) => n.intersection.emergencyActive);
  const emergencyInTransit = corridorState.adaptiveVehiclesInTransit.filter((r) => r.isEmergency);
  const spillbackNodes = corridorState.intersections.filter((n) =>
    Boolean(n.optimizationHistory[0]?.greenWave?.spillbackThrottled)
  );

  const selectedPhase = selectedNode?.intersection.currentPhase ?? 'NORTH_SOUTH_GREEN';
  const isNS = selectedPhase.includes('NORTH_SOUTH');
  const isEW = selectedPhase.includes('EAST_WEST');
  const isClearance = selectedPhase.includes('YELLOW') || selectedPhase === 'ALL_RED';

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#527C65]" />
            <span>Corridor Safety & Emergency Preemption Monitor</span>
          </h3>
          <p className="text-xs text-[#858D84] mt-0.5">
            Priority hierarchy enforced: Safety Interlocks &gt; Emergency Preemption &gt; Anti-Starvation &gt; Spillback &gt; Green-Wave
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-bold ${
            anyFault
              ? 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]'
              : 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]'
          }`}
        >
          {anyFault ? <ShieldAlert className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          <span>{anyFault ? 'Safety Fault Detected' : 'All 3 Nodes Conflict-Free'}</span>
        </span>
      </div>

      {/* Emergency, Spillback, & Signal States Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        {/* Emergency Status */}
        <div className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2">
          <div className="flex items-center justify-between font-bold text-[#292E2A]">
            <span className="flex items-center gap-1.5">
              <Siren className={`w-3.5 h-3.5 ${emergencyNodes.length > 0 ? 'text-[#D96A60]' : 'text-[#858D84]'}`} />
              <span>Emergency Preemption</span>
            </span>
            <span className="font-mono text-[10px] text-[#858D84]">
              {emergencyNodes.length} active • {emergencyInTransit.length} transit
            </span>
          </div>

          {emergencyNodes.length === 0 && emergencyInTransit.length === 0 ? (
            <p className="text-[11px] text-[#858D84]">
              No active emergencies. Preemption automatically overrides green-wave on trigger.
            </p>
          ) : (
            <div className="space-y-1.5">
              {emergencyNodes.map((n) => (
                <div
                  key={n.id}
                  className="flex items-center justify-between px-2 py-1 rounded bg-[#FCEEED] border border-[#F4C7C3] text-[11px] text-[#D96A60] font-semibold"
                >
                  <span>
                    {n.id} ({n.intersection.emergencyDirection?.toUpperCase()})
                  </span>
                  <button
                    onClick={() => clearCorridorEmergency(n.id)}
                    className="underline font-bold hover:text-[#292E2A]"
                  >
                    Clear
                  </button>
                </div>
              ))}
              {emergencyInTransit.map((r) => (
                <div
                  key={r.vehicleId}
                  className="px-2 py-1 rounded bg-[#FAF3E8] border border-[#F2DFBE] text-[10.5px] font-mono text-[#B88322]"
                >
                  In transit: {r.originIntersectionId} → {r.destinationIntersectionId} (ETA{' '}
                  {Math.max(0, r.expectedArrivalSecond - corridorState.simulationSecond)}s)
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Spillback Protection Status */}
        <div className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2">
          <div className="flex items-center justify-between font-bold text-[#292E2A]">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className={`w-3.5 h-3.5 ${spillbackNodes.length > 0 ? 'text-[#DDA65A]' : 'text-[#527C65]'}`} />
              <span>Spillback Protection</span>
            </span>
            <span className="font-mono text-[10px] text-[#858D84]">
              Threshold {corridorState.greenWaveConfig?.spillbackDensityThreshold ?? 85}%
            </span>
          </div>

          {spillbackNodes.length === 0 ? (
            <p className="text-[11px] text-[#858D84]">
              Downstream intersection capacities nominal. No spillback gating triggered.
            </p>
          ) : (
            <div className="space-y-1">
              {spillbackNodes.map((n) => (
                <div
                  key={n.id}
                  className="px-2 py-1 rounded bg-[#FAF3E8] border border-[#F2DFBE] text-[11px] text-[#8A5F14] font-medium"
                >
                  {n.id}: {n.optimizationHistory[0]?.greenWave?.suppressionReason ?? 'Spillback suppressed'}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Safe Manual Phase Request for Selected Node */}
        <div className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2">
          <div className="flex items-center justify-between font-bold text-[#292E2A]">
            <span className="flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-[#527C65]" />
              <span>Safe Phase Control ({selectedNode?.id})</span>
            </span>
            <span className="font-mono text-[10px] text-[#527C65]">{selectedPhase}</span>
          </div>

          <p className="text-[10.5px] text-[#858D84]">
            Enforces {config.yellowTime}s Yellow + {config.allRedTime}s All-Red clearance before switching.
          </p>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              onClick={() => selectedNode && forceCorridorNodeTransition(selectedNode.id, 'NORTH_SOUTH_GREEN')}
              disabled={!selectedNode || (isNS && !isClearance) || isClearance}
              className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#EAF3EB] disabled:opacity-40 border border-[#EAECE6] hover:border-[#527C65] text-[11px] font-semibold text-[#292E2A] transition-colors"
            >
              Request N-S
            </button>
            <button
              onClick={() => selectedNode && forceCorridorNodeTransition(selectedNode.id, 'EAST_WEST_GREEN')}
              disabled={!selectedNode || (isEW && !isClearance) || isClearance}
              className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#EAF3EB] disabled:opacity-40 border border-[#EAECE6] hover:border-[#527C65] text-[11px] font-semibold text-[#292E2A] transition-colors"
            >
              Request E-W
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

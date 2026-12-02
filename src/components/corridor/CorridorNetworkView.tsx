import React from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Clock,
  Cpu,
  Navigation,
  ShieldAlert,
  Siren,
  Users,
  Zap,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import { CorridorLinkState, CorridorTransitRecord, Direction, LightColor } from '../../types/traffic';
import { StrategyStatusBadge } from './StrategyStatusBadge';

const ROLE_LABELS: Record<string, string> = {
  'int-01': 'Upstream Node',
  'int-02': 'Middle Corridor',
  'int-03': 'Downstream Node',
};

const LightPill: React.FC<{ label: string; light: LightColor }> = ({ label, light }) => {
  const styles =
    light === 'GREEN'
      ? 'bg-[#EDF6F0] text-[#5C9B70] border-[#CDE3D2]'
      : light === 'YELLOW'
      ? 'bg-[#FDF7EB] text-[#B88322] border-[#F2DFBE]'
      : 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]';

  const dot =
    light === 'GREEN'
      ? 'bg-[#5C9B70]'
      : light === 'YELLOW'
      ? 'bg-[#E5B34F]'
      : 'bg-[#D96A60]';

  return (
    <div className={`flex items-center justify-between px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${styles}`}>
      <span>{label}</span>
      <span className="flex items-center gap-1.5 font-mono">
        <span className={`w-2 h-2 rounded-full ${dot}`} />
        {light}
      </span>
    </div>
  );
};

interface TransitChannelProps {
  title: string;
  link?: CorridorLinkState;
  adaptiveRecords: CorridorTransitRecord[];
  fixedRecordsCount: number;
  currentSecond: number;
  spillbackThreshold: number;
  direction: 'forward' | 'reverse';
}

const TransitChannel: React.FC<TransitChannelProps> = ({
  title,
  link,
  adaptiveRecords,
  fixedRecordsCount,
  currentSecond,
  spillbackThreshold,
  direction,
}) => {
  if (!link) return null;

  const isSpillbackRisk = link.currentTravelTimeSec > link.baseTravelTimeSec && link.arrivingSoonCount > 0;
  const Icon = direction === 'forward' ? ArrowDown : ArrowUp;

  return (
    <div className="p-3 rounded-xl bg-white border border-[#EAECE6] shadow-sm space-y-2">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5 font-semibold text-[#292E2A]">
          <Icon className="w-3.5 h-3.5 text-[#527C65]" />
          <span>{title}</span>
        </div>
        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#F7F7F2] border border-[#EAECE6] text-[#858D84]">
          {link.distanceMeters}m • {link.currentTravelTimeSec}s ETA
        </span>
      </div>

      {/* Real Transit Buffer Progress Track */}
      <div className="relative h-7 rounded-lg bg-[#F7F7F2] border border-[#EAECE6] px-2 flex items-center overflow-hidden">
        <div className="w-full h-[2px] bg-[#EAECE6] relative">
          {adaptiveRecords.length === 0 ? (
            <span className="absolute inset-0 flex items-center justify-center text-[10px] text-[#858D84]">
              Transit buffer clear
            </span>
          ) : (
            adaptiveRecords.slice(0, 8).map((rec) => {
              const totalDur = Math.max(1, rec.expectedArrivalSecond - rec.entrySecond);
              const elapsed = Math.max(0, currentSecond - rec.entrySecond);
              const pct = Math.min(95, Math.max(5, Math.round((elapsed / totalDur) * 100)));
              const eta = Math.max(0, rec.expectedArrivalSecond - currentSecond);

              return (
                <div
                  key={`${rec.vehicleId}-${rec.mode}`}
                  className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 flex items-center justify-center rounded-full border shadow-sm transition-all duration-300 ${
                    rec.isEmergency
                      ? 'w-5 h-5 bg-[#D96A60] border-white text-white z-20 animate-pulse'
                      : 'w-4 h-4 bg-[#527C65] border-white text-white z-10'
                  }`}
                  style={{ left: `${direction === 'forward' ? pct : 100 - pct}%` }}
                  title={`${rec.vehicleId} (${rec.vehicle.type}) • Arrives in ${eta}s`}
                >
                  <span className="text-[8px] font-mono font-bold">{eta}</span>
                </div>
              );
            })
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono">
        <span className="text-[#527C65] font-semibold">
          Adaptive: {link.vehiclesInTransit} in transit
          {link.arrivingSoonCount > 0 ? ` (${link.arrivingSoonCount} platoon)` : ''}
        </span>
        <span className="text-[#858D84]">Fixed: {fixedRecordsCount} in transit</span>
      </div>

      {isSpillbackRisk && link.vehiclesInTransit >= spillbackThreshold / 10 && (
        <div className="text-[10px] text-[#B88322] bg-[#FAF3E8] border border-[#F2DFBE] rounded px-2 py-0.5 flex items-center gap-1">
          <AlertTriangle className="w-3 h-3" />
          <span>Congestion travel-time slowdown active</span>
        </div>
      )}
    </div>
  );
};

export const CorridorNetworkView: React.FC = () => {
  const {
    corridorState,
    selectedCorridorNodeId,
    setSelectedCorridorNodeId,
    globalStrategy,
    nodeStrategies,
    backendStatus,
    useBackendOptimizer,
    triggerCorridorEmergency,
    clearCorridorEmergency,
  } = useTraffic();

  const gwCfg = corridorState.greenWaveConfig;
  const spillbackThreshold = gwCfg?.spillbackDensityThreshold ?? 85;
  const offsets = corridorState.progressionOffsetsSec ?? { 'int-01': 0, 'int-02': 12, 'int-03': 24 };

  const renderCorridorConnector = (upstreamId: string, downstreamId: string) => {
    const forwardLink = corridorState.links.find(
      (l) => l.fromIntersectionId === upstreamId && l.toIntersectionId === downstreamId
    );
    const reverseLink = corridorState.links.find(
      (l) => l.fromIntersectionId === downstreamId && l.toIntersectionId === upstreamId
    );

    const forwardAdaptive = corridorState.adaptiveVehiclesInTransit.filter(
      (r) => r.originIntersectionId === upstreamId && r.destinationIntersectionId === downstreamId
    );
    const reverseAdaptive = corridorState.adaptiveVehiclesInTransit.filter(
      (r) => r.originIntersectionId === downstreamId && r.destinationIntersectionId === upstreamId
    );

    return (
      <div className="flex flex-col justify-center gap-2.5 py-2 lg:py-0">
        <div className="text-center text-[10px] font-bold uppercase tracking-wider text-[#858D84]">
          Main St Corridor Link
        </div>
        <TransitChannel
          title={`${upstreamId} → ${downstreamId} (Southbound)`}
          link={forwardLink}
          adaptiveRecords={forwardAdaptive}
          fixedRecordsCount={forwardLink?.fixedVehiclesInTransit ?? 0}
          currentSecond={corridorState.simulationSecond}
          spillbackThreshold={spillbackThreshold}
          direction="forward"
        />
        {reverseLink && (
          <TransitChannel
            title={`${downstreamId} → ${upstreamId} (Northbound)`}
            link={reverseLink}
            adaptiveRecords={reverseAdaptive}
            fixedRecordsCount={reverseLink.fixedVehiclesInTransit}
            currentSecond={corridorState.simulationSecond}
            spillbackThreshold={spillbackThreshold}
            direction="reverse"
          />
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
            <Navigation className="w-4 h-4 text-[#527C65]" />
            <span>Live Three-Intersection Main Street Corridor</span>
          </h2>
          <p className="text-xs text-[#858D84] mt-0.5">
            Click any intersection card to inspect signal timing, diagnostics, and safety controls
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-full bg-white border border-[#EAECE6] text-[#292E2A] font-mono font-semibold">
            Corridor Clock: T+{corridorState.simulationSecond}s
          </span>
          <span className="px-2.5 py-1 rounded-full bg-[#EAF3EB] border border-[#CDE3D2] text-[#527C65] font-semibold">
            Selected: {selectedCorridorNodeId}
          </span>
        </div>
      </div>

      {/* 3-Node Horizontal/Vertical Pipeline: Node 1 - Link - Node 2 - Link - Node 3 */}
      <div className="grid grid-cols-1 xl:grid-cols-5 gap-4 items-stretch">
        {corridorState.intersections.map((nodeState, idx) => {
          const inter = nodeState.intersection;
          const isSelected = selectedCorridorNodeId === nodeState.id;
          const fixedQueued = corridorState.perIntersectionFixedQueueCounts[nodeState.id] ?? 0;

          const nsLight = inter.approaches.north.signalLight;
          const ewLight = inter.approaches.east.signalLight;
          const maxDensity = Math.max(
            inter.approaches.north.trafficDensity,
            inter.approaches.south.trafficDensity,
            inter.approaches.east.trafficDensity,
            inter.approaches.west.trafficDensity
          );
          const nsDensity = Math.round(
            (inter.approaches.north.trafficDensity + inter.approaches.south.trafficDensity) / 2
          );
          const maxWait = Math.max(
            inter.approaches.north.currentWaitTime,
            inter.approaches.south.currentWaitTime,
            inter.approaches.east.currentWaitTime,
            inter.approaches.west.currentWaitTime
          );

          const latestDecision = nodeState.optimizationHistory[0];
          const gwInfo = latestDecision?.greenWave;
          const isCoordinated = corridorState.coordinatedNodes.includes(nodeState.id);
          const isBackendConnected = backendStatus === 'connected' && useBackendOptimizer;
          const nodeUsingBackend = isBackendConnected && nodeState.activeOptimizerSource === 'backend';

          const isSpillback =
            Boolean(gwInfo?.spillbackThrottled) || nsDensity >= spillbackThreshold;

          return (
            <React.Fragment key={nodeState.id}>
              <div
                onClick={() => setSelectedCorridorNodeId(nodeState.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedCorridorNodeId(nodeState.id);
                  }
                }}
                className={`p-4 rounded-2xl bg-white border transition-all cursor-pointer flex flex-col justify-between gap-3 shadow-sm hover:shadow-md ${
                  inter.emergencyActive
                    ? 'border-[#D96A60] ring-2 ring-[#D96A60]/25'
                    : isSelected
                    ? 'border-[#527C65] ring-2 ring-[#527C65]/20'
                    : 'border-[#EAECE6]'
                }`}
              >
                {/* Card Header */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#F7F7F2] border border-[#EAECE6] text-[#858D84]">
                      {ROLE_LABELS[nodeState.id] ?? 'Node'}
                    </span>
                    <span className="font-mono text-[11px] font-bold text-[#527C65]">
                      Offset +{offsets[nodeState.id] ?? 0}s
                    </span>
                  </div>

                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[#292E2A] leading-tight">{inter.name}</h3>
                      <div className="text-[11px] font-mono text-[#858D84]">{nodeState.id}</div>
                    </div>
                    <div className="px-2 py-1 rounded-lg bg-[#F7F7F2] border border-[#EAECE6] text-right">
                      <div className="text-[9px] uppercase text-[#858D84] font-semibold">Countdown</div>
                      <div className="text-sm font-black font-mono text-[#292E2A]">{inter.countdown}s</div>
                    </div>
                  </div>
                </div>

                {/* Live Signal States */}
                <div className="space-y-1.5">
                  <div className="grid grid-cols-2 gap-1.5">
                    <LightPill label="N-S" light={nsLight} />
                    <LightPill label="E-W" light={ewLight} />
                  </div>
                  <div className="flex items-center justify-between px-2.5 py-1 rounded-lg bg-[#F7F7F2] border border-[#EAECE6] text-[10.5px] font-mono">
                    <span className="text-[#858D84]">Active Phase:</span>
                    <span className="font-bold text-[#292E2A]">{inter.currentPhase}</span>
                  </div>
                </div>

                {/* Queues, Density, Wait */}
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
                    <div className="text-[10px] text-[#858D84] flex items-center gap-1">
                      <Users className="w-3 h-3 text-[#527C65]" />
                      <span>Adaptive Queue</span>
                    </div>
                    <div className="font-mono font-bold text-[#292E2A] mt-0.5">
                      {inter.totalVehiclesQueued} <span className="text-[10px] font-normal text-[#858D84]">veh</span>
                    </div>
                  </div>
                  <div className="p-2 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
                    <div className="text-[10px] text-[#858D84]">Fixed Queue</div>
                    <div className="font-mono font-bold text-[#858D84] mt-0.5">
                      {fixedQueued} <span className="text-[10px] font-normal">veh</span>
                    </div>
                  </div>
                  <div className="p-2 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
                    <div className="text-[10px] text-[#858D84]">Max Density</div>
                    <div
                      className={`font-mono font-bold mt-0.5 ${
                        maxDensity >= spillbackThreshold
                          ? 'text-[#D96A60]'
                          : maxDensity >= 60
                          ? 'text-[#B88322]'
                          : 'text-[#527C65]'
                      }`}
                    >
                      {maxDensity}%
                    </div>
                  </div>
                  <div className="p-2 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
                    <div className="text-[10px] text-[#858D84] flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      <span>Max Wait</span>
                    </div>
                    <div className="font-mono font-bold text-[#292E2A] mt-0.5">{maxWait}s</div>
                  </div>
                </div>

                {/* Strategy Scope, Override & Active Controlling Mode */}
                <StrategyStatusBadge
                  globalStrategy={globalStrategy}
                  configuredStrategy={nodeStrategies[nodeState.id] ?? nodeState.optimizationStrategy ?? globalStrategy}
                  simulationSecond={corridorState.simulationSecond}
                  emergencyActive={inter.emergencyActive}
                  emergencyDirection={inter.emergencyDirection}
                  latestDecision={latestDecision}
                  forecast={nodeState.forecast}
                />

                {/* Optimizer Source, Green-Wave, & Spillback Badges */}
                <div className="flex flex-wrap gap-1.5 text-[10px] font-semibold">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border ${
                      nodeUsingBackend
                        ? 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]'
                        : 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]'
                    }`}
                  >
                    <Cpu className="w-3 h-3" />
                    {nodeUsingBackend ? 'Backend Optimizer' : 'Local Fallback'}
                  </span>

                  {inter.emergencyActive ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FCEEED] text-[#D96A60] border border-[#F4C7C3]">
                      <Siren className="w-3 h-3" />
                      Emergency: {inter.emergencyDirection?.toUpperCase()}
                    </span>
                  ) : !corridorState.greenWaveEnabled ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F7F7F2] text-[#858D84] border border-[#EAECE6]">
                      Green-Wave: Disabled
                    </span>
                  ) : !isBackendConnected ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FAF3E8] text-[#B88322] border border-[#F2DFBE]">
                      Green-Wave: Offline
                    </span>
                  ) : isSpillback ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FCEEED] text-[#D96A60] border border-[#F4C7C3]">
                      <ShieldAlert className="w-3 h-3" />
                      Spillback Suppressed
                    </span>
                  ) : isCoordinated || gwInfo?.applied ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EAF3EB] text-[#527C65] border border-[#CDE3D2]">
                      <Zap className="w-3 h-3" />
                      GW Active {gwInfo?.appliedBonus ? `(+${gwInfo.appliedBonus})` : ''}
                    </span>
                  ) : gwInfo?.eligible ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EAF3EB] text-[#527C65] border border-[#CDE3D2]">
                      GW Eligible
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F7F7F2] text-[#858D84] border border-[#EAECE6]">
                      GW Monitoring
                    </span>
                  )}
                </div>

                {/* Per-Node Emergency Trigger / Clear */}
                <div
                  className="pt-2 border-t border-[#EAECE6] flex flex-wrap items-center justify-between gap-1.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  {inter.emergencyActive ? (
                    <button
                      onClick={() => clearCorridorEmergency(nodeState.id)}
                      className="w-full py-1 px-2 rounded-lg bg-[#D96A60] hover:bg-[#c55a50] text-white text-[11px] font-bold flex items-center justify-center gap-1 transition-colors"
                    >
                      <Siren className="w-3 h-3" />
                      Clear Emergency ({inter.emergencyDirection?.toUpperCase()})
                    </button>
                  ) : (
                    <>
                      <span className="text-[10px] font-semibold text-[#858D84]">Emergency:</span>
                      <div className="flex items-center gap-1">
                        {(['north', 'south', 'east', 'west'] as Direction[]).map((dir) => (
                          <button
                            key={dir}
                            onClick={() => triggerCorridorEmergency(nodeState.id, dir)}
                            className="px-1.5 py-0.5 rounded bg-[#F7F7F2] hover:bg-[#FCEEED] hover:text-[#D96A60] border border-[#EAECE6] text-[10px] font-semibold text-[#292E2A] uppercase transition-colors"
                            title={`Trigger emergency preemption on ${nodeState.id} (${dir})`}
                          >
                            {dir[0]}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Render Link Connector Between Adjacent Intersections */}
              {idx < corridorState.intersections.length - 1 &&
                renderCorridorConnector(nodeState.id, corridorState.intersections[idx + 1].id)}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};

import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Gauge,
  Info,
  TrendingUp,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import {
  CongestionForecast,
  CorridorState,
  ForecastRiskLevel,
  OptimizationStrategy,
} from '../../types/traffic';
import {
  deriveIntersectionStrategyStatus,
  STRATEGY_METADATA_BY_ID,
} from '../corridor/StrategyStatusBadge';

const RISK_BADGE_CLASSES: Record<ForecastRiskLevel, string> = {
  LOW: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  MEDIUM: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
  HIGH: 'bg-[#FDF0E6] text-[#C46B1E] border-[#F3CFAA]',
  CRITICAL: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
};

const IMPACT_DOT_CLASSES: Record<'increasing' | 'decreasing' | 'neutral', string> = {
  increasing: 'bg-[#D96A60]',
  decreasing: 'bg-[#527C65]',
  neutral: 'bg-[#858D84]',
};

export interface PredictiveForecastPanelViewProps {
  corridorState: CorridorState;
  selectedCorridorNodeId: string;
  onSelectNode: (id: string) => void;
  globalStrategy: OptimizationStrategy;
  nodeStrategies: Record<string, OptimizationStrategy>;
  primaryForecast: CongestionForecast | null;
}

export const PredictiveForecastPanelView: React.FC<PredictiveForecastPanelViewProps> = ({
  corridorState,
  selectedCorridorNodeId,
  onSelectNode,
  globalStrategy,
  nodeStrategies,
  primaryForecast,
}) => {
  const selectedNode =
    corridorState.intersections.find((node) => node.id === selectedCorridorNodeId) ??
    corridorState.intersections[0];

  const selectedNodeId = selectedNode?.id ?? '';
  const forecast: CongestionForecast | null =
    corridorState.forecastSummary?.nodeForecasts?.[selectedNodeId] ??
    selectedNode?.forecast ??
    primaryForecast;

  const configuredStrategy =
    nodeStrategies[selectedNodeId] ?? selectedNode?.optimizationStrategy ?? globalStrategy;
  const latestDecision = selectedNode?.optimizationHistory?.[0];
  const nodeStrategyStatus = deriveIntersectionStrategyStatus({
    globalStrategy,
    configuredStrategy,
    simulationSecond: corridorState.simulationSecond,
    emergencyActive: Boolean(selectedNode?.intersection.emergencyActive),
    emergencyDirection: selectedNode?.intersection.emergencyDirection,
    latestDecision,
    forecast,
  });

  const summary = corridorState.forecastSummary;
  const currentQueue = selectedNode?.intersection.totalVehiclesQueued ?? forecast?.currentQueue ?? 0;
  const predictiveCtx = latestDecision?.strategy === 'predictive' ? latestDecision.predictiveContext : undefined;

  const renderTrendIcon = (trend?: CongestionForecast['trend']) => {
    if (trend === 'GROWING') return <ArrowUpRight className="w-3.5 h-3.5 text-[#D96A60]" />;
    if (trend === 'DECREASING') return <ArrowDownRight className="w-3.5 h-3.5 text-[#527C65]" />;
    return <ArrowRight className="w-3.5 h-3.5 text-[#858D84]" />;
  };

  return (
    <div className="p-5 rounded-2xl bg-white border border-[#EAECE6] shadow-sm space-y-5">
      {/* Header & Intersection Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#527C65]" />
              <span>Predictive Congestion Forecast</span>
            </h3>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                nodeStrategyStatus.forecastValidNow
                  ? 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]'
                  : 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]'
              }`}
            >
              Telemetry: {nodeStrategyStatus.forecastStatusLabel}
            </span>
          </div>
          <p className="text-xs text-[#858D84] mt-0.5">
            30s / 60s / 120s queue forecast telemetry — actual signal switching remains governed by optimizer strategy and safety interlocks
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {corridorState.intersections.map((node) => {
            const isSelected = node.id === selectedNode?.id;
            const nodeRisk = node.forecast?.riskLevel ?? 'LOW';
            const nodeStrat = nodeStrategies[node.id] ?? node.optimizationStrategy ?? globalStrategy;
            return (
              <button
                key={node.id}
                type="button"
                onClick={() => onSelectNode(node.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                  isSelected
                    ? 'bg-[#527C65] text-white border-[#527C65]'
                    : 'bg-[#F7F7F2] text-[#292E2A] border-[#EAECE6] hover:bg-[#EAF3EB]'
                }`}
              >
                <span>{node.id}</span>
                <span className={`ml-1 text-[10px] ${isSelected ? 'text-white/90' : 'text-[#858D84]'}`}>
                  [{STRATEGY_METADATA_BY_ID[nodeStrat].label}]
                </span>
                {node.forecast && (
                  <span className={`ml-1 text-[10px] ${isSelected ? 'text-white/90' : 'text-[#858D84]'}`}>
                    ({nodeRisk})
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Honest Distinction: Forecast Telemetry vs Signal Decision Control */}
      {configuredStrategy === 'predictive' ? (
        nodeStrategyStatus.sourceMode === 'predictive_forecast' && predictiveCtx ? (
          <div className="p-3.5 rounded-xl bg-[#EAF3EB]/60 border border-[#CDE3D2] flex flex-wrap items-center justify-between gap-3 text-xs text-[#292E2A]">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#527C65] shrink-0 mt-0.5" />
              <div>
                <div className="font-bold text-[#292E2A]">
                  Signal Decision Status: Predictive Optimization Active on {selectedNodeId}
                </div>
                <p className="text-[11px] text-[#527C65]">
                  Latest signal decision applied forecast adjustments (age {predictiveCtx.forecastAgeSec ?? 0}s, weight{' '}
                  {Math.round(predictiveCtx.confidenceWeight * 100)}%).
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
              <span className="px-2 py-0.5 rounded bg-white border border-[#CDE3D2]">
                NS Bonus: +{predictiveCtx.nsPredictiveBonus}
              </span>
              <span className="px-2 py-0.5 rounded bg-white border border-[#CDE3D2]">
                EW Bonus: +{predictiveCtx.ewPredictiveBonus}
              </span>
              <span className="px-2 py-0.5 rounded bg-white border border-[#CDE3D2]">
                Green Adj: {predictiveCtx.greenAdjustmentSec >= 0 ? '+' : ''}
                {predictiveCtx.greenAdjustmentSec}s
              </span>
            </div>
          </div>
        ) : nodeStrategyStatus.sourceMode === 'emergency' ? (
          <div className="p-3.5 rounded-xl bg-[#FCEEED] border border-[#F4C7C3] flex items-start gap-2.5 text-xs text-[#D96A60]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">Signal Decision Status: Emergency Preemption Active.</span>{' '}
              Predictive forecast adjustments are suppressed while emergency clearance runs on {selectedNodeId}.
            </div>
          </div>
        ) : (
          <div className="p-3.5 rounded-xl bg-[#FAF3E8] border border-[#F2DFBE] flex items-start gap-2.5 text-xs text-[#8A5F14]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#DDA65A]" />
            <div>
              <div className="font-bold">
                Signal Decision Status: {nodeStrategyStatus.activeControlLabel} (Predictive Not Active)
              </div>
              <p className="text-[11px] mt-0.5">
                {nodeStrategyStatus.fallbackReason ??
                  'Forecast is unavailable, stale, under-warmed (<4 samples), or below 40% confidence. Controller is executing exact deterministic Webster fallback.'}
              </p>
            </div>
          </div>
        )
      ) : (
        <div className="p-3 rounded-xl bg-[#F7F7F2] border border-[#EAECE6] flex items-start gap-2 text-xs text-[#697268]">
          <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#527C65]" />
          <div>
            <span className="font-bold text-[#292E2A]">
              Advisory Forecast Telemetry Only ({selectedNodeId} is set to {STRATEGY_METADATA_BY_ID[configuredStrategy].label}):
            </span>{' '}
            Signals on this intersection are controlled by {STRATEGY_METADATA_BY_ID[configuredStrategy].shortLabel}, not congestion forecasts.
          </div>
        </div>
      )}

      {/* Main Forecast Cards */}
      {!forecast ? (
        <div className="p-4 rounded-xl bg-[#F7F7F2] border border-[#EAECE6] flex items-center justify-between text-xs text-[#858D84]">
          <span>
            Forecast unavailable for <strong className="text-[#292E2A]">{selectedNode?.id ?? 'int-02'}</strong> (current queue:{' '}
            {currentQueue} vehicles). Start or step the simulation to accumulate telemetry samples (minimum 4s warm-up required).
          </span>
          <span className="font-mono font-semibold text-[#B88322] shrink-0 ml-2">0/4 min samples</span>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
            {/* Current Queue */}
            <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
              <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
                Current Queue
              </div>
              <div className="text-xl font-black font-mono text-[#292E2A] mt-1">{forecast.currentQueue}</div>
              <div className="text-[10px] text-[#858D84] mt-0.5 flex items-center gap-1">
                {renderTrendIcon(forecast.trend)}
                <span>{forecast.trend}</span>
              </div>
            </div>

            {/* 30s Horizon */}
            <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
              <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
                30s Forecast
              </div>
              <div className="text-xl font-black font-mono text-[#292E2A] mt-1">
                {forecast.horizons[30].predictedQueue}
                <span className="text-xs font-semibold ml-1 text-[#858D84]">
                  ({forecast.horizons[30].deltaFromCurrent >= 0 ? '+' : ''}
                  {forecast.horizons[30].deltaFromCurrent})
                </span>
              </div>
              <div className="text-[10px] text-[#858D84] mt-0.5">
                {forecast.horizons[30].predictedDensity}% est. density
              </div>
            </div>

            {/* 60s Horizon */}
            <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
              <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
                60s Forecast
              </div>
              <div className="text-xl font-black font-mono text-[#292E2A] mt-1">
                {forecast.horizons[60].predictedQueue}
                <span className="text-xs font-semibold ml-1 text-[#858D84]">
                  ({forecast.horizons[60].deltaFromCurrent >= 0 ? '+' : ''}
                  {forecast.horizons[60].deltaFromCurrent})
                </span>
              </div>
              <div className="text-[10px] text-[#858D84] mt-0.5">
                {forecast.horizons[60].predictedDensity}% est. density
              </div>
            </div>

            {/* 120s Horizon */}
            <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
              <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
                120s Forecast
              </div>
              <div className="text-xl font-black font-mono text-[#292E2A] mt-1">
                {forecast.horizons[120].predictedQueue}
                <span className="text-xs font-semibold ml-1 text-[#858D84]">
                  ({forecast.horizons[120].deltaFromCurrent >= 0 ? '+' : ''}
                  {forecast.horizons[120].deltaFromCurrent})
                </span>
              </div>
              <div className="text-[10px] text-[#858D84] mt-0.5">
                {forecast.horizons[120].predictedDensity}% est. density
              </div>
            </div>

            {/* Risk Level */}
            <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
              <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
                Congestion Risk
              </div>
              <div className="mt-1.5">
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                    RISK_BADGE_CLASSES[forecast.riskLevel]
                  }`}
                >
                  {forecast.riskLevel === 'HIGH' || forecast.riskLevel === 'CRITICAL' ? (
                    <AlertTriangle className="w-3 h-3" />
                  ) : (
                    <Activity className="w-3 h-3" />
                  )}
                  <span>{forecast.riskLevel}</span>
                </span>
              </div>
              <div className="text-[10px] text-[#858D84] mt-1">
                Corridor peak: {summary?.corridorRiskLevel ?? forecast.riskLevel}
              </div>
            </div>

            {/* Confidence */}
            <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#EAECE6]">
              <div className="text-[10px] uppercase tracking-wider text-[#858D84] font-semibold">
                Confidence
              </div>
              <div className="text-xl font-black font-mono text-[#527C65] mt-1 flex items-center gap-1.5">
                <Gauge className="w-4 h-4" />
                <span>{Math.round(forecast.confidence * 100)}%</span>
              </div>
              <div className="text-[10px] text-[#858D84] mt-0.5">
                {forecast.windowSamples}/30s window • {forecast.source === 'backend' ? 'Backend' : 'Local'}
              </div>
            </div>
          </div>

          {/* Rolling Flow Summary + Prediction Factors Explanation */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="p-3.5 rounded-xl bg-[#F7F7F2] border border-[#EAECE6] space-y-2 text-xs">
              <div className="font-bold text-[#292E2A] uppercase tracking-wider text-[11px]">
                Rolling Telemetry Rates ({selectedNode?.name ?? forecast.intersectionId})
              </div>
              <div className="flex items-center justify-between text-[#858D84]">
                <span>Arrival Rate (EMA):</span>
                <span className="font-mono font-semibold text-[#292E2A]">{forecast.arrivalRatePerMin} veh/min</span>
              </div>
              <div className="flex items-center justify-between text-[#858D84]">
                <span>Departure Rate (EMA):</span>
                <span className="font-mono font-semibold text-[#527C65]">{forecast.departureRatePerMin} veh/min</span>
              </div>
              <div className="flex items-center justify-between text-[#858D84]">
                <span>Queue Trend Slope:</span>
                <span className="font-mono font-semibold text-[#292E2A]">
                  {forecast.queueSlopePerMin >= 0 ? '+' : ''}
                  {forecast.queueSlopePerMin} veh/min
                </span>
              </div>
              {summary && (
                <div className="pt-1.5 border-t border-[#EAECE6] flex items-center justify-between text-[#858D84]">
                  <span>Corridor Total (Now → 60s):</span>
                  <span className="font-mono font-semibold text-[#292E2A]">
                    {summary.totalCurrentQueue} → {summary.predictedTotalQueue60s}
                  </span>
                </div>
              )}
            </div>

            <div className="lg:col-span-2 p-3.5 rounded-xl bg-[#FAFBF8] border border-[#EAECE6] space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#292E2A] uppercase tracking-wider text-[11px]">
                  Prediction Factors & Explanation
                </span>
                <span className="text-[11px] font-mono text-[#858D84]">
                  T+{forecast.generatedAtSimSec}s
                </span>
              </div>
              <p className="text-xs text-[#292E2A]">{forecast.summary}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {forecast.factors.map((factor) => (
                  <div
                    key={factor.code}
                    className="p-2 rounded-lg bg-white border border-[#EAECE6] flex items-start gap-2 text-xs"
                  >
                    <span className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${IMPACT_DOT_CLASSES[factor.impact]}`} />
                    <div>
                      <div className="font-semibold text-[#292E2A]">{factor.label}</div>
                      <div className="text-[11px] text-[#858D84]">{factor.detail}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export const PredictiveForecastPanel: React.FC = () => {
  const {
    corridorState,
    selectedCorridorNodeId,
    setSelectedCorridorNodeId,
    globalStrategy,
    nodeStrategies,
    primaryForecast,
  } = useTraffic();

  return (
    <PredictiveForecastPanelView
      corridorState={corridorState}
      selectedCorridorNodeId={selectedCorridorNodeId}
      onSelectNode={setSelectedCorridorNodeId}
      globalStrategy={globalStrategy}
      nodeStrategies={nodeStrategies}
      primaryForecast={primaryForecast}
    />
  );
};

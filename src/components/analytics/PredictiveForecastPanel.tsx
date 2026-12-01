import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Gauge,
  TrendingUp,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import { CongestionForecast, ForecastRiskLevel } from '../../types/traffic';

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

export const PredictiveForecastPanel: React.FC = () => {
  const {
    corridorState,
    selectedCorridorNodeId,
    setSelectedCorridorNodeId,
    primaryForecast,
  } = useTraffic();

  const selectedNode =
    corridorState.intersections.find((node) => node.id === selectedCorridorNodeId) ??
    corridorState.intersections[0];

  const forecast: CongestionForecast | null =
    corridorState.forecastSummary?.nodeForecasts?.[selectedNode?.id ?? ''] ??
    selectedNode?.forecast ??
    primaryForecast;

  const summary = corridorState.forecastSummary;
  const currentQueue = selectedNode?.intersection.totalVehiclesQueued ?? forecast?.currentQueue ?? 0;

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
          <h3 className="text-sm font-bold text-[#292E2A] uppercase tracking-wider flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-[#527C65]" />
            <span>Predictive Congestion Forecast</span>
          </h3>
          <p className="text-xs text-[#858D84] mt-0.5">
            Deterministic 30s / 60s / 120s queue horizon model from rolling arrival and departure rates (telemetry only)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {corridorState.intersections.map((node) => {
            const isSelected = node.id === selectedNode?.id;
            const nodeRisk = node.forecast?.riskLevel ?? 'LOW';
            return (
              <button
                key={node.id}
                onClick={() => setSelectedCorridorNodeId(node.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                  isSelected
                    ? 'bg-[#527C65] text-white border-[#527C65]'
                    : 'bg-[#F7F7F2] text-[#292E2A] border-[#EAECE6] hover:bg-[#EAF3EB]'
                }`}
              >
                <span>{node.id}</span>
                {node.forecast && (
                  <span className={`ml-1.5 text-[10px] ${isSelected ? 'text-white/90' : 'text-[#858D84]'}`}>
                    ({nodeRisk})
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Forecast Cards */}
      {!forecast ? (
        <div className="p-4 rounded-xl bg-[#F7F7F2] border border-[#EAECE6] flex items-center justify-between text-xs text-[#858D84]">
          <span>
            Current queue on <strong className="text-[#292E2A]">{selectedNode?.id ?? 'int-02'}</strong>: {currentQueue}{' '}
            vehicles. Start or step the simulation to populate rolling forecast horizons.
          </span>
          <span className="font-mono font-semibold text-[#527C65]">0/30s window</span>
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

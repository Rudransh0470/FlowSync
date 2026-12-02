import React from 'react';
import { AlertTriangle, Cpu, GitBranch, Layers, ShieldAlert, TrendingUp } from 'lucide-react';
import { validateForecastForOptimization } from '../../engine/predictiveOptimizer';
import { CongestionForecast, OptimizationDecision, OptimizationStrategy } from '../../types/traffic';

export interface StrategyMetadata {
  id: OptimizationStrategy;
  label: string;
  shortLabel: string;
  description: string;
  detail: string;
}

export const STRATEGY_OPTIONS: readonly StrategyMetadata[] = [
  {
    id: 'fixed',
    label: 'Fixed',
    shortLabel: 'Fixed Cycle',
    description: 'Predictable fixed-duration cycles.',
    detail: '38s N-S / 28s E-W cycle targets clamped safely inside configured bounds.',
  },
  {
    id: 'webster',
    label: 'Webster',
    shortLabel: 'Webster Adaptive',
    description: 'Adaptive optimization based on current traffic demand.',
    detail: 'Default • Balances live queue volume, lane density, and anti-starvation wait limits.',
  },
  {
    id: 'predictive',
    label: 'Predictive',
    shortLabel: 'Predictive Adaptive',
    description: 'Adaptive optimization informed by congestion forecasts.',
    detail: 'Uses valid 30s/60s/120s forecasts with automatic Webster fallback if unavailable or stale.',
  },
] as const;

export const STRATEGY_METADATA_BY_ID: Record<OptimizationStrategy, StrategyMetadata> = {
  fixed: STRATEGY_OPTIONS[0],
  webster: STRATEGY_OPTIONS[1],
  predictive: STRATEGY_OPTIONS[2],
};

export type ActiveControlSourceMode =
  | 'emergency'
  | 'fixed'
  | 'webster'
  | 'predictive_forecast'
  | 'predictive_fallback';

export interface IntersectionStrategyStatus {
  globalStrategy: OptimizationStrategy;
  configuredStrategy: OptimizationStrategy;
  isOverridden: boolean;
  sourceMode: ActiveControlSourceMode;
  activeControlLabel: string;
  fallbackReason: string | null;
  forecastValidNow: boolean;
  forecastStatusLabel: string;
}

export interface DeriveNodeStrategyStatusParams {
  globalStrategy: OptimizationStrategy;
  configuredStrategy: OptimizationStrategy;
  simulationSecond: number;
  emergencyActive: boolean;
  emergencyDirection?: string | null;
  latestDecision?: OptimizationDecision;
  forecast?: CongestionForecast | null;
}

/**
 * Predictive forecast telemetry panel is relevant only when global strategy
 * or at least one corridor intersection is configured to `predictive`.
 */
export function isPredictivePanelRelevant(
  globalStrategy: OptimizationStrategy,
  nodeStrategies: Record<string, OptimizationStrategy>
): boolean {
  if (globalStrategy === 'predictive') {
    return true;
  }
  return Object.values(nodeStrategies).some((strategy) => strategy === 'predictive');
}

/**
 * Derives an honest, unambiguous view of configured strategy vs override vs actual
 * active controller behavior without falsely claiming predictive optimization when
 * Webster fallback is in effect.
 */
export function deriveIntersectionStrategyStatus(
  params: DeriveNodeStrategyStatusParams
): IntersectionStrategyStatus {
  const {
    globalStrategy,
    configuredStrategy,
    simulationSecond,
    emergencyActive,
    emergencyDirection,
    latestDecision,
    forecast,
  } = params;

  const isOverridden = configuredStrategy !== globalStrategy;
  const forecastCheck = validateForecastForOptimization(forecast, simulationSecond);

  let forecastStatusLabel = 'Valid & Fresh';
  if (!forecast) {
    forecastStatusLabel = 'Unavailable';
  } else if (!forecastCheck.valid) {
    if (forecastCheck.forecastAgeSec !== null && forecastCheck.forecastAgeSec < 0) {
      forecastStatusLabel = 'Future Timestamp Rejected';
    } else if (forecastCheck.forecastAgeSec !== null && forecastCheck.forecastAgeSec > 6) {
      forecastStatusLabel = `Stale (${forecastCheck.forecastAgeSec}s > 6s)`;
    } else if (forecast.windowSamples < 4) {
      forecastStatusLabel = `Under-warmed (${forecast.windowSamples}/4 samples)`;
    } else {
      forecastStatusLabel = `Low Confidence (${Math.round(forecast.confidence * 100)}%)`;
    }
  } else if (forecastCheck.forecastAgeSec !== null) {
    forecastStatusLabel = `Fresh (${forecastCheck.forecastAgeSec}s lag)`;
  }

  if (emergencyActive) {
    return {
      globalStrategy,
      configuredStrategy,
      isOverridden,
      sourceMode: 'emergency',
      activeControlLabel: `Emergency Override${emergencyDirection ? ` (${emergencyDirection.toUpperCase()})` : ''}`,
      fallbackReason: null,
      forecastValidNow: forecastCheck.valid,
      forecastStatusLabel,
    };
  }

  if (configuredStrategy === 'fixed') {
    return {
      globalStrategy,
      configuredStrategy,
      isOverridden,
      sourceMode: 'fixed',
      activeControlLabel: 'Fixed Cycle Control',
      fallbackReason: null,
      forecastValidNow: forecastCheck.valid,
      forecastStatusLabel,
    };
  }

  if (configuredStrategy === 'webster') {
    return {
      globalStrategy,
      configuredStrategy,
      isOverridden,
      sourceMode: 'webster',
      activeControlLabel: 'Webster Demand Control',
      fallbackReason: null,
      forecastValidNow: forecastCheck.valid,
      forecastStatusLabel,
    };
  }

  // Configured to `predictive`: inspect actual controller decision telemetry + live forecast state
  const decisionMatchesPredictive = latestDecision?.strategy === 'predictive';
  const ctx = decisionMatchesPredictive ? latestDecision?.predictiveContext : undefined;

  if (ctx?.forecastUsed === true && forecastCheck.valid) {
    return {
      globalStrategy,
      configuredStrategy,
      isOverridden,
      sourceMode: 'predictive_forecast',
      activeControlLabel: 'Predictive (Forecast Active)',
      fallbackReason: null,
      forecastValidNow: true,
      forecastStatusLabel,
    };
  }

  if (ctx && ctx.forecastUsed === false) {
    return {
      globalStrategy,
      configuredStrategy,
      isOverridden,
      sourceMode: 'predictive_fallback',
      activeControlLabel: 'Webster Fallback Active',
      fallbackReason: ctx.fallbackReason ?? forecastCheck.reason ?? 'Forecast did not pass validity gate.',
      forecastValidNow: forecastCheck.valid,
      forecastStatusLabel,
    };
  }

  if (!forecastCheck.valid) {
    return {
      globalStrategy,
      configuredStrategy,
      isOverridden,
      sourceMode: 'predictive_fallback',
      activeControlLabel: 'Webster Fallback Active',
      fallbackReason: forecastCheck.reason ?? 'Valid forecast unavailable.',
      forecastValidNow: false,
      forecastStatusLabel,
    };
  }

  // Live forecast is valid now, waiting for next controller decision cycle under `predictive`
  return {
    globalStrategy,
    configuredStrategy,
    isOverridden,
    sourceMode: 'predictive_fallback',
    activeControlLabel: 'Webster Fallback (Awaiting Cycle)',
    fallbackReason: 'Holding Webster baseline until next signal optimization cycle applies forecast.',
    forecastValidNow: true,
    forecastStatusLabel,
  };
}

interface StrategyStatusBadgeProps {
  globalStrategy: OptimizationStrategy;
  configuredStrategy: OptimizationStrategy;
  simulationSecond: number;
  emergencyActive: boolean;
  emergencyDirection?: string | null;
  latestDecision?: OptimizationDecision;
  forecast?: CongestionForecast | null;
  compact?: boolean;
}

const SOURCE_BADGE_CLASSES: Record<ActiveControlSourceMode, string> = {
  emergency: 'bg-[#FCEEED] text-[#D96A60] border-[#F4C7C3]',
  fixed: 'bg-[#F7F7F2] text-[#292E2A] border-[#D8DCD3]',
  webster: 'bg-[#EAF3EB] text-[#527C65] border-[#CDE3D2]',
  predictive_forecast: 'bg-[#EAF3EB] text-[#527C65] border-[#8FBFA0]',
  predictive_fallback: 'bg-[#FAF3E8] text-[#B88322] border-[#F2DFBE]',
};

/**
 * Displays Global vs Per-Node Override vs Actual Active Control mode for an intersection.
 */
export const StrategyStatusBadge: React.FC<StrategyStatusBadgeProps> = ({
  globalStrategy,
  configuredStrategy,
  simulationSecond,
  emergencyActive,
  emergencyDirection,
  latestDecision,
  forecast,
  compact = false,
}) => {
  const status = deriveIntersectionStrategyStatus({
    globalStrategy,
    configuredStrategy,
    simulationSecond,
    emergencyActive,
    emergencyDirection,
    latestDecision,
    forecast,
  });

  const configuredMeta = STRATEGY_METADATA_BY_ID[status.configuredStrategy];
  const globalMeta = STRATEGY_METADATA_BY_ID[status.globalStrategy];

  const renderModeIcon = () => {
    if (status.sourceMode === 'emergency') return <ShieldAlert className="w-3 h-3 shrink-0" />;
    if (status.sourceMode === 'predictive_forecast') return <TrendingUp className="w-3 h-3 shrink-0" />;
    if (status.sourceMode === 'predictive_fallback') return <AlertTriangle className="w-3 h-3 shrink-0" />;
    if (status.sourceMode === 'fixed') return <Layers className="w-3 h-3 shrink-0" />;
    return <Cpu className="w-3 h-3 shrink-0" />;
  };

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
        {/* Global vs Override Scope Pill */}
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border ${
            status.isOverridden
              ? 'bg-[#EDF3F8] text-[#2B5B7A] border-[#C6D8E8]'
              : 'bg-[#F7F7F2] text-[#697268] border-[#EAECE6]'
          }`}
          title={
            status.isOverridden
              ? `Per-intersection override: ${configuredMeta.label} (Global: ${globalMeta.label})`
              : `Following global corridor strategy: ${globalMeta.label}`
          }
        >
          <GitBranch className="w-2.5 h-2.5 shrink-0" />
          {status.isOverridden
            ? `Override: ${configuredMeta.label} (Global: ${globalMeta.label})`
            : `Global: ${globalMeta.label}`}
        </span>

        {/* Actual Active Control Mode Pill */}
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border ${
            SOURCE_BADGE_CLASSES[status.sourceMode]
          }`}
        >
          {renderModeIcon()}
          <span>{status.activeControlLabel}</span>
        </span>
      </div>

      {!compact && status.sourceMode === 'predictive_fallback' && status.fallbackReason && (
        <div className="text-[10px] text-[#8A5F14] bg-[#FAF3E8] border border-[#F2DFBE] rounded-lg px-2 py-1 leading-snug">
          {status.fallbackReason}
        </div>
      )}
    </div>
  );
};

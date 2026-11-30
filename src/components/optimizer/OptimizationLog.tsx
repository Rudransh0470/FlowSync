import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Filter,
  Info,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Siren,
  Sliders,
} from 'lucide-react';
import { useTraffic } from '../../context/TrafficContext';
import { AIActivityLogEntry } from '../../types/traffic';

export const OptimizationLog: React.FC = () => {
  const { activityLogs } = useTraffic();
  const [filterType, setFilterType] = useState<string>('ALL');

  const filteredLogs = activityLogs.filter((log) => {
    if (filterType === 'ALL') return true;
    return log.eventType === filterType;
  });

  const getEventBadge = (type: AIActivityLogEntry['eventType']) => {
    switch (type) {
      case 'PHASE_CHANGE':
        return {
          bg: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
          icon: RefreshCw,
          label: 'Phase Change',
        };
      case 'OPTIMIZATION_CYCLE':
        return {
          bg: 'bg-cyan-500/10 text-cyan-400 border-cyan-500/30',
          icon: Cpu,
          label: 'Optimizer',
        };
      case 'STARVATION_PREVENTION':
        return {
          bg: 'bg-amber-500/10 text-amber-400 border-amber-500/30',
          icon: AlertTriangle,
          label: 'Anti-Starvation',
        };
      case 'SAFETY_CHECK':
        return {
          bg: 'bg-blue-500/10 text-blue-400 border-blue-500/30',
          icon: ShieldCheck,
          label: 'Safety Invariant',
        };
      case 'EMERGENCY_OVERRIDE':
        return {
          bg: 'bg-rose-500/10 text-rose-400 border-rose-500/30',
          icon: Siren,
          label: 'Emergency',
        };
      default:
        return {
          bg: 'bg-slate-800 text-slate-400 border-slate-700',
          icon: Info,
          label: 'System',
        };
    }
  };

  return (
    <div className="rounded-xl bg-slate-900 border border-slate-800 p-5 space-y-4">
      {/* Header and Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <ScrollText className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">AI Activity & Optimization Decision Log</h3>
            <p className="text-[11px] text-slate-400">
              Deterministic sequence of all signal decisions and clearance transitions
            </p>
          </div>
        </div>

        {/* Filter Badges */}
        <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800 text-[11px]">
          <Filter className="w-3.5 h-3.5 text-slate-500 ml-1.5 mr-0.5" />
          {['ALL', 'OPTIMIZATION_CYCLE', 'PHASE_CHANGE', 'STARVATION_PREVENTION', 'SAFETY_CHECK', 'EMERGENCY_OVERRIDE'].map(
            (t) => (
              <button
                key={t}
                onClick={() => setFilterType(t)}
                className={`px-2 py-1 rounded transition-all font-medium ${
                  filterType === t
                    ? 'bg-emerald-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t === 'ALL'
                  ? 'All'
                  : t === 'OPTIMIZATION_CYCLE'
                  ? 'Optimizations'
                  : t === 'PHASE_CHANGE'
                  ? 'Phases'
                  : t === 'STARVATION_PREVENTION'
                  ? 'Starvation'
                  : t === 'SAFETY_CHECK'
                  ? 'Safety'
                  : 'Emergency'}
              </button>
            )
          )}
        </div>
      </div>

      {/* Log Feed */}
      <div className="space-y-2.5 max-h-[480px] overflow-y-auto pr-1">
        {filteredLogs.length === 0 ? (
          <div className="p-8 text-center text-slate-500 text-xs bg-slate-950/40 rounded-xl border border-slate-800/80">
            No activity log entries matching the selected filter.
          </div>
        ) : (
          filteredLogs.map((entry) => {
            const badge = getEventBadge(entry.eventType);
            const Icon = badge.icon;
            return (
              <div
                key={entry.id}
                className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800/90 hover:border-slate-700 transition-all space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${badge.bg}`}
                    >
                      <Icon className="w-3 h-3" />
                      <span>{badge.label}</span>
                    </span>
                    <h5 className="text-xs font-bold text-slate-200">{entry.title}</h5>
                  </div>
                  <span className="text-[10.5px] font-mono text-slate-500">{entry.timestamp}</span>
                </div>

                <p className="text-xs text-slate-300 leading-relaxed pl-1">{entry.description}</p>

                {entry.metadata && Object.keys(entry.metadata).length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1 pl-1 text-[10.5px] text-slate-400 font-mono">
                    {Object.entries(entry.metadata).map(([key, val]) => (
                      <span key={key} className="bg-slate-900 px-2 py-0.5 rounded border border-slate-800">
                        {key}: <strong className="text-slate-200">{String(val)}</strong>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

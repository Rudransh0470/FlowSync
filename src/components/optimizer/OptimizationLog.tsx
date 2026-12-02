import React, { useState } from 'react';
import {
  AlertTriangle,
  Cpu,
  Filter,
  Info,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Siren,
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
          bg: 'bg-sage-light text-sage border-sage-border',
          icon: RefreshCw,
          label: 'Phase Change',
        };
      case 'OPTIMIZATION_CYCLE':
        return {
          bg: 'bg-[#EEF3F8] text-[#3E688A] border-[#D1E0ED]',
          icon: Cpu,
          label: 'Optimizer',
        };
      case 'STARVATION_PREVENTION':
        return {
          bg: 'bg-amber-light text-amber-dark border-amber-border',
          icon: AlertTriangle,
          label: 'Anti-Starvation',
        };
      case 'SAFETY_CHECK':
        return {
          bg: 'bg-[#F0F5F2] text-[#487358] border-[#CCE0D3]',
          icon: ShieldCheck,
          label: 'Safety Invariant',
        };
      case 'EMERGENCY_OVERRIDE':
        return {
          bg: 'bg-traffic-red-light text-[#A8453B] border-[#F5CDCA]',
          icon: Siren,
          label: 'Emergency',
        };
      default:
        return {
          bg: 'bg-surface-ground text-content-secondary border-surface-border',
          icon: Info,
          label: 'System',
        };
    }
  };

  return (
    <div className="rounded-2xl bg-white border border-surface-border p-5 space-y-4 shadow-card">
      {/* Header and Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-surface-border">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-sage-light border border-sage-border flex items-center justify-center text-sage">
            <ScrollText className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-content-primary">Optimization Decision Log</h3>
            <p className="text-[11px] text-content-secondary">
              Deterministic sequence of all signal decisions and clearance transitions
            </p>
          </div>
        </div>

        {/* Filter Badges */}
        <div className="flex items-center gap-1 bg-surface-ground p-1 rounded-xl border border-surface-border text-xs">
          <Filter className="w-3.5 h-3.5 text-content-muted ml-1.5 mr-0.5" />
          {['ALL', 'OPTIMIZATION_CYCLE', 'PHASE_CHANGE', 'STARVATION_PREVENTION', 'SAFETY_CHECK', 'EMERGENCY_OVERRIDE'].map(
            (t) => (
              <button
                key={t}
                onClick={() => setFilterType(t)}
                className={`px-2 py-1 rounded-lg transition-all font-medium ${
                  filterType === t
                    ? 'bg-white text-sage shadow-xs border border-surface-border'
                    : 'text-content-secondary hover:text-content-primary'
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
          <div className="p-8 text-center text-content-muted text-xs bg-surface-ground rounded-xl border border-surface-border">
            No activity log entries matching the selected filter.
          </div>
        ) : (
          filteredLogs.map((entry) => {
            const badge = getEventBadge(entry.eventType);
            const Icon = badge.icon;
            return (
              <div
                key={entry.id}
                className="p-3.5 rounded-xl bg-surface-ground border border-surface-border hover:border-sage-border transition-all space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${badge.bg}`}
                    >
                      <Icon className="w-3 h-3" />
                      <span>{badge.label}</span>
                    </span>
                    <h4 className="text-xs font-bold text-content-primary">{entry.title}</h4>
                  </div>
                  <span className="text-[10.5px] font-mono text-content-muted">{entry.timestamp}</span>
                </div>

                <p className="text-xs text-content-secondary leading-relaxed pl-1">{entry.description}</p>

                {entry.metadata && Object.keys(entry.metadata).length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1 pl-1 text-[10.5px] text-content-secondary font-mono">
                    {Object.entries(entry.metadata).map(([key, val]) => (
                      <span key={key} className="bg-white px-2 py-0.5 rounded-md border border-surface-border">
                        {key}: <strong className="text-content-primary">{String(val)}</strong>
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

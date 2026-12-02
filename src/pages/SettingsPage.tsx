
import React from 'react';
import {
  Clock,
  RefreshCw,
  RotateCcw,
  Server,
} from 'lucide-react';
import { useTraffic } from '../context/TrafficContext';

export const SettingsPage: React.FC = () => {
  const {
    config,
    updateConfig,
    backendStatus,
    checkBackendConnection,
    resetSimulation,
    useBackendOptimizer,
    setUseBackendOptimizer,
    activeOptimizerSource,
  } = useTraffic();

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Header */}
      <div className="p-5 rounded-2xl bg-white border border-surface-border shadow-card flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-content-primary tracking-tight">
            System Settings & Parameters
          </h1>
          <p className="text-xs text-content-secondary mt-0.5">
            Configure safety clearance intervals, minimum green limits, and anti-starvation thresholds
          </p>
        </div>

        <button
          onClick={resetSimulation}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-surface-ground hover:bg-white text-xs font-semibold text-content-primary border border-surface-border shadow-xs transition-all"
        >
          <RotateCcw className="w-3.5 h-3.5 text-content-secondary" />
          <span>Reset Simulation State</span>
        </button>
      </div>

      {/* Timing Parameters Grid */}
      <div className="p-5 rounded-2xl bg-white border border-surface-border shadow-card space-y-5">
        <h2 className="text-sm font-bold text-content-primary uppercase tracking-wider flex items-center gap-2 pb-2 border-b border-surface-border">
          <Clock className="w-4 h-4 text-sage" />
          <span>Signal Timing & Clearance Intervals</span>
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Minimum Green Duration */}
          <div className="space-y-2 p-4 rounded-xl bg-surface-ground border border-surface-border">
            <div className="flex justify-between text-xs">
              <span className="font-bold text-content-primary">Minimum Green Time</span>
              <span className="font-mono text-sage font-bold">
                {config.minGreenTime} seconds
              </span>
            </div>
            <p className="text-[11px] text-content-secondary">
              Guarantees vehicles that receive green have sufficient time to accelerate and clear the stop line.
            </p>
            <input
              type="range"
              aria-label="Minimum Green Time"
              min="5"
              max="25"
              value={config.minGreenTime}
              onChange={(e) =>
                updateConfig({ minGreenTime: Number(e.target.value) })
              }
              className="w-full accent-sage cursor-pointer"
            />
          </div>

          {/* Maximum Green Duration */}
          <div className="space-y-2 p-4 rounded-xl bg-surface-ground border border-surface-border">
            <div className="flex justify-between text-xs">
              <span className="font-bold text-content-primary">Maximum Green Time</span>
              <span className="font-mono text-sage font-bold">
                {config.maxGreenTime} seconds
              </span>
            </div>
            <p className="text-[11px] text-content-secondary">
              Upper bound preventing heavy corridor queues from monopolizing the green signal indefinitely.
            </p>
            <input
              type="range"
              aria-label="Maximum Green Time"
              min="25"
              max="90"
              value={config.maxGreenTime}
              onChange={(e) =>
                updateConfig({ maxGreenTime: Number(e.target.value) })
              }
              className="w-full accent-sage cursor-pointer"
            />
          </div>

          {/* Yellow Clearance Interval */}
          <div className="space-y-2 p-4 rounded-xl bg-surface-ground border border-surface-border">
            <div className="flex justify-between text-xs">
              <span className="font-bold text-content-primary">Yellow Clearance Time</span>
              <span className="font-mono text-amber-dark font-bold">
                {config.yellowTime} seconds
              </span>
            </div>
            <p className="text-[11px] text-content-secondary">
              Mandatory clearance duration before red signal. Complies with standard deceleration curves.
            </p>
            <input
              type="range"
              aria-label="Yellow Clearance Time"
              min="3"
              max="6"
              value={config.yellowTime}
              onChange={(e) =>
                updateConfig({ yellowTime: Number(e.target.value) })
              }
              className="w-full accent-amber cursor-pointer"
            />
          </div>

          {/* All-Red Clearance Interval */}
          <div className="space-y-2 p-4 rounded-xl bg-surface-ground border border-surface-border">
            <div className="flex justify-between text-xs">
              <span className="font-bold text-content-primary">All-Red Clearance Interval</span>
              <span className="font-mono text-traffic-red font-bold">
                {config.allRedTime} seconds
              </span>
            </div>
            <p className="text-[11px] text-content-secondary">
              Complete intersection lockout where all 4 directions display RED to clear trailing vehicles before switch.
            </p>
            <input
              type="range"
              aria-label="All-Red Clearance Interval"
              min="1"
              max="5"
              value={config.allRedTime}
              onChange={(e) =>
                updateConfig({ allRedTime: Number(e.target.value) })
              }
              className="w-full accent-traffic-red cursor-pointer"
            />
          </div>

          {/* Anti-Starvation Threshold */}
          <div className="space-y-2 p-4 rounded-xl bg-surface-ground border border-surface-border md:col-span-2">
            <div className="flex justify-between text-xs">
              <span className="font-bold text-content-primary">
                Anti-Starvation Wait Threshold
              </span>
              <span className="font-mono text-sage font-bold">
                {config.starvationThreshold} seconds
              </span>
            </div>
            <p className="text-[11px] text-content-secondary">
              When any approach's oldest waiting vehicle exceeds this duration, priority is granted regardless of opposing volume.
            </p>
            <input
              type="range"
              aria-label="Anti-Starvation Wait Threshold"
              min="20"
              max="90"
              value={config.starvationThreshold}
              onChange={(e) =>
                updateConfig({ starvationThreshold: Number(e.target.value) })
              }
              className="w-full accent-sage cursor-pointer"
            />
          </div>
        </div>
      </div>

      {/* Backend & Connectivity Settings */}
      <div className="p-5 rounded-2xl bg-white border border-surface-border shadow-card space-y-4">
        <div className="flex items-center justify-between pb-2 border-b border-surface-border">
          <h2 className="text-sm font-bold text-content-primary uppercase tracking-wider flex items-center gap-2">
            <Server className="w-4 h-4 text-sage" />
            <span>FastAPI Backend Telemetry</span>
          </h2>

          <button
            onClick={() => checkBackendConnection()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-ground hover:bg-white text-xs font-semibold text-content-primary border border-surface-border shadow-xs transition-all"
          >
            <RefreshCw className="w-3.5 h-3.5 text-content-secondary" />
            <span>Re-Probe Backend</span>
          </button>
        </div>

        {/* Backend Optimizer Source & Toggle Control */}
        <div className="p-4 rounded-xl bg-surface-ground border border-surface-border space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-content-primary flex items-center gap-2 flex-wrap">
                <span>Backend Optimization Dispatch</span>

                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                    !useBackendOptimizer
                      ? 'bg-white text-content-secondary border-surface-border'
                      : backendStatus === 'offline'
                        ? 'bg-amber-50 text-amber-700 border-amber-200'
                        : backendStatus === 'checking'
                          ? 'bg-sky-50 text-sky-700 border-sky-200'
                          : activeOptimizerSource === 'backend'
                            ? 'bg-sage-light text-sage border-sage-border'
                            : 'bg-white text-content-secondary border-surface-border'
                  }`}
                >
                  {!useBackendOptimizer
                    ? 'Local Optimizer Active'
                    : backendStatus === 'offline'
                      ? 'Backend Unavailable (Fallback Active)'
                      : backendStatus === 'checking'
                        ? 'Probing Backend...'
                        : activeOptimizerSource === 'backend'
                          ? 'Backend Optimizer Active'
                          : 'Local Optimizer Active (Synced)'}
                </span>
              </div>

              <p className="text-[11px] text-content-secondary mt-1">
                Delegate traffic signal optimization decisions to FastAPI
                (POST /api/optimize) with non-blocking async telemetry and automatic local fallback.
              </p>
            </div>

            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                aria-label="Toggle Backend Optimization Dispatch"
                checked={useBackendOptimizer}
                onChange={(e) =>
                  setUseBackendOptimizer(e.target.checked)
                }
                className="sr-only peer"
              />

              {/* Sage theme toggle */}
              <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-sage"></div>
            </label>
          </div>
        </div>

        {/* Backend Connection Status */}
        <div className="p-4 rounded-xl bg-surface-ground border border-surface-border flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-bold text-content-primary">
              Target Endpoint: http://127.0.0.1:8000
            </div>
            <div className="text-[11px] text-content-secondary mt-0.5">
              Current Connection Status:{' '}
              <span
                className={`font-semibold capitalize ${
                  backendStatus === 'connected'
                    ? 'text-sage'
                    : 'text-content-secondary'
                }`}
              >
                {backendStatus === 'connected'
                  ? 'Online (FastAPI Connected)'
                  : 'Offline (In-Browser Standalone Simulation Active)'}
              </span>
            </div>
          </div>

          <div
            className={`px-3 py-1 rounded-full text-xs font-bold border ${
              backendStatus === 'connected'
                ? 'bg-sage-light text-sage border-sage-border'
                : 'bg-white text-content-secondary border-surface-border'
            }`}
          >
            {backendStatus === 'connected' ? 'ONLINE' : 'STANDALONE MODE'}
          </div>
        </div>

        <p className="text-xs text-content-secondary leading-relaxed">
          FlowSync is designed with resilient zero-dependency architecture. When the FastAPI backend is running, it can offload
          telemetry and optimization requests. If the backend is stopped or unavailable, the application runs 100% seamlessly
          in standalone browser simulation mode with identical deterministic rules.
        </p>
      </div>
    </div>
  );
};

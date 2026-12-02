import React from 'react';
import {
  CheckCircle2,
  Clock,
  Gauge,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Sliders,
  Sparkles,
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
      <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between">
        <div>
          <h2 className="text-base font-bold text-white">Simulation & Optimization Parameters</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Configure safety clearance intervals, minimum green limits, and anti-starvation thresholds
          </p>
        </div>

        <button
          onClick={resetSimulation}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Reset Simulation State</span>
        </button>
      </div>

      {/* Timing Parameters Grid */}
      <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-5">
        <h3 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2">
          <Clock className="w-4 h-4 text-emerald-400" />
          <span>Signal Timing & Safety Clearance Windows</span>
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Minimum Green Duration */}
          <div className="space-y-2 p-4 rounded-xl bg-slate-950 border border-slate-800">
            <div className="flex justify-between text-xs">
              <span className="font-bold text-slate-200">Minimum Green Time</span>
              <span className="font-mono text-emerald-400 font-bold">{config.minGreenTime} seconds</span>
            </div>
            <p className="text-[11px] text-slate-400">
              Guarantees vehicles that receive green have sufficient time to accelerate and clear the stop line.
            </p>
            <input
              type="range"
              aria-label="Minimum Green Time"
              min="5"
              max="25"
              value={config.minGreenTime}
              onChange={(e) => updateConfig({ minGreenTime: Number(e.target.value) })}
              className="w-full accent-emerald-500 cursor-pointer"
            />
          </div>

          {/* Maximum Green Duration */}
          <div className="space-y-2 p-4 rounded-xl bg-slate-950 border border-slate-800">
            <div className="flex justify-between text-xs">
              <span className="font-bold text-slate-200">Maximum Green Time</span>
              <span className="font-mono text-emerald-400 font-bold">{config.maxGreenTime} seconds</span>
            </div>
            <p className="text-[11px] text-slate-400">
              Upper bound preventing heavy corridor queues from monopolizing the green signal indefinitely.
            </p>
            <input
              type="range"
              aria-label="Maximum Green Time"
              min="25"
              max="90"
              value={config.maxGreenTime}
              onChange={(e) => updateConfig({ maxGreenTime: Number(e.target.value) })}
              className="w-full accent-emerald-500 cursor-pointer"
            />
          </div>

          {/* Yellow Clearance Interval */}
          <div className="space-y-2 p-4 rounded-xl bg-slate-950 border border-slate-800">
            <div className="flex justify-between text-xs">
              <span className="font-bold text-slate-200">Yellow Clearance Time</span>
              <span className="font-mono text-amber-400 font-bold">{config.yellowTime} seconds</span>
            </div>
            <p className="text-[11px] text-slate-400">
              Mandatory clearance duration before red signal. Complies with MUTCD standard deceleration curves.
            </p>
            <input
              type="range"
              aria-label="Yellow Clearance Time"
              min="3"
              max="6"
              value={config.yellowTime}
              onChange={(e) => updateConfig({ yellowTime: Number(e.target.value) })}
              className="w-full accent-amber-500 cursor-pointer"
            />
          </div>

          {/* All-Red Clearance Interval */}
          <div className="space-y-2 p-4 rounded-xl bg-slate-950 border border-slate-800">
            <div className="flex justify-between text-xs">
              <span className="font-bold text-slate-200">All-Red Clearance Interval</span>
              <span className="font-mono text-rose-400 font-bold">{config.allRedTime} seconds</span>
            </div>
            <p className="text-[11px] text-slate-400">
              Complete intersection lockout where all 4 directions display RED to clear trailing vehicles before switch.
            </p>
            <input
              type="range"
              aria-label="All-Red Clearance Interval"
              min="1"
              max="5"
              value={config.allRedTime}
              onChange={(e) => updateConfig({ allRedTime: Number(e.target.value) })}
              className="w-full accent-rose-500 cursor-pointer"
            />
          </div>

          {/* Anti-Starvation Threshold */}
          <div className="space-y-2 p-4 rounded-xl bg-slate-950 border border-slate-800 md:col-span-2">
            <div className="flex justify-between text-xs">
              <span className="font-bold text-slate-200">Anti-Starvation Wait Threshold</span>
              <span className="font-mono text-cyan-400 font-bold">{config.starvationThreshold} seconds</span>
            </div>
            <p className="text-[11px] text-slate-400">
              When any approach's oldest waiting vehicle exceeds this duration, priority is granted regardless of opposing volume.
            </p>
            <input
              type="range"
              aria-label="Anti-Starvation Wait Threshold"
              min="20"
              max="90"
              value={config.starvationThreshold}
              onChange={(e) => updateConfig({ starvationThreshold: Number(e.target.value) })}
              className="w-full accent-cyan-500 cursor-pointer"
            />
          </div>
        </div>
      </div>

      {/* Backend & Connectivity Settings */}
      <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2">
            <Server className="w-4 h-4 text-cyan-400" />
            <span>FastAPI Backend Integration</span>
          </h3>

          <button
            onClick={() => checkBackendConnection()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Re-Probe Backend</span>
          </button>
        </div>

        {/* Backend Optimizer Source & Toggle Control */}
        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-white flex items-center gap-2">
                <span>Backend Optimization Dispatch</span>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                    !useBackendOptimizer
                      ? 'bg-slate-800 text-slate-300 border-slate-700'
                      : backendStatus === 'offline'
                      ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                      : backendStatus === 'checking'
                      ? 'bg-cyan-500/10 text-cyan-400 border-cyan-500/30'
                      : activeOptimizerSource === 'backend'
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                      : 'bg-slate-800 text-slate-300 border-slate-700'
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
              <p className="text-[11px] text-slate-400 mt-1">
                Delegate traffic signal optimization decisions to FastAPI (<code>POST /api/optimize</code>) with non-blocking async telemetry and automatic local fallback.
              </p>
            </div>

            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                aria-label="Toggle Backend Optimization Dispatch"
                checked={useBackendOptimizer}
                onChange={(e) => setUseBackendOptimizer(e.target.checked)}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-slate-800 peer-focus:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-400 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
            </label>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
          <div>
            <div className="text-xs font-bold text-white">Target Endpoint: http://127.0.0.1:8000</div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              Current Connection Status:{' '}
              <span
                className={`font-semibold capitalize ${
                  backendStatus === 'connected' ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {backendStatus === 'connected' ? 'Online (FastAPI Connected)' : 'Offline (In-Browser Standalone Simulation Active)'}
              </span>
            </div>
          </div>

          <div
            className={`px-3 py-1 rounded-full text-xs font-bold border ${
              backendStatus === 'connected'
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}
          >
            {backendStatus === 'connected' ? 'ONLINE' : 'STANDALONE MODE'}
          </div>
        </div>

        <p className="text-xs text-slate-400 leading-relaxed">
          FlowSync is designed with resilient zero-dependency architecture. When the FastAPI backend is running, it can offload
          telemetry and optimization requests. If the backend is stopped or unavailable, the application runs 100% seamlessly
          in standalone browser simulation mode with identical deterministic rules.
        </p>
      </div>
    </div>
  );
};

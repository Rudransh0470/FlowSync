import React from 'react';
import { NavLink } from 'react-router-dom';
import {
  BarChart3,
  GitCompare,
  Layers,
  MapPin,
  Radio,
  ScrollText,
  Settings,
  ShieldCheck,
  Sliders,
  Cpu,
} from 'lucide-react';
import { useTraffic } from '../context/TrafficContext';

export const Sidebar: React.FC = () => {
  const { intersection, activityLogs } = useTraffic();

  const links = [
    {
      to: '/',
      label: 'Live Dashboard',
      icon: Layers,
      badge: null,
    },
    {
      to: '/map',
      label: 'Corridor Network',
      icon: MapPin,
      badge: '3 Nodes',
    },
    {
      to: '/comparison',
      label: 'Fixed vs Adaptive',
      icon: GitCompare,
      badge: 'Benchmark',
    },
    {
      to: '/optimizer',
      label: 'Rule Engine & Logs',
      icon: Cpu,
      badge: activityLogs.length > 0 ? `${activityLogs.length}` : null,
    },
    {
      to: '/safety',
      label: 'Safety & Diagnostics',
      icon: ShieldCheck,
      badge: 'Active',
    },
    {
      to: '/settings',
      label: 'Configuration',
      icon: Sliders,
      badge: null,
    },
  ];

  return (
    <aside className="w-64 shrink-0 bg-slate-900/60 border-r border-slate-800/80 p-4 flex flex-col justify-between hidden lg:flex">
      <div className="space-y-6">
        {/* Navigation Section */}
        <div>
          <div className="px-3 mb-2 text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
            Operations & Control
          </div>
          <nav className="space-y-1">
            {links.map((link) => {
              const Icon = link.icon;
              return (
                <NavLink
                  key={link.to}
                  to={link.to}
                  className={({ isActive }) =>
                    `flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-semibold transition-all ${
                      isActive
                        ? 'bg-emerald-600/15 text-emerald-300 border border-emerald-500/30 shadow-sm'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                    }`
                  }
                >
                  <div className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4" />
                    <span>{link.label}</span>
                  </div>
                  {link.badge && (
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                      {link.badge}
                    </span>
                  )}
                </NavLink>
              );
            })}
          </nav>
        </div>

        {/* Intersection Status Widget */}
        <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wide">Intersection</span>
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              Synced
            </span>
          </div>

          <div className="text-xs font-semibold text-slate-200 truncate" title={intersection.name}>
            {intersection.name}
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
              <div className="text-slate-400 text-[10px]">Total Queued</div>
              <div className="text-sm font-bold text-white mt-0.5 font-mono">
                {intersection.totalVehiclesQueued} <span className="text-[10px] font-normal text-slate-500">veh</span>
              </div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
              <div className="text-slate-400 text-[10px]">Processed</div>
              <div className="text-sm font-bold text-emerald-400 mt-0.5 font-mono">
                {intersection.totalVehiclesServed}
              </div>
            </div>
          </div>

          <div className="p-2 rounded-lg bg-slate-900/60 border border-slate-800 flex items-center justify-between text-[11px]">
            <span className="text-slate-400">Congestion:</span>
            <span
              className={`font-bold px-1.5 py-0.5 rounded text-[10px] ${
                intersection.overallCongestion === 'CRITICAL'
                  ? 'bg-rose-500/20 text-rose-400'
                  : intersection.overallCongestion === 'HIGH'
                  ? 'bg-orange-500/20 text-orange-400'
                  : intersection.overallCongestion === 'MODERATE'
                  ? 'bg-amber-500/20 text-amber-400'
                  : 'bg-emerald-500/20 text-emerald-400'
              }`}
            >
              {intersection.overallCongestion}
            </span>
          </div>
        </div>
      </div>

      {/* Disclaimers & Integrity Footnote */}
      <div className="p-3 rounded-xl bg-slate-950/40 border border-slate-800/80 text-[10.5px] text-slate-500 space-y-1">
        <div className="flex items-center gap-1.5 text-slate-400 font-semibold">
          <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
          <span>Rule-Based Optimization</span>
        </div>
        <p className="leading-relaxed">
          Deterministic queue-weighting heuristic. Zero neural networks or black-box ML models used.
        </p>
      </div>
    </aside>
  );
};


import React from 'react';
import { NavLink } from 'react-router-dom';
import {
  Cpu,
  GitCompare,
  Layers,
  MapPin,
  ShieldCheck,
  Sliders,
  Users,
  X,
} from 'lucide-react';
import { useTraffic } from '../context/TrafficContext';

interface SidebarProps {
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  mobileOpen,
  onCloseMobile,
}) => {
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

  const congestionColorMap: Record<
    string,
    { bg: string; text: string }
  > = {
    LOW: {
      bg: 'bg-traffic-green-light',
      text: 'text-[#3E744E]',
    },
    MODERATE: {
      bg: 'bg-traffic-yellow-light',
      text: 'text-[#9A7025]',
    },
    HIGH: {
      bg: 'bg-[#FEF2E8]',
      text: 'text-[#C86A2E]',
    },
    CRITICAL: {
      bg: 'bg-traffic-red-light',
      text: 'text-[#A8453B]',
    },
  };

  const currentCongestion =
    congestionColorMap[intersection.overallCongestion] ||
    congestionColorMap.LOW;

  const sidebarContent = (
    <div className="flex flex-col justify-between h-full p-4">
      <div className="space-y-6">
        {/* Navigation */}
        <div>
          <div className="flex items-center justify-between px-3 mb-2">
            <span className="text-[11px] font-bold tracking-wider text-content-muted uppercase">
              Operations
            </span>

            {mobileOpen && (
              <button
                onClick={onCloseMobile}
                className="lg:hidden p-1 rounded-md text-content-secondary hover:text-content-primary hover:bg-surface-ground"
                aria-label="Close menu"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <nav className="space-y-1">
            {links.map((link) => {
              const Icon = link.icon;

              return (
                <NavLink
                  key={link.to}
                  to={link.to}
                  onClick={onCloseMobile}
                  className={({ isActive }) =>
                    `flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-semibold transition-all ${isActive
                      ? 'bg-sage-light text-sage border border-sage-border shadow-xs'
                      : 'text-content-secondary hover:text-content-primary hover:bg-[#F7F7F2]'
                    }`
                  }
                >
                  <div className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{link.label}</span>
                  </div>

                  {link.badge && (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white text-content-secondary border border-surface-border">
                      {link.badge}
                    </span>
                  )}
                </NavLink>
              );
            })}
          </nav>
        </div>

        {/* Live Intersection Status */}
        <div className="p-3.5 rounded-xl bg-surface-ground border border-surface-border space-y-2.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] font-bold text-content-secondary uppercase tracking-wider">
              Primary Node
            </span>

            <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-sage-light text-sage border border-sage-border">
              <span className="w-1.5 h-1.5 rounded-full bg-sage" />
              Live Synced
            </span>
          </div>

          <div
            className="text-xs font-bold text-content-primary truncate"
            title={intersection.name}
          >
            {intersection.name}
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="p-2 rounded-lg bg-white border border-surface-border">
              <div className="text-content-muted text-[10px] flex items-center gap-1">
                <Users className="w-2.5 h-2.5" />
                <span>Queued</span>
              </div>

              <div className="text-sm font-bold text-content-primary mt-0.5 font-mono">
                {intersection.totalVehiclesQueued}{' '}
                <span className="text-[10px] font-normal text-content-muted">
                  veh
                </span>
              </div>
            </div>

            <div className="p-2 rounded-lg bg-white border border-surface-border">
              <div className="text-content-muted text-[10px]">Served</div>

              <div className="text-sm font-bold text-sage mt-0.5 font-mono">
                {intersection.totalVehiclesServed}
              </div>
            </div>
          </div>

          <div className="p-2 rounded-lg bg-white border border-surface-border flex items-center justify-between text-[11px]">
            <span className="text-content-secondary">Congestion:</span>

            <span
              className={`font-bold px-2 py-0.5 rounded text-[10px] ${currentCongestion.bg} ${currentCongestion.text}`}
            >
              {intersection.overallCongestion}
            </span>
          </div>
        </div>
      </div>

      {/* Architecture Footnote */}
      <div className="p-3 rounded-xl bg-surface-ground border border-surface-border text-[11px] text-content-secondary space-y-1">
        <div className="flex items-center gap-1.5 text-content-primary font-semibold text-[11px]">
          <ShieldCheck className="w-3.5 h-3.5 text-sage" />
          <span>Rule-Based Heuristic</span>
        </div>

        <p className="text-[10.5px] text-content-muted leading-relaxed">
          Webster delay minimization & anti-starvation protocol.
          Deterministic non-ML architecture.
        </p>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="w-64 shrink-0 bg-white border-r border-surface-border hidden lg:block h-[calc(100vh-61px)] overflow-y-auto">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/25 backdrop-blur-xs transition-opacity"
            onClick={onCloseMobile}
          />

          <div className="relative w-72 max-w-[85vw] bg-white h-full shadow-dropdown z-10 flex flex-col">
            {sidebarContent}
          </div>
        </div>
      )}
    </>
  );
};

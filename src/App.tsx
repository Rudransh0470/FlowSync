
import React, { Suspense, lazy, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Navbar } from './components/Navbar';
import { Sidebar } from './components/Sidebar';
import { TrafficProvider, useTraffic } from './context/TrafficContext';
import { DashboardPage } from './pages/DashboardPage';

const IntersectionMapPage = lazy(() =>
  import('./pages/IntersectionMapPage').then((m) => ({
    default: m.IntersectionMapPage,
  }))
);

const ComparisonPage = lazy(() =>
  import('./pages/ComparisonPage').then((m) => ({
    default: m.ComparisonPage,
  }))
);

const OptimizerLogsPage = lazy(() =>
  import('./pages/OptimizerLogsPage').then((m) => ({
    default: m.OptimizerLogsPage,
  }))
);

const SafetyPage = lazy(() =>
  import('./pages/SafetyPage').then((m) => ({
    default: m.SafetyPage,
  }))
);

const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({
    default: m.SettingsPage,
  }))
);

const STRATEGY_LABELS = {
  fixed: 'Fixed-Time Cycle',
  webster: 'Webster Delay + Anti-Starvation (No ML)',
  predictive: 'Predictive Adaptive (No ML)',
} as const;

const FooterBar: React.FC = () => {
  const { globalStrategy } = useTraffic();

  return (
    <footer className="bg-white border-t border-surface-border px-4 py-2.5 text-[11px] text-content-secondary flex flex-wrap items-center justify-between gap-2 z-30">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-traffic-green animate-pulse" />
          <span className="text-content-primary font-semibold">
            FlowSync Engine:
          </span>
          <span>Deterministic Heuristic</span>
        </div>

        <span>•</span>

        <div>
          <span>Active Model: </span>
          <span className="text-content-primary font-medium">
            {STRATEGY_LABELS[globalStrategy]}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-4 text-content-muted">
        <span>Node: Main St & Metropolitan Ave</span>
        <span>•</span>
        <span className="text-sage font-semibold">
          Safety Interlocks: Active (0 Faults)
        </span>
      </div>
    </footer>
  );
};

const AppLayout: React.FC = () => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <div className="min-h-screen bg-surface-ground text-content-primary flex flex-col font-sans selection:bg-sage-light selection:text-sage">
      {/* Top Global Navigation Bar */}
      <Navbar
        mobileMenuOpen={mobileMenuOpen}
        onMobileMenuToggle={() =>
          setMobileMenuOpen((prev) => !prev)
        }
      />

      <div className="flex-1 flex overflow-hidden">
        {/* Navigation Sidebar */}
        <Sidebar
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        {/* Main Application Content Area */}
        <main className="flex-1 overflow-y-auto p-4 lg:p-6 bg-surface-ground">
          <div className="max-w-7xl mx-auto space-y-6">
            <Suspense
              fallback={
                <div className="py-12 text-center text-sm text-content-secondary">
                  Loading view...
                </div>
              }
            >
              <Routes>
                <Route path="/" element={<DashboardPage />} />
                <Route path="/map" element={<IntersectionMapPage />} />
                <Route path="/comparison" element={<ComparisonPage />} />
                <Route path="/optimizer" element={<OptimizerLogsPage />} />
                <Route path="/safety" element={<SafetyPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </div>
        </main>
      </div>

      {/* Persistent Bottom Status Bar */}
      <FooterBar />
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <TrafficProvider>
      <BrowserRouter>
        <AppLayout />
      </BrowserRouter>
    </TrafficProvider>
  );
};

export default App;

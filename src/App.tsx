import React, { useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Navbar } from './components/Navbar';
import { Sidebar } from './components/Sidebar';
import { TrafficProvider } from './context/TrafficContext';
import { ComparisonPage } from './pages/ComparisonPage';
import { DashboardPage } from './pages/DashboardPage';
import { IntersectionMapPage } from './pages/IntersectionMapPage';
import { OptimizerLogsPage } from './pages/OptimizerLogsPage';
import { SafetyPage } from './pages/SafetyPage';
import { SettingsPage } from './pages/SettingsPage';

const AppLayout: React.FC = () => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <div className="min-h-screen bg-surface-ground text-content-primary flex flex-col font-sans selection:bg-sage-light selection:text-sage">
      {/* Top Global Navigation Bar */}
      <Navbar
        mobileMenuOpen={mobileMenuOpen}
        onMobileMenuToggle={() => setMobileMenuOpen((prev) => !prev)}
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
            <Routes>
              <Route path="/" element={<DashboardPage />} />
              <Route path="/map" element={<IntersectionMapPage />} />
              <Route path="/comparison" element={<ComparisonPage />} />
              <Route path="/optimizer" element={<OptimizerLogsPage />} />
              <Route path="/safety" element={<SafetyPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
        </main>
      </div>

      {/* Persistent Bottom Status Bar */}
      <footer className="bg-white border-t border-surface-border px-4 py-2.5 text-[11px] text-content-secondary flex flex-wrap items-center justify-between gap-2 z-30">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-traffic-green" />
            <span className="text-content-primary font-semibold">FlowSync Engine:</span>
            <span>Deterministic Heuristic</span>
          </div>
          <span>•</span>
          <div>
            <span>Active Model: </span>
            <span className="text-content-primary font-medium">Webster Delay + Anti-Starvation (Non-ML)</span>
          </div>
        </div>

        <div className="flex items-center gap-4 text-content-muted">
          <span>Node: Main St & Metropolitan Ave</span>
          <span>•</span>
          <span className="text-sage font-semibold">Safety Interlocks: Active (0 Faults)</span>
        </div>
      </footer>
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

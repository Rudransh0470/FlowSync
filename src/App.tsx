import React from 'react';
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

export const App: React.FC = () => {
  return (
    <TrafficProvider>
      <BrowserRouter>
        <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-emerald-500/30 selection:text-emerald-300">
          {/* Top Global Navigation Bar */}
          <Navbar />

          <div className="flex-1 flex overflow-hidden">
            {/* Desktop Navigation Sidebar */}
            <Sidebar />

            {/* Main Application Content Area */}
            <main className="flex-1 overflow-y-auto p-4 lg:p-6 bg-slate-950/90">
              <div className="max-w-7xl mx-auto">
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
          <footer className="bg-slate-900/90 border-t border-slate-800/80 px-4 py-2 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2 z-40">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                <span className="text-slate-300 font-medium">FlowSync Engine:</span>
                <span>Deterministic Heuristic</span>
              </div>
              <span>•</span>
              <div>
                <span>Active Model: </span>
                <span className="text-slate-300">Webster Delay + Anti-Starvation (No ML)</span>
              </div>
            </div>

            <div className="flex items-center gap-4 text-slate-500">
              <span>Intersection: Main St & Metropolitan Ave</span>
              <span>•</span>
              <span className="text-emerald-400 font-medium">Safety Invariants: Verified 0 Faults</span>
            </div>
          </footer>
        </div>
      </BrowserRouter>
    </TrafficProvider>
  );
};

export default App;

import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { SafetyDiagnostics } from '../components/safety/SafetyDiagnostics';

export const SafetyPage: React.FC = () => {
  return (
    <div className="space-y-6">
      <SafetyDiagnostics />
    </div>
  );
};

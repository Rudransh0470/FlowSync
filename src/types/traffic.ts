export type Direction = 'north' | 'south' | 'east' | 'west';

export type SignalState =
  | 'NORTH_SOUTH_GREEN'
  | 'NORTH_SOUTH_YELLOW'
  | 'ALL_RED'
  | 'EAST_WEST_GREEN'
  | 'EAST_WEST_YELLOW';

export type LightColor = 'RED' | 'YELLOW' | 'GREEN';

export type CongestionStatus = 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';

export type ControlMode = 'adaptive' | 'fixed' | 'manual';

export interface DirectionMetrics {
  direction: Direction;
  label: string;
  vehicleCount: number;
  trafficDensity: number; // 0 - 100%
  currentWaitTime: number; // seconds of oldest waiting vehicle
  avgWaitTime: number; // average wait time for current queue
  totalDeparted: number;
  signalLight: LightColor;
  flowRate: number; // incoming vehicles per minute
  maxQueueSeen: number;
}

export interface IntersectionData {
  id: string;
  name: string;
  approaches: Record<Direction, DirectionMetrics>;
  currentPhase: SignalState;
  targetPhase: SignalState;
  phaseTimeElapsed: number; // seconds spent in current phase
  phaseTimeTotal: number; // scheduled total duration for this phase
  countdown: number; // seconds remaining in current phase
  overallCongestion: CongestionStatus;
  totalVehiclesQueued: number;
  totalVehiclesServed: number;
  averageWaitTimeOverall: number;
  safetyViolationDetected: boolean;
  activeClearance: boolean;
  emergencyActive: boolean;
  emergencyDirection: Direction | null;
}

export interface SimulationConfig {
  minGreenTime: number; // e.g. 10s
  maxGreenTime: number; // e.g. 60s
  yellowTime: number; // e.g. 4s
  allRedTime: number; // e.g. 2s
  starvationThreshold: number; // e.g. 50s
  arrivalRateLevel: 'light' | 'moderate' | 'rush_hour' | 'incident';
  simulationSpeed: 1 | 2 | 5;
  pedestrianCall: boolean;
}

export interface OptimizationDecision {
  id: string;
  timestamp: string;
  selectedPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  targetState: SignalState;
  recommendedGreenDuration: number;
  congestionStatus: CongestionStatus;
  reason: string;
  inputs: {
    nsVehicles: number;
    ewVehicles: number;
    nsDensity: number;
    ewDensity: number;
    nsMaxWaitTime: number;
    ewMaxWaitTime: number;
    currentPhase: SignalState;
  };
  metrics: {
    nsScore: number;
    ewScore: number;
    starvationDetected: boolean;
    starvingDirection: Direction | null;
  };
}

export interface AIActivityLogEntry {
  id: string;
  timestamp: string;
  eventType:
    | 'PHASE_CHANGE'
    | 'OPTIMIZATION_CYCLE'
    | 'SAFETY_CHECK'
    | 'STARVATION_PREVENTION'
    | 'EMERGENCY_OVERRIDE'
    | 'SIMULATION_EVENT';
  title: string;
  description: string;
  metadata?: {
    phase?: SignalState;
    duration?: number;
    direction?: Direction;
    metrics?: Record<string, number | string>;
    reason?: string;
  };
  severity: 'info' | 'success' | 'warning' | 'alert';
}

export interface ComparisonMetrics {
  averageWaitTime: number;
  totalProcessed: number;
  averageQueueLength: number;
  trafficEfficiency: number; // 0 - 100%
  peakQueueLength: number;
  currentQueue: number;
  timeUnderCongestionSec: number;
}

export interface DualComparisonState {
  fixedTime: ComparisonMetrics;
  adaptive: ComparisonMetrics;
  history: Array<{
    time: number;
    fixedWait: number;
    adaptiveWait: number;
    fixedQueue: number;
    adaptiveQueue: number;
    fixedThroughput: number;
    adaptiveThroughput: number;
  }>;
}

export interface Vehicle {
  id: string;
  direction: Direction;
  entryTime: number;
  position: number; // 0 to 100 (100 = intersection stop line)
  speed: number;
  hasDeparted: boolean;
  type: 'car' | 'bus' | 'truck' | 'emergency';
  color: string;
}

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

export type OptimizationStrategy = 'fixed' | 'webster' | 'predictive';

export interface PredictiveOptimizationContext {
  forecastUsed: boolean;
  forecastAgeSec: number | null;
  confidenceWeight: number;
  nsPredictiveBonus: number;
  ewPredictiveBonus: number;
  greenAdjustmentSec: number;
  nsAxisSlopePerSec: number;
  ewAxisSlopePerSec: number;
  fallbackReason?: string | null;
}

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
  intersectionId?: string;
  timestamp: string;
  strategy?: OptimizationStrategy;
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
  predictiveContext?: PredictiveOptimizationContext;
  greenWave?: {
    eligible: boolean;
    applied: boolean;
    spillbackThrottled: boolean;
    targetArrivalOffsetSec: number;
    appliedBonus: number;
    approachingPlatoonSize: number;
    suppressionReason?: string | null;
  };
}

export interface AIActivityLogEntry {
  id: string;
  intersectionId?: string;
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
    intersectionId?: string;
    phase?: SignalState;
    duration?: number;
    direction?: Direction;
    metrics?: Record<string, number | string>;
    reason?: string;
    source?: 'local' | 'backend';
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
  intersectionId?: string;
  direction: Direction;
  entryTime: number;
  position: number; // 0 to 100 (100 = intersection stop line)
  speed: number;
  hasDeparted: boolean;
  type: 'car' | 'bus' | 'truck' | 'emergency';
  color: string;
}

export interface InternalVehicleRecord {
  id: string;
  direction: Direction;
  entrySecond: number;
  type: 'car' | 'bus' | 'truck' | 'emergency';
  originIntersectionId?: string;
  corridorEntrySecond?: number;
}

export type InteriorDemandMode = 'full_local' | 'attenuated_corridor' | 'cross_street_only';

export interface CorridorDemandPolicy {
  interiorDemandMode: InteriorDemandMode;
  interiorCorridorScale: number; // 1.0 = full_local (default), 0.35 = attenuated, 0 = cross-street only
}

export interface ModeFlowCounters {
  localGenerated: number;
  transferredIn: number;
  transferredOut: number;
  corridorExited: number;
}

export interface TrafficFlowBreakdown {
  adaptive: ModeFlowCounters;
  fixed: ModeFlowCounters;
}

export interface IntersectionControllerState {
  id: string;
  name: string;
  intersection: IntersectionData;
  simulationSecond: number;
  simulationEpoch: number;
  useBackendOptimizer: boolean;
  activeOptimizerSource: 'local' | 'backend';
  optimizationStrategy?: OptimizationStrategy;
  comparisonData: DualComparisonState;
  optimizationHistory: OptimizationDecision[];
  activityLogs: AIActivityLogEntry[];
  trafficBreakdown?: TrafficFlowBreakdown;
  safetyRejections?: SafetyRejectionRecord[];
  lastSafetyValidation?: SafetyValidationResult | null;
  forecast?: CongestionForecast | null;
}

export type ForecastRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type QueueTrend = 'GROWING' | 'STABLE' | 'DECREASING';

export interface TrafficTelemetrySample {
  second: number;
  arrivals: number;
  departures: number;
  totalQueued: number;
  nsQueued: number;
  ewQueued: number;
  avgWaitTime: number;
  maxWaitTime: number;
  maxDensity: number;
}

export interface PredictionFactor {
  code: string;
  label: string;
  impact: 'increasing' | 'decreasing' | 'neutral';
  detail: string;
}

export interface HorizonPrediction {
  horizonSec: 30 | 60 | 120;
  predictedQueue: number;
  deltaFromCurrent: number;
  predictedDensity: number;
  riskLevel: ForecastRiskLevel;
}

export interface CongestionForecast {
  intersectionId: string;
  generatedAtSimSec: number;
  source: 'local' | 'backend';
  algorithm: string;
  windowSamples: number;
  currentQueue: number;
  arrivalRatePerMin: number;
  departureRatePerMin: number;
  netFlowPerMin: number;
  queueSlopePerMin: number;
  averageWaitTime: number;
  trend: QueueTrend;
  riskLevel: ForecastRiskLevel;
  confidence: number; // 0.25 to 0.95
  horizons: {
    30: HorizonPrediction;
    60: HorizonPrediction;
    120: HorizonPrediction;
  };
  factors: PredictionFactor[];
  summary: string;
}

export interface CorridorForecastSummary {
  simulationSecond: number;
  source: 'local' | 'backend';
  totalCurrentQueue: number;
  predictedTotalQueue30s: number;
  predictedTotalQueue60s: number;
  predictedTotalQueue120s: number;
  corridorRiskLevel: ForecastRiskLevel;
  averageConfidence: number;
  highestRiskIntersectionId: string | null;
  nodeForecasts: Record<string, CongestionForecast>;
}

export interface CorridorTransitRecord {
  vehicle: InternalVehicleRecord;
  vehicleId: string;
  originIntersectionId: string;
  destinationIntersectionId: string;
  departureDirection: Direction;
  arrivalDirection: Direction;
  entrySecond: number;
  expectedArrivalSecond: number;
  isEmergency: boolean;
  mode: 'adaptive' | 'fixed';
}

export interface GreenWaveConfig {
  enabled: boolean;
  progressionSpeedMps: number;
  platoonDetectionWindowSec: number;
  minPlatoonSize: number;
  maxGreenWaveBonus: number;
  spillbackDensityThreshold: number;
  minDownstreamCapacityPct: number;
  linkOffsetsSec?: Record<string, number>;
}

export interface CorridorLinkState {
  id: string;
  fromIntersectionId: string;
  toIntersectionId: string;
  fromDepartureDirection: Direction;
  toArrivalDirection: Direction;
  distanceMeters: number;
  nominalSpeedMps: number;
  baseTravelTimeSec: number;
  currentTravelTimeSec: number;
  currentFixedTravelTimeSec: number;
  vehiclesInTransit: number;
  fixedVehiclesInTransit: number;
  arrivingSoonCount: number;
  fixedArrivingSoonCount?: number;
  platoonDetected?: boolean;
  greenWaveOffsetSec: number;
  cumulativeOffsetSec?: number;
  continuationRate: number;
}

export interface CorridorState {
  corridorId: string;
  simulationSecond: number;
  corridorEpoch?: number;
  greenWaveEnabled: boolean;
  greenWaveConfig?: GreenWaveConfig;
  progressionOffsetsSec?: Record<string, number>;
  activeOptimizerSource?: 'local' | 'backend';
  demandPolicy?: CorridorDemandPolicy;
  intersections: IntersectionControllerState[];
  links: CorridorLinkState[];
  adaptiveVehiclesInTransit: CorridorTransitRecord[];
  fixedVehiclesInTransit: CorridorTransitRecord[];
  perIntersectionQueueCounts: Record<string, number>;
  perIntersectionFixedQueueCounts: Record<string, number>;
  coordinatedNodes: string[];
  bottleneckIntersectionId: string | null;
  overallCongestion: CongestionStatus;
  totalVehiclesQueued: number;
  totalFixedVehiclesQueued: number;
  totalVehiclesServed: number;
  totalAdaptiveInTransit: number;
  totalFixedInTransit: number;
  averageWaitTimeOverall: number;
  corridorDiagnostics?: AIActivityLogEntry[];
  forecastSummary?: CorridorForecastSummary | null;
  optimizationStrategy?: OptimizationStrategy;
  nodeStrategies?: Record<string, OptimizationStrategy>;
}

export interface CorridorNodeTelemetry {
  intersectionId: string;
  nsVehicles: number;
  ewVehicles: number;
  nsDensity: number;
  ewDensity: number;
  nsMaxWaitTime: number;
  ewMaxWaitTime: number;
  currentPhase: SignalState;
  phaseTimeElapsed: number;
  minGreen: number;
  maxGreen: number;
  starvationThreshold: number;
  emergencyDirection: Direction | null;
  strategy?: OptimizationStrategy;
  forecast?: CongestionForecast | null;
  nsAxisSlopePerSec?: number;
  ewAxisSlopePerSec?: number;
}

export interface CorridorLinkTelemetry {
  fromId: string;
  toId: string;
  direction: Direction;
  adaptiveInTransit: number;
  fixedInTransit: number;
  travelTimeSec: number;
  downstreamDensity: number;
  arrivingSoonCount: number;
  fixedArrivingSoonCount?: number;
  earliestArrivalOffsetSec?: number | null;
  linkOffsetSec?: number;
}

export interface CorridorOptimizationRequest {
  simulationSecond: number;
  greenWaveEnabled: boolean;
  greenWaveConfig?: Omit<GreenWaveConfig, 'enabled'>;
  corridorOrder: string[];
  links: CorridorLinkTelemetry[];
  intersections: CorridorNodeTelemetry[];
}

export interface IntersectionOptimizationDecision {
  intersectionId: string;
  strategy?: OptimizationStrategy;
  selectedPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  recommendedGreenDuration: number;
  congestionStatus: CongestionStatus;
  greenWaveEligible?: boolean;
  greenWaveApplied: boolean;
  spillbackThrottled: boolean;
  targetArrivalOffsetSec?: number;
  appliedBonus?: number;
  approachingPlatoonSize?: number;
  suppressionReason?: string | null;
  reason: string;
  metrics: {
    nsScore: number;
    ewScore: number;
    starvationThreshold: number;
  };
  predictiveContext?: PredictiveOptimizationContext;
}

export type SafetyViolationCode =
  | 'DURATION_OUT_OF_BOUNDS'
  | 'INVALID_PHASE_NAME'
  | 'UNSAFE_SIGNAL_TRANSITION'
  | 'EMERGENCY_PRIORITY_CONFLICT'
  | 'STARVATION_OVERRIDE_CONFLICT'
  | 'CONFLICTING_APPROACH_SIGNAL'
  | 'CLEARANCE_BYPASS_ATTEMPT'
  | 'CONGESTION_STATUS_INVALID';

export interface SafetyViolationDetail {
  code: SafetyViolationCode;
  message: string;
  field?: string;
}

export interface SafetyValidationResult {
  valid: boolean;
  intersectionId?: string;
  source: 'local' | 'backend' | 'corridor' | 'manual';
  violations: SafetyViolationDetail[];
  checkedAtSimSec: number;
  decisionId?: string;
  proposedPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  proposedDuration: number;
}

export interface SafetyRejectionRecord {
  id: string;
  intersectionId: string;
  timestamp: string;
  simulationSecond: number;
  source: 'local' | 'backend' | 'corridor' | 'manual';
  proposedPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  proposedDuration: number;
  currentPhase: SignalState;
  violations: SafetyViolationDetail[];
  actionTaken: string;
}

export interface CorridorOptimizationResponse {
  simulationSecond: number;
  algorithm: string;
  corridorMetrics: {
    targetProgressionOffsetSec: number;
    nodeOffsetsSec?: Record<string, number>;
    greenWaveActive: boolean;
    coordinatedNodes: string[];
    bottleneckIntersectionId: string | null;
    totalInTransitAdaptive?: number;
    totalInTransitFixed?: number;
  };
  decisions: Record<string, IntersectionOptimizationDecision>;
}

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
  emergencyCategory?: EmergencyVehicleCategory;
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
  advancedPrediction?: AdvancedCorridorPredictionSnapshot | null;
  anomalySnapshot?: CorridorAnomalySnapshot | null;
  historicalAnalytics?: HistoricalAnalyticsSnapshot | null;
  performanceAnalytics?: PerformanceAnalyticsSnapshot | null;
  optimizationStrategy?: OptimizationStrategy;
  nodeStrategies?: Record<string, OptimizationStrategy>;
  communication?: CorridorCommunicationSnapshot | null;
  platoonSummary?: CorridorPlatoonSnapshot | null;
  greenWaveSync?: CorridorGreenWaveSyncSummary | null;
  spillbackSummary?: CorridorSpillbackSnapshot | null;
  emergencyTracking?: CorridorEmergencyTrackingSnapshot | null;
  emergencyPriority?: CorridorEmergencyPrioritySnapshot | null;
  backendEmergencySync?: BackendEmergencyStatusSnapshot | null;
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

// Stage 5.1: Intelligent Corridor Communication Architecture Contracts

export const CORRIDOR_MESSAGE_SCHEMA_VERSION = '1.0.0' as const;
export const CORRIDOR_BROADCAST_TARGET = 'CORRIDOR_BROADCAST' as const;

export type CorridorMessageType =
  | 'TRAFFIC_TELEMETRY'
  | 'QUEUE_UPDATE'
  | 'SIGNAL_STATUS'
  | 'DOWNSTREAM_STATUS'
  | 'HEARTBEAT'
  | 'PLATOON_DETECTED'
  | 'GREEN_WAVE_RECOMMENDATION'
  | 'EMERGENCY_TELEMETRY';

export type CorridorMessageTarget = typeof CORRIDOR_BROADCAST_TARGET | string;

export type NodeConnectivityStatus = 'connected' | 'degraded' | 'offline';

export interface TrafficTelemetryMessagePayload {
  queuesByDirection: Record<Direction, number>;
  totalQueued: number;
  arrivalsThisSec: number | null;
  departuresThisSec: number | null;
  arrivalRatePerMin: number | null;
  departureRatePerMin: number | null;
  densityByDirection: Record<Direction, number>;
  maxDensityPct: number;
  averageWaitTimeSec: number;
  simulationSecond: number;
}

export interface QueueUpdateMessagePayload {
  queuesByDirection: Record<Direction, number>;
  totalQueued: number;
  densityByDirection: Record<Direction, number>;
  maxDensityPct: number;
  averageWaitTimeSec: number;
  simulationSecond: number;
}

export interface SignalStatusMessagePayload {
  currentPhase: SignalState;
  targetPhase: SignalState;
  phaseTimeElapsedSec: number;
  remainingGreenTimeSec: number | null;
  emergencyActive: boolean;
  optimizationStrategy: OptimizationStrategy;
  simulationSecond: number;
}

export interface DownstreamStatusMessagePayload {
  downstreamIntersectionId: string;
  linkId: string;
  downstreamQueueTotal: number | null;
  downstreamApproachQueue: number | null;
  downstreamDensityPct: number | null;
  inTransitCount: number;
  simulationSecond: number;
}

export interface HeartbeatMessagePayload {
  optimizationStrategy: OptimizationStrategy;
  emergencyActive: boolean;
  simulationSecond: number;
}

export type PlatoonStatus = 'detected' | 'in_transit' | 'approaching' | 'arrived' | 'expired';

export type PlatoonConfidenceLevel = 'low' | 'medium' | 'high' | 'unavailable';

export interface PlatoonDetectedMessagePayload {
  platoonId: string;
  originIntersectionId: string;
  destinationIntersectionId: string;
  linkId: string;
  direction: Direction;
  estimatedVehicleCount: number;
  departureSecond: number;
  expectedArrivalSecond: number | null;
  confidenceLevel: PlatoonConfidenceLevel;
  confidenceScore: number | null;
  simulationSecond: number;
}

export type GreenWaveRecommendationStatus =
  | 'pending'
  | 'applied'
  | 'rejected'
  | 'rejected_congestion'
  | 'pending_recovery'
  | 'expired';

export interface GreenWaveRecommendationMessagePayload {
  recommendationId: string;
  platoonId: string;
  originIntersectionId: string;
  targetIntersectionId: string;
  direction: Direction;
  targetPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  expectedArrivalSecond: number;
  recommendedGreenStartSec: number;
  recommendedGreenEndSec: number;
  recommendedGreenDurationSec: number;
  expiresAtSimSec: number;
  confidenceScore: number;
  confidenceLevel: PlatoonConfidenceLevel;
  explanation: string;
  simulationSecond: number;
}

export interface CorridorMessagePayloadMap {
  TRAFFIC_TELEMETRY: TrafficTelemetryMessagePayload;
  QUEUE_UPDATE: QueueUpdateMessagePayload;
  SIGNAL_STATUS: SignalStatusMessagePayload;
  DOWNSTREAM_STATUS: DownstreamStatusMessagePayload;
  HEARTBEAT: HeartbeatMessagePayload;
  PLATOON_DETECTED: PlatoonDetectedMessagePayload;
  GREEN_WAVE_RECOMMENDATION: GreenWaveRecommendationMessagePayload;
  EMERGENCY_TELEMETRY: EmergencyTelemetryMessagePayload;
}

export type CorridorMessage<T extends CorridorMessageType = CorridorMessageType> = {
  messageId: string;
  sourceIntersectionId: string;
  destination: CorridorMessageTarget;
  messageType: T;
  simulationSecond: number;
  sequenceNumber: number;
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  payload: CorridorMessagePayloadMap[T];
};

export interface CorridorNodeCommHealth {
  intersectionId: string;
  status: NodeConnectivityStatus;
  lastPublishedSimSec: number | null;
  lastDeliveredSimSec: number | null;
  lastSequenceNumber: number;
  messagesPublished: number;
  messagesDelivered: number;
  messagesRejected: number;
  duplicateMessages: number;
  staleMessages: number;
}

export interface CorridorCommunicationMetrics {
  messagesPublished: number;
  messagesDelivered: number;
  messagesRejected: number;
  duplicateMessages: number;
  staleMessages: number;
  lastSuccessfulCommSimSec: number | null;
  serviceAvailable: boolean;
  lastError: string | null;
  nodeHealth: Record<string, CorridorNodeCommHealth>;
}

export interface CorridorMessageReceipt {
  message: CorridorMessage;
  deliveredTo: string[];
  accepted: boolean;
  rejectionReason: string | null;
}

export interface CorridorCommunicationSnapshot {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationSecond: number;
  connectedIntersectionIds: string[];
  metrics: CorridorCommunicationMetrics;
  recentMessages: CorridorMessageReceipt[];
  latestTelemetryByIntersection: Record<string, TrafficTelemetryMessagePayload>;
  latestSignalStatusByIntersection: Record<string, SignalStatusMessagePayload>;
}

// Stage 5.2: Deterministic Vehicle Platoon Detection & Tracking

export interface PlatoonDetectionConfig {
  minPlatoonSize: number;
  departureWindowSec: number;
  maxGapSec: number;
  approachingThresholdSec: number;
  expirationGraceSec: number;
  maxTrackedPlatoons: number;
}

export interface TrackedPlatoon {
  platoonId: string;
  originIntersectionId: string;
  destinationIntersectionId: string;
  linkId: string;
  direction: Direction;
  vehicleIds: string[];
  estimatedVehicleCount: number;
  arrivedVehicleCount: number;
  firstDepartureSecond: number;
  lastDepartureSecond: number;
  expectedArrivalSecond: number | null;
  minExpectedArrivalSecond: number | null;
  maxExpectedArrivalSecond: number | null;
  estimatedTravelTimeSec: number | null;
  remainingTravelTimeSec: number | null;
  status: PlatoonStatus;
  confidenceLevel: PlatoonConfidenceLevel;
  confidenceScore: number | null;
  hasEmergency: boolean;
  lastUpdatedSecond: number;
}

export interface CorridorPlatoonSnapshot {
  config: PlatoonDetectionConfig;
  simulationSecond: number;
  activePlatoons: TrackedPlatoon[];
  recentPlatoons: TrackedPlatoon[];
  totalDetectedCount: number;
  totalArrivedCount: number;
  totalExpiredCount: number;
  lastDetectionSecond: number | null;
}

// Stage 5.3: Intelligent Green-Wave Synchronization Contracts

export interface GreenWaveRecommendation {
  recommendationId: string;
  platoonId: string;
  originIntersectionId: string;
  targetIntersectionId: string;
  direction: Direction;
  targetPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  generatedAtSimSec: number;
  expiresAtSimSec: number;
  expectedArrivalSecond: number;
  remainingTravelTimeSec: number;
  recommendedGreenStartSec: number;
  recommendedGreenEndSec: number;
  recommendedGreenDurationSec: number;
  confidenceScore: number;
  confidenceLevel: PlatoonConfidenceLevel;
  status: GreenWaveRecommendationStatus;
  appliedToController: boolean;
  statusReason: string;
  explanation: string;
}

export interface CorridorGreenWaveSyncSummary {
  enabled: boolean;
  simulationSecond: number;
  activeRecommendations: GreenWaveRecommendation[];
  recentRecommendations: GreenWaveRecommendation[];
  totalGenerated: number;
  totalApplied: number;
  totalRejected: number;
  totalRejectedCongestion?: number;
  totalPendingRecovery?: number;
  totalExpired: number;
  platoonVehiclesArrivedOnGreen: number;
  platoonVehiclesArrivedTotal: number;
  communicationHealthy: boolean;
  lastSyncSimSec: number | null;
}

// Stage 5.4: Downstream Congestion & Spillback-Aware Optimization Contracts

export type SpillbackRiskLevel = 'NONE' | 'ELEVATED' | 'HIGH' | 'CRITICAL' | 'UNKNOWN';

export type DownstreamCapacityStatus =
  | 'AVAILABLE'
  | 'CONSTRAINED'
  | 'RECOVERING'
  | 'SATURATED'
  | 'UNAVAILABLE';

export interface SpillbackConfig {
  nominalApproachCapacityVehicles: number;
  warningOccupancyPct: number;
  spillbackBlockOccupancyPct: number;
  recoveryOccupancyPct: number;
  minAvailableCapacityVehicles: number;
  maxTelemetryAgeSec: number;
  predictionHorizonSec: number;
}

export interface DownstreamLinkCapacityEstimate {
  linkId: string;
  originIntersectionId: string;
  destinationIntersectionId: string;
  direction: Direction;
  // Measured live simulation values (null when telemetry missing/stale)
  measuredQueueVehicles: number | null;
  measuredDensityPct: number | null;
  measuredOpposingQueueVehicles: number | null;
  measuredActivePhase: SignalState | null;
  inTransitVehicles: number;
  telemetryAgeSec: number | null;
  telemetryFresh: boolean;
  // Deterministic estimates
  nominalCapacityVehicles: number;
  estimatedArrivingVehicles: number;
  estimatedDischargeVehicles: number;
  projectedOccupancyVehicles: number | null;
  projectedOccupancyPct: number | null;
  availableCapacityVehicles: number | null;
  currentOccupancyPct: number | null;
  capacityStatus: DownstreamCapacityStatus;
  spillbackRisk: SpillbackRiskLevel;
  spillbackPredicted: boolean;
  recoveringFromSpillback: boolean;
  circularWaitDetected: boolean;
  decisionReason: string;
}

export interface CorridorSpillbackSnapshot {
  config: SpillbackConfig;
  simulationSecond: number;
  protectionEnabled: boolean;
  linkEstimates: DownstreamLinkCapacityEstimate[];
  saturatedLinkCount: number;
  recoveringLinkCount: number;
  totalSpillbackBlocks: number;
  spillbackIncidentsObserved: number;
  circularWaitPreventionCount: number;
}

// Stage 6.1: Observational Emergency Vehicle Detection & Tracking Contracts

export type EmergencyVehicleCategory = 'ambulance' | 'fire_truck' | 'police';

export type EmergencyTrackingStatus =
  | 'detected'
  | 'approaching'
  | 'in_transit'
  | 'arrived'
  | 'cleared'
  | 'expired';

export interface EmergencyTelemetryMessagePayload {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  vehicleId: string;
  category: EmergencyVehicleCategory;
  currentIntersectionId: string;
  travelDirection: Direction;
  intendedNextIntersectionId: string | null;
  detectionTimestampSec: number;
  lastUpdateTimestampSec: number;
  estimatedArrivalSecond: number | null;
  trackingStatus: EmergencyTrackingStatus;
  simulationSecond: number;
}

export interface EmergencyTrackingConfig {
  maxTrackedVehicles: number;
  maxHistoryRetained: number;
  approachingThresholdSec: number;
  expirationGraceSec: number;
  staleUpdateAgeSec: number;
}

export interface TrackedEmergencyVehicle {
  vehicleId: string;
  category: EmergencyVehicleCategory;
  categorySource: 'explicit' | 'inferred';
  currentIntersectionId: string;
  travelDirection: Direction;
  intendedNextIntersectionId: string | null;
  linkId: string | null;
  detectedAtSecond: number;
  lastUpdatedSecond: number;
  estimatedArrivalSecond: number | null;
  remainingTravelTimeSec: number | null;
  status: EmergencyTrackingStatus;
  sourceType: 'queue' | 'transit' | 'telemetry';
  sequenceNumber: number;
  statusReason: string;
}

export interface CorridorEmergencyTrackingSnapshot {
  config: EmergencyTrackingConfig;
  simulationSecond: number;
  activeVehicles: TrackedEmergencyVehicle[];
  recentVehicles: TrackedEmergencyVehicle[];
  totalDetectedCount: number;
  totalArrivedCount: number;
  totalClearedCount: number;
  totalExpiredCount: number;
  rejectedUpdateCount: number;
  lastDetectionSecond: number | null;
}

// Stage 6.2: Controlled Corridor Emergency Preemption & Recovery Contracts

export type EmergencyPriorityLifecycleStatus =
  | 'active'
  | 'preparing'
  | 'serving'
  | 'passed'
  | 'completed'
  | 'released_timeout'
  | 'rejected';

export interface EmergencyPreemptionConfig {
  preparationLookaheadSec: number;
  servingGraceAfterPassSec: number;
  maxPreemptionHoldSec: number;
  staleTelemetryAgeSec: number;
}

export interface EmergencyPriorityRequest {
  requestId: string;
  vehicleId: string;
  category: EmergencyVehicleCategory;
  categorySource: 'explicit' | 'inferred';
  originIntersectionId: string;
  targetIntersectionId: string;
  travelDirection: Direction;
  requestedAxis: 'NORTH_SOUTH' | 'EAST_WEST';
  priorityScore: number;
  etaSecond: number | null;
  remainingEtaSec: number | null;
  status: EmergencyPriorityLifecycleStatus;
  createdAtSecond: number;
  updatedAtSecond: number;
  servingStartedSecond: number | null;
  passedAtSecond: number | null;
  reason: string;
}

export interface CorridorEmergencyPrioritySnapshot {
  config: EmergencyPreemptionConfig;
  simulationSecond: number;
  activeRequests: EmergencyPriorityRequest[];
  recentRequests: EmergencyPriorityRequest[];
  activeTargetAxesByIntersection: Record<string, 'NORTH_SOUTH' | 'EAST_WEST' | null>;
  totalRequestsCreated: number;
  totalServedCount: number;
  totalCompletedCount: number;
  totalTimedOutCount: number;
  totalRejectedCount: number;
}

// Stage 6.3: Backend Emergency Priority Synchronization & Operator Controls Contracts

export type BackendEmergencySyncStatus = 'synced' | 'syncing' | 'fallback_local' | 'offline';

export interface BackendEmergencyTelemetryEnvelope {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  requestId?: string | null;
  vehicleId: string;
  category: EmergencyVehicleCategory;
  categorySource: 'explicit' | 'inferred';
  currentIntersectionId: string;
  travelDirection: Direction;
  intendedNextIntersectionId: string | null;
  detectionTimestampSec: number;
  lastUpdateTimestampSec: number;
  estimatedArrivalSecond: number | null;
  trackingStatus: EmergencyTrackingStatus;
  sequenceNumber: number;
}

export interface BackendEmergencyIntersectionSnapshotInput {
  intersectionId: string;
  currentPhase: SignalState;
  phaseTimeElapsed: number;
  minGreen: number;
  maxGreen: number;
  starvationThreshold: number;
  nsMaxWaitTime: number;
  ewMaxWaitTime: number;
  emergencyDirection: Direction | null;
  strategy: OptimizationStrategy;
  strategyVersion: number;
}

export interface BackendEmergencySyncRequest {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  strategyVersion: number;
  requestId: string;
  telemetry: BackendEmergencyTelemetryEnvelope[];
  intersections: BackendEmergencyIntersectionSnapshotInput[];
}

export interface BackendEmergencyPriorityAdvisory {
  requestId: string;
  vehicleId: string;
  category: EmergencyVehicleCategory;
  categorySource: 'explicit' | 'inferred';
  targetIntersectionId: string;
  requestedAxis: 'NORTH_SOUTH' | 'EAST_WEST';
  recommendedPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  priorityScore: number;
  etaSecond: number | null;
  remainingEtaSec: number;
  status: EmergencyPriorityLifecycleStatus;
  safetyValidated: boolean;
  reason: string;
}

export interface BackendEmergencySyncResponse {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  strategyVersion: number;
  requestId: string;
  authoritativeAuthority: string;
  acceptedTelemetryCount: number;
  rejectedTelemetryCount: number;
  activeVehicles: BackendEmergencyTelemetryEnvelope[];
  recentVehicles: BackendEmergencyTelemetryEnvelope[];
  advisoriesByIntersection: Record<string, BackendEmergencyPriorityAdvisory>;
  activeRequests: BackendEmergencyPriorityAdvisory[];
  recentRequests: BackendEmergencyPriorityAdvisory[];
  rejectedReasons: string[];
}

export interface BackendEmergencyStatusSnapshot {
  syncStatus: BackendEmergencySyncStatus;
  lastSyncSimSec: number | null;
  lastSyncEpoch: number | null;
  lastAcceptedRequestId: string | null;
  staleRejections: number;
  duplicateRejections: number;
  acceptedTelemetryCount: number;
  rejectedTelemetryCount: number;
  advisoriesByIntersection: Record<string, BackendEmergencyPriorityAdvisory>;
  backendActiveRequests: BackendEmergencyPriorityAdvisory[];
  backendRecentRequests: BackendEmergencyPriorityAdvisory[];
  lastError: string | null;
}

export interface OperatorEmergencyRequestInput {
  vehicleId?: string;
  category: EmergencyVehicleCategory;
  intersectionId: string;
  travelDirection: Direction;
}

export interface OperatorEmergencyDispatchResult {
  accepted: boolean;
  reason: string;
  vehicleId?: string;
  requestId?: string;
}

// Stage 7.1: Advanced Corridor Congestion Prediction Contracts

export type CorridorCongestionTrend = 'increasing' | 'stable' | 'decreasing';

export type TelemetryFreshnessStatus = 'fresh' | 'stale' | 'missing';

export interface AdvancedCorridorHorizonForecast {
  horizonSec: 30 | 60 | 120;
  predictedQueueLength: number;
  queueChangeFromCurrent: number;
  predictedDensityPct: number;
  predictedCongestionLevel: ForecastRiskLevel;
  estimatedVehicleDemand: number;
  estimatedDischargeCapacity: number;
  predictedSpillbackRisk: SpillbackRiskLevel;
  predictedWaitTimeSec: number;
}

export interface AdvancedIntersectionPrediction {
  intersectionId: string;
  generatedAtSimSec: number;
  source: 'local' | 'backend';
  telemetryStatus: TelemetryFreshnessStatus;
  telemetryAgeSec: number | null;
  windowSamples: number;
  currentQueueLength: number;
  currentDensityPct: number;
  currentAverageWaitSec: number;
  estimatedDemandPerMin: number;
  estimatedDischargeCapacityPerMin: number;
  congestionTrend: CorridorCongestionTrend;
  predictedCongestionLevel: ForecastRiskLevel;
  predictedSpillbackRisk: SpillbackRiskLevel;
  predictedWaitTimeSec: number;
  confidence: number; // 0.15 to 0.95
  inboundPlatoonVehicles: number;
  downstreamOccupancyPct: number;
  greenWaveBoostActive: boolean;
  spillbackThrottleActive: boolean;
  emergencyPreemptionActive: boolean;
  horizons: {
    30: AdvancedCorridorHorizonForecast;
    60: AdvancedCorridorHorizonForecast;
    120: AdvancedCorridorHorizonForecast;
  };
  factors: PredictionFactor[];
  summary: string;
}

export interface AdvancedCorridorPredictionNodeInput {
  intersectionId: string;
  simulationSecond: number;
  currentQueue: number;
  maxDensity: number;
  averageWaitTime: number;
  maxWaitTime: number;
  nsQueued: number;
  ewQueued: number;
  lastTelemetrySecond: number | null;
  commAvailable: boolean;
  nodeTelemetryFresh: boolean;
  nodeTelemetryAgeSec: number | null;
  inboundPlatoonVehicles: number;
  inboundTransitVehicles: number;
  upstreamQueueSlopePerSec: number;
  greenWaveActiveForNode: boolean;
  spillbackHoldActive: boolean;
  downstreamCapacityStatus: DownstreamCapacityStatus;
  downstreamSpillbackRisk: SpillbackRiskLevel;
  downstreamOccupancyPct: number;
  emergencyActive: boolean;
  history: TrafficTelemetrySample[];
}

export interface AdvancedCorridorPredictionRequest {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  strategyVersion: number;
  requestId: string;
  intersections: AdvancedCorridorPredictionNodeInput[];
}

export interface AdvancedCorridorPredictionResponse {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  strategyVersion: number;
  requestId: string;
  authoritativeAuthority: 'advisory_only';
  source: 'local' | 'backend';
  algorithm: string;
  staleNodeIds: string[];
  missingNodeIds: string[];
  rejectedReasons: string[];
  totalCurrentQueue: number;
  predictedTotalQueue30s: number;
  predictedTotalQueue60s: number;
  predictedTotalQueue120s: number;
  corridorCongestionLevel: ForecastRiskLevel;
  corridorSpillbackRisk: SpillbackRiskLevel;
  corridorTrend: CorridorCongestionTrend;
  averageConfidence: number;
  highestRiskIntersectionId: string | null;
  nodePredictions: Record<string, AdvancedIntersectionPrediction>;
}

export type AdvancedPredictionSyncStatus = 'synced' | 'syncing' | 'offline' | 'fallback_local';

export interface AdvancedCorridorPredictionSnapshot {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  strategyVersion: number;
  source: 'local' | 'backend';
  syncStatus: AdvancedPredictionSyncStatus;
  lastBackendSyncSimSec: number | null;
  lastAcceptedRequestId: string | null;
  staleRejections: number;
  duplicateRejections: number;
  staleNodeIds: string[];
  missingNodeIds: string[];
  totalCurrentQueue: number;
  predictedTotalQueue30s: number;
  predictedTotalQueue60s: number;
  predictedTotalQueue120s: number;
  corridorCongestionLevel: ForecastRiskLevel;
  corridorSpillbackRisk: SpillbackRiskLevel;
  corridorTrend: CorridorCongestionTrend;
  averageConfidence: number;
  highestRiskIntersectionId: string | null;
  nodePredictions: Record<string, AdvancedIntersectionPrediction>;
  lastError: string | null;
}

// Stage 7.2: Intelligent Traffic Anomaly Detection Contracts

export type AnomalyCategory =
  | 'TRAFFIC_SURGE'
  | 'ABNORMAL_QUEUE_GROWTH'
  | 'LOW_DISCHARGE_RATE'
  | 'UNEXPECTED_WAIT_TIME'
  | 'DENSITY_SPIKE'
  | 'SPILLBACK_RISK'
  | 'TELEMETRY_STALE'
  | 'COMMUNICATION_FAILURE'
  | 'UNEXPECTED_FLOW_DROP';

export type AnomalySeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type AnomalyLifecycleStatus = 'DETECTED' | 'ACTIVE' | 'RESOLVING' | 'RESOLVED';

export type CorridorAnomalyPattern =
  | 'CASCADE_SURGE_PROPAGATION'
  | 'UPSTREAM_SPILLBACK_BACKPRESSURE'
  | 'CORRIDOR_FLOW_COLLAPSE'
  | 'CORRIDOR_TELEMETRY_OUTAGE';

export interface DetectedTrafficAnomaly {
  anomalyId: string;
  intersectionId: string;
  category: AnomalyCategory;
  severity: AnomalySeverity;
  detectedAtSimSec: number;
  lastUpdatedSimSec: number;
  resolvedAtSimSec: number | null;
  measuredValue: number;
  expectedValue: number;
  deviationMagnitude: number;
  unit: string;
  confidence: number;
  explanation: string;
  lifecycleStatus: AnomalyLifecycleStatus;
  consecutiveTicks: number;
  cleanTicks: number;
  suppressedDuplicates: number;
  suppressedReason?: string | null;
}

export interface CorridorCorrelatedAnomaly {
  corridorEventId: string;
  pattern: CorridorAnomalyPattern;
  severity: AnomalySeverity;
  affectedIntersectionIds: string[];
  relatedAnomalyIds: string[];
  detectedAtSimSec: number;
  confidence: number;
  explanation: string;
}

export interface AnomalyNodeEvaluationInput {
  nodeInput: AdvancedCorridorPredictionNodeInput;
  arrivalRateLevel: SimulationConfig['arrivalRateLevel'];
  activePhase: SignalState;
  phaseTimeElapsed: number;
  minGreenTime: number;
  predictedQueue60s: number;
  predictedSpillbackRisk: SpillbackRiskLevel;
}

export interface AnomalyEvaluationRequest {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  strategyVersion: number;
  requestId: string;
  nodes: AnomalyNodeEvaluationInput[];
}

export type AnomalySyncStatus = 'synced' | 'syncing' | 'offline' | 'fallback_local';

export interface CorridorAnomalySnapshot {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  strategyVersion: number;
  requestId: string;
  authoritativeAuthority: 'advisory_only';
  source: 'local' | 'backend';
  syncStatus: AnomalySyncStatus;
  lastBackendSyncSimSec: number | null;
  lastAcceptedRequestId: string | null;
  staleRejections: number;
  duplicateRejections: number;
  suppressedFalsePositivesCount: number;
  activeCount: number;
  severityDistribution: Record<AnomalySeverity, number>;
  activeAnomalies: DetectedTrafficAnomaly[];
  recentHistory: DetectedTrafficAnomaly[];
  corridorEvents: CorridorCorrelatedAnomaly[];
  rejectedReasons: string[];
  lastError: string | null;
}

// Stage 7.3: Historical Traffic Analysis Contracts (Strictly Read-Only Analytics)

export type HistoricalTimeWindowSec = 60 | 300 | 900;

export type HistoricalTrendMetric = 'queue' | 'wait' | 'throughput' | 'density';

export interface HistoricalRecord {
  recordId: string;
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  wallTimestampMs: number;
  intersectionId: string;
  nsVehicles: number;
  ewVehicles: number;
  totalQueueLength: number;
  averageWaitTimeSec: number;
  trafficDensityPct: number;
  vehicleThroughputInterval: number;
  cumulativeVehiclesServed: number;
  congestionLevel: CongestionStatus;
  signalPhase: SignalState;
  phaseTimeElapsed: number;
  greenDurationScheduled: number;
  emergencyEventCount: number;
  spillbackEventCount: number;
  anomalyCount: number;
  optimizationStrategy: OptimizationStrategy;
}

export interface HistoricalTrendBucket {
  bucketIndex: number;
  windowSec: HistoricalTimeWindowSec;
  windowStartSimSec: number;
  windowEndSimSec: number;
  label: string;
  sampleCount: number;
  avgQueueLength: number;
  avgWaitTimeSec: number;
  avgDensityPct: number;
  totalThroughput: number;
  congestionFrequencyPct: number;
  peakQueueLength: number;
  emergencyEvents: number;
  spillbackEvents: number;
  anomalyEvents: number;
}

export interface IntersectionHistoricalComparison {
  intersectionId: string;
  recordCount: number;
  avgWaitTimeSec: number;
  avgQueueLength: number;
  totalThroughput: number;
  congestionFrequencyPct: number;
  emergencyEventCount: number;
  spillbackEventCount: number;
  anomalyEventCount: number;
  maxDensityPct: number;
}

export interface PeakTrafficAnalysis {
  highestCongestionWindow: string | null;
  highestCongestionPct: number;
  highestAvgQueueWindow: string | null;
  highestAvgQueueLength: number;
  highestWaitWindow: string | null;
  highestAvgWaitSec: number;
  peakTrafficIntersectionId: string | null;
  unusualIncreaseWindows: string[];
}

export interface StrategyHistoricalComparison {
  strategy: OptimizationStrategy;
  recordCount: number;
  distinctSimSeconds: number;
  sufficientData: boolean;
  avgQueueLength: number | null;
  avgWaitTimeSec: number | null;
  totalThroughput: number;
  congestionFrequencyPct: number | null;
}

export interface HistoricalEventTimelineEntry {
  eventId: string;
  simulationEpoch: number;
  simulationSecond: number;
  intersectionId: string;
  eventType: 'EMERGENCY' | 'SPILLBACK' | 'ANOMALY';
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  title: string;
  detail: string;
}

export interface HistoricalSummaryReport {
  simulationEpoch: number;
  windowSec: HistoricalTimeWindowSec;
  intersectionFilter: string;
  totalRecordsCollected: number;
  recordsPerIntersection: Record<string, number>;
  totalVehiclesServed: number;
  overallAvgWaitSec: number;
  overallAvgQueueLength: number;
  totalCongestionIncidents: number;
  mostCongestedIntersectionId: string | null;
  longestWaitWindowLabel: string | null;
  highestThroughputIntersectionId: string | null;
  congestionDirection: 'increasing' | 'decreasing' | 'stable' | 'insufficient_data';
  comparableStrategiesCount: number;
  strategyComparisonNote: string;
  summarySentences: string[];
}

export interface HistoricalQueryFilter {
  simulationEpoch?: number;
  intersectionId?: 'all' | 'int-01' | 'int-02' | 'int-03';
  windowSec?: HistoricalTimeWindowSec;
  startSimSec?: number | null;
  endSimSec?: number | null;
}

export interface HistoricalRecordBatchRequest {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  requestId: string;
  records: HistoricalRecord[];
  events?: HistoricalEventTimelineEntry[];
}

export type HistoricalSyncStatus = 'synced' | 'syncing' | 'offline' | 'fallback_local';

export interface HistoricalAnalyticsSnapshot {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  authoritativeAuthority: 'analytics_read_only';
  source: 'local' | 'backend';
  syncStatus: HistoricalSyncStatus;
  lastBackendSyncSimSec: number | null;
  lastAcceptedRequestId: string | null;
  staleRejections: number;
  duplicateRejections: number;
  retainedRecordsCount: number;
  retainedEpochs: number[];
  collectionIntervalSec: number;
  filteredRecordsCount: number;
  trends: HistoricalTrendBucket[];
  comparisons: IntersectionHistoricalComparison[];
  peakAnalysis: PeakTrafficAnalysis;
  strategyHistory: StrategyHistoricalComparison[];
  eventTimeline: HistoricalEventTimelineEntry[];
  summary: HistoricalSummaryReport;
  lastError: string | null;
}

// Stage 7.4: Performance Analytics and Strategy Comparison Contracts (Read-Only)

export type BenchmarkScenarioProfile = 'moderate' | 'rush_hour' | 'high_congestion';

export type PerformanceMetricKey =
  | 'throughput'
  | 'avgWait'
  | 'avgQueue'
  | 'congestionFreq';

export interface PerformanceEfficiencyMetrics {
  uniqueCorridorVehiclesServed: number;
  intersectionPassesServed: number;
  avgThroughputPerMin: number;
  avgQueueLength: number;
  maxQueueLength: number;
  avgWaitTimeSec: number;
  maxWaitTimeSec: number;
  avgDensityPct: number;
  maxDensityPct: number;
}

export interface PerformanceCongestionMetrics {
  congestionIntervals: number;
  congestionDurationSec: number;
  congestionFrequencyPct: number;
  spillbackIncidents: number;
  downstreamSaturationDurationSec: number;
}

export interface PerformanceEmergencyMetrics {
  totalEmergencyUnits: number;
  completedEmergencyUnits: number;
  emergencyCompletionRatePct: number | null;
  avgEmergencyResponseTimeSec: number | null;
  avgEmergencyClearanceTimeSec: number | null;
  emergencyPreemptionActivations: number;
  safetyInvariantViolations: number;
}

export interface PerformanceCorridorMetrics {
  transitArrivalsCount: number;
  avgCorridorTravelTimeSec: number | null;
  platoonArrivalRatePct: number | null;
  greenWaveArrivalRatePct: number | null;
  stopsPerVehicle: number | null;
}

export interface StrategyVariabilityStats {
  avgQueueStdDev: number;
  avgWaitStdDev: number;
  throughputStdDev: number;
}

export interface StrategyPerformanceReport {
  strategy: OptimizationStrategy;
  sampleCount: number;
  runCount: number;
  durationSec: number;
  dataOrigin: 'controlled_benchmark' | 'historical_observation';
  sufficientData: boolean;
  efficiency: PerformanceEfficiencyMetrics;
  congestion: PerformanceCongestionMetrics;
  emergency: PerformanceEmergencyMetrics;
  corridor: PerformanceCorridorMetrics;
  variability: StrategyVariabilityStats | null;
  confidenceNote: string;
}

export interface IntersectionPerformanceReport {
  intersectionId: string;
  recordCount: number;
  totalServed: number;
  throughputSharePct: number;
  avgQueueLength: number;
  maxQueueLength: number;
  queueSharePct: number;
  avgWaitTimeSec: number;
  maxWaitTimeSec: number;
  avgDensityPct: number;
  congestionFrequencyPct: number;
  spillbackIncidents: number;
  emergencyActivations: number;
  bottleneckScore: number;
  roles: string[];
}

export interface FeatureImpactComparison {
  featureName: 'green_wave' | 'spillback_protection' | 'emergency_preemption';
  label: string;
  available: boolean;
  unavailableReason: string | null;
  scenario: BenchmarkScenarioProfile;
  baseSeed: number;
  durationSec: number;
  strategy: OptimizationStrategy;
  enabledSummary: {
    uniqueVehiclesServed: number;
    avgQueueLength: number;
    avgWaitTimeSec: number;
    congestionFrequencyPct: number;
    spillbackIncidents: number;
    greenWaveArrivalRatePct: number | null;
    avgEmergencyClearanceSec: number | null;
    safetyViolations: number;
  } | null;
  disabledSummary: {
    uniqueVehiclesServed: number;
    avgQueueLength: number;
    avgWaitTimeSec: number;
    congestionFrequencyPct: number;
    spillbackIncidents: number;
    greenWaveArrivalRatePct: number | null;
    avgEmergencyClearanceSec: number | null;
    safetyViolations: number;
  } | null;
  deltas: {
    avgWaitDeltaSec: number;
    avgQueueDelta: number;
    throughputDelta: number;
    spillbackDelta: number;
  } | null;
}

export interface BenchmarkConfigSpec {
  scenario: BenchmarkScenarioProfile;
  durationSec: number;
  baseSeed: number;
  collectionIntervalSec: number;
  greenWaveEnabled: boolean;
  enableSpillbackProtection: boolean;
  enableCorridorEmergencyPreemption: boolean;
  repeatedRuns: number;
}

export interface BenchmarkSuiteResult {
  benchmarkId: string;
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  generatedAtSimSec: number;
  authoritativeAuthority: 'analytics_read_only';
  config: BenchmarkConfigSpec;
  strategyReports: StrategyPerformanceReport[];
  intersectionReports: IntersectionPerformanceReport[];
  featureImpacts: FeatureImpactComparison[];
  bestThroughputStrategy: OptimizationStrategy | null;
  lowestWaitStrategy: OptimizationStrategy | null;
  bottleneckIntersectionId: string | null;
  highestThroughputIntersectionId: string | null;
  highestWaitIntersectionId: string | null;
  mostCongestedIntersectionId: string | null;
  safetyInvariantVerified: boolean;
  methodologyNote: string;
}

export interface LiveCorridorPerformanceTelemetry {
  simulationEpoch: number;
  simulationSecond: number;
  durationSec: number;
  uniqueCorridorVehiclesServed: number;
  intersectionPassesServed: number;
  maxQueueByNode: Record<string, number>;
  maxWaitByNode: Record<string, number>;
  saturationSecondsTotal: number;
  transitArrivalsCount: number;
  transitTravelTimeSumSec: number;
  transitStopsOnArrivalCount: number;
  platoonDetectedCount: number;
  platoonArrivedCount: number;
  platoonVehiclesArrivedTotal: number;
  platoonVehiclesArrivedOnGreen: number;
  emergencyUnitsTotal: number;
  emergencyUnitsCompleted: number;
  emergencyResponseTimeSamplesSec: number[];
  emergencyClearanceTimeSamplesSec: number[];
  emergencyPreemptionActivations: number;
  safetyInvariantViolations: number;
  strategyPerNode: Record<string, OptimizationStrategy>;
  globalStrategy: OptimizationStrategy;
}

export type PerformanceSyncStatus = 'synced' | 'syncing' | 'offline' | 'fallback_local';

export interface PerformanceAnalyticsSnapshot {
  schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
  simulationEpoch: number;
  simulationSecond: number;
  authoritativeAuthority: 'analytics_read_only';
  source: 'local' | 'backend';
  syncStatus: PerformanceSyncStatus;
  lastBackendSyncSimSec: number | null;
  lastAcceptedRequestId: string | null;
  staleRejections: number;
  duplicateRejections: number;
  liveObservation: {
    efficiency: PerformanceEfficiencyMetrics;
    congestion: PerformanceCongestionMetrics;
    emergency: PerformanceEmergencyMetrics;
    corridor: PerformanceCorridorMetrics;
    intersections: IntersectionPerformanceReport[];
    historicalStrategyComparisons: StrategyPerformanceReport[];
    bottleneckIntersectionId: string | null;
    highestThroughputIntersectionId: string | null;
    highestWaitIntersectionId: string | null;
    mostCongestedIntersectionId: string | null;
  };
  benchmarkRuns: BenchmarkSuiteResult[];
  latestBenchmark: BenchmarkSuiteResult | null;
  lastError: string | null;
}

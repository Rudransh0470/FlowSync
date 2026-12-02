import {
  CongestionStatus,
  Direction,
  DirectionMetrics,
  OptimizationDecision,
  SignalState,
  SimulationConfig,
} from '../types/traffic';
import { hashSeededUnit } from './seededRandom';

export interface OptimizerInputs {
  approaches: Record<Direction, DirectionMetrics>;
  currentPhase: SignalState;
  phaseElapsed: number;
  config: SimulationConfig;
  emergencyDirection: Direction | null;
}

/**
 * Deterministic Rule-Based Traffic Optimization Engine
 *
 * Implements a heuristic delay-minimization model combining:
 * 1. Queue-demand weighting
 * 2. Traffic density metrics
 * 3. Proportional green time allocation (Webster's delay adaptation)
 * 4. Guaranteed anti-starvation thresholds
 *
 * NOTE: This algorithm is 100% deterministic rule-based logic.
 * No machine learning models, neural networks, or statistical AI models are utilized.
 */
export function runAdaptiveOptimization(inputs: OptimizerInputs): OptimizationDecision {
  const { approaches, currentPhase, phaseElapsed, config, emergencyDirection } = inputs;

  const nsVehicles = approaches.north.vehicleCount + approaches.south.vehicleCount;
  const ewVehicles = approaches.east.vehicleCount + approaches.west.vehicleCount;

  const nsDensity = Math.round((approaches.north.trafficDensity + approaches.south.trafficDensity) / 2);
  const ewDensity = Math.round((approaches.east.trafficDensity + approaches.west.trafficDensity) / 2);

  const nsMaxWaitTime = Math.max(approaches.north.currentWaitTime, approaches.south.currentWaitTime);
  const ewMaxWaitTime = Math.max(approaches.east.currentWaitTime, approaches.west.currentWaitTime);

  // Compute composite demand score:
  // Weight 2.0 per waiting vehicle, 0.5 per % density, 1.5 per second of wait time
  const nsScore = Math.round(nsVehicles * 2.0 + nsDensity * 0.5 + nsMaxWaitTime * 1.5);
  const ewScore = Math.round(ewVehicles * 2.0 + ewDensity * 0.5 + ewMaxWaitTime * 1.5);

  // Starvation prevention detection
  let starvationDetected = false;
  let starvingDirection: Direction | null = null;

  if (ewMaxWaitTime >= config.starvationThreshold) {
    starvationDetected = true;
    starvingDirection = approaches.east.currentWaitTime >= approaches.west.currentWaitTime ? 'east' : 'west';
  } else if (nsMaxWaitTime >= config.starvationThreshold) {
    starvationDetected = true;
    starvingDirection = approaches.north.currentWaitTime >= approaches.south.currentWaitTime ? 'north' : 'south';
  }

  // Determine Congestion Status
  const totalVehicles = nsVehicles + ewVehicles;
  const maxDensity = Math.max(nsDensity, ewDensity);
  let congestionStatus: CongestionStatus = 'LOW';

  if (totalVehicles >= 36 || maxDensity >= 85) {
    congestionStatus = 'CRITICAL';
  } else if (totalVehicles >= 22 || maxDensity >= 60) {
    congestionStatus = 'HIGH';
  } else if (totalVehicles >= 10 || maxDensity >= 35) {
    congestionStatus = 'MODERATE';
  }

  let selectedPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  let targetState: SignalState;
  let reason = '';
  let recommendedGreenDuration = config.minGreenTime;

  // Emergency override handling
  if (emergencyDirection) {
    if (emergencyDirection === 'north' || emergencyDirection === 'south') {
      selectedPhase = 'NORTH_SOUTH';
      targetState = 'NORTH_SOUTH_GREEN';
      recommendedGreenDuration = Math.max(config.minGreenTime, Math.min(config.maxGreenTime, 45));
      reason = `EMERGENCY PREEMPTION: Priority vehicle detected on ${emergencyDirection.toUpperCase()} approach. Forcing clearance for North-South corridor.`;
    } else {
      selectedPhase = 'EAST_WEST';
      targetState = 'EAST_WEST_GREEN';
      recommendedGreenDuration = Math.max(config.minGreenTime, Math.min(config.maxGreenTime, 45));
      reason = `EMERGENCY PREEMPTION: Priority vehicle detected on ${emergencyDirection.toUpperCase()} approach. Forcing clearance for East-West corridor.`;
    }
  }
  // Starvation override handling
  else if (starvationDetected && starvingDirection) {
    if (starvingDirection === 'east' || starvingDirection === 'west') {
      selectedPhase = 'EAST_WEST';
      targetState = 'EAST_WEST_GREEN';
      // Allocate green based on queue size, bounded by limits
      const queue = ewVehicles;
      recommendedGreenDuration = Math.min(
        config.maxGreenTime,
        Math.max(config.minGreenTime, Math.round(config.minGreenTime + queue * 2.2))
      );
      reason = `ANTI-STARVATION OVERRIDE: ${starvingDirection.toUpperCase()} waiting time reached ${ewMaxWaitTime}s (threshold: ${config.starvationThreshold}s). Priority granted to East-West corridor to prevent starvation.`;
    } else {
      selectedPhase = 'NORTH_SOUTH';
      targetState = 'NORTH_SOUTH_GREEN';
      const queue = nsVehicles;
      recommendedGreenDuration = Math.min(
        config.maxGreenTime,
        Math.max(config.minGreenTime, Math.round(config.minGreenTime + queue * 2.2))
      );
      reason = `ANTI-STARVATION OVERRIDE: ${starvingDirection.toUpperCase()} waiting time reached ${nsMaxWaitTime}s (threshold: ${config.starvationThreshold}s). Priority granted to North-South corridor to prevent starvation.`;
    }
  }
  // Regular deterministic demand comparison
  else {
    const isCurrentlyNS = currentPhase === 'NORTH_SOUTH_GREEN' || currentPhase === 'NORTH_SOUTH_YELLOW';
    const isCurrentlyEW = currentPhase === 'EAST_WEST_GREEN' || currentPhase === 'EAST_WEST_YELLOW';

    // Apply hysteresis to prevent rapid cycling:
    // Switching away requires competing score to be at least 25% higher than current corridor
    if (isCurrentlyNS) {
      if (ewScore > nsScore * 1.25 && phaseElapsed >= config.minGreenTime) {
        selectedPhase = 'EAST_WEST';
        targetState = 'EAST_WEST_GREEN';
        const extraGreen = Math.round(ewVehicles * 2.0 + ewDensity * 0.2);
        recommendedGreenDuration = Math.min(config.maxGreenTime, Math.max(config.minGreenTime, config.minGreenTime + extraGreen));
        reason = `DYNAMIC EXTENSION: East-West demand score (${ewScore}) exceeded North-South score (${nsScore}) by 25%+ with ${ewVehicles} vehicles queued. Transitioning corridor.`;
      } else {
        selectedPhase = 'NORTH_SOUTH';
        targetState = 'NORTH_SOUTH_GREEN';
        const extraGreen = Math.round(nsVehicles * 2.0 + nsDensity * 0.2);
        recommendedGreenDuration = Math.min(config.maxGreenTime, Math.max(config.minGreenTime, config.minGreenTime + extraGreen));
        reason = `DEMAND RETENTION: North-South corridor demand (${nsScore}) remains active (${nsVehicles} vehicles queued, ${nsDensity}% density). Maintaining green.`;
      }
    } else if (isCurrentlyEW) {
      if (nsScore > ewScore * 1.25 && phaseElapsed >= config.minGreenTime) {
        selectedPhase = 'NORTH_SOUTH';
        targetState = 'NORTH_SOUTH_GREEN';
        const extraGreen = Math.round(nsVehicles * 2.0 + nsDensity * 0.2);
        recommendedGreenDuration = Math.min(config.maxGreenTime, Math.max(config.minGreenTime, config.minGreenTime + extraGreen));
        reason = `DYNAMIC EXTENSION: North-South demand score (${nsScore}) exceeded East-West score (${ewScore}) by 25%+ with ${nsVehicles} vehicles queued. Transitioning corridor.`;
      } else {
        selectedPhase = 'EAST_WEST';
        targetState = 'EAST_WEST_GREEN';
        const extraGreen = Math.round(ewVehicles * 2.0 + ewDensity * 0.2);
        recommendedGreenDuration = Math.min(config.maxGreenTime, Math.max(config.minGreenTime, config.minGreenTime + extraGreen));
        reason = `DEMAND RETENTION: East-West corridor demand (${ewScore}) remains active (${ewVehicles} vehicles queued, ${ewDensity}% density). Maintaining green.`;
      }
    } else {
      // From ALL_RED, pick the one with highest demand score
      if (ewScore > nsScore) {
        selectedPhase = 'EAST_WEST';
        targetState = 'EAST_WEST_GREEN';
        const extraGreen = Math.round(ewVehicles * 2.0 + ewDensity * 0.2);
        recommendedGreenDuration = Math.min(config.maxGreenTime, Math.max(config.minGreenTime, config.minGreenTime + extraGreen));
        reason = `CLEARANCE RESOLUTION: East-West corridor selected post-clearance based on higher demand score (${ewScore} vs ${nsScore}).`;
      } else {
        selectedPhase = 'NORTH_SOUTH';
        targetState = 'NORTH_SOUTH_GREEN';
        const extraGreen = Math.round(nsVehicles * 2.0 + nsDensity * 0.2);
        recommendedGreenDuration = Math.min(config.maxGreenTime, Math.max(config.minGreenTime, config.minGreenTime + extraGreen));
        reason = `CLEARANCE RESOLUTION: North-South corridor selected post-clearance based on higher demand score (${nsScore} vs ${ewScore}).`;
      }
    }
  }

  const deterministicSuffix = Math.floor(
    hashSeededUnit(1337, nsVehicles, ewVehicles, nsMaxWaitTime, ewMaxWaitTime, currentPhase, phaseElapsed) * 1e6
  ).toString(36);

  return {
    id: `opt-${deterministicSuffix}`,
    timestamp: new Date().toLocaleTimeString(),
    selectedPhase,
    targetState,
    recommendedGreenDuration,
    congestionStatus,
    reason,
    inputs: {
      nsVehicles,
      ewVehicles,
      nsDensity,
      ewDensity,
      nsMaxWaitTime,
      ewMaxWaitTime,
      currentPhase,
    },
    metrics: {
      nsScore,
      ewScore,
      starvationDetected,
      starvingDirection,
    },
  };
}

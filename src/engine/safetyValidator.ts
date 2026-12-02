import {
  CongestionStatus,
  Direction,
  DirectionMetrics,
  OptimizationDecision,
  SafetyRejectionRecord,
  SafetyValidationResult,
  SafetyViolationDetail,
  SignalState,
  SimulationConfig,
} from '../types/traffic';
import { deterministicEventId } from './seededRandom';
import { getDirectionLights, isValidTransition, verifySignalSafety } from './safetyStateMachine';

const VALID_CONGESTION_STATUSES: ReadonlySet<CongestionStatus> = new Set([
  'LOW',
  'MODERATE',
  'HIGH',
  'CRITICAL',
]);

export interface DecisionValidationContext {
  decision: OptimizationDecision;
  source: 'local' | 'backend' | 'corridor' | 'manual';
  intersectionId: string;
  currentPhase: SignalState;
  phaseTimeElapsed: number;
  config: SimulationConfig;
  approaches: Record<Direction, DirectionMetrics>;
  emergencyActive: boolean;
  emergencyDirection: Direction | null;
  checkedAtSimSec: number;
}

export interface TransitionStepValidationContext {
  from: SignalState;
  to: SignalState;
  phaseElapsed: number;
  config: SimulationConfig;
  starvationOverrideActive?: boolean;
  isManualOverride?: boolean;
  intersectionId?: string;
  checkedAtSimSec?: number;
}

/**
 * Pre-application safety validation layer wrapping the authoritative safetyStateMachine.
 * Never replaces or duplicates safetyStateMachine.ts transition rules; delegates all
 * light-conflict and state-transition checks to it before an optimizer decision is applied.
 */
export function validateOptimizationDecision(ctx: DecisionValidationContext): SafetyValidationResult {
  const violations: SafetyViolationDetail[] = [];
  const { decision, config, approaches, currentPhase, emergencyActive, emergencyDirection } = ctx;

  // 1. Validate phase selection & target state consistency
  if (decision.selectedPhase !== 'NORTH_SOUTH' && decision.selectedPhase !== 'EAST_WEST') {
    violations.push({
      code: 'INVALID_PHASE_NAME',
      field: 'selectedPhase',
      message: `Unsupported selectedPhase '${String(decision.selectedPhase)}'. Must be NORTH_SOUTH or EAST_WEST.`,
    });
  }

  const expectedTargetState: SignalState =
    decision.selectedPhase === 'NORTH_SOUTH' ? 'NORTH_SOUTH_GREEN' : 'EAST_WEST_GREEN';
  if (decision.targetState !== expectedTargetState) {
    violations.push({
      code: 'INVALID_PHASE_NAME',
      field: 'targetState',
      message: `Target state '${String(decision.targetState)}' does not match selectedPhase '${String(decision.selectedPhase)}'.`,
    });
  }

  if (!VALID_CONGESTION_STATUSES.has(decision.congestionStatus)) {
    violations.push({
      code: 'CONGESTION_STATUS_INVALID',
      field: 'congestionStatus',
      message: `Invalid congestionStatus '${String(decision.congestionStatus)}'.`,
    });
  }

  // 2. Delegate signal-light safety invariant check to authoritative safetyStateMachine
  const currentLightCheck = verifySignalSafety(getDirectionLights(currentPhase));
  if (!currentLightCheck.isSafe) {
    violations.push({
      code: 'CONFLICTING_APPROACH_SIGNAL',
      field: 'currentPhase',
      message: currentLightCheck.violationMessage || 'Current signal state has conflicting approaches.',
    });
  }

  const targetLightCheck = verifySignalSafety(getDirectionLights(decision.targetState));
  if (!targetLightCheck.isSafe) {
    violations.push({
      code: 'CONFLICTING_APPROACH_SIGNAL',
      field: 'targetState',
      message: targetLightCheck.violationMessage || 'Target signal state permits conflicting approaches.',
    });
  }

  // 3. Preserve mandatory Yellow & All-Red clearance configuration and state-machine paths
  if (!Number.isFinite(config.yellowTime) || config.yellowTime < 1 || !Number.isFinite(config.allRedTime) || config.allRedTime < 1) {
    violations.push({
      code: 'CLEARANCE_BYPASS_ATTEMPT',
      field: 'yellowTime/allRedTime',
      message: `Mandatory clearance times violated (yellowTime=${config.yellowTime}, allRedTime=${config.allRedTime}; both must be >= 1s).`,
    });
  }

  // Verify through safetyStateMachine.isValidTransition that switching across axes must pass through Yellow -> All-Red
  if (
    (currentPhase === 'NORTH_SOUTH_GREEN' && decision.targetState === 'EAST_WEST_GREEN') ||
    (currentPhase === 'EAST_WEST_GREEN' && decision.targetState === 'NORTH_SOUTH_GREEN')
  ) {
    const intermediateYellow: SignalState =
      currentPhase === 'NORTH_SOUTH_GREEN' ? 'NORTH_SOUTH_YELLOW' : 'EAST_WEST_YELLOW';

    const directJumpProhibited = !isValidTransition(currentPhase, decision.targetState);
    const validClearanceChain =
      isValidTransition(currentPhase, intermediateYellow) &&
      isValidTransition(intermediateYellow, 'ALL_RED') &&
      isValidTransition('ALL_RED', decision.targetState);

    if (!directJumpProhibited || !validClearanceChain) {
      violations.push({
        code: 'UNSAFE_SIGNAL_TRANSITION',
        field: 'targetState',
        message: `Signal transition path from ${currentPhase} to ${decision.targetState} failed safetyStateMachine clearance verification.`,
      });
    }
  }

  // 4. Enforce bounded green duration [minGreenTime, maxGreenTime]
  const effectiveMinGreen = Math.max(1, config.minGreenTime);
  const effectiveMaxGreen = Math.max(effectiveMinGreen, config.maxGreenTime);
  if (
    !Number.isFinite(decision.recommendedGreenDuration) ||
    decision.recommendedGreenDuration < effectiveMinGreen ||
    decision.recommendedGreenDuration > effectiveMaxGreen
  ) {
    violations.push({
      code: 'DURATION_OUT_OF_BOUNDS',
      field: 'recommendedGreenDuration',
      message: `Recommended green duration (${decision.recommendedGreenDuration}s) is outside allowed bounds [${effectiveMinGreen}s, ${effectiveMaxGreen}s].`,
    });
  }

  // 5. Enforce Emergency Vehicle Priority (highest operational priority)
  if (emergencyActive && emergencyDirection) {
    const requiredPhase: 'NORTH_SOUTH' | 'EAST_WEST' =
      emergencyDirection === 'north' || emergencyDirection === 'south' ? 'NORTH_SOUTH' : 'EAST_WEST';

    if (decision.selectedPhase !== requiredPhase) {
      violations.push({
        code: 'EMERGENCY_PRIORITY_CONFLICT',
        field: 'selectedPhase',
        message: `Emergency preemption active on ${emergencyDirection.toUpperCase()} requires ${requiredPhase}, but proposal requested ${decision.selectedPhase}.`,
      });
    }
  } else {
    // 6. Enforce Anti-Starvation Protection when not overridden by emergency preemption
    const nsMaxWait = Math.max(approaches.north.currentWaitTime, approaches.south.currentWaitTime);
    const ewMaxWait = Math.max(approaches.east.currentWaitTime, approaches.west.currentWaitTime);
    const threshold = Math.max(1, config.starvationThreshold);

    const ewStarving = ewMaxWait >= threshold;
    const nsStarving = nsMaxWait >= threshold;

    if (ewStarving && !nsStarving && decision.selectedPhase !== 'EAST_WEST') {
      violations.push({
        code: 'STARVATION_OVERRIDE_CONFLICT',
        field: 'selectedPhase',
        message: `Anti-starvation threshold breached on EAST_WEST (${ewMaxWait}s >= ${threshold}s); proposal must prioritize EAST_WEST.`,
      });
    } else if (nsStarving && !ewStarving && decision.selectedPhase !== 'NORTH_SOUTH') {
      violations.push({
        code: 'STARVATION_OVERRIDE_CONFLICT',
        field: 'selectedPhase',
        message: `Anti-starvation threshold breached on NORTH_SOUTH (${nsMaxWait}s >= ${threshold}s); proposal must prioritize NORTH_SOUTH.`,
      });
    }
  }

  return {
    valid: violations.length === 0,
    intersectionId: ctx.intersectionId,
    source: ctx.source,
    violations,
    checkedAtSimSec: ctx.checkedAtSimSec,
    decisionId: decision.id,
    proposedPhase: decision.selectedPhase,
    proposedDuration: decision.recommendedGreenDuration,
  };
}

/**
 * Validates an imminent phase state transition using safetyStateMachine.ts plus clearance timing invariants.
 * Guarantees Yellow and All-Red clearance phases can never be bypassed and opposing greens can never touch.
 */
export function validateSignalTransitionStep(ctx: TransitionStepValidationContext): SafetyValidationResult {
  const violations: SafetyViolationDetail[] = [];
  const { from, to, phaseElapsed, config, starvationOverrideActive = false, isManualOverride = false } = ctx;

  if (!isValidTransition(from, to)) {
    violations.push({
      code: 'UNSAFE_SIGNAL_TRANSITION',
      field: 'currentPhase',
      message: `Prohibited transition from ${from} directly to ${to} rejected by safetyStateMachine.`,
    });
  }

  const targetSafety = verifySignalSafety(getDirectionLights(to));
  if (!targetSafety.isSafe) {
    violations.push({
      code: 'CONFLICTING_APPROACH_SIGNAL',
      field: 'currentPhase',
      message: targetSafety.violationMessage || `Conflicting approach signals in target phase ${to}.`,
    });
  }

  if (from !== to) {
    if ((from === 'NORTH_SOUTH_YELLOW' || from === 'EAST_WEST_YELLOW') && phaseElapsed < config.yellowTime) {
      violations.push({
        code: 'CLEARANCE_BYPASS_ATTEMPT',
        field: 'yellowTime',
        message: `Cannot exit ${from} after ${phaseElapsed}s; mandatory yellow clearance is ${config.yellowTime}s.`,
      });
    }

    if (from === 'ALL_RED' && phaseElapsed < config.allRedTime) {
      violations.push({
        code: 'CLEARANCE_BYPASS_ATTEMPT',
        field: 'allRedTime',
        message: `Cannot exit ALL_RED after ${phaseElapsed}s; mandatory all-red clearance is ${config.allRedTime}s.`,
      });
    }

    if (
      (from === 'NORTH_SOUTH_GREEN' || from === 'EAST_WEST_GREEN') &&
      !isManualOverride &&
      !starvationOverrideActive &&
      phaseElapsed < config.minGreenTime &&
      phaseElapsed < config.maxGreenTime
    ) {
      violations.push({
        code: 'CLEARANCE_BYPASS_ATTEMPT',
        field: 'minGreenTime',
        message: `Cannot end ${from} at ${phaseElapsed}s before minimum green duration (${config.minGreenTime}s).`,
      });
    }
  }

  const targetSelectedPhase: 'NORTH_SOUTH' | 'EAST_WEST' =
    to === 'EAST_WEST_GREEN' || to === 'EAST_WEST_YELLOW' ? 'EAST_WEST' : 'NORTH_SOUTH';

  return {
    valid: violations.length === 0,
    intersectionId: ctx.intersectionId,
    source: isManualOverride ? 'manual' : 'local',
    violations,
    checkedAtSimSec: ctx.checkedAtSimSec ?? 0,
    proposedPhase: targetSelectedPhase,
    proposedDuration: config.minGreenTime,
  };
}

export function createSafetyRejectionRecord(
  intersectionId: string,
  currentPhase: SignalState,
  validation: SafetyValidationResult,
  actionTaken: string,
  sequence: number
): SafetyRejectionRecord {
  return {
    id: deterministicEventId(`safety-rej-${intersectionId}`, validation.checkedAtSimSec, sequence),
    intersectionId,
    timestamp: new Date().toLocaleTimeString(),
    simulationSecond: validation.checkedAtSimSec,
    source: validation.source,
    proposedPhase: validation.proposedPhase,
    proposedDuration: validation.proposedDuration,
    currentPhase,
    violations: validation.violations,
    actionTaken,
  };
}

import { Direction, LightColor, SignalState, SimulationConfig } from '../types/traffic';

export interface SafetyCheckResult {
  isSafe: boolean;
  violationMessage?: string;
  conflictingDirections?: [Direction, Direction];
}

/**
 * Maps each signal state to the exact signal light for each of the 4 approaches.
 * Invariant: Conflicting directions (NS vs EW) can never be GREEN or YELLOW simultaneously.
 */
export function getDirectionLights(state: SignalState): Record<Direction, LightColor> {
  switch (state) {
    case 'NORTH_SOUTH_GREEN':
      return {
        north: 'GREEN',
        south: 'GREEN',
        east: 'RED',
        west: 'RED',
      };
    case 'NORTH_SOUTH_YELLOW':
      return {
        north: 'YELLOW',
        south: 'YELLOW',
        east: 'RED',
        west: 'RED',
      };
    case 'ALL_RED':
      return {
        north: 'RED',
        south: 'RED',
        east: 'RED',
        west: 'RED',
      };
    case 'EAST_WEST_GREEN':
      return {
        north: 'RED',
        south: 'RED',
        east: 'GREEN',
        west: 'GREEN',
      };
    case 'EAST_WEST_YELLOW':
      return {
        north: 'RED',
        south: 'RED',
        east: 'YELLOW',
        west: 'YELLOW',
      };
    default:
      // Fail-safe default is ALL_RED
      return {
        north: 'RED',
        south: 'RED',
        east: 'RED',
        west: 'RED',
      };
  }
}

/**
 * Validates that the active directional lights do not permit conflicting greens or yellows.
 */
export function verifySignalSafety(lights: Record<Direction, LightColor>): SafetyCheckResult {
  const nsHasGo = lights.north !== 'RED' || lights.south !== 'RED';
  const ewHasGo = lights.east !== 'RED' || lights.west !== 'RED';

  if (nsHasGo && ewHasGo) {
    return {
      isSafe: false,
      violationMessage: 'CRITICAL SAFETY FAULT: Conflicting green/yellow signals detected simultaneously on NS and EW approaches!',
      conflictingDirections: ['north', 'east'],
    };
  }

  return { isSafe: true };
}

/**
 * Validates whether a proposed state transition satisfies the clearance safety rules.
 * Direct jumps from NS_GREEN to EW_GREEN or vice versa are strictly prohibited.
 */
export function isValidTransition(from: SignalState, to: SignalState): boolean {
  if (from === to) return true;

  switch (from) {
    case 'NORTH_SOUTH_GREEN':
      return to === 'NORTH_SOUTH_YELLOW';
    case 'NORTH_SOUTH_YELLOW':
      return to === 'ALL_RED';
    case 'ALL_RED':
      return to === 'NORTH_SOUTH_GREEN' || to === 'EAST_WEST_GREEN';
    case 'EAST_WEST_GREEN':
      return to === 'EAST_WEST_YELLOW';
    case 'EAST_WEST_YELLOW':
      return to === 'ALL_RED';
    default:
      return false;
  }
}

export interface TransitionStep {
  nextState: SignalState;
  duration: number; // in seconds
  isClearance: boolean;
  targetGreenPhase: 'NORTH_SOUTH_GREEN' | 'EAST_WEST_GREEN';
}

/**
 * Computes the next state in the safety state machine given current progress and desired target.
 */
export function computeNextSafetyState(
  currentState: SignalState,
  phaseElapsed: number,
  phaseTotal: number,
  targetGreenPhase: 'NORTH_SOUTH_GREEN' | 'EAST_WEST_GREEN',
  config: SimulationConfig
): { nextState: SignalState; nextDuration: number; changed: boolean } {
  // If time remains in current phase, keep going
  if (phaseElapsed < phaseTotal) {
    return { nextState: currentState, nextDuration: phaseTotal, changed: false };
  }

  // Phase duration has elapsed; advance to next safe state
  switch (currentState) {
    case 'NORTH_SOUTH_GREEN': {
      // Transition through Yellow clearance
      return {
        nextState: 'NORTH_SOUTH_YELLOW',
        nextDuration: config.yellowTime,
        changed: true,
      };
    }
    case 'NORTH_SOUTH_YELLOW': {
      // Transition through All-Red clearance
      return {
        nextState: 'ALL_RED',
        nextDuration: config.allRedTime,
        changed: true,
      };
    }
    case 'ALL_RED': {
      // Clearance complete; grant safe Green to target
      return {
        nextState: targetGreenPhase,
        nextDuration: config.minGreenTime, // Will be updated by optimizer
        changed: true,
      };
    }
    case 'EAST_WEST_GREEN': {
      // Transition through Yellow clearance
      return {
        nextState: 'EAST_WEST_YELLOW',
        nextDuration: config.yellowTime,
        changed: true,
      };
    }
    case 'EAST_WEST_YELLOW': {
      // Transition through All-Red clearance
      return {
        nextState: 'ALL_RED',
        nextDuration: config.allRedTime,
        changed: true,
      };
    }
    default:
      return {
        nextState: 'ALL_RED',
        nextDuration: config.allRedTime,
        changed: true,
      };
  }
}

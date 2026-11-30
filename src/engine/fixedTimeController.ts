import { Direction, DirectionMetrics, SignalState, SimulationConfig } from '../types/traffic';
import { computeNextSafetyState, getDirectionLights } from './safetyStateMachine';

export interface FixedTimePlan {
  nsGreenDuration: number; // e.g. 40s
  ewGreenDuration: number; // e.g. 30s
  yellowDuration: number; // e.g. 4s
  allRedDuration: number; // e.g. 2s
}

export class FixedTimeController {
  private plan: FixedTimePlan;
  public currentPhase: SignalState;
  public phaseElapsed: number;
  public phaseDuration: number;
  public targetPhase: 'NORTH_SOUTH_GREEN' | 'EAST_WEST_GREEN';

  constructor(plan: Partial<FixedTimePlan> = {}) {
    this.plan = {
      nsGreenDuration: plan.nsGreenDuration ?? 40,
      ewGreenDuration: plan.ewGreenDuration ?? 30,
      yellowDuration: plan.yellowDuration ?? 4,
      allRedDuration: plan.allRedDuration ?? 2,
    };
    this.currentPhase = 'NORTH_SOUTH_GREEN';
    this.phaseElapsed = 0;
    this.phaseDuration = this.plan.nsGreenDuration;
    this.targetPhase = 'EAST_WEST_GREEN';
  }

  public step(config: SimulationConfig): {
    currentPhase: SignalState;
    phaseElapsed: number;
    phaseDuration: number;
    countdown: number;
    phaseChanged: boolean;
  } {
    this.phaseElapsed += 1;
    let phaseChanged = false;

    if (this.phaseElapsed >= this.phaseDuration) {
      phaseChanged = true;
      this.phaseElapsed = 0;

      switch (this.currentPhase) {
        case 'NORTH_SOUTH_GREEN':
          this.currentPhase = 'NORTH_SOUTH_YELLOW';
          this.phaseDuration = this.plan.yellowDuration;
          break;
        case 'NORTH_SOUTH_YELLOW':
          this.currentPhase = 'ALL_RED';
          this.phaseDuration = this.plan.allRedDuration;
          this.targetPhase = 'EAST_WEST_GREEN';
          break;
        case 'ALL_RED':
          if (this.targetPhase === 'EAST_WEST_GREEN') {
            this.currentPhase = 'EAST_WEST_GREEN';
            this.phaseDuration = this.plan.ewGreenDuration;
          } else {
            this.currentPhase = 'NORTH_SOUTH_GREEN';
            this.phaseDuration = this.plan.nsGreenDuration;
          }
          break;
        case 'EAST_WEST_GREEN':
          this.currentPhase = 'EAST_WEST_YELLOW';
          this.phaseDuration = this.plan.yellowDuration;
          break;
        case 'EAST_WEST_YELLOW':
          this.currentPhase = 'ALL_RED';
          this.phaseDuration = this.plan.allRedDuration;
          this.targetPhase = 'NORTH_SOUTH_GREEN';
          break;
      }
    }

    const countdown = Math.max(0, this.phaseDuration - this.phaseElapsed);

    return {
      currentPhase: this.currentPhase,
      phaseElapsed: this.phaseElapsed,
      phaseDuration: this.phaseDuration,
      countdown,
      phaseChanged,
    };
  }

  public reset(): void {
    this.currentPhase = 'NORTH_SOUTH_GREEN';
    this.phaseElapsed = 0;
    this.phaseDuration = this.plan.nsGreenDuration;
    this.targetPhase = 'EAST_WEST_GREEN';
  }
}

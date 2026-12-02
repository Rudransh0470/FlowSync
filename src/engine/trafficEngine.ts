import {
  AIActivityLogEntry,
  CongestionForecast,
  Direction,
  DualComparisonState,
  InternalVehicleRecord,
  IntersectionControllerState,
  IntersectionData,
  OptimizationDecision,
  OptimizationStrategy,
  SimulationConfig,
  TrafficTelemetrySample,
  Vehicle,
} from '../types/traffic';
import { IntersectionController } from './intersectionController';

export type { InternalVehicleRecord };

/**
 * Central Traffic Simulation Engine facade.
 * Delegates single-intersection operations to IntersectionController while maintaining
 * full backward compatibility with Phase 1 TrafficContext and UI consumers.
 */
export class TrafficSimulationEngine {
  private primaryController: IntersectionController;
  public isRunning: boolean = false;

  constructor(customConfig?: Partial<SimulationConfig>) {
    this.primaryController = new IntersectionController({
      id: 'int-central-01',
      name: 'Main Street & Metropolitan Avenue',
      arrivalSeed: 4242,
      config: customConfig,
      fixedPlan: {
        nsGreenDuration: 38,
        ewGreenDuration: 28,
      },
    });
  }

  public getPrimaryController(): IntersectionController {
    return this.primaryController;
  }

  public getControllerState(): IntersectionControllerState {
    return this.primaryController.getState();
  }

  public get config(): SimulationConfig {
    return this.primaryController.config;
  }

  public set config(next: SimulationConfig) {
    this.primaryController.config = next;
  }

  public get simulationSecond(): number {
    return this.primaryController.simulationSecond;
  }

  public get simulationEpoch(): number {
    return this.primaryController.simulationEpoch;
  }

  public get useBackendOptimizer(): boolean {
    return this.primaryController.useBackendOptimizer;
  }

  public set useBackendOptimizer(enabled: boolean) {
    this.primaryController.useBackendOptimizer = enabled;
  }

  public get activeOptimizerSource(): 'local' | 'backend' {
    return this.primaryController.activeOptimizerSource;
  }

  public set activeOptimizerSource(source: 'local' | 'backend') {
    this.primaryController.activeOptimizerSource = source;
  }

  public getStrategy(): OptimizationStrategy {
    return this.primaryController.getStrategy();
  }

  public getStrategyVersion(): number {
    return this.primaryController.getStrategyVersion();
  }

  public setStrategy(strategy: OptimizationStrategy): void {
    this.primaryController.setStrategy(strategy);
  }

  public get intersection(): IntersectionData {
    return this.primaryController.intersection;
  }

  public get activityLogs(): AIActivityLogEntry[] {
    return this.primaryController.activityLogs;
  }

  public get optimizationHistory(): OptimizationDecision[] {
    return this.primaryController.optimizationHistory;
  }

  public get safetyRejections() {
    return this.primaryController.getSafetyRejections();
  }

  public getForecast(): CongestionForecast | null {
    return this.primaryController.getForecast();
  }

  public getTelemetryHistory(): TrafficTelemetrySample[] {
    return this.primaryController.getTelemetryHistory();
  }

  public get comparisonHistory() {
    return this.primaryController.comparisonHistory;
  }

  public get activeVehicles(): Vehicle[] {
    return this.primaryController.activeVehicles;
  }

  /**
   * Advances the simulation by exactly 1 second.
   */
  public step(): void {
    this.primaryController.step();
  }

  public logActivity(
    eventType: AIActivityLogEntry['eventType'],
    title: string,
    description: string,
    metadata?: Record<string, any>,
    severity: AIActivityLogEntry['severity'] = 'info'
  ): void {
    this.primaryController.logActivity(eventType, title, description, metadata, severity);
  }

  public getComparisonMetrics(): DualComparisonState {
    return this.primaryController.getComparisonMetrics();
  }

  public reset(): void {
    this.isRunning = false;
    this.primaryController.reset();
  }

  public triggerEmergency(direction: Direction): void {
    this.primaryController.triggerEmergency(direction);
  }

  public clearEmergency(): void {
    this.primaryController.clearEmergency();
  }
}

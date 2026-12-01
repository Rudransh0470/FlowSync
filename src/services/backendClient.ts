import {
  CongestionForecast,
  CorridorForecastSummary,
  CorridorOptimizationRequest,
  CorridorOptimizationResponse,
  IntersectionOptimizationDecision,
  TrafficTelemetrySample,
} from '../types/traffic';

export interface BackendPredictionRequest {
  intersectionId: string;
  simulationSecond: number;
  currentQueue: number;
  maxDensity: number;
  averageWaitTime: number;
  maxWaitTime: number;
  history: TrafficTelemetrySample[];
  upstreamArrivingSoon?: number;
}

export interface BackendCorridorPredictionRequest {
  simulationSecond: number;
  intersections: BackendPredictionRequest[];
}

export interface BackendHealthResponse {
  status: 'healthy' | 'degraded';
  version: string;
  uptimeSeconds: number;
  engine: string;
}

export interface BackendOptimizationRequest {
  nsVehicles: number;
  ewVehicles: number;
  nsDensity: number;
  ewDensity: number;
  nsMaxWaitTime: number;
  ewMaxWaitTime: number;
  currentPhase: string;
  minGreen?: number;
  maxGreen?: number;
  starvationThreshold?: number;
}

export interface BackendOptimizationResponse {
  selectedPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  recommendedGreenDuration: number;
  congestionStatus: 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';
  reason: string;
  algorithm: string;
  metrics: {
    nsScore: number;
    ewScore: number;
    starvationThreshold: number;
  };
}

class BackendClient {
  private baseUrl: string = 'http://127.0.0.1:8000';
  private isAvailable: boolean = false;
  private lastChecked: number = 0;

  // Separate in-flight locks prevent single-intersection and batched corridor dispatches from blocking one another
  private isRequestInFlight: boolean = false;
  private isCorridorRequestInFlight: boolean = false;
  private isPredictionRequestInFlight: boolean = false;
  private isCorridorPredictionInFlight: boolean = false;

  /**
   * Probes FastAPI health endpoint with a short timeout.
   * If backend is not running, returns false without throwing unhandled exceptions.
   */
  async checkHealth(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1200);

      const res = await fetch(`${this.baseUrl}/api/health`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      clearTimeout(timeoutId);

      this.isAvailable = res.ok;
      this.lastChecked = Date.now();
      return this.isAvailable;
    } catch {
      this.isAvailable = false;
      this.lastChecked = Date.now();
      return false;
    }
  }

  getAvailable(): boolean {
    return this.isAvailable;
  }

  hasRequestInFlight(): boolean {
    return this.isRequestInFlight;
  }

  hasCorridorRequestInFlight(): boolean {
    return this.isCorridorRequestInFlight;
  }

  /**
   * Asynchronously requests a single-intersection optimization decision from the FastAPI backend.
   * Employs timeout aborts and strict payload validation.
   * Returns null if backend is offline or response is invalid, allowing seamless local fallback.
   */
  async requestOptimization(req: BackendOptimizationRequest): Promise<BackendOptimizationResponse | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }

    if (this.isRequestInFlight) {
      return null;
    }

    this.isRequestInFlight = true;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);

      const res = await fetch(`${this.baseUrl}/api/optimize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          nsVehicles: Math.max(0, req.nsVehicles),
          ewVehicles: Math.max(0, req.ewVehicles),
          nsDensity: Math.max(0, Math.min(100, req.nsDensity)),
          ewDensity: Math.max(0, Math.min(100, req.ewDensity)),
          nsMaxWaitTime: Math.max(0, req.nsMaxWaitTime),
          ewMaxWaitTime: Math.max(0, req.ewMaxWaitTime),
          currentPhase: req.currentPhase,
          minGreen: req.minGreen ?? 10,
          maxGreen: req.maxGreen ?? 60,
          starvationThreshold: req.starvationThreshold ?? 50,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
        return null;
      }

      const data = await res.json();

      // Validate response structure
      if (
        (data.selectedPhase === 'NORTH_SOUTH' || data.selectedPhase === 'EAST_WEST') &&
        typeof data.recommendedGreenDuration === 'number' &&
        data.recommendedGreenDuration > 0
      ) {
        this.isAvailable = true;
        this.lastChecked = Date.now();
        return data as BackendOptimizationResponse;
      }

      return null;
    } catch {
      this.isAvailable = false;
      this.lastChecked = Date.now();
      return null;
    } finally {
      this.isRequestInFlight = false;
    }
  }

  private isValidIntersectionDecision(entry: unknown): entry is IntersectionOptimizationDecision {
    if (!entry || typeof entry !== 'object') return false;
    const d = entry as Partial<IntersectionOptimizationDecision>;
    return (
      typeof d.intersectionId === 'string' &&
      d.intersectionId.length > 0 &&
      (d.selectedPhase === 'NORTH_SOUTH' || d.selectedPhase === 'EAST_WEST') &&
      typeof d.recommendedGreenDuration === 'number' &&
      d.recommendedGreenDuration > 0 &&
      typeof d.reason === 'string' &&
      typeof d.metrics?.nsScore === 'number' &&
      typeof d.metrics?.ewScore === 'number'
    );
  }

  /**
   * Asynchronously sends one batched optimization request for the multi-intersection corridor.
   * Uses a dedicated corridor in-flight lock so intersections never compete for individual locks.
   * Preserves graceful null fallback on timeout, HTTP error, or disconnect.
   */
  async requestCorridorOptimization(req: CorridorOptimizationRequest): Promise<CorridorOptimizationResponse | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }

    if (this.isCorridorRequestInFlight) {
      return null;
    }

    this.isCorridorRequestInFlight = true;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);

      const sanitizedPayload: CorridorOptimizationRequest = {
        simulationSecond: Math.max(0, Math.round(req.simulationSecond)),
        greenWaveEnabled: Boolean(req.greenWaveEnabled),
        ...(req.greenWaveConfig
          ? {
              greenWaveConfig: {
                progressionSpeedMps: Math.max(1, req.greenWaveConfig.progressionSpeedMps),
                platoonDetectionWindowSec: Math.max(1, Math.round(req.greenWaveConfig.platoonDetectionWindowSec)),
                minPlatoonSize: Math.max(1, Math.round(req.greenWaveConfig.minPlatoonSize)),
                maxGreenWaveBonus: Math.max(0, req.greenWaveConfig.maxGreenWaveBonus),
                spillbackDensityThreshold: Math.max(20, Math.min(100, Math.round(req.greenWaveConfig.spillbackDensityThreshold))),
                minDownstreamCapacityPct: Math.max(0, Math.min(80, Math.round(req.greenWaveConfig.minDownstreamCapacityPct))),
                linkOffsetsSec: req.greenWaveConfig.linkOffsetsSec ? { ...req.greenWaveConfig.linkOffsetsSec } : {},
              },
            }
          : {}),
        corridorOrder: [...req.corridorOrder],
        links: req.links.map((link) => ({
          ...link,
          adaptiveInTransit: Math.max(0, link.adaptiveInTransit),
          fixedInTransit: Math.max(0, link.fixedInTransit),
          travelTimeSec: Math.max(1, link.travelTimeSec),
          downstreamDensity: Math.max(0, Math.min(100, link.downstreamDensity)),
          arrivingSoonCount: Math.max(0, link.arrivingSoonCount),
          fixedArrivingSoonCount: Math.max(0, link.fixedArrivingSoonCount ?? 0),
        })),
        intersections: req.intersections.map((node) => ({
          ...node,
          nsVehicles: Math.max(0, node.nsVehicles),
          ewVehicles: Math.max(0, node.ewVehicles),
          nsDensity: Math.max(0, Math.min(100, node.nsDensity)),
          ewDensity: Math.max(0, Math.min(100, node.ewDensity)),
          nsMaxWaitTime: Math.max(0, node.nsMaxWaitTime),
          ewMaxWaitTime: Math.max(0, node.ewMaxWaitTime),
          phaseTimeElapsed: Math.max(0, node.phaseTimeElapsed),
          minGreen: Math.max(1, node.minGreen),
          maxGreen: Math.max(1, node.maxGreen),
          starvationThreshold: Math.max(1, node.starvationThreshold),
        })),
      };

      const res = await fetch(`${this.baseUrl}/api/corridor/optimize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(sanitizedPayload),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
        return null;
      }

      const data = await res.json();
      if (!data || typeof data !== 'object' || typeof data.simulationSecond !== 'number' || !data.decisions || typeof data.decisions !== 'object') {
        return null;
      }

      // Filter and validate individual node decisions; missing nodes will fall back locally in CorridorCoordinator
      const validatedDecisions: Record<string, IntersectionOptimizationDecision> = {};
      for (const [nodeId, rawDecision] of Object.entries(data.decisions)) {
        if (this.isValidIntersectionDecision(rawDecision) && rawDecision.intersectionId === nodeId) {
          validatedDecisions[nodeId] = rawDecision;
        }
      }

      this.isAvailable = true;
      this.lastChecked = Date.now();

      return {
        simulationSecond: data.simulationSecond,
        algorithm: typeof data.algorithm === 'string' ? data.algorithm : 'Deterministic Batched Heuristic',
        corridorMetrics: {
          targetProgressionOffsetSec: data.corridorMetrics?.targetProgressionOffsetSec ?? 12,
          nodeOffsetsSec:
            data.corridorMetrics?.nodeOffsetsSec && typeof data.corridorMetrics.nodeOffsetsSec === 'object'
              ? { ...data.corridorMetrics.nodeOffsetsSec }
              : undefined,
          greenWaveActive: Boolean(data.corridorMetrics?.greenWaveActive),
          coordinatedNodes: Array.isArray(data.corridorMetrics?.coordinatedNodes) ? data.corridorMetrics.coordinatedNodes : [],
          bottleneckIntersectionId: data.corridorMetrics?.bottleneckIntersectionId ?? null,
          totalInTransitAdaptive: data.corridorMetrics?.totalInTransitAdaptive,
          totalInTransitFixed: data.corridorMetrics?.totalInTransitFixed,
        },
        decisions: validatedDecisions,
      };
    } catch {
      this.isAvailable = false;
      this.lastChecked = Date.now();
      return null;
    } finally {
      this.isCorridorRequestInFlight = false;
    }
  }

  hasPredictionRequestInFlight(): boolean {
    return this.isPredictionRequestInFlight;
  }

  hasCorridorPredictionInFlight(): boolean {
    return this.isCorridorPredictionInFlight;
  }

  async requestPrediction(req: BackendPredictionRequest): Promise<CongestionForecast | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }
    if (this.isPredictionRequestInFlight) {
      return null;
    }
    this.isPredictionRequestInFlight = true;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);
      const res = await fetch(`${this.baseUrl}/api/predict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(req),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
        return null;
      }
      const data = await res.json();
      if (!data || !data.horizons || !data.horizons['30'] || !data.horizons['60'] || !data.horizons['120']) {
        return null;
      }
      this.isAvailable = true;
      this.lastChecked = Date.now();
      return {
        ...data,
        source: 'backend',
        horizons: {
          30: data.horizons['30'],
          60: data.horizons['60'],
          120: data.horizons['120'],
        },
      };
    } catch {
      this.isAvailable = false;
      this.lastChecked = Date.now();
      return null;
    } finally {
      this.isPredictionRequestInFlight = false;
    }
  }

  async requestCorridorPrediction(req: BackendCorridorPredictionRequest): Promise<CorridorForecastSummary | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }
    if (this.isCorridorPredictionInFlight) {
      return null;
    }
    this.isCorridorPredictionInFlight = true;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);
      const res = await fetch(`${this.baseUrl}/api/corridor/predict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(req),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
        return null;
      }
      const data = await res.json();
      if (!data || !data.nodeForecasts || typeof data.nodeForecasts !== 'object') {
        return null;
      }

      const normalizedNodes: Record<string, CongestionForecast> = {};
      for (const [nodeId, raw] of Object.entries<any>(data.nodeForecasts)) {
        if (raw?.horizons?.['30'] && raw?.horizons?.['60'] && raw?.horizons?.['120']) {
          normalizedNodes[nodeId] = {
            ...raw,
            source: 'backend',
            horizons: {
              30: raw.horizons['30'],
              60: raw.horizons['60'],
              120: raw.horizons['120'],
            },
          };
        }
      }

      this.isAvailable = true;
      this.lastChecked = Date.now();
      return {
        ...data,
        source: 'backend',
        nodeForecasts: normalizedNodes,
      };
    } catch {
      this.isAvailable = false;
      this.lastChecked = Date.now();
      return null;
    } finally {
      this.isCorridorPredictionInFlight = false;
    }
  }
}

export const backendClient = new BackendClient();

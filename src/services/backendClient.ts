import {
  AdvancedCorridorPredictionRequest,
  AdvancedCorridorPredictionResponse,
  AnomalyEvaluationRequest,
  BackendEmergencyPriorityAdvisory,
  BackendEmergencySyncRequest,
  BackendEmergencySyncResponse,
  BackendEmergencyTelemetryEnvelope,
  BenchmarkSuiteResult,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  CongestionForecast,
  CorridorAnomalySnapshot,
  CorridorForecastSummary,
  HistoricalAnalyticsSnapshot,
  HistoricalQueryFilter,
  HistoricalRecordBatchRequest,
  LiveCorridorPerformanceTelemetry,
  PerformanceAnalyticsSnapshot,
  CorridorOptimizationRequest,
  CorridorOptimizationResponse,
  Direction,
  EmergencyVehicleCategory,
  IntersectionOptimizationDecision,
  OptimizationStrategy,
  PredictiveOptimizationContext,
  TrafficTelemetrySample,
} from '../types/traffic';

function isValidOptimizationStrategy(strategy: unknown): strategy is OptimizationStrategy {
  return strategy === 'fixed' || strategy === 'webster' || strategy === 'predictive';
}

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
  strategy?: OptimizationStrategy;
  phaseElapsed?: number;
  targetPhase?: string;
  simulationSecond?: number;
  forecast?: CongestionForecast | null;
  nsAxisSlopePerSec?: number;
  ewAxisSlopePerSec?: number;
}

export interface BackendOptimizationResponse {
  strategy?: OptimizationStrategy;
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
  predictiveContext?: PredictiveOptimizationContext;
}

class BackendClient {
  private baseUrl: string = 'http://127.0.0.1:8000';
  private isAvailable: boolean = false;
  private lastChecked: number = 0;

  // Token-protected in-flight locks prevent an old timed-out/aborted request's finally block
  // from clearing a newer request's lock, while isolating single/corridor/prediction pipelines.
  private requestTokenCounter: number = 0;
  private activeOptToken: number | null = null;
  private activeOptAbort: AbortController | null = null;
  private activeCorridorOptToken: number | null = null;
  private activeCorridorOptAbort: AbortController | null = null;
  private activeEmergencySyncToken: number | null = null;
  private activeEmergencySyncAbort: AbortController | null = null;
  private activeAdvancedPredToken: number | null = null;
  private activeAdvancedPredAbort: AbortController | null = null;
  private activeAnomalyEvalToken: number | null = null;
  private activeAnomalyEvalAbort: AbortController | null = null;
  private activeHistoryToken: number | null = null;
  private activeHistoryAbort: AbortController | null = null;
  private activePerfToken: number | null = null;
  private activePerfAbort: AbortController | null = null;
  private isPredictionRequestInFlight: boolean = false;
  private isCorridorPredictionInFlight: boolean = false;

  private fetchWithTimeoutOrAbort(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    controller: AbortController
  ): Promise<Response> {
    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          controller.abort();
          reject(new Error('Request timed out'));
        }
      }, timeoutMs);

      const onAbort = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('Request aborted'));
        }
      };
      controller.signal.addEventListener('abort', onAbort, { once: true });

      fetch(url, { ...init, signal: controller.signal })
        .then((res) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', onAbort);
            resolve(res);
          }
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', onAbort);
            reject(err);
          }
        });
    });
  }

  /**
   * Cancels/invalidates any currently in-flight single-intersection optimization request
   * (e.g., on reset or strategy switch) so a stale response cannot occupy or clear the lock.
   */
  invalidateOptimizationRequest(): void {
    const prev = this.activeOptAbort;
    this.activeOptToken = null;
    this.activeOptAbort = null;
    if (prev) {
      prev.abort();
    }
  }

  /**
   * Cancels/invalidates any currently in-flight batched corridor optimization request.
   */
  invalidateCorridorOptimizationRequest(): void {
    const prev = this.activeCorridorOptAbort;
    this.activeCorridorOptToken = null;
    this.activeCorridorOptAbort = null;
    if (prev) {
      prev.abort();
    }
  }

  invalidateEmergencyRequests(): void {
    const prev = this.activeEmergencySyncAbort;
    this.activeEmergencySyncToken = null;
    this.activeEmergencySyncAbort = null;
    if (prev) {
      prev.abort();
    }
  }

  hasEmergencySyncInFlight(): boolean {
    return this.activeEmergencySyncToken !== null;
  }

  invalidateAdvancedPredictionRequests(): void {
    const prev = this.activeAdvancedPredAbort;
    this.activeAdvancedPredToken = null;
    this.activeAdvancedPredAbort = null;
    if (prev) {
      prev.abort();
    }
  }

  hasAdvancedPredictionInFlight(): boolean {
    return this.activeAdvancedPredToken !== null;
  }

  invalidateAnomalyRequests(): void {
    const prev = this.activeAnomalyEvalAbort;
    this.activeAnomalyEvalToken = null;
    this.activeAnomalyEvalAbort = null;
    if (prev) {
      prev.abort();
    }
  }

  hasAnomalyEvalInFlight(): boolean {
    return this.activeAnomalyEvalToken !== null;
  }

  invalidateHistoricalRequests(): void {
    const prev = this.activeHistoryAbort;
    this.activeHistoryToken = null;
    this.activeHistoryAbort = null;
    if (prev) {
      prev.abort();
    }
  }

  hasHistoricalSyncInFlight(): boolean {
    return this.activeHistoryToken !== null;
  }

  invalidatePerformanceRequests(): void {
    const prev = this.activePerfAbort;
    this.activePerfToken = null;
    this.activePerfAbort = null;
    if (prev) {
      prev.abort();
    }
  }

  hasPerformanceSyncInFlight(): boolean {
    return this.activePerfToken !== null;
  }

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
    return this.activeOptToken !== null;
  }

  hasCorridorRequestInFlight(): boolean {
    return this.activeCorridorOptToken !== null;
  }

  /**
   * Asynchronously requests a single-intersection optimization decision from the FastAPI backend.
   * Employs timeout aborts, token-guarded locks, and strict payload validation.
   * Returns null if backend is offline or response is invalid, allowing seamless local fallback.
   */
  async requestOptimization(req: BackendOptimizationRequest): Promise<BackendOptimizationResponse | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }

    if (this.activeOptToken !== null) {
      return null;
    }

    const token = ++this.requestTokenCounter;
    const controller = new AbortController();
    this.activeOptToken = token;
    this.activeOptAbort = controller;

    try {
      const payload: Record<string, unknown> = {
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
      };
      if (req.strategy !== undefined) payload.strategy = req.strategy;
      if (req.phaseElapsed !== undefined) payload.phaseElapsed = Math.max(0, req.phaseElapsed);
      if (req.targetPhase !== undefined) payload.targetPhase = req.targetPhase;
      if (req.simulationSecond !== undefined) payload.simulationSecond = Math.max(0, req.simulationSecond);
      if (req.forecast !== undefined) payload.forecast = req.forecast;
      if (req.nsAxisSlopePerSec !== undefined) payload.nsAxisSlopePerSec = req.nsAxisSlopePerSec;
      if (req.ewAxisSlopePerSec !== undefined) payload.ewAxisSlopePerSec = req.ewAxisSlopePerSec;

      const res = await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/optimize`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
        },
        1500,
        controller
      );

      if (this.activeOptToken !== token) {
        return null;
      }

      if (!res.ok) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
        return null;
      }

      const data = await res.json();
      if (this.activeOptToken !== token) {
        return null;
      }

      if (
        data &&
        typeof data === 'object' &&
        isValidOptimizationStrategy(data.strategy) &&
        (!req.strategy || data.strategy === req.strategy) &&
        (data.selectedPhase === 'NORTH_SOUTH' || data.selectedPhase === 'EAST_WEST') &&
        typeof data.recommendedGreenDuration === 'number' &&
        data.recommendedGreenDuration > 0 &&
        typeof data.metrics?.nsScore === 'number' &&
        typeof data.metrics?.ewScore === 'number'
      ) {
        this.isAvailable = true;
        this.lastChecked = Date.now();
        return data as BackendOptimizationResponse;
      }

      return null;
    } catch {
      if (this.activeOptToken === token) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
      }
      return null;
    } finally {
      if (this.activeOptToken === token) {
        this.activeOptToken = null;
        this.activeOptAbort = null;
      }
    }
  }

  private isValidIntersectionDecision(entry: unknown): entry is IntersectionOptimizationDecision {
    if (!entry || typeof entry !== 'object') return false;
    const d = entry as Partial<IntersectionOptimizationDecision>;
    return (
      typeof d.intersectionId === 'string' &&
      d.intersectionId.length > 0 &&
      isValidOptimizationStrategy(d.strategy) &&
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

    if (this.activeCorridorOptToken !== null) {
      return null;
    }

    const token = ++this.requestTokenCounter;
    const controller = new AbortController();
    this.activeCorridorOptToken = token;
    this.activeCorridorOptAbort = controller;

    try {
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
          ...(node.strategy !== undefined ? { strategy: node.strategy } : {}),
          ...(node.forecast !== undefined ? { forecast: node.forecast } : {}),
          ...(node.nsAxisSlopePerSec !== undefined ? { nsAxisSlopePerSec: node.nsAxisSlopePerSec } : {}),
          ...(node.ewAxisSlopePerSec !== undefined ? { ewAxisSlopePerSec: node.ewAxisSlopePerSec } : {}),
        })),
      };

      const res = await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/corridor/optimize`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(sanitizedPayload),
        },
        1500,
        controller
      );

      if (this.activeCorridorOptToken !== token) {
        return null;
      }

      if (!res.ok) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
        return null;
      }

      const data = await res.json();
      if (this.activeCorridorOptToken !== token) {
        return null;
      }
      if (!data || typeof data !== 'object' || typeof data.simulationSecond !== 'number' || !data.decisions || typeof data.decisions !== 'object') {
        return null;
      }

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
      if (this.activeCorridorOptToken === token) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
      }
      return null;
    } finally {
      if (this.activeCorridorOptToken === token) {
        this.activeCorridorOptToken = null;
        this.activeCorridorOptAbort = null;
      }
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

  private isValidEmergencyAdvisory(entry: unknown): entry is BackendEmergencyPriorityAdvisory {
    if (!entry || typeof entry !== 'object') return false;
    const a = entry as Partial<BackendEmergencyPriorityAdvisory>;
    return (
      typeof a.requestId === 'string' &&
      a.requestId.length > 0 &&
      typeof a.vehicleId === 'string' &&
      a.vehicleId.length > 0 &&
      (a.category === 'ambulance' || a.category === 'fire_truck' || a.category === 'police') &&
      typeof a.targetIntersectionId === 'string' &&
      a.targetIntersectionId.length > 0 &&
      (a.requestedAxis === 'NORTH_SOUTH' || a.requestedAxis === 'EAST_WEST') &&
      (a.recommendedPhase === 'NORTH_SOUTH' || a.recommendedPhase === 'EAST_WEST') &&
      typeof a.priorityScore === 'number' &&
      Number.isFinite(a.priorityScore) &&
      typeof a.safetyValidated === 'boolean'
    );
  }

  /**
   * Synchronizes Stage 6.3 emergency tracking & priority advisories with FastAPI backend.
   * Token-guarded against stale epochs, requestId mismatches, and concurrent requests.
   */
  async requestEmergencySync(req: BackendEmergencySyncRequest): Promise<BackendEmergencySyncResponse | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }
    if (this.activeEmergencySyncToken !== null) {
      return null;
    }

    const token = ++this.requestTokenCounter;
    const controller = new AbortController();
    this.activeEmergencySyncToken = token;
    this.activeEmergencySyncAbort = controller;

    try {
      const res = await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/emergency/sync`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(req),
        },
        1500,
        controller
      );

      if (this.activeEmergencySyncToken !== token) {
        return null;
      }
      if (!res.ok) {
        if (res.status >= 500) {
          this.isAvailable = false;
          this.lastChecked = Date.now();
        }
        return null;
      }

      const data = await res.json();
      if (this.activeEmergencySyncToken !== token) {
        return null;
      }
      if (
        !data ||
        typeof data !== 'object' ||
        data.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION ||
        data.simulationEpoch !== req.simulationEpoch ||
        data.strategyVersion !== req.strategyVersion ||
        data.requestId !== req.requestId ||
        typeof data.simulationSecond !== 'number' ||
        data.simulationSecond > req.simulationSecond ||
        !data.advisoriesByIntersection ||
        typeof data.advisoriesByIntersection !== 'object'
      ) {
        return null;
      }

      const validatedAdvisories: Record<string, BackendEmergencyPriorityAdvisory> = {};
      for (const [nodeId, raw] of Object.entries(data.advisoriesByIntersection)) {
        if (
          this.isValidEmergencyAdvisory(raw) &&
          raw.targetIntersectionId === nodeId &&
          raw.requestId === req.requestId
        ) {
          validatedAdvisories[nodeId] = raw;
        }
      }

      const validatedActive = Array.isArray(data.activeRequests)
        ? data.activeRequests.filter((r: unknown) => this.isValidEmergencyAdvisory(r))
        : [];
      const validatedRecent = Array.isArray(data.recentRequests)
        ? data.recentRequests.filter((r: unknown) => this.isValidEmergencyAdvisory(r))
        : [];

      this.isAvailable = true;
      this.lastChecked = Date.now();

      return {
        ...(data as BackendEmergencySyncResponse),
        advisoriesByIntersection: validatedAdvisories,
        activeRequests: validatedActive,
        recentRequests: validatedRecent,
      };
    } catch {
      if (this.activeEmergencySyncToken === token) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
      }
      return null;
    } finally {
      if (this.activeEmergencySyncToken === token) {
        this.activeEmergencySyncToken = null;
        this.activeEmergencySyncAbort = null;
      }
    }
  }

  async submitEmergencyTelemetry(
    payload: BackendEmergencyTelemetryEnvelope
  ): Promise<{ accepted: boolean; rejectionReason: string | null } | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }
    try {
      const controller = new AbortController();
      const res = await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/emergency/telemetry`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
        },
        1200,
        controller
      );
      if (!res.ok) return null;
      const data = await res.json();
      return {
        accepted: Boolean(data?.accepted),
        rejectionReason: data?.rejectionReason ?? null,
      };
    } catch {
      this.isAvailable = false;
      this.lastChecked = Date.now();
      return null;
    }
  }

  async submitOperatorEmergencyRequest(payload: {
    schemaVersion: typeof CORRIDOR_MESSAGE_SCHEMA_VERSION;
    simulationEpoch: number;
    simulationSecond: number;
    requestId: string;
    vehicleId: string;
    category: EmergencyVehicleCategory;
    intersectionId: string;
    travelDirection: Direction;
    intendedNextIntersectionId: string | null;
  }): Promise<{ accepted: boolean; rejectionReason: string | null } | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }
    try {
      const controller = new AbortController();
      const res = await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/emergency/operator`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
        },
        1200,
        controller
      );
      if (!res.ok) return null;
      const data = await res.json();
      return {
        accepted: Boolean(data?.accepted),
        rejectionReason: data?.rejectionReason ?? null,
      };
    } catch {
      this.isAvailable = false;
      this.lastChecked = Date.now();
      return null;
    }
  }

  async resetEmergencyBackend(simulationEpoch: number = 0): Promise<void> {
    this.invalidateEmergencyRequests();
    if (!this.isAvailable) return;
    try {
      const controller = new AbortController();
      await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/emergency/reset?simulationEpoch=${Math.max(0, Math.round(simulationEpoch))}`,
        { method: 'POST', headers: { Accept: 'application/json' } },
        1000,
        controller
      );
    } catch {
      // Backend reset failure never affects local simulation
    }
  }

  /**
   * Stage 7.1 Advanced Corridor Congestion Prediction API client.
   * Token-guarded against stale epochs, strategy versions, and request races;
   * advisory only and automatically bypassed via deterministic local fallback when offline.
   */
  async requestAdvancedCorridorPrediction(
    req: AdvancedCorridorPredictionRequest
  ): Promise<AdvancedCorridorPredictionResponse | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }
    if (this.activeAdvancedPredToken !== null) {
      return null;
    }

    const token = ++this.requestTokenCounter;
    const controller = new AbortController();
    this.activeAdvancedPredToken = token;
    this.activeAdvancedPredAbort = controller;

    try {
      const res = await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/corridor/predict/advanced`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(req),
        },
        1500,
        controller
      );

      if (this.activeAdvancedPredToken !== token) {
        return null;
      }
      if (!res.ok) {
        if (res.status >= 500) {
          this.isAvailable = false;
          this.lastChecked = Date.now();
        }
        return null;
      }

      const data = await res.json();
      if (this.activeAdvancedPredToken !== token) {
        return null;
      }
      if (
        !data ||
        typeof data !== 'object' ||
        data.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION ||
        data.simulationEpoch !== req.simulationEpoch ||
        data.strategyVersion !== req.strategyVersion ||
        data.requestId !== req.requestId ||
        typeof data.simulationSecond !== 'number' ||
        data.simulationSecond > req.simulationSecond ||
        !data.nodePredictions ||
        typeof data.nodePredictions !== 'object'
      ) {
        return null;
      }

      const normalizedNodes: AdvancedCorridorPredictionResponse['nodePredictions'] = {};
      for (const [nodeId, raw] of Object.entries<any>(data.nodePredictions)) {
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
        ...(data as AdvancedCorridorPredictionResponse),
        source: 'backend',
        nodePredictions: normalizedNodes,
      };
    } catch {
      if (this.activeAdvancedPredToken === token) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
      }
      return null;
    } finally {
      if (this.activeAdvancedPredToken === token) {
        this.activeAdvancedPredToken = null;
        this.activeAdvancedPredAbort = null;
      }
    }
  }

  async resetAdvancedPredictionBackend(simulationEpoch: number = 0): Promise<void> {
    this.invalidateAdvancedPredictionRequests();
    if (!this.isAvailable) return;
    try {
      const controller = new AbortController();
      await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/corridor/predict/advanced/reset?simulationEpoch=${Math.max(0, Math.round(simulationEpoch))}`,
        { method: 'POST', headers: { Accept: 'application/json' } },
        1000,
        controller
      );
    } catch {
      // Backend reset failure never affects local simulation
    }
  }

  /**
   * Stage 7.2 Intelligent Traffic Anomaly Detection backend client.
   * Token-guarded against stale epochs, strategy versions, and concurrent races;
   * advisory only with deterministic local fallback when offline.
   */
  async evaluateTrafficAnomalies(
    req: AnomalyEvaluationRequest
  ): Promise<CorridorAnomalySnapshot | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }
    if (this.activeAnomalyEvalToken !== null) {
      return null;
    }

    const token = ++this.requestTokenCounter;
    const controller = new AbortController();
    this.activeAnomalyEvalToken = token;
    this.activeAnomalyEvalAbort = controller;

    try {
      const res = await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/anomalies/evaluate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(req),
        },
        1500,
        controller
      );

      if (this.activeAnomalyEvalToken !== token) {
        return null;
      }
      if (!res.ok) {
        if (res.status >= 500) {
          this.isAvailable = false;
          this.lastChecked = Date.now();
        }
        return null;
      }

      const data = await res.json();
      if (this.activeAnomalyEvalToken !== token) {
        return null;
      }
      if (
        !data ||
        typeof data !== 'object' ||
        data.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION ||
        data.simulationEpoch !== req.simulationEpoch ||
        data.strategyVersion !== req.strategyVersion ||
        data.requestId !== req.requestId ||
        typeof data.simulationSecond !== 'number' ||
        data.simulationSecond > req.simulationSecond ||
        !Array.isArray(data.activeAnomalies)
      ) {
        return null;
      }

      this.isAvailable = true;
      this.lastChecked = Date.now();
      return {
        ...(data as CorridorAnomalySnapshot),
        source: 'backend',
        syncStatus: 'synced',
      };
    } catch {
      if (this.activeAnomalyEvalToken === token) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
      }
      return null;
    } finally {
      if (this.activeAnomalyEvalToken === token) {
        this.activeAnomalyEvalToken = null;
        this.activeAnomalyEvalAbort = null;
      }
    }
  }

  async resetAnomalyBackend(simulationEpoch: number = 0): Promise<void> {
    this.invalidateAnomalyRequests();
    if (!this.isAvailable) return;
    try {
      const controller = new AbortController();
      await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/anomalies/reset?simulationEpoch=${Math.max(0, Math.round(simulationEpoch))}`,
        { method: 'POST', headers: { Accept: 'application/json' } },
        1000,
        controller
      );
    } catch {
      // Backend reset failure never affects local simulation
    }
  }

  /**
   * Stage 7.3 Historical Traffic Analysis API client.
   * Token-guarded against epoch resets and concurrent submissions; strictly read-only analytics.
   */
  async recordHistoricalBatch(req: HistoricalRecordBatchRequest): Promise<{
    acceptedRecords: number;
    duplicateRejections: number;
    staleRejections: number;
    snapshot: HistoricalAnalyticsSnapshot;
  } | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }
    if (this.activeHistoryToken !== null) {
      return null;
    }

    const token = ++this.requestTokenCounter;
    const controller = new AbortController();
    this.activeHistoryToken = token;
    this.activeHistoryAbort = controller;

    try {
      const res = await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/history/record`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(req),
        },
        1500,
        controller
      );

      if (this.activeHistoryToken !== token) return null;
      if (!res.ok) {
        if (res.status >= 500) {
          this.isAvailable = false;
          this.lastChecked = Date.now();
        }
        return null;
      }

      const data = await res.json();
      if (this.activeHistoryToken !== token) return null;
      if (
        !data ||
        typeof data !== 'object' ||
        data.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION ||
        !data.snapshot ||
        data.snapshot.simulationEpoch !== req.simulationEpoch ||
        data.snapshot.simulationSecond > req.simulationSecond
      ) {
        return null;
      }

      this.isAvailable = true;
      this.lastChecked = Date.now();
      return {
        acceptedRecords: Number(data.acceptedRecords ?? 0),
        duplicateRejections: Number(data.duplicateRejections ?? 0),
        staleRejections: Number(data.staleRejections ?? 0),
        snapshot: {
          ...(data.snapshot as HistoricalAnalyticsSnapshot),
          source: 'backend',
          syncStatus: 'synced',
        },
      };
    } catch {
      if (this.activeHistoryToken === token) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
      }
      return null;
    } finally {
      if (this.activeHistoryToken === token) {
        this.activeHistoryToken = null;
        this.activeHistoryAbort = null;
      }
    }
  }

  async queryHistoricalAnalytics(
    filter: HistoricalQueryFilter = {}
  ): Promise<HistoricalAnalyticsSnapshot | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }
    try {
      const controller = new AbortController();
      const res = await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/history/query`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(filter),
        },
        1500,
        controller
      );
      if (!res.ok) return null;
      const data = await res.json();
      if (!data || data.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION) return null;
      this.isAvailable = true;
      this.lastChecked = Date.now();
      return {
        ...(data as HistoricalAnalyticsSnapshot),
        source: 'backend',
        syncStatus: 'synced',
      };
    } catch {
      this.isAvailable = false;
      this.lastChecked = Date.now();
      return null;
    }
  }

  async resetHistoricalBackend(simulationEpoch: number = 0): Promise<void> {
    this.invalidateHistoricalRequests();
    if (!this.isAvailable) return;
    try {
      const controller = new AbortController();
      await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/history/reset?simulationEpoch=${Math.max(0, Math.round(simulationEpoch))}`,
        { method: 'POST', headers: { Accept: 'application/json' } },
        1000,
        controller
      );
    } catch {
      // Backend historical reset failure never affects local simulation
    }
  }

  /**
   * Stage 7.4 Performance Analytics & Benchmark sync client (strictly advisory / read-only).
   */
  async submitPerformanceBenchmark(params: {
    simulationEpoch: number;
    simulationSecond: number;
    requestId: string;
    benchmark: BenchmarkSuiteResult;
    liveTelemetry?: LiveCorridorPerformanceTelemetry;
  }): Promise<PerformanceAnalyticsSnapshot | null> {
    if (!this.isAvailable && Date.now() - this.lastChecked < 5000) {
      return null;
    }
    if (this.activePerfToken !== null) {
      return null;
    }

    const token = ++this.requestTokenCounter;
    const controller = new AbortController();
    this.activePerfToken = token;
    this.activePerfAbort = controller;

    try {
      const res = await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/performance/benchmark`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
            simulationEpoch: params.simulationEpoch,
            simulationSecond: params.simulationSecond,
            requestId: params.requestId,
            benchmark: params.benchmark,
            liveTelemetry: params.liveTelemetry ?? null,
          }),
        },
        1500,
        controller
      );

      if (this.activePerfToken !== token) return null;
      if (!res.ok) {
        if (res.status >= 500) {
          this.isAvailable = false;
          this.lastChecked = Date.now();
        }
        return null;
      }

      const data = await res.json();
      if (this.activePerfToken !== token) return null;
      if (
        !data ||
        typeof data !== 'object' ||
        data.schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION ||
        data.simulationEpoch !== params.simulationEpoch
      ) {
        return null;
      }

      this.isAvailable = true;
      this.lastChecked = Date.now();
      return {
        ...(data as PerformanceAnalyticsSnapshot),
        source: 'backend',
        syncStatus: 'synced',
      };
    } catch {
      if (this.activePerfToken === token) {
        this.isAvailable = false;
        this.lastChecked = Date.now();
      }
      return null;
    } finally {
      if (this.activePerfToken === token) {
        this.activePerfToken = null;
        this.activePerfAbort = null;
      }
    }
  }

  async resetPerformanceBackend(simulationEpoch: number = 0): Promise<void> {
    this.invalidatePerformanceRequests();
    if (!this.isAvailable) return;
    try {
      const controller = new AbortController();
      await this.fetchWithTimeoutOrAbort(
        `${this.baseUrl}/api/performance/reset?simulationEpoch=${Math.max(0, Math.round(simulationEpoch))}`,
        { method: 'POST', headers: { Accept: 'application/json' } },
        1000,
        controller
      );
    } catch {
      // Backend reset failure never affects local simulation
    }
  }
}

export const backendClient = new BackendClient();

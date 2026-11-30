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
  private isRequestInFlight: boolean = false;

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

  /**
   * Asynchronously requests an optimization decision from the FastAPI backend.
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
      // Backend temporarily unavailable or network timed out
      this.isAvailable = false;
      this.lastChecked = Date.now();
      return null;
    } finally {
      this.isRequestInFlight = false;
    }
  }
}

export const backendClient = new BackendClient();

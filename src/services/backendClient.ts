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
  minGreen: number;
  maxGreen: number;
}

export interface BackendOptimizationResponse {
  selectedPhase: 'NORTH_SOUTH' | 'EAST_WEST';
  recommendedGreenDuration: number;
  congestionStatus: 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';
  reason: string;
  algorithm: string;
}

class BackendClient {
  private baseUrl: string = 'http://127.0.0.1:8000';
  private isAvailable: boolean = false;
  private lastChecked: number = 0;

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

  /**
   * Request optimization decision from FastAPI backend if available,
   * otherwise fallback returns null so client runs local deterministic optimizer.
   */
  async requestOptimization(req: BackendOptimizationRequest): Promise<BackendOptimizationResponse | null> {
    if (!this.isAvailable) return null;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);

      const res = await fetch(`${this.baseUrl}/api/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!res.ok) return null;
      return await res.json();
    } catch {
      // Backend temporarily dropped or timed out
      this.isAvailable = false;
      return null;
    }
  }
}

export const backendClient = new BackendClient();

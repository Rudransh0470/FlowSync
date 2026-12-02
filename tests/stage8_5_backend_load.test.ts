import { ChildProcess, spawn } from 'child_process';
import { performance } from 'perf_hooks';
import { CorridorCoordinator } from '../src/engine/corridorCoordinator';
import { CORRIDOR_MESSAGE_SCHEMA_VERSION } from '../src/types/traffic';

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

function roundTo(v: number, d: number = 2): number {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startUvicorn(port: number): ChildProcess {
  return spawn(
    'python',
    ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(port), '--log-level', 'error'],
    { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }
  );
}

async function stopUvicorn(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    proc.kill();
  });
}

async function waitHealthy(baseUrl: string): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await sleep(80);
  }
  throw new Error('Timeout waiting for FastAPI health');
}

function summarizeLatencies(latencies: number[], wallMs: number, errors: number) {
  const sorted = latencies.slice().sort((a, b) => a - b);
  const n = Math.max(1, sorted.length);
  const sum = latencies.reduce((s, x) => s + x, 0);
  const pct = (p: number) => sorted[Math.min(n - 1, Math.floor((n - 1) * p))];
  return {
    count: latencies.length,
    errors,
    errorRatePct: roundTo((errors / n) * 100, 2),
    rps: roundTo((latencies.length / Math.max(1, wallMs)) * 1000, 1),
    avgMs: roundTo(sum / n, 2),
    p95Ms: roundTo(pct(0.95), 2),
    p99Ms: roundTo(pct(0.99), 2),
    maxMs: roundTo(sorted[n - 1] ?? 0, 2),
    wallMs: roundTo(wallMs, 2),
  };
}

async function benchmarkEndpointConcurrency(
  name: string,
  concurrency: number,
  totalRequests: number,
  reqFn: (seq: number) => Promise<Response>
) {
  const latencies: number[] = [];
  let errors = 0;
  let nextSeq = 0;

  const wallT0 = performance.now();
  const worker = async () => {
    while (true) {
      const seq = ++nextSeq;
      if (seq > totalRequests) break;
      const t0 = performance.now();
      try {
        const res = await reqFn(seq);
        await res.arrayBuffer();
        if (!res.ok) errors += 1;
      } catch {
        errors += 1;
      }
      latencies.push(performance.now() - t0);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const wallMs = performance.now() - wallT0;
  return {
    endpoint: name,
    concurrency,
    ...summarizeLatencies(latencies, wallMs, errors),
  };
}

async function main(): Promise<void> {
  const PORT = 8795;
  const BASE_URL = `http://127.0.0.1:${PORT}`;
  const proc = startUvicorn(PORT);

  try {
    await waitHealthy(BASE_URL);

    // Seed authentic payloads using a short deterministic CorridorCoordinator run
    const coord = new CorridorCoordinator({
      strategy: 'predictive',
      baseSeed: 8510,
      config: { arrivalRateLevel: 'moderate' },
      historyCollectionIntervalSec: 5,
    });
    coord.setUseBackendOptimizer(false);
    for (let t = 1; t <= 12; t++) coord.step();

    const ci = coord as unknown as {
      buildAdvancedCorridorPredictionRequest: (t: number) => Record<string, unknown>;
      buildAnomalyEvaluationRequest: (adv?: unknown) => Record<string, unknown>;
    };
    const advReq = ci.buildAdvancedCorridorPredictionRequest(12);
    const anomReq = ci.buildAnomalyEvaluationRequest(advReq);
    const ep0Recs = coord.getHistoricalService().getRecordsForEpoch(0);
    const benchResult = coord.runMatchedPerformanceBenchmark({
      durationSec: 8,
      strategies: ['fixed', 'webster'],
      seed: 8510,
    });

    const nodeHist = coord.getController('int-01')!.getTelemetryHistory();
    const predSingleBody = JSON.stringify({
      intersectionId: 'int-01',
      simulationSecond: 12,
      currentQueue: 12,
      maxDensity: 50,
      averageWaitTime: 14,
      maxWaitTime: 22,
      history: nodeHist,
      upstreamArrivingSoon: 2,
    });
    const predCorridorBody = JSON.stringify({
      simulationSecond: 12,
      intersections: ['int-01', 'int-02', 'int-03'].map((id) => ({
        intersectionId: id,
        simulationSecond: 12,
        currentQueue: 12,
        maxDensity: 50,
        averageWaitTime: 14,
        maxWaitTime: 22,
        history: coord.getController(id)!.getTelemetryHistory(),
        upstreamArrivingSoon: 1,
      })),
    });
    const optBody = JSON.stringify({
      nsVehicles: 12,
      ewVehicles: 6,
      nsDensity: 55,
      ewDensity: 30,
      nsMaxWaitTime: 14,
      ewMaxWaitTime: 8,
      currentPhase: 'NORTH_SOUTH_GREEN',
      strategy: 'webster',
    });

    // Concurrency sweep [1, 5, 10, 25] on /api/optimize + /api/health
    const concurrencySweep: Array<Record<string, unknown>> = [];
    for (const cLevel of [1, 5, 10, 25]) {
      concurrencySweep.push(
        await benchmarkEndpointConcurrency('/api/health', cLevel, cLevel * 6, () =>
          fetch(`${BASE_URL}/api/health`)
        )
      );
      concurrencySweep.push(
        await benchmarkEndpointConcurrency('/api/optimize', cLevel, cLevel * 6, () =>
          fetch(`${BASE_URL}/api/optimize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: optBody,
          })
        )
      );
    }

    // Per-family load profile at concurrency=10 across ALL remaining major endpoint families
    const familyBenchmarks: Array<Record<string, unknown>> = [];
    familyBenchmarks.push(
      await benchmarkEndpointConcurrency('/api/predict', 10, 40, () =>
        fetch(`${BASE_URL}/api/predict`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: predSingleBody,
        })
      ),
      await benchmarkEndpointConcurrency('/api/corridor/predict', 10, 40, () =>
        fetch(`${BASE_URL}/api/corridor/predict`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: predCorridorBody,
        })
      ),
      await benchmarkEndpointConcurrency('/api/corridor/predict/advanced', 10, 30, (seq) =>
        fetch(`${BASE_URL}/api/corridor/predict/advanced`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...advReq, requestId: `load-adv-${seq}` }),
        })
      ),
      await benchmarkEndpointConcurrency('/api/anomalies/evaluate', 10, 30, (seq) =>
        fetch(`${BASE_URL}/api/anomalies/evaluate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...anomReq, requestId: `load-anom-${seq}` }),
        })
      ),
      await benchmarkEndpointConcurrency('/api/history/record', 10, 25, (seq) =>
        fetch(`${BASE_URL}/api/history/record`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
            simulationEpoch: 0,
            simulationSecond: 12 + seq,
            requestId: `load-hist-${seq}`,
            records: ep0Recs.slice(0, 3).map((r) => ({
              ...r,
              simulationSecond: 12 + seq,
              recordId: `load-rec-${seq}-${r.intersectionId}`,
            })),
            events: [],
          }),
        })
      ),
      await benchmarkEndpointConcurrency('/api/history/summary', 10, 40, () =>
        fetch(`${BASE_URL}/api/history/summary?windowSec=60`)
      ),
      await benchmarkEndpointConcurrency('/api/performance/summary', 10, 40, () =>
        fetch(`${BASE_URL}/api/performance/summary`)
      ),
      await benchmarkEndpointConcurrency('/api/performance/benchmark', 5, 10, (seq) =>
        fetch(`${BASE_URL}/api/performance/benchmark`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
            simulationEpoch: 0,
            simulationSecond: 20 + seq,
            requestId: `load-perf-${seq}`,
            benchmark: { ...benchResult, runId: `load-run-${seq}` },
          }),
        })
      ),
      await benchmarkEndpointConcurrency('/api/emergency/sync', 10, 30, (seq) =>
        fetch(`${BASE_URL}/api/emergency/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
            simulationEpoch: 0,
            simulationSecond: 20 + seq,
            strategyVersion: 0,
            requestId: `load-emg-${seq}`,
            telemetry: [],
            intersections: [
              {
                intersectionId: 'int-01',
                currentPhase: 'NORTH_SOUTH_GREEN',
                phaseTimeElapsed: 5,
                minGreen: 10,
                maxGreen: 60,
                starvationThreshold: 50,
                nsMaxWaitTime: 4,
                ewMaxWaitTime: 5,
                emergencyDirection: null,
                strategy: 'webster',
                strategyVersion: 0,
              },
            ],
          }),
        })
      )
    );

    const allRows = [...concurrencySweep, ...familyBenchmarks] as Array<{ errors: number }>;
    allRows.forEach((r) => assert(r.errors === 0, `Zero HTTP errors under load: ${JSON.stringify(r)}`));

    console.log('PART_E_BACKEND_LOAD_JSON:', JSON.stringify({ concurrencySweep, familyBenchmarks }));
    console.log('ALL STAGE 8.5 BACKEND CONCURRENCY LOAD BENCHMARKS PASSED');
  } finally {
    await stopUvicorn(proc);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

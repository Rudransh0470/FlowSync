# FlowSync — Testing & Benchmark Documentation

This document details FlowSync's verification suite across **31 Python backend tests** (`backend/tests/`) and **27 TypeScript frontend, integration, endurance, load, and Chromium E2E test suites** (`tests/`), along with benchmark methodology, verified outcomes, and scope disclaimers.

> **Benchmark vs Real-World Disclaimer:** All traffic throughput, wait-time, queue-depth, latency, FPS, and endurance figures below were collected inside FlowSync's **deterministic software simulation and local loopback harnesses (`127.0.0.1`)**. They validate computational determinism, bounded memory, safety invariants, and UI responsiveness—they do **not** represent real-world physical signal controller field deployments. No single optimization strategy is claimed universally superior across all traffic demand regimes.

---

## 1. Automated Test Execution (Windows PowerShell)

### 1.1 Python Backend Unit & Protocol Tests (31 Tests)
```powershell
python -m unittest discover -s backend/tests -v
```

### 1.2 TypeScript Compile, Production Build & Individual Suite Execution
```powershell
# Type-check without emitting artifacts
node .\node_modules\typescript\bin\tsc --noEmit

# Production Vite bundle check
node .\node_modules\vite\bin\vite.js build

# Run all 27 TypeScript test suites (Stage 2 through Stage 8.6)
$tests = Get-ChildItem tests\*.test.ts | Sort-Object Name
$failed = @()
foreach ($t in $tests) {
  $out = "dist-test/$($t.BaseName).mjs"
  @"
const esbuild = require('esbuild');
esbuild.buildSync({
  entryPoints: ['tests/$($t.Name)'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  outfile: '$out'
});
"@ | node -
  if ($LASTEXITCODE -ne 0) { $failed += "$($t.Name) (build)"; continue }
  node $out
  if ($LASTEXITCODE -ne 0) { $failed += $t.Name } else { Write-Host "PASS: $($t.Name)" }
}
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue dist-test
if ($failed.Count -gt 0) { Write-Error "FAILED: $($failed -join ', ')"; exit 1 }
```

*(Note: `tests/stage8_6_live_browser.test.ts` requires a built `dist/` bundle and Google Chrome installed—optionally override path via `$env:FLOWSYNC_CHROME_PATH`.)*

---

## 2. Verification Matrix by Testing Category

### 2.1 Unit Testing
- **Safety State Machine & PRNG:** [tests/stage2_safety_and_rng.test.ts](file:///e:/FlowSync/tests/stage2_safety_and_rng.test.ts), [backend/tests/test_stage2_safety.py](file:///e:/FlowSync/backend/tests/test_stage2_safety.py) — validates zero simultaneous NS/EW non-`RED` lights, mandatory `YELLOW` + `ALL_RED` clearance transitions, out-of-bounds clamping, and Mulberry32 seed determinism.
- **Stage 3 & 4 Prediction / Optimizer Modules:** [tests/stage3_prediction.test.ts](file:///e:/FlowSync/tests/stage3_prediction.test.ts), [tests/stage4_optimizer.test.ts](file:///e:/FlowSync/tests/stage4_optimizer.test.ts), [backend/tests/test_stage3_prediction.py](file:///e:/FlowSync/backend/tests/test_stage3_prediction.py), [backend/tests/test_stage4_optimizer.py](file:///e:/FlowSync/backend/tests/test_stage4_optimizer.py) — verifies `30s`/`60s`/`120s` horizons, JS/Python halfway rounding parity (`round_half_up`), surge flagging (`RECENT_SURGE`), and exact `webster` fallback when forecasts are missing, stale (`> 6s`), under-warmed (`< 4` samples), or low-confidence (`< 0.40`).

### 2.2 Integration Testing
- **Strategy Switching, Protocol Guards & Remediation:** [tests/stage4_integration.test.ts](file:///e:/FlowSync/tests/stage4_integration.test.ts), [tests/stage4_ui.test.ts](file:///e:/FlowSync/tests/stage4_ui.test.ts), [tests/stage4_verification.test.ts](file:///e:/FlowSync/tests/stage4_verification.test.ts), [tests/stage8_1_1_remediation.test.ts](file:///e:/FlowSync/tests/stage8_1_1_remediation.test.ts), [backend/tests/test_stage4_integration.py](file:///e:/FlowSync/backend/tests/test_stage4_integration.py) — verifies `epoch`, `strategyVersion`, request lock isolation, non-resetting strategy switches, SSR rendering cleanly with and without `<BrowserRouter>`, and invalidation of stale historical/performance callbacks.

### 2.3 Multi-Intersection Corridor Testing
- **Stage 5 Coordination & Stage 7 Analytics:**
  - [tests/stage5_1_communication.test.ts](file:///e:/FlowSync/tests/stage5_1_communication.test.ts): versioned in-memory message bus, deduplication, staleness expiration (`> 5s`).
  - [tests/stage5_2_platoon.test.ts](file:///e:/FlowSync/tests/stage5_2_platoon.test.ts): observational platoon clustering and ETA accuracy.
  - [tests/stage5_3_green_wave.test.ts](file:///e:/FlowSync/tests/stage5_3_green_wave.test.ts): paired baseline vs Green-Wave cohorts, conflict arbitration, and Fixed-node isolation.
  - [tests/stage5_4_spillback.test.ts](file:///e:/FlowSync/tests/stage5_4_spillback.test.ts): downstream occupancy thresholds (`65%` warning, `85%` block, `75%` recovery hysteresis) and reciprocal circular-wait guard.
  - [tests/stage7_1_corridor_prediction.test.ts](file:///e:/FlowSync/tests/stage7_1_corridor_prediction.test.ts), [tests/stage7_2_anomaly_detection.test.ts](file:///e:/FlowSync/tests/stage7_2_anomaly_detection.test.ts), [tests/stage7_3_historical_analysis.test.ts](file:///e:/FlowSync/tests/stage7_3_historical_analysis.test.ts), [tests/stage7_4_performance_analytics.test.ts](file:///e:/FlowSync/tests/stage7_4_performance_analytics.test.ts) (with matching Python suites `test_stage7_1` through `test_stage7_4`) — verifies 3-node corridor prediction, cold-start/hysteresis anomaly protections, epoch-isolated `60s`/`300s`/`900s` bucketing, `540`-record retention caps, and matched-seed benchmarking.

### 2.4 End-to-End Scenarios (`tests/stage8_2_e2e_and_endurance.test.ts`)
Evaluated **10 multi-intersection scenarios** under `webster` (each verifying `0` safety violations, `0` red-phase crossings, and exact vehicle conservation `3×26 + generated + injected == exited + queued + inTransit`):

| # | Scenario | Seed | Duration | Demand Profile / Injection |
| :---: | :--- | :---: | :---: | :--- |
| 1 | Low Traffic | `1101` | `180s` | `light` |
| 2 | Moderate Traffic | `2202` | `180s` | `moderate` |
| 3 | Rush-Hour Traffic | `3303` | `180s` | `rush_hour` |
| 4 | Uneven Distribution | `4404` | `180s` | `int-01=rush_hour`, `int-03=light`, `interiorScale=0.15` |
| 5 | Sudden Traffic Surge | `5505` | `180s` | `light` -> `rush_hour` (`t=40`) -> `light` (`t=91`) |
| 6 | Downstream Bottleneck | `6606` | `180s` | `int-03=rush_hour`, `maxGreenTime=25`, `18` injected south vehicles |
| 7 | Emergency at `int-01` | `7707` | `240s` | `ambulance` injected at `t=15` |
| 8 | Emergency at `int-02` | `8808` | `180s` | `fire_truck` injected at `t=18` |
| 9 | Simultaneous Emergencies | `9909` | `200s` | `ambulance` (`int-01`, `t=10`), `fire_truck` (`int-02`, `t=14`), `police` (`int-03`, `t=20`) |
| 10 | Backend Offline Fallback | `1010` | `180s` | Mocked `ECONNREFUSED` with `useBackend=true` |

Plus **12** strategy comparison runs (`fixed`/`webster`/`predictive` × seeds `2024`, `4242` × `moderate`, `rush_hour` × `180s`) and dynamic mid-run switch testing (`seed=8181`).

### 2.5 Emergency Safety & Stress Testing (`stage6_1`–`6_3`, `stage8_3`)
- [tests/stage8_3_emergency_safety_stress.test.ts](file:///e:/FlowSync/tests/stage8_3_emergency_safety_stress.test.ts):
  - **12 functional/edge cases** (`seeds 8301..8312`): category ranking (`ambulance > fire_truck > police`), vanished unit expiry (`expirationGraceSec=5`), stale telemetry rejection, terminal ID reuse lock, duplicate dispatch, and `10` rapid dispatch/clear cycles.
  - **Phase-transition chaos (`seed=8320`, `120s`):** Forced preemption mid-`minGreen`, mid-`YELLOW`, mid-`ALL_RED`, strategy shifts, and reset (`0` safety faults).
  - **Bidirectional competing emergencies + spillback (`seed=8330`, `260s`):** Competing `int-01` south ambulance + `int-03` north fire truck under downstream saturation (`0` faults, spillback incidents observed).
  - **5,000-tick stress endurance (`seed=8350`, `rush_hour`, `predictive`):** Periodic 3-emergency waves every `500` ticks (`0` faults, exact vehicle conservation, bounded collections).
  - **Starvation fairness guard (`seed=8360`, `240s`, `starvationThreshold=36`):** Repeated NS emergencies (`t=15, 45, 75`) verified non-starvation on opposing East-West approaches (`ewGreenTicksObserved > 0`, `ordinaryServedDuringTest > 100`).
- [tests/stage8_3_emergency_live_http.test.ts](file:///e:/FlowSync/tests/stage8_3_emergency_live_http.test.ts): Live Uvicorn preemption during mid-flight server kill (`seed=8342`, `predictive`), zero ghost resurrection on reconnect, HTTP `409` on stale epoch, and `4` concurrent `/api/emergency/sync` calls returning `200 OK`.

### 2.6 Backend Failure, Recovery & Protocol Resilience (`stage8_2_live_http`, `stage8_4_*`)
- [tests/stage8_2_live_http.test.ts](file:///e:/FlowSync/tests/stage8_2_live_http.test.ts): `seed=6060` connected -> live `uvicorn` termination -> `15` offline ticks -> restart -> `9` recovery ticks + HTTP `409` epoch verification.
- [tests/stage8_4_backend_lifecycle_and_protocol.test.ts](file:///e:/FlowSync/tests/stage8_4_backend_lifecycle_and_protocol.test.ts): Offline-first startup (`seed=8408`), complete HTTP `200`/`409`/`422` matrix across Stage 6.3 and 7.1–7.4 endpoints, backend restart volatility verification (`retainedRecordsCount === 0`), and a **1,000-tick resilience run** (`seed=8480`, `predictive`) surviving **3 live backend kills** (`t=200, 500, 800`) and **3 restarts** with `0` conservation errors.
- [tests/stage8_4_fault_injection_and_fallback.test.ts](file:///e:/FlowSync/tests/stage8_4_fault_injection_and_fallback.test.ts): Injected `ECONNREFUSED`, `ECONNRESET`, truncated JSON, HTTP `[400, 404, 409, 422, 429, 500]`, malformed `200` schema, `1500ms` timeout hang, epoch reset aborts (`0 -> 1 -> 2 -> 3`), and **1,200-tick** completely offline run (`seed=8405`).

### 2.7 Endurance, Memory & Performance Testing (`stage8_2`, `stage8_5`)
- **10,000-tick corridor endurance ([stage8_2_e2e_and_endurance.test.ts](file:///e:/FlowSync/tests/stage8_2_e2e_and_endurance.test.ts)):** `seed=4242`, `moderate`, `predictive` audited at `1k, 3k, 5k, 7.5k, 10k` ticks (`0` safety faults, exact conservation, bounded ring buffers, bit-identical post-reset replay).
- **Stage 8.5 Multi-Scale Endurance & Concurrency ([stage8_5_performance_and_memory.test.ts](file:///e:/FlowSync/tests/stage8_5_performance_and_memory.test.ts)):**
  - **20,000-tick moderate** (`seed=4242`), **10,000-tick rush-hour** (`seed=8350`), and **5,000-tick emergency-heavy rush-hour** (`seed=8550`) all completed with `safetyViolations = 0`, `conservationDelta = 0`, and bounded ring caches (`historyRecords <= 540`, `anomalyHist <= 32`, `emgHist <= 32`, `maxCommInbox <= 30`, `maxLinkDedup <= 128`). *(In sustained overload scenarios, queue arrays continue accumulating waiting vehicles as modeled.)*
  - **300-tick strategy comparison (`seed=8501`, `greenWave` + local engine):** Observed controlled trade-offs confirming strategies are context-dependent:

| Profile (`300s`, `seed=8501`) | Strategy | Generated | Served | Avg Wait (`s`) | Spillback Incidents | Avg Step (`ms`) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| `light` | `fixed` | `371` | `599` | `19` | `25` | `1.10` |
| `light` | `webster` | `371` | `620` | `19` | `3` | `1.65` |
| `light` | `predictive` | `371` | `624` | `18` | `0` | `1.32` |
| `moderate` | `fixed` | `771` | `765` | `44` | `689` | `0.97` |
| `moderate` | `webster` | `771` | `786` | `47` | `634` | `0.94` |
| `moderate` | `predictive` | `771` | `801` | `45` | `618` | `0.91` |
| `rush_hour` | `fixed` | `1743` | `929` | `55` | `447` | `0.81` |
| `rush_hour` | `webster` | `1743` | `908` | `51` | `418` | `2.32` |
| `rush_hour` | `predictive` | `1743` | `892` | `52` | `435` | `2.53` |
| `incident` | `fixed` | `1235` | `799` | `57` | `636` | `2.72` |
| `incident` | `webster` | `1235` | `793` | `57` | `629` | `2.83` |
| `incident` | `predictive` | `1235` | `798` | `60` | `668` | `2.23` |

- **Subsystem Scalability (`seed=4242`):** Full 3-node corridor `1000`-tick step average `0.921 ms` (`p95: 1.683 ms`), and at deep tick `5000` (`totalQueued: 16,418`), full step took `1.133 ms` (`platoon: 0.002 ms`, `emergencyPriority: 0.040 ms`, `greenWave: 0.048 ms`, `getCorridorState: 0.241 ms`), verified via O(1) wait-time parity (`Part H Parity`).
- **Backend Concurrent Load ([tests/stage8_5_backend_load.test.ts](file:///e:/FlowSync/tests/stage8_5_backend_load.test.ts)):** Zero HTTP errors (`0%` error rate) across every concurrency level on loopback `uvicorn`:
  - `/api/health`: up to `concurrency=25` (`150` reqs) -> `2151.9 RPS`, `avg 11.21 ms` (`p95: 15.79 ms`)
  - `/api/optimize`: up to `concurrency=25` (`150` reqs) -> `1598.9 RPS`, `avg 15.09 ms` (`p95: 18.49 ms`)
  - `/api/predict`, `/api/corridor/predict`, `/api/corridor/predict/advanced`, `/api/anomalies/evaluate`, `/api/history/record`, `/api/history/summary`, `/api/performance/summary`, `/api/emergency/sync` (`c=10`, `25–40` reqs): `1008.9–1598.2 RPS`, `0` errors
  - `/api/performance/benchmark` (`c=5`, `10` reqs): `826.0 RPS`, `avg 5.51 ms`, `0` errors

### 2.8 Live Chromium Browser Testing & Accessibility Checks ([tests/stage8_6_live_browser.test.ts](file:///e:/FlowSync/tests/stage8_6_live_browser.test.ts))
Executed against the Vite production build (`dist/`) + live FastAPI in real headless Google Chrome (`Chrome/158.0.8127.88`, `V8 15.8.62.31`) over Chrome DevTools Protocol:

- **Load & Heap (`/`, `1440×900`):** `domInteractiveMs: 25 ms`, `domContentLoadedMs: 173 ms`, `loadEventMs: 174 ms`, `usedJSHeapMB: 3.53 MB`, `FastAPI: Online` verified immediately.
- **Route-Split Bundle (`vite v6.4.6`):** Entry chunk `index` `527.48 kB` raw (`137.58 kB` gzip) down from `729.55 kB` (`172.47 kB` gzip), plus lazy chunks (`IntersectionMapPage` `164.56 kB`, `ComparisonPage` `14.69 kB`, `OptimizerLogsPage` `9.97 kB`, `SettingsPage` `8.95 kB`, `SafetyPage` `7.80 kB`).
- **Responsive Viewports:** `0 px` page overflow, `6` visible navigation links, `0` broken images/SVGs across `desktop-1440x900`, `laptop-1366x768`, `tablet-768x1024`, and `mobile-390x844` (with `IntersectionCanvas` self-contained inside `overflow-x-auto` to prevent overlapping signal heads on narrow screens).
- **5x Rush-Hour Rendering (`/map`):** `58.2 FPS` (`17.19 ms` avg frame, `33.4 ms` max frame, `0` long tasks `> 50 ms`), `65.9 ms` two-frame click-to-paint latency switching to `Predictive`.
- **Live Failover Without Reload:** `124` API requests observed (`103` `200 OK`, `7` failed during live backend kill, `0` HTTP `>= 500`), UI transitioned cleanly to `Standalone`/`Fallback Active` and recovered `Online` after backend restart, with `0` console errors and `0` page exceptions.
- **Automated DOM Accessibility Audit:** `0` unlabeled form inputs on `/settings` (`unlabeledInputs: 0`), `0` empty interactive buttons (`emptyButtons: 0`), heading presence verified (`hasH1OrH2: true`), keyboard `Tab` moved focus onto interactive controls (`activeFocusedTag: "BUTTON"`). *(Disclaimer: Automated DOM checks verify programmatic labeling and basic keyboard focusability; they do **not** replace full WCAG 2.1 AA/AAA screen-reader or manual contrast audits.)*

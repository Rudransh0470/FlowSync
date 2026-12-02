# FlowSync — Smart Traffic Management Dashboard

**FlowSync** is a deterministic multi-intersection urban traffic simulation, signal optimization, safety verification, and corridor analytics platform built with **React 18 + TypeScript + Tailwind CSS** on the frontend and an optional **Python FastAPI** analytical backend.

> **Important Technical Disclosure:** Every signal optimizer, multi-horizon congestion predictor, anomaly detector, corridor coordinator, and emergency preemption arbiter in FlowSync uses **purely deterministic analytical heuristics and statistical formulas** (Webster-inspired queue-weighted delay scoring, exponential moving averages, ordinary least-squares regression, rule-based thresholds, and finite-state-machine safety interlocks). **No trained machine learning models or neural networks are used.**

---

## Table of Contents

1. [Project Title and Introduction](#1-project-title-and-introduction)
2. [Problem Statement](#2-problem-statement)
3. [Project Objectives](#3-project-objectives)
4. [Key Features](#4-key-features)
5. [Technology Stack](#5-technology-stack)
6. [System Architecture](#6-system-architecture)
7. [Three-Intersection Corridor Explanation](#7-three-intersection-corridor-explanation)
8. [Traffic Optimization Strategies](#8-traffic-optimization-strategies)
9. [Intelligent Corridor Coordination](#9-intelligent-corridor-coordination)
10. [Emergency Vehicle Priority](#10-emergency-vehicle-priority)
11. [Predictive Congestion Analytics](#11-predictive-congestion-analytics)
12. [Traffic Anomaly Detection](#12-traffic-anomaly-detection)
13. [Historical Traffic Analysis](#13-historical-traffic-analysis)
14. [Performance Analytics](#14-performance-analytics)
15. [Safety Mechanisms](#15-safety-mechanisms)
16. [Backend Failure and Recovery](#16-backend-failure-and-recovery)
17. [Installation Instructions](#17-installation-instructions)
18. [Frontend Startup Instructions](#18-frontend-startup-instructions)
19. [Backend Startup Instructions](#19-backend-startup-instructions)
20. [Environment Variables and Configuration](#20-environment-variables-and-configuration)
21. [API Overview](#21-api-overview)
22. [Testing Instructions](#22-testing-instructions)
23. [Benchmark Methodology and Results](#23-benchmark-methodology-and-results)
24. [Known Limitations](#24-known-limitations)
25. [Future Scope](#25-future-scope)
26. [Project Folder Structure](#26-project-folder-structure)
27. [Contributors](#27-contributors)

---

## 1. Project Title and Introduction

**FlowSync** models a three-intersection Main Street urban arterial corridor alongside a detailed primary intersection view. It demonstrates how safety-first traffic signal control can combine local intersection demand responsiveness, arterial green-wave progression, downstream spillback protection, emergency vehicle corridor preemption, multi-horizon congestion forecasting, baseline-aware anomaly monitoring, historical bucketing, and controlled benchmark attribution—while guaranteeing uninterrupted client-side operation if the backend becomes unreachable.

---

## 2. Problem Statement

Conventional urban intersections often run static fixed-time cycles designed around historical averages rather than live traffic states. This leads to:

- Excessive stopped delay on crowded approaches while green time is wasted on empty cross streets.
- Corridor fragmentation, where upstream vehicles depart on green only to stop immediately at downstream red lights or spill back across upstream intersections.
- Slow or uncoordinated clearance for approaching emergency vehicles.
- Lack of transparency and safety verification when introducing external optimization services that may become unreachable or lag behind real-time controller state.

---

## 3. Project Objectives

1. **Guarantee Hardware-Style Signal Safety First:** Enforce conflict-free phase states, mandatory yellow and all-red clearances, minimum/maximum green bounds, and anti-starvation watchdogs in a dedicated finite-state safety layer that cannot be bypassed by any optimizer or backend payload.
2. **Coordinate Multi-Intersection Arterial Flow:** Synchronize three interconnected intersections (`int-01` → `int-02` → `int-03` and reverse arterial links) using deterministic link transit modeling, platoon detection, green-wave progression offsets, and downstream spillback guards.
3. **Provide Auditable Non-ML Intelligence:** Implement fixed-time, Webster-adaptive, and forecast-informed predictive strategies, `30s`/`60s`/`120s` congestion forecasting, anomaly detection, historical analytics, and matched-seed strategy benchmarking using explainable, reproducible mathematics.
4. **Survive Backend Failures Seamlessly:** Treat FastAPI as an advisory acceleration/analytics layer while the browser-side `CorridorCoordinator` and `IntersectionController` retain final timing authority and fall back locally without data loss or UI stalls.

---

## 4. Key Features

- **Real-Time Simulation Controls:** `Start`, `Pause`, `Step`, `Reset`, speed selection (`1x`, `2x`, `5x`), and four arrival demand presets (`light`, `moderate`, `rush_hour`, `incident`).
- **Six Synchronized Views:** Live Dashboard (`/`), Corridor Network (`/map`), Fixed vs Adaptive Comparison (`/comparison`), Rule Engine & Logs (`/optimizer`), Safety & Diagnostics (`/safety`), and Configuration (`/settings`).
- **Three Optimization Strategies:** `fixed` (`38s`/`28s`), `webster` (default), and `predictive`, switchable globally or per intersection without resetting queues or clocks.
- **Platoon & Green-Wave Synchronization:** Directional platoon clustering on connecting links, target offset windows (`0s`, `+12s`, `+24s`), safety/starvation conflict gates, and downstream spillback suppression.
- **Emergency Vehicle Detection & Corridor Preemption:** Supports `ambulance`, `fire_truck`, and `police` vehicles, multi-intersection lifecycle tracking, priority ranking, bounded preemption hold (`32s` max + `8s` cooldown), and operator dispatch validation.
- **Deterministic Prediction & Anomaly Engine:** Multi-horizon `30s`/`60s`/`120s` congestion and spillback forecasting (Stage 3 & Stage 7.1) plus cold-start-protected, hysteresis-filtered node and corridor anomaly detection (Stage 7.2).
- **Historical & Performance Analytics:** Epoch-isolated `60s`/`300s`/`900s` trend aggregation (Stage 7.3) and controlled matched-seed comparative benchmarking (`Run Matched Benchmark (2×120s)`) alongside live observational summaries (Stage 7.4).

---

## 5. Technology Stack

| Layer | Technologies | Purpose |
| :--- | :--- | :--- |
| **Frontend UI** | React `18.3.1`, TypeScript `~5.6.3`, Vite `^6.0.1`, Tailwind CSS `^3.4.16`, `react-router-dom` `^6.28.0`, `lucide-react` `^0.468.0` | Multi-route control dashboard, SVG traffic diagrams, lazy-loaded secondary pages |
| **Simulation & Local Engine** | TypeScript modules (`src/engine/*`, `src/context/TrafficContext.tsx`) | Authoritative deterministic traffic engine, safety FSM, coordination, analytics |
| **Backend API** | Python `3.10+` (tested on `3.13`), FastAPI `>=0.110.0`, Uvicorn `>=0.28.0`, Pydantic `>=2.6.0` | Advisory optimization, corridor prediction, emergency sync, anomaly/history/performance APIs |
| **Testing & Verification** | Node.js + `esbuild` + Chrome DevTools Protocol (Chromium), Python `unittest` + FastAPI `TestClient` | Deterministic unit tests, live HTTP failure injection, endurance, load, and browser E2E checks |

---

## 6. System Architecture

FlowSync uses a **frontend-authoritative, backend-advisory** dual-engine design:

- **Single Source of Truth (`TrafficContext` → `CorridorCoordinator`):** Synchronizes the primary intersection view (`DashboardPage`) with the three-intersection corridor (`IntersectionMapPage`) and dual fixed-time shadow baseline (`ComparisonPage`) on a unified simulation clock.
- **Safety Gatekeeper (`safetyStateMachine.ts` & `safetyValidator.ts`):** Every optimization recommendation (local or backend) and emergency priority request is validated against current phase elapsed time, green bounds, anti-starvation limits, and `GREEN → YELLOW → ALL_RED → GREEN` transitions before affecting signal hardware state.
- **Asynchronous Backend Synchronization (`backendClient.ts`):** Sends throttled, epoch- and version-tagged snapshots to `http://127.0.0.1:8000` with `1000–1500 ms` `AbortController` timeouts and stale/duplicate response rejection.

For full module diagrams and internal control flows, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## 7. Three-Intersection Corridor Explanation

The simulated arterial represents **Main Street (`corridor-main-street`)** with three intersections modeled by `DEFAULT_CORRIDOR_NODES` (`src/engine/corridorCoordinator.ts`):

| Node ID | Name | Role | Default Seed | Progression Offset |
| :--- | :--- | :--- | :---: | :---: |
| `int-01` | Main Street & 1st Avenue | Upstream Node | `4242` | `+0s` |
| `int-02` | Main Street & Metropolitan Avenue | Central Corridor Hub | `5353` | `+12s` |
| `int-03` | Main Street & 2nd Avenue | Downstream Node | `6464` | `+24s` |

- **Physical Link Topology:** Bidirectional directed transit links connect `int-01 ↔ int-02` and `int-02 ↔ int-03` (4 links total when reverse north links are enabled). Each default link spans **`150 m`** at **`12.5 m/s`** nominal progression speed (`12 s` base transit travel time), slowed dynamically under downstream congestion (`congestionSlowdownFactor = 0.35`).
- **Vehicle Conservation:** Departing north/south arterial vehicles continue onto downstream links (`85%` continuation rate for general vehicles; `100%` for tracked emergency vehicles), transit with deterministic ETA, and enter the downstream approach queue upon arrival.
- **Interior Demand Modes:** `Cross-Street Only (0%)`, `Attenuated (35%)`, or `Full Local (100%)` local arterial injection at downstream nodes (`int-02`, `int-03`).

---

## 8. Traffic Optimization Strategies

1. **`fixed` (Fixed-Time Cycle):** Cycles deterministically using `38s` North-South / `28s` East-West green targets clamped inside `[minGreenTime, maxGreenTime]`. Ignores green-wave extensions to remain predictable, while still honoring mandatory clearances, emergency preemption, and anti-starvation limits.
2. **`webster` (Webster Adaptive — Default):** Computes queue-weighted demand priority for each axis:
   $$\text{Demand Score} = (\text{Vehicles} \times 2.0) + (\text{Density} \times 0.5) + (\text{MaxWait} \times 1.5)$$
   Requires `25%` opposing-score hysteresis (`opposingScore > currentScore * 1.25`) after `minGreenTime` before initiating clearance, preventing signal chatter.
3. **`predictive` (Predictive Adaptive — Non-ML):** Validates active Stage 3 forecasts (`0 ≤ age ≤ 6s`, `windowSamples ≥ 4`, `confidence ≥ 0.40`). Valid forecasts apply bounded deterministic score bonuses (`0..25` pts) and green adjustments (`-3s..+10s`) based on OLS directional queue slopes and `30s`/`60s` deltas. Any invalid, missing, or stale forecast falls back identically to `webster`.

---

## 9. Intelligent Corridor Coordination

- **Deterministic Corridor Messaging (`corridorCommunication.ts`):** Versioned (`1.0.0`) in-memory message bus enforcing deduplication, staleness cutoff (`maxMessageAgeSec = 5s`), and bounded per-node inboxes (`max 30`).
- **Platoon Tracking (`platoonTracker.ts`):** Clusters departing link vehicles within a configurable arrival window (`default 8s`, `minPlatoonSize = 2`) into tracked platoons with arrival ETA intervals and confidence scores (`0.15–0.95`).
- **Green-Wave Synchronization (`greenWaveCoordinator.ts`):** Issues at most one advisory green extension grant per target intersection when communication is healthy, confidence `≥ 0.48`, the node is not on `fixed` strategy, no emergency is active, opposing approaches are not near starvation (`starvationThreshold - 4`), and downstream spillback is clear.
- **Spillback Protection (`spillbackProtection.ts`):** Evaluates downstream link occupancy (`warningOccupancyPct = 65%`, `spillbackBlockOccupancyPct = 85%`, recovery hysteresis `75%`, minimum `3` free slots, max telemetry age `5s`) and blocks green-wave progression into saturated or circular-wait links.

---

## 10. Emergency Vehicle Priority

- **Detection & Tracking (`emergencyTracker.ts`):** Tracks `ambulance` (priority weight `300`), `fire_truck` (`200`), and `police` (`100`) vehicles across `detected → in_transit → approaching → arrived → cleared/expired` states with route-hop validation and stale/terminal guardrails.
- **Preemption Arbitration (`emergencyPreemption.ts`):** Ranks competing requests across urgency tiers and ETA (`12s` preparation lookahead), holds emergency green up to `maxPreemptionHoldSec = 32s` with `8s` post-hold cooldown, enforces opposing-axis starvation fairness, and transitions safely via mandatory `YELLOW` and `ALL_RED` clearance.
- **Manual & Operator Controls:** Operators can inject directional emergencies on `DashboardPage` / `CorridorNetworkView` or submit validated dispatches (`Ambulance`, `Fire Truck`, `Police Vehicle`) from the `Emergency Vehicle Detection & Tracking` panel on `/map`.

---

## 11. Predictive Congestion Analytics

- **Non-ML Analytical Forecasting (`predictionEngine.ts`, `corridorPrediction.ts`, `prediction_engine.py`, `corridor_prediction.py`):** Uses rolling telemetry windows (`default 30 samples`, up to `120`), Exponential Moving Averages (`α = 0.25`), Ordinary Least Squares (OLS) queue trend slopes, `6s` short-window surge detection (`> 1.25×` baseline), exponentially damped queue projections (`k = 0.008`), inbound platoon inflows, and downstream spillback discharge modifiers (`0.62×` saturated / `0.78×` constrained).
- **Horizons:** Produces `T+30s`, `T+60s`, and `T+120s` predicted queue length, density (`%`), wait-time estimate, spillback risk (`NONE`, `ELEVATED`, `HIGH`, `CRITICAL`), confidence (`0.25–0.95`), and explainable factor breakdowns.
- **Strictly Advisory:** Forecasts inform `predictive` scoring when enabled and never bypass signal safety rules.

---

## 12. Traffic Anomaly Detection

- **Deterministic Statistical & Rule-Based Detector (`anomalyDetector.ts`, `anomaly_service.py`):** Monitors nine per-node anomaly categories (`TRAFFIC_SURGE`, `ABNORMAL_QUEUE_GROWTH`, `LOW_DISCHARGE_RATE`, `UNEXPECTED_WAIT_TIME`, `DENSITY_SPIKE`, `SPILLBACK_RISK`, `TELEMETRY_STALE`, `COMMUNICATION_FAILURE`, `UNEXPECTED_FLOW_DROP`) against arrival-profile baselines (`light`, `moderate`, `rush_hour`, `incident`), plus four correlated corridor events (`CASCADE_SURGE_PROPAGATION`, `UPSTREAM_SPILLBACK_BACKPRESSURE`, `CORRIDOR_FLOW_COLLAPSE`, `CORRIDOR_TELEMETRY_OUTAGE`).
- **False-Positive Guardrails:** Suppresses statistical alerts during cold start (`< 6` samples), valid green-wave platoon arrivals, managed spillback pauses, and emergency preemption; requires `3` clean ticks (`RESOLVE_HYSTERESIS_TICKS`) to resolve and enforces a `10s` per-key cooldown (`COOLDOWN_SEC`). No ML clustering or unsupervised deep models are used.

---

## 13. Historical Traffic Analysis

- **Epoch-Isolated Collector (`historicalTrafficService.ts`, `history_service.py`):** Captures corridor metrics every `5s` (`DEFAULT_HISTORY_COLLECTION_INTERVAL_SEC`) into bounded ring storage (`max 4 epochs`, `540` records per epoch, `48` timeline events per epoch) with per-node monotonicity and duplicate filtering.
- **Multi-Window Aggregation:** Queries filter by `All Corridor` or `int-01`/`int-02`/`int-03`, `60s` / `300s` / `900s` bucket windows, simulation epoch, and trend metric (`Queue Length`, `Waiting Time`, `Throughput`, `Density`), displaying inline SVG polyline trends, node comparisons, peak traffic summary, and strategy history.

---

## 14. Performance Analytics

- **Separation of Controlled vs Observational Data (`performanceAnalytics.ts`, `performance_service.py`):**
  - **Controlled Matched-Seed Benchmarks:** Runs isolated matched-seed corridor comparisons (for example `Run Matched Benchmark (2×120s)` comparing `fixed`, `webster`, and `predictive` under identical demand arrivals, plus baseline-vs-feature-enabled ablation for Green-Wave, Spillback Protection, and Emergency Preemption).
  - **Live Corridor Telemetry:** Computes observed throughput, wait time, queue averages, bottleneck scoring, and active history metrics strictly from real simulation samples—returning `null` / `Insufficient Data` instead of fabricating placeholder zeros.

---

## 15. Safety Mechanisms

Every signal controller passes every local or remote recommendation through two defensive layers:

1. **Finite State Machine (`safetyStateMachine.ts`):** Only allows `NORTH_SOUTH_GREEN → NORTH_SOUTH_YELLOW → ALL_RED → EAST_WEST_GREEN → EAST_WEST_YELLOW → ALL_RED → NORTH_SOUTH_GREEN`. Direct `NS_GREEN ↔ EW_GREEN` jumps or dual non-`RED` orthogonal signals are structurally impossible.
2. **Safety Validator (`safetyValidator.ts` / `safety_validator.py`):** Clamps green durations inside `[minGreenTime, maxGreenTime]`, ensures `yellowTime ≥ 1` and `allRedTime ≥ 1`, enforces emergency preemption above all ordinary optimization, and triggers anti-starvation priority when an opposing wait reaches `starvationThreshold` (default `50s`) while no emergency is active.

---

## 16. Backend Failure and Recovery

- **Non-Blocking Dispatch:** Backend calls are throttled by interval (`1–5s`), guarded by per-endpoint in-flight locks, and canceled cleanly on `1000–1500 ms` timeout via `AbortController`.
- **Epoch & Strategy Watermarking:** Every asynchronous response carries `simulationEpoch`, `strategyVersion`, and `requestId`. Responses belonging to prior resets, older strategy switches, or superseded sequence numbers are dropped deterministically.
- **Automatic Local Fallback & Recovery:** After a network error, HTTP `>=500`, `409`, or timeout, `backendClient` enters a `5000 ms` offline backoff window and updates Navbar status to `FastAPI: Standalone` / `Optimizer: Fallback Active`, while local simulation, safety, emergency preemption, forecasting, anomalies, and analytics continue smoothly. Restarting FastAPI and probing (`Re-Probe Backend` or clicking the `FastAPI` badge) restores connected backend mode without a page reload.

---

## 17. Installation Instructions

### Prerequisites
- **Node.js:** `v18+` (verified on `v24.21.0`) and **npm**
- **Python:** `3.10+` (verified on `Python 3.13`) — required for running the optional FastAPI backend and backend tests
- **Google Chrome** (optional, required only if executing the automated CDP live browser test `tests/stage8_6_live_browser.test.ts`)

### Clone and Install Dependencies (Windows PowerShell)

```powershell
# 1. Navigate to the repository root
cd E:\FlowSync

# 2. Install frontend Node dependencies
npm install

# 3. (Recommended) Create and activate a Python virtual environment
python -m venv .venv
.\.venv\Scripts\Activate.ps1

# 4. Install Python backend dependencies
pip install -r backend/requirements.txt
```

---

## 18. Frontend Startup Instructions

From `E:\FlowSync` in Windows PowerShell:

```powershell
# Development server (http://localhost:3000)
npm run dev
```

To verify TypeScript compilation and build the production bundle (`dist/`):

```powershell
# TypeScript check + Vite production build (per package.json)
npm run build

# Serve the production build locally (http://127.0.0.1:4173 by default)
npm run preview
```

---

## 19. Backend Startup Instructions

The frontend runs completely standalone without a backend, or pairs live with FastAPI at `http://127.0.0.1:8000`. From `E:\FlowSync` in Windows PowerShell:

```powershell
# Option A: Run directly via Uvicorn from project root
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000

# Option B: Run bundled launcher script (reload=False)
python backend/run_backend.py
```

Once running, FastAPI interactive Swagger docs are available at `http://127.0.0.1:8000/docs`.

---

## 20. Environment Variables and Configuration

- **Runtime Environment Variables:** Neither the React frontend (`src/`) nor the Python backend (`backend/`) reads custom application environment variables; both default cleanly out of the box:
  - Frontend dev server (`vite.config.ts`): port `3000`, `host: true`.
  - Backend endpoint (`src/services/backendClient.ts`, `backend/main.py`, `backend/run_backend.py`): hardcoded to `http://127.0.0.1:8000`.
- **Test Harness Variable (Optional):** `FLOWSYNC_CHROME_PATH` can override the Chrome/Chromium executable path in [tests/stage8_6_live_browser.test.ts](tests/stage8_6_live_browser.test.ts) (otherwise defaults to standard Windows Chrome installation paths).
- **In-App Configuration (`/settings`):**
  - `Minimum Green Time` (`5–25s`, default `10s`)
  - `Maximum Green Time` (`25–90s`, default `60s`)
  - `Yellow Clearance Time` (`3–6s`, default `4s`)
  - `All-Red Clearance Interval` (`1–5s`, default `2s`)
  - `Anti-Starvation Wait Threshold` (`20–90s`, default `50s`)
  - `Backend Optimization Dispatch` toggle & `Re-Probe Backend` trigger

---

## 21. API Overview

FastAPI (`backend/main.py`) exposes **29 endpoints** across 7 functional groups (zero ML):

| Group | Endpoints | Authority |
| :--- | :--- | :--- |
| **Health** | `GET /`, `GET /api/health` | Status telemetry |
| **Optimization** | `POST /api/optimize`, `POST /api/corridor/optimize` | **Advisory** (validated locally by frontend FSM) |
| **Stage 3 Forecast** | `POST /api/predict`, `POST /api/corridor/predict` | **Advisory** |
| **Stage 7.1 Advanced Predict** | `POST /api/corridor/predict/advanced`, `GET .../status`, `POST .../reset` | **Advisory only** |
| **Stage 7.2 Anomaly** | `POST /api/anomalies/evaluate`, `GET /api/anomalies/status`, `POST /api/anomalies/reset` | **Advisory only** |
| **Stage 7.3 Historical** | `POST /api/history/record`, `POST /api/history/query`, `GET /api/history/summary`, `GET /api/history/trends`, `GET /api/history/comparison`, `POST /api/history/reset` | **Read-only analytics** |
| **Stage 7.4 Performance** | `POST /api/performance/benchmark`, `POST /api/performance/compare`, `GET /api/performance/summary`, `GET /api/performance/intersections`, `GET /api/performance/strategies`, `POST /api/performance/reset` | **Read-only analytics** |
| **Stage 6.3 Emergency** | `POST /api/emergency/telemetry`, `POST /api/emergency/sync`, `POST /api/emergency/operator`, `GET /api/emergency/status`, `POST /api/emergency/reset` | **Advisory** (`frontend_coordinator_primary`) |

See [docs/API.md](docs/API.md) for full request/response schemas, HTTP status codes (`200`, `409`, `422`), validation rules, and JSON examples.

---

## 22. Testing Instructions

### Python Backend Suite (31 `unittest` tests across 9 files)

```powershell
python -m unittest discover -s backend/tests -v
```

### TypeScript Check, Vite Production Build, and TypeScript Suites (27 suites)

```powershell
# TypeScript type-check & production build
node .\node_modules\typescript\bin\tsc --noEmit
node .\node_modules\vite\bin\vite.js build

# Run any individual TypeScript suite (esbuild ESM bundle + Node; handles top-level await)
@"
const esbuild = require('esbuild');
esbuild.buildSync({
  entryPoints: ['tests/stage8_2_e2e_and_endurance.test.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  outfile: 'dist-test/test.mjs'
});
"@ | node -
node dist-test/test.mjs
```

See [docs/TESTING.md](docs/TESTING.md) for the complete PowerShell batch runner and per-stage test catalog.

---

## 23. Benchmark Methodology and Results

> **Simulation Notice:** All throughput, delay, queue, FPS, and load metrics below were measured in FlowSync's deterministic simulation environment and local loopback HTTP/Chromium harnesses—**not** against physical field controllers or live urban loops. Adaptive strategies respond to demand patterns and are **not universally superior** under every scenario (e.g., light uniform traffic can perform similarly under fixed cycles).

- **Functional & Safety Verification:** **31/31** Python backend tests and **27/27** TypeScript suites (`stage2` through `stage8_6`) passed with **0 safety invariant violations** and **0 vehicle conservation errors** across 10,000-tick (`moderate`), 10,000-tick (`rush_hour`), 20,000-tick endurance runs, and 5,000-tick multi-emergency stress tests.
- **Production Bundle (`vite v6.4.6`):** Entry chunk `index` reduced from `729.55 kB` (`172.47 kB` gzip) to **`527.48 kB` (`137.58 kB` gzip)** via route-based lazy loading for secondary pages (`/map` `164.56 kB`, `/comparison` `14.69 kB`, `/optimizer` `9.97 kB`, `/settings` `8.95 kB`, `/safety` `7.80 kB`).
- **Live Chromium Audit (`Chrome/158.0.8127.88` via CDP):** `58.2 FPS` (`17.19 ms` avg frame, `0` long tasks `> 50 ms`) under active `5x` rush-hour corridor rendering, `65.9 ms` two-frame Predictive switch latency, `0 px` horizontal page overflow across `1440x900`, `1366x768`, `768x1024`, and `390x844`, `0` unlabeled Settings inputs, `0` console errors/page exceptions, and seamless transition to `Standalone` and back to `Online` during live FastAPI kill/restart without reloading.

Full benchmark seeds, scenarios, caveats, and test breakdowns are in [docs/TESTING.md](docs/TESTING.md).

---

## 24. Known Limitations

- Simulated vehicle kinematics and deterministic arrival profiles (no microscopic car-following physics or real sensor hardware adapters).
- Deterministic heuristic algorithms (Fixed/Webster/Predictive, EMA/OLS forecasting, rule-based anomalies) rather than trained deep/ML models.
- Unbounded internal waiting arrays vs physical `80`/`20`-vehicle capacity scales used for normalized density (`0–100%`).
- Single-process in-memory Python backend state (`DEFAULT_*_SERVICE` singletons) — multi-worker `uvicorn --workers N` without shared external storage would split state across workers.
- No authentication, RBAC, TLS termination, or rate limiting enabled out of the box.

See [docs/LIMITATIONS_AND_FUTURE_SCOPE.md](docs/LIMITATIONS_AND_FUTURE_SCOPE.md) for detailed engineering analysis.

---

## 25. Future Scope

1. Persistent time-series storage (e.g., PostgreSQL / TimescaleDB or Redis) for backend state across restarts and multi-worker instances.
2. Hardware-in-the-loop (HIL) / NTCIP or SUMO/VISSIM co-simulation adapters for external telemetry ingestion.
3. Operator authentication, RBAC, and HTTPS/CORS lockdown for production deployment.
4. Optional offline-trained ML prediction plugins gated safely behind the existing `safetyValidator` layer.

---

## 26. Project Folder Structure

```text
FlowSync/
├── backend/
│   ├── main.py                      # FastAPI app & all 29 HTTP endpoints
│   ├── requirements.txt             # fastapi, uvicorn, pydantic
│   ├── run_backend.py               # Standalone Uvicorn launcher (127.0.0.1:8000)
│   ├── services/                    # Deterministic backend engines & stateful services (8 modules)
│   └── tests/                       # 9 Python unittest suites (31 tests)
├── docs/
│   ├── ARCHITECTURE.md              # System architecture & 5 Mermaid diagrams
│   ├── API.md                       # Complete REST endpoint & schema reference
│   ├── DEMO_GUIDE.md                # Verified 8–10 minute live demonstration guide
│   ├── LIMITATIONS_AND_FUTURE_SCOPE.md
│   └── TESTING.md                   # Verification suites & benchmark methodology
├── src/
│   ├── App.tsx                      # Router, lazy secondary routes, dynamic FooterBar
│   ├── main.tsx                     # React entrypoint
│   ├── context/TrafficContext.tsx   # Unified client state & simulation loop
│   ├── components/                  # Navbar, Sidebar, intersection, corridor, comparison, safety UI
│   ├── engine/                      # 21 deterministic TypeScript simulation, safety & analytics modules
│   ├── pages/                       # 6 route views (Dashboard, Map, Comparison, Optimizer, Safety, Settings)
│   ├── services/backendClient.ts    # Non-blocking fetch client, timeouts & 5s offline backoff
│   └── types/traffic.ts             # Canonical shared TypeScript interfaces
├── tests/                           # 27 Stage 2–8.6 TypeScript E2E, stress, resilience & browser suites
├── index.html
├── package.json
├── tailwind.config.js
└── vite.config.ts
```

---

## 27. Contributors

Verified from repository Git commit history (`git log --format="%an <%ae>"`):

- **Rudransh Kumar Singh** (`234130184+Rudransh0470@users.noreply.github.com`)

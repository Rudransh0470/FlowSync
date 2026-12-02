# FlowSync — System Architecture Documentation

This document describes the verified software architecture, control hierarchy, safety invariants, data flows, and failure-recovery behavior of **FlowSync** across the React + TypeScript client and the optional Python FastAPI backend.

---

## 1. High-Level Architecture

FlowSync implements a **frontend-authoritative, backend-advisory** distributed control pattern:

- **Browser Client (Authoritative Runtime):** Executes the continuous simulation loop inside [TrafficContext.tsx](file:///e:/FlowSync/src/context/TrafficContext.tsx), driving [CorridorCoordinator](file:///e:/FlowSync/src/engine/corridorCoordinator.ts), three [IntersectionController](file:///e:/FlowSync/src/engine/intersectionController.ts) instances (`int-01`, `int-02`, `int-03`), a parallel [FixedTimeController](file:///e:/FlowSync/src/engine/fixedTimeController.ts) baseline, the signal safety finite state machine ([safetyStateMachine.ts](file:///e:/FlowSync/src/engine/safetyStateMachine.ts)), and deterministic local fallbacks for prediction, anomaly detection, emergency preemption, historical bucketing, and benchmarking.
- **FastAPI Backend (Optional Advisory & Analytics Mirror):** Runs locally at `http://127.0.0.1:8000` ([backend/main.py](file:///e:/FlowSync/backend/main.py)) exposing 29 HTTP endpoints. It computes deterministic strategy proposals, corridor forecasts, anomaly evaluations, emergency priority rankings, and historical/benchmark aggregations. Every backend decision affecting live traffic signals is **validated locally by the frontend safety gate** before actuation.

### A. Overall System Architecture

```mermaid
flowchart TD
    UI["React 18 UI Layer (6 Routes, Navbar, Sidebar)"] --> CTX["TrafficContext (Single Shared Clock & State)"]
    CTX --> COORD["CorridorCoordinator (3-Node Authoritative Engine)"]
    CTX --> SHADOW["TrafficSimulationEngine / Fixed Baseline Shadow"]

    subgraph LocalEngine["Client-Side Deterministic Engine (src/engine/)"]
        COORD --> CTRL["IntersectionController x3 (int-01, int-02, int-03)"]
        CTRL --> FSM["safetyStateMachine + safetyValidator (Hardware Interlock Gate)"]
        COORD --> COMM["InMemoryCorridorCommunicationService"]
        COORD --> PLAT["CorridorPlatoonTracker"]
        COORD --> GW["GreenWaveCoordinator"]
        COORD --> SPILL["CorridorSpillbackMonitor"]
        COORD --> EMG["EmergencyTracker + EmergencyPriorityManager"]
        COORD --> ANALYTICS["Prediction, Anomaly, Historical & Performance Services"]
    end

    CTX --> CLIENT["BackendClient (AbortController 1.0-1.5s, 5s Offline Backoff)"]
    CLIENT -->|"Async Non-Blocking JSON over HTTP"| API["FastAPI Backend (backend/main.py, 29 Endpoints)"]

    subgraph BackendServices["Python Deterministic Services (backend/services/)"]
        API --> BOPT["predictive_optimizer.py + safety_validator.py"]
        API --> BPRED["prediction_engine.py + corridor_prediction.py"]
        API --> BEMG["emergency_service.py"]
        API --> BANOM["anomaly_service.py"]
        API --> BHIST["history_service.py + performance_service.py"]
    end
```

---

## 2. Frontend Architecture & Component Hierarchy

- **Routing & Code Splitting ([src/App.tsx](file:///e:/FlowSync/src/App.tsx)):**
  - `DashboardPage` (`/`) is eagerly bundled for rapid first paint (`527.48 kB` / `137.58 kB` gzip entry bundle with core libraries).
  - Secondary pages (`/map` `IntersectionMapPage`, `/comparison` `ComparisonPage`, `/optimizer` `OptimizerLogsPage`, `/safety` `SafetyPage`, `/settings` `SettingsPage`) load lazily via `React.lazy` wrapped in `<Suspense>`, preserving named component exports.
  - Persistent `<Navbar />` ([Navbar.tsx](file:///e:/FlowSync/src/components/Navbar.tsx)) provides simulation playback (`Start`/`Pause`, `Step`, `Reset`), speed multipliers (`1x`/`2x`/`5x`), demand preset selector (`light`, `moderate`, `rush_hour`, `incident`), backend probe button, and a responsive `<nav>` bar below `1024px` (`lg:hidden`) mirroring `<Sidebar />` ([Sidebar.tsx](file:///e:/FlowSync/src/components/Sidebar.tsx)).
  - Persistent `FooterBar` displays the active global optimization strategy (`Fixed-Time Cycle`, `Webster Delay + Anti-Starvation (No ML)`, or `Predictive Adaptive (No ML)`).
- **Single-Intersection Visualization (`/`):** Renders `IntersectionCanvas` (self-contained horizontal scroll wrapper at narrow viewports to preserve signal/queue alignment), `SignalStatusPanel`, compact `StrategySelectorPanel`, and four `DirectionCard` widgets.
- **Corridor Workspace (`/map`):** Combines global/per-node `StrategySelectorPanel`, `CorridorNetworkView`, `GreenWaveControlPanel`, `CorridorSafetyMonitor`, `CorridorCommunicationPanel`, `CorridorPlatoonPanel`, `GreenWaveSyncPanel`, `DownstreamCongestionPanel`, `EmergencyTrackingPanel`, `CorridorPredictionPanel`, `CorridorAnomalyPanel`, `CorridorHistoricalPanel`, `CorridorPerformancePanel`, `CorridorAnalyticsPanel`, conditional `PredictiveForecastPanel` (only shown when at least one intersection uses `predictive`), and an expandable primary detail canvas.

---

## 3. Simulation Engine, Corridor Coordinator & Intersection Controller

### Unified Clocks & Topology (`corridorCoordinator.ts`, `intersectionController.ts`)
- `TrafficContext` advances the simulation at interval `Math.max(200, Math.round(1000 / simulationSpeed))` ms (`1000ms` at `1x`, `500ms` at `2x`, `200ms` at `5x`).
- `CorridorCoordinator` models **`corridor-main-street`**:
  - `int-01`: *Main Street & 1st Avenue* (seed `4242`, progression offset `+0s`)
  - `int-02`: *Main Street & Metropolitan Avenue* (seed `5353`, progression offset `+12s`)
  - `int-03`: *Main Street & 2nd Avenue* (seed `6464`, progression offset `+24s`)
- Connecting bidirectional links (`int-01 ↔ int-02`, `int-02 ↔ int-03`) measure `150 m` at `12.5 m/s` (`12s` base transit time), dynamically slowed by `congestionSlowdownFactor = 0.35` when downstream density rises. General departing arterial vehicles continue onto links at `85%` probability while emergency vehicles continue at `100%`.
- `TrafficSimulationEngine` (`trafficEngine.ts`) wraps `IntersectionController` (`id: 'int-central-01'`, `seed: 4242`, fixed baseline `38s NS / 28s EW`) for Phase 1 single-intersection views and comparison compatibility.
- Seeded PRNG (`seededRandom.ts` using Mulberry32 + FNV-1a) and `DeterministicTrafficArrivals` (`arrivalGenerator.ts`) ensure both the adaptive corridor and shadow fixed-time baseline experience reproducible demand under identical seeds.

### Decision Priority Hierarchy
Within each simulation tick, controller decisions follow a strict precedence order (identical in `corridorCoordinator.ts` and `backend/main.py`):

1. **Hardware Safety State Machine & Clearance Interlocks**
2. **Active Emergency Vehicle Preemption** (with bounded max hold and starvation fairness)
3. **Anti-Starvation Watchdog** (`oldest wait >= starvationThreshold`)
4. **Downstream Spillback Protection** (throttles progression into saturated/unavailable links)
5. **Intelligent Green-Wave Synchronization** (advisory offset bonuses for verified platoons)
6. **Selected Optimization Strategy Demand Scoring** (`fixed`, `webster`, or `predictive`)

### B. Traffic Optimization Request Flow

```mermaid
flowchart LR
    TICK["Simulation Tick (CorridorCoordinator.step)"] --> THROTTLE{"simSec delta >= 2s?"}
    THROTTLE -->|"No / Cache Valid <= 6s"| EVAL["Evaluate Priority Hierarchy Locally"]
    THROTTLE -->|"Yes & Backend Enabled"| CHECKOFF{"Offline Backoff < 5s?"}
    CHECKOFF -->|"In Backoff"| FALLBACK["Use Local evaluateStrategyOptimization"]
    CHECKOFF -->|"Ready"| TOKEN["Tag Request (epoch, strategyVersion, requestId, nodeStrategies)"]
    TOKEN --> POST["Async POST /api/corridor/optimize (1.5s AbortController)"]
    POST -->|"HTTP 200"| GUARD{"epoch == curEpoch AND strategyVersion matches?"}
    POST -->|"Timeout / Network / >=400"| MARKOFF["Enter 5s Backoff + Fallback Active"]
    GUARD -->|"Stale / Mismatch"| DROP["Discard Stale Response"]
    GUARD -->|"Fresh Valid"| VALIDATE["validateOptimizationDecision (Bounds, Emergency, Starvation)"]
    VALIDATE -->|"Safe"| APPLY["Cache & Apply Advisory Proposal"]
    VALIDATE -->|"Unsafe"| REJECT["Log Rejection + Use Local Deterministic Rule"]
    FALLBACK --> EVAL
    MARKOFF --> EVAL
```

---

## 4. Safety State Machine & Preemption Layer

### Signal Safety Finite State Machine (`safetyStateMachine.ts`)
Only five signal states exist (`SignalState`), with `ALL_RED` acting as the fail-safe default:

- `NORTH_SOUTH_GREEN` (N/S = `GREEN`, E/W = `RED`)
- `NORTH_SOUTH_YELLOW` (N/S = `YELLOW`, E/W = `RED`)
- `ALL_RED` (N/S/E/W = `RED`)
- `EAST_WEST_GREEN` (N/S = `RED`, E/W = `GREEN`)
- `EAST_WEST_YELLOW` (N/S = `RED`, E/W = `YELLOW`)

Every transition from an active green phase to its orthogonal axis **must** traverse `YELLOW` (configurable `3–6s`, default `4s`) followed by `ALL_RED` (configurable `1–5s`, default `2s`). Direct `NORTH_SOUTH_GREEN ↔ EAST_WEST_GREEN` changes are structurally rejected by `isValidTransition()`. Green durations are clamped inside `[minGreenTime, maxGreenTime]` (default `[10s, 60s]`), and `validateOptimizationDecision()` audits emergency direction locks and `starvationThreshold` (default `50s`) before any phase switch is queued.

### C. Signal Safety Transition Flow

```mermaid
stateDiagram-v2
    [*] --> NORTH_SOUTH_GREEN
    NORTH_SOUTH_GREEN --> NORTH_SOUTH_YELLOW: Phase timer expired or safe preemption after minGreen
    NORTH_SOUTH_YELLOW --> ALL_RED: Mandatory yellowTime >= 1s (default 4s)
    ALL_RED --> EAST_WEST_GREEN: Mandatory allRedTime >= 1s (default 2s) & target == EW
    EAST_WEST_GREEN --> EAST_WEST_YELLOW: Phase timer expired or safe preemption after minGreen
    EAST_WEST_YELLOW --> ALL_RED: Mandatory yellowTime >= 1s (default 4s)
    ALL_RED --> NORTH_SOUTH_GREEN: Mandatory allRedTime >= 1s (default 2s) & target == NS
```

---

## 5. Emergency Vehicle Tracking & Preemption Flow

- **Stage 6.1 Tracking (`emergencyTracker.ts`):** Tracks `ambulance` (priority `300`), `fire_truck` (`200`), and `police` (`100`) units through `detected → in_transit → approaching → arrived → cleared/expired`. Terminal vehicles cannot re-enter (`TERMINAL_VEHICLE_CANNOT_RESUME`), invalid corridor hops are rejected, and vanished units expire after `expirationGraceSec = 8s` (or `5s` in strict stress configurations).
- **Stage 6.2 Arbitration (`emergencyPreemption.ts`):** Ranks simultaneous corridor emergencies by urgency tier, category priority weight, and ETA (`12s` preparation lookahead). Enforces anti-oscillation hold limits (`maxPreemptionHoldSec = 32s` + `8s` cooldown) and starvation fairness (`Math.max(12, starvationThreshold - 4)`s) so prolonged emergency streams cannot permanently lock out opposing queues.
- **Stage 6.3 Backend Sync (`emergency_service.py`):** Optionally mirrors validated telemetry and operator dispatches to FastAPI (`authoritativeAuthority = "frontend_coordinator_primary"`). During communication outages (`!communicationHealthy`), preemption falls back strictly to locally observed node queues.

### D. Emergency Vehicle Preemption Flow

```mermaid
flowchart TD
    DETECT["Emergency Detected (Queue, Corridor Link, or Operator Dispatch)"] --> TRACK["CorridorEmergencyTracker (Route & Monotonic Sequence Check)"]
    TRACK --> RANK["EmergencyPriorityManager: Urgency Tier + Category Weight (300/200/100) + ETA"]
    RANK --> FAIR{"Hold >= 32s OR Opposing Starvation Guard Triggered?"}
    FAIR -->|"Yes"| RELEASE["Temporarily Yield Phase + 8s Cooldown Before Re-Preemption"]
    FAIR -->|"No"| CHECKAXIS{"Requested Axis Already Green?"}
    CHECKAXIS -->|"Yes"| EXTEND["Hold / Extend Green Safely (Up to Max Hold)"]
    CHECKAXIS -->|"No (Opposing Green)"| CLEAR["Clear via minGreen Check -> YELLOW -> ALL_RED"]
    CLEAR --> SERVE["Enter Target GREEN -> 2s Serving Grace After Vehicle Passes"]
    SERVE --> RESTORE["Return Normal Control to Strategy + Corridor Optimizer"]
```

---

## 6. Green-Wave Coordination, Spillback Protection & Communication

1. **In-Memory Corridor Bus (`corridorCommunication.ts`):** Simulates asynchronous V2I/I2I messaging with `schemaVersion = "1.0.0"`, `maxMessageAgeSec = 5s`, per-source deduplication (`max 100` IDs), and capped `30`-message node inboxes across 8 message types.
2. **Platoon Detection (`platoonTracker.ts`):** Groups link vehicles departing within `4s` windows (`minPlatoonSize = 2`, `maxGapSec = 2s`, `approachingThresholdSec = 5s`) to compute arrival windows `[minETA, maxETA]` and confidence `[0.15, 0.95]`.
3. **Green-Wave Synchronization (`greenWaveCoordinator.ts`):** Requests green arrival windows when `greenWaveEnabled = true`, communication is healthy, confidence `>= 0.48`, node strategy is not `fixed`, and no emergency/starvation conflict exists.
4. **Spillback Protection (`spillbackProtection.ts`):** Monitors downstream lane occupancy (`warning = 65%`, `block = 85%`, `recovery = 75%`, minimum `3` slots, max telemetry age `5s`) and reciprocal circular wait across bidirectional links (`int-01 ↔ int-02`, `int-02 ↔ int-03`). Saturated, circular-wait, or stale/unavailable links return `spillbackPredicted = true` and immediately suppress incoming green-wave progression grants.

---

## 7. Backend Advisory vs Frontend Authority & Deterministic Fallback

| Responsibility | Primary Authority | Backend Role | Fallback Behavior on Backend Loss |
| :--- | :--- | :--- | :--- |
| **Signal Transitions & Interlocks** | Frontend `safetyStateMachine` & `safetyValidator` | Validation defense-in-depth (`safety_validator.py`) | Always active locally |
| **Vehicle Movement & Conservation** | Frontend `CorridorCoordinator` | Not stored as world state | Always active locally |
| **Optimization Decisions** | Frontend (`IntersectionController`) | Advisory proposal (`POST /api/optimize`, `/api/corridor/optimize`) | Instant local `fixed`/`webster`/`predictive` decision |
| **Emergency Preemption** | Frontend `EmergencyPriorityManager` | `frontend_coordinator_primary` priority sync & operator intake | Local queue-only preemption on outage |
| **Congestion Forecast (3/7.1)** | Frontend `CorridorCoordinator` | `advisory_only` multi-horizon prediction | Local `predictionEngine.ts` / `corridorPrediction.ts` |
| **Anomaly Detection (7.2)** | Frontend `TrafficAnomalyManager` | `advisory_only` evaluation mirror | Local `anomalyDetector.ts` |
| **Historical & Performance (7.3/7.4)** | Frontend stores & benchmark runner | `analytics_read_only` aggregation | Local `HistoricalTrafficService` & `PerformanceAnalyticsService` |

### E. Backend Failure and Recovery Flow

```mermaid
flowchart TD
    ON["Backend Connected (Online / Synced)"] --> REQ["Send Throttled Request (1.0-1.5s AbortController Timeout)"]
    REQ -->|"HTTP 200 & Valid Epoch/Version"| ON
    REQ -->|"HTTP 409 Stale Epoch"| RESYNC["Reject Stale Payload, Preserve Local Epoch Authority"]
    REQ -->|"Timeout / ECONNREFUSED / HTTP >=500"| FAIL["BackendClient sets isAvailable=false + 5000ms Backoff"]
    FAIL --> LOCAL["Navbar: Standalone / Fallback Active -> Run Local Engines Seamlessly"]
    LOCAL -->|"Simulation Clock Uninterrupted (0 Drops, 0 Reload)"| PROBE{"User Probe OR 5000ms Cooldown Elapsed?"}
    PROBE -->|"Still Offline"| LOCAL
    PROBE -->|"HTTP 200 Recovery"| RECOVER["Sync Current Epoch & State -> Resume Backend Advisory Mode"]
```

---

## 8. Prediction, Anomaly, Historical & Performance Analytics Flow

1. **Stage 3 & 7.1 Prediction (`predictionEngine.ts`, `corridorPrediction.ts`):** Every tick records queue/arrival/departure telemetry (rolling window `30`, max `120`). `EMA (α=0.25)`, OLS linear slopes, short-window surges, inbound platoon counts, and downstream spillback discharge modifiers yield `30s`/`60s`/`120s` horizons (`0.25–0.95` confidence) and spillback risk flags. Stale/missing node telemetry lowers `freshnessWeight` (`0.35–0.85`).
2. **Stage 7.2 Anomaly Detection (`anomalyDetector.ts`):** Evaluates 9 per-node statistical/operational signals (skipping statistical rules when `< 6` samples or under valid green-wave/emergency/spillback exemptions) and 4 correlated corridor events, resolving only after `3` clean ticks with a `10s` per-key cooldown (`32` history cap, `16` corridor event cap).
3. **Stage 7.3 Historical Analysis (`historicalTrafficService.ts`):** Collects records every `5s` per intersection (`max 4 epochs`, `540` records/epoch, `48` events/epoch), aggregating into `60s`, `300s`, and `900s` buckets with duplicate `(simulationSecond, intersectionId)` filtering.
4. **Stage 7.4 Performance Analytics (`performanceAnalytics.ts`):** Computes real-time corridor efficiency and node bottleneck scores strictly from observed simulation history, and runs deterministic matched-seed comparison suites (`max 12` stored runs) with identical traffic seeds across strategies and feature toggles.

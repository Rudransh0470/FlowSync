# FlowSync — Known Limitations & Future Scope

This document separates verified system boundaries and architectural limitations in the current Stage 8.7 delivery from realistic post-project engineering extensions.

---

## 1. Current System Limitations (Verified)

### 1.1 Simulation-Based Traffic Environment
- FlowSync generates vehicles mathematically using a seeded pseudo-random arrival generator ([arrivalGenerator.ts](file:///e:/FlowSync/src/engine/arrivalGenerator.ts)) across four predefined demand profiles (`light`, `moderate`, `rush_hour`, `incident`).
- It is **not** connected to inductive loop detectors, radar/camera feeds, C-V2X receivers, or external microscopic simulators (such as SUMO or PTV VISSIM).

### 1.2 Deterministic Heuristics Rather Than Trained Machine Learning
- Optimization (`Fixed`, `Webster`, `Predictive`), multi-horizon forecasting (`30s`/`60s`/`120s`), and traffic anomaly detection rely strictly on deterministic queue-weighted formulas, Exponential Moving Averages (`EMA`), Ordinary Least Squares (`OLS`) linear slopes, damped exponential projections, and domain-specific rules.
- No neural networks, reinforcement learning agents, or trained statistical ML weights are bundled or executed anywhere in the frontend or backend. While this maximizes explainability and determinism, heuristic weights (`2.0×` queue, `0.5×` density, `1.5×` max wait) are fixed rather than self-tuned across arbitrary urban topologies.

### 1.3 Simplified Vehicle & Road Modeling
- Intersection queues operate as FIFO waiting arrays (`InternalVehicleRecord[]`) without individual lane geometry (left-turn bays, shared thru/right lanes, bicycle lanes, or pedestrian crosswalk timing phases).
- Inter-intersection links simplify progression to a uniform length (`150 m`), nominal progression speed (`12.5 m/s` / `12s` base transit), linear congestion slowdown (`0.35`), and probabilistic corridor continuation (`85%`), omitting mid-block driveways, overtaking, and multi-lane shockwave physics.

### 1.4 Physical Queue Storage & Normalization Assumptions
- Normalized density (`0–100%`) uses `20` vehicles per individual approach in [intersectionController.ts](file:///e:/FlowSync/src/engine/intersectionController.ts) and `MAX_QUEUE_CAPACITY = 120` / `80` nominal scale in congestion predictors.
- Under extreme sustained overload (e.g., continuous `rush_hour` or `incident` surge across `10,000+` simulated ticks), vehicles continue entering unbounded FIFO waiting arrays even after visual/normalized density saturates at `100%` (observed in Stage 8.5 overload endurance stress runs), whereas physical city blocks overflow or divert demand onto adjacent streets.

### 1.5 In-Memory Backend State & Volatility
- Stateful backend services in [backend/services/](file:///e:/FlowSync/backend/services/) (`DEFAULT_EMERGENCY_SERVICE`, `DEFAULT_CORRIDOR_PREDICTOR`, `DEFAULT_ANOMALY_SERVICE`, `DEFAULT_HISTORY_SERVICE`, `DEFAULT_PERFORMANCE_SERVICE`) hold records only in Python process memory inside capped buffers (e.g., `540` historical records per epoch across max `4` epochs, `12` benchmark runs, `24` active emergencies).
- Restarting FastAPI wipes all historical, anomaly, emergency, and benchmark state (explicitly verified in `tests/stage8_4_backend_lifecycle_and_protocol.test.ts`).

### 1.6 Single-Process Concurrency Model (Multi-Worker Limitation)
- FastAPI route handlers in [backend/main.py](file:///e:/FlowSync/backend/main.py) run in a single Uvicorn worker without external shared memory, distributed locks, or database persistence.
- Launching `uvicorn --workers N` (`N > 1`) would partition in-memory state inconsistently across worker processes, breaking epoch tracking, duplicate `requestId` checks, and historical continuity.

### 1.7 Security, Authentication & CORS Configuration
- FastAPI applies permissive CORS (`allow_origins=["*"]`, `allow_credentials=True`) for local development convenience and implements **no authentication, API keys, JWT/RBAC operator authorization, TLS termination, or rate limiting**.
- `BackendClient` connects to a hardcoded local HTTP endpoint (`http://127.0.0.1:8000`).

### 1.8 Accessibility & Automated Verification Boundaries
- Stage 8.6 verified `0` unlabeled form inputs on `/settings`, `0` empty interactive buttons, keyboard `Tab` focus movement, and zero horizontal page overflow across tested desktop, tablet, and mobile viewports in headless Chromium.
- Automated DOM checks do **not** constitute full WCAG 2.1 AA/AAA certification (screen-reader narration flow, APCA color-contrast auditing across all dynamic chart palettes, and manual motor-impairment testing remain unverified).

---

## 2. Realistic Future Scope

The following items represent potential engineering extensions and are **not implemented** in the current FlowSync codebase:

1. **Persistent Time-Series & Relational Storage:** Replace module-level in-memory Python singletons with Redis + PostgreSQL/TimescaleDB (and explicit epoch/transaction locking) to enable state persistence across restarts and horizontal FastAPI multi-worker scaling.
2. **Configurable Deployment & Production Security:** Add environment-driven frontend/backend configuration (`VITE_API_BASE_URL`, allowed CORS origins), operator authentication/RBAC for emergency dispatch and parameter mutations, HTTPS/TLS reverse proxying, and structured audit trails.
3. **Real Sensor & Microsimulator Integration:** Introduce adapter interfaces translating NTCIP field telemetry, MQTT/Kafka intersection feeds, or SUMO/Traci socket streams into FlowSync's normalized `IntersectionData` / telemetry contracts.
4. **Richer Intersection Phasing & Multi-Modal Priority:** Extend the finite-state safety machine to model protected left-turn phases, pedestrian walk/don't-walk intervals, and transit signal priority (TSP) for buses alongside emergency vehicles.
5. **Trained Forecasting & RL Plugins Behind the Safety Gate:** Integrate offline-trained demand prediction models or reinforcement learning timing advisors as pluggable optimization providers while retaining FlowSync's immutable local `safetyStateMachine` and `safetyValidator` layer as an unbypassable hardware-style safety shield.

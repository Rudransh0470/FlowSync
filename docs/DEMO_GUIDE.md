# FlowSync — Live Demonstration Guide (8–10 Minutes)

This script guides an evaluator or presenter through the verified UI controls, routes, simulation scenarios, safety guarantees, analytics dashboards, and backend failover workflow of **FlowSync**.

> **Pre-Demo Setup (30 seconds before presenting):**
> 1. Start FastAPI in Terminal 1 (`python backend/run_backend.py`) so live `FastAPI: Online` telemetry is visible.
> 2. Start Vite in Terminal 2 (`npm run dev`) and open `http://localhost:3000` in Chrome/Edge.
> 3. Keep both terminals visible or quick-switchable so you can stop and restart FastAPI in Step 13.

---

## Step 1 — Introduction & Problem Statement (~0:45)
- **Where:** `Live Dashboard` (`/`) initial idle state (`T+ 00:00`).
- **What to click:** None yet (stay at landing view).
- **What to show:** Point to the top navbar strategy pill (`Webster`), phase pill (`NS GREEN 25s`), `Safety Interlocks: Active`, and `FastAPI: Online`.
- **What to explain:** Fixed-time traffic lights ignore real-time queue imbalances and isolate neighboring intersections. FlowSync demonstrates deterministic non-ML optimization, safety-state-machine enforcement, multi-intersection corridor synchronization, emergency priority, forecasting, anomaly detection, and resilient local fallback.
- **Expected behavior:** Static initial snapshot displays `26` initial queued vehicles across Main St & Metropolitan Ave (`6` North, `5` South, `7` West, `8` East).
- **Talking point:** Explicitly clarify that every optimizer and predictor is deterministic and explainable (no black-box ML).

## Step 2 — Dashboard Overview (~0:45)
- **Where:** `Live Dashboard` (`/`).
- **What to click:** Point through sections top-to-bottom without leaving `/`.
- **What to show:**
  - Top 4 KPI cards: `Vehicles Queued`, `Vehicles Served`, `Average Wait Time`, `Signal Safety State` (`100% Conflict Free`).
  - Center canvas: `Main St & Metropolitan Ave Intersection` showing signal heads, crosswalks, waiting vehicle rectangles, and `Active Phase` timer.
  - Right panels: `Signal Controller Status` (`Zero Conflicting Greens`, `Clearance Protection`, manual `Request North-South` / `Request East-West`), and `Optimization Strategy` compact toggle (`Fixed`, `Webster`, `Predictive`).
  - Bottom grid: `Approaches & Traffic Density` (`North`, `South`, `East`, `West` cards).
- **Talking point:** All cards, the map, and the corridor state share one `TrafficContext` backed by a single unified clock.

## Step 3 — Three-Intersection Corridor (~0:45)
- **Where:** Left sidebar (or mobile header nav) -> **`Corridor Network`** (`/map`).
- **What to click:** Click **`Corridor Network`** in the left sidebar.
- **What to show:** Scroll slightly to **`Live Three-Intersection Main Street Corridor`** showing `int-01` (*Main Street & 1st Avenue*), `int-02` (*Main Street & Metropolitan Avenue*), and `int-03` (*Main Street & 2nd Avenue*) connected by directed arterial transit links.
- **What to explain:** Vehicles exiting one intersection continue downstream across `150 m` links (`12 s` base transit at `12.5 m/s`, slowed when downstream congests) rather than vanishing into independent vacuums.
- **Talking point:** Click any intersection card (`int-01`, `int-02`, `int-03`) to highlight the active node monitored in `Corridor Safety & Emergency Preemption Monitor`.

## Step 4 — Live Traffic Simulation (~0:45)
- **Where:** Global Navbar or `/map` header controls.
- **What to click:**
  1. Change the navbar traffic dropdown (`Traffic: Moderate Normal`) to **`Traffic: Rush Hour Surge`**.
  2. Click **`5x`** speed, then click **`Start`**.
- **What to show:** Watch `T+` advance (`T+10s`, `T+20s`...), queue counts rise, `Optimizer: Backend Active` engage on the navbar, and vehicles travel along the links between `int-01`, `int-02`, and `int-03` with live ETAs.
- **Expected behavior:** Signal countdowns tick smoothly (`~60 FPS`), and `YELLOW` → `ALL RED` clearance intervals trigger automatically on axis switches.

## Step 5 — Optimization Strategy Switching (~0:45)
- **Where:** **`Optimization Strategy Control`** at the top of `/map`.
- **What to click:**
  1. Click **`Fixed`** under global strategies, point to the footer (`Fixed-Time Cycle`) and per-node badges.
  2. Click **`Webster`**, then **`Predictive`** globally.
  3. Optionally click **`Fixed`** inside only the `int-01` card under **`Per-Intersection Strategy Overrides`**, then click **`Use Global`** to restore uniform `Predictive`.
- **What to explain:** Switching strategies increments `strategyVersion` and switches timing logic **without** resetting clocks, vehicle queues, or ongoing clearance timers. Mixed corridors isolate fixed-time nodes from green-wave extensions while keeping safety intact.

## Step 6 — Congestion Prediction (~0:45)
- **Where:** On `/map` (with `Predictive` active), scroll to **`Advanced Corridor Congestion Prediction`** and **`Predictive Congestion Forecast`**.
- **What to click:** Click `int-02` inside **`Predictive Congestion Forecast`** to inspect `Main Street & Metropolitan Avenue`.
- **What to show:** Point out `T+30s`, `T+60s`, and `T+120s` predicted queues, congestion/spillback risk level, confidence bar, rolling arrival/departure rates, and factor breakdown (`RECENT_SURGE`, positive net inflow, inbound platoons).
- **Talking point:** Powered by deterministic EMA (`α = 0.25`) + OLS slope regression + exponential damping—never an opaque neural net—and strictly gated (`0..6s` age, `>= 4` samples, `>= 0.40` confidence) before nudging green durations.

## Step 7 — Green-Wave Coordination (~0:45)
- **Where:** `/map` -> **`Green-Wave Coordination & Platoon Diagnostics`**, **`Vehicle Platoon Monitoring`**, and **`Intelligent Green-Wave Synchronization`**.
- **What to click:** Ensure **`Green-Wave Sync`** checkbox is checked. Show the table rows for `int-01`, `int-02`, `int-03`.
- **What to show:** Point out detected platoon sizes in `Vehicle Platoon Monitoring`, `Target Offset` (`+0s`, `+12s`, `+24s`), `Applied` green bonus, and `Arrived on Green` / `Active Grants` counters in `Intelligent Green-Wave Synchronization`.
- **What to explain:** Upstream green departures cluster into platoons with ETA predictions; downstream controllers grant bounded progression extensions when safe and within starvation bounds.

## Step 8 — Spillback Protection (~0:45)
- **Where:** `/map` -> **`Downstream Capacity & Spillback Protection`** and **`Green-Wave Coordination & Platoon Diagnostics`** table.
- **What to click:** Set **`Spillback Threshold`** slider lower temporarily (e.g., toward `50–65%`) during **`Traffic: Rush Hour Surge`** if downstream occupancy is climbing, or observe under heavy rush-hour saturation.
- **What to show:** Point to link occupancy progress bars (`AVAILABLE` / `CONSTRAINED` / `SATURATED`) and `Congestion Hold` / suppression reasons in the coordination table.
- **What to explain:** Even if an upstream platoon qualifies for a green wave, Spillback Protection blocks downstream progression grants when the receiving link exceeds capacity limits, preventing gridlock from locking intersections.

## Step 9 — Emergency Vehicle Detection & Priority (~1:00)
- **Where:** `/map` -> **`Emergency Vehicle Detection & Tracking`** form (`Operator Emergency Priority Dispatch (Safety-Validated)`) OR per-node `Emergency: N S E W` buttons inside `Corridor Network`.
- **What to click:**
  1. In **`Operator Emergency Priority Dispatch`**, keep **`Ambulance`**, Target **`INT-02 (Main & Metro)`** (or `INT-01` Southbound), Travel Direction **`Southbound`**, and click **`Dispatch Validated`**.
  2. Observe `Active Emergency Vehicles`, the red/rose highlight on the intersection card, and the navbar red alert badge.
- **Expected behavior:** If an opposing phase is active and past `minGreenTime`, the signal clears safely through `YELLOW` and `ALL_RED` before holding green for the ambulance, overriding ordinary demand and suppressing conflicting green-wave extensions. Clear via **`Clear Emergency`** if presenting interactively after observing recovery.

## Step 10 — Anomaly Detection (~0:45)
- **Where:** `/map` -> **`Intelligent Traffic Anomaly Monitor`**.
- **What to click:** Expand/inspect active and recent cards under **`Intelligent Traffic Anomaly Monitor`**.
- **What to show:** Show severity counters (`Critical`, `High`, `Medium`, `Low`, `Corridor Events`), suppressed false-positive tracking, and anomaly classifications (`TRAFFIC_SURGE`, `SPILLBACK_RISK`, `TELEMETRY_STALE`, or corridor cascade events).
- **Talking point:** Anomalies are purely observational/advisory—they warn operators and feed historical event logs but are structurally barred from directly changing signals.

## Step 11 — Historical Analytics & Performance Comparison (~1:00)
- **Where:**
  1. On `/map`: **`Historical Traffic Analysis`** and **`Performance Analytics & Strategy Comparison`**.
  2. Sidebar -> **`Fixed vs Adaptive`** (`/comparison`).
- **What to click:**
  1. On `/map`, inside **`Performance Analytics & Strategy Comparison`**, click **`Run Matched Benchmark (2×120s)`** to execute deterministic paired benchmarks for `Fixed`, `Webster`, and `Predictive`. Compare throughput, wait time, and feature impacts (Green-Wave, Spillback, Emergency).
  2. Click **`Fixed vs Adaptive`** (`/comparison`) in the sidebar and toggle chart tabs (`Wait Time (s)`, `Queue Count`, `Throughput`) showing paired side-by-side results under identical seeded arrivals.
- **Talking point:** FlowSync explicitly separates controlled matched-seed benchmarks from live observational intervals rather than conflating incomparable traffic moments.

## Step 12 — Safety Mechanisms (~0:45)
- **Where:** Sidebar -> **`Safety & Diagnostics`** (`/safety`) and **`Rule Engine & Logs`** (`/optimizer`).
- **What to click:**
  1. Navigate to **`Safety & Diagnostics`**. Point to `0 Safety Faults`, the 5-state diagram, and the 4 safety invariant cards. Click **`Test Fault Interlock`** to demonstrate the built-in validation check.
  2. Briefly click **`Rule Engine & Logs`** (`/optimizer`) and filter decision logs (`All`, `Starvation`, `Emergency`, `Safety`) alongside live rule scores (`2.0x` queue, `0.5x` density, `1.5x` wait).

## Step 13 — Backend Disconnect & Automatic Local Fallback (~1:00)
- **Where:** `/map` (or `/`) running at `5x` alongside Terminal 1 running FastAPI.
- **What to click / run:**
  1. With `FastAPI: Online` visible, switch to Terminal 1 and press `Ctrl+C` to terminate `uvicorn`.
  2. Return to browser immediately and click **`FastAPI: Online`** (or wait for the next throttled tick).
  3. Watch Navbar switch smoothly to **`FastAPI: Standalone`** and **`Optimizer: Fallback Active`**. Notice signals, clocks, queues, and charts keep running with zero errors or page reload.
  4. Restart `python backend/run_backend.py` in Terminal 1, then click **`FastAPI: Standalone`** in the Navbar -> immediately recovers **`FastAPI: Online`** and **`Optimizer: Backend Active`**.

## Step 14 — Conclusion & Future Scope (~0:30)
- **Where:** Summary closing (optional quick stop on **`Configuration`** (`/settings`) showing customizable timing bounds).
- **What to explain:** Summarize FlowSync's verified invariants (`0` safety faults across 20,000-tick endurance, `31/31` backend tests, `27/27` TypeScript/Chromium checks), then briefly outline realistic next engineering steps: persistent time-series storage, external sensor/hardware adapters, authentication, and safe ML-assisted forecast plugins behind the existing immutable safety gate.

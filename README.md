# FlowSync — Adaptive Urban Traffic Signal Management & Simulation System

FlowSync is an intelligent, centralized urban traffic simulation and adaptive signal management platform engineered to minimize vehicle delay, maximize arterial throughput, and guarantee signal safety.

---

## Technical Architecture & Compliance

### A. Centralized Traffic Simulation Engine
- **Corridor Approaches**: Maintains continuous tracking of vehicle counts, queue lengths, average wait times, and maximum wait times for **North**, **South**, **East**, and **West**.
- **Dynamic Arrival & Departure**: Implements deterministic pseudo-random Poisson traffic arrivals with variable congestion patterns (Light, Moderate, Rush Hour, Incident surge) and saturation flow departures during green phases.
- **Dynamic Density**: Real-time approach density calculations ($0-100\%$) based on physical lane storage capacity.
- **Phase & Countdown Tracking**: Real-time signal countdown timers, elapsed phase tracking, and clearance state management.
- **Controls**: Full interactive support for **Start**, **Pause**, **Step**, and **Reset** controls, plus simulation speed adjustment ($1\times$, $2\times$, $5\times$).

### B. Signal Safety State Machine
Formally structured finite state machine with hardware interlock guarantees:
1. `NORTH_SOUTH_GREEN` (Arterial flow)
2. `NORTH_SOUTH_YELLOW` (Yellow clearance, default $4\text{s}$)
3. `ALL_RED` (All-red total intersection clearance, default $2\text{s}$)
4. `EAST_WEST_GREEN` (Cross-street flow)
5. `EAST_WEST_YELLOW` (Yellow clearance, default $4\text{s}$)
6. `ALL_RED` (All-red total clearance, default $2\text{s}$)

**Safety Invariants Enforced**:
- **Zero Conflicting Greens**: North-South and East-West cannot receive green or yellow simultaneously.
- **Mandatory Clearance**: Transitions between conflicting corridors strictly mandate yellow clearance followed by all-red clearance.
- **Bounded Green Durations**: Enforces configurable minimum green ($\ge 10\text{s}$) and maximum green ($\le 60\text{s}$) constraints.
- **Anti-Starvation Watchdog**: Guaranteed service threshold preventing low-volume approaches from waiting indefinitely.

### C. Deterministic Adaptive Optimization (Non-ML Heuristic)
FlowSync uses an open, auditable delay-minimization heuristic combining Webster's saturation flow equations, queue-weighted priority scoring, and starvation thresholds:
- **Inputs**: Approach vehicle counts, traffic densities, current waiting times, active signal phase.
- **Scoring Function**:
  $$\text{Demand Score} = (\text{Vehicles} \times 2.0) + (\text{Density} \times 0.5) + (\text{MaxWait} \times 1.5)$$
- **Starvation Override**: When an approach's wait time reaches the threshold ($50\text{s}$), the optimizer triggers an automatic phase clearance to serve the starving queue.
- **Dynamic Green Duration**: Allocates proportional green time ($10\text{s} - 60\text{s}$) based on queue depth.
- **Important Disclosure**: **No black-box machine learning models or neural networks are used.** All logic is deterministic and fully verifiable.

### D. Shared Application State
- Powered by React Context API (`TrafficContext`) with zero state fragmentation.
- When an optimization cycle or phase transition occurs, the **traffic map**, **directional approach cards**, **signal countdowns**, **throughput metrics**, and **AI activity log** update synchronously in real-time.

### E. Fixed-Time vs Adaptive Comparison
- Dedicated side-by-side benchmark component comparing **Fixed-Time Signal Control** (static pre-timed cycles) against **FlowSync Adaptive Control**.
- **Fair Testing Guarantee**: Both controllers receive the exact same deterministic simulated vehicle arrivals second-by-second using a seeded pseudo-random generator.
- Displays metrics: Average Vehicle Waiting Time, Total Processed Throughput, Average Queue Length, Traffic Efficiency Score, Peak Queue, and comparative timeline charts.
- **Clearly labeled**: All reported outcomes are marked as simulated.

### F. Resilient Architecture (FastAPI + Standalone Fallback)
- **FastAPI Backend** in `backend/` exposes REST endpoints (`/api/health`, `/api/optimize`).
- **Offline Resilient**: If the FastAPI backend is offline or unreachable, the frontend automatically falls back to its internal in-browser deterministic simulation engine with zero user disruption or console crashes.

---

## Getting Started

### Prerequisites
- **Node.js**: v18.0.0 or higher (tested on Node v24)
- **npm**: v9.0.0 or higher
- **Python**: v3.10 or higher (tested on Python 3.13; optional, only needed if running FastAPI backend)

### 1. Frontend Setup & Run (from project root `FlowSync`)
```bash
# Install dependencies
npm install

# Run Vite development server (accessible at http://localhost:3000)
npm run dev

# Build for production
npm run build
```

### 2. Optional FastAPI Backend Setup (from project root `FlowSync`)
The frontend functions fully in standalone in-browser mode. To optionally run the backend API:
```bash
# Install Python dependencies
pip install -r backend/requirements.txt

# Run the FastAPI server from the project root
python backend/run_backend.py

# Or launch directly with uvicorn
uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import Optional, List, Dict
import time

app = FastAPI(
    title="FlowSync Traffic Optimization Engine API",
    description="Deterministic rule-based adaptive traffic signal optimization service. No machine learning models utilized.",
    version="1.0.0"
)

# Enable CORS for local React development
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

START_TIME = time.time()

class OptimizationRequest(BaseModel):
    nsVehicles: int = Field(..., ge=0, description="Total queued vehicles on North and South approaches")
    ewVehicles: int = Field(..., ge=0, description="Total queued vehicles on East and West approaches")
    nsDensity: int = Field(..., ge=0, le=100, description="Average percentage density on North-South corridor (0-100%)")
    ewDensity: int = Field(..., ge=0, le=100, description="Average percentage density on East-West corridor (0-100%)")
    nsMaxWaitTime: int = Field(..., ge=0, description="Oldest waiting vehicle duration on North-South in seconds")
    ewMaxWaitTime: int = Field(..., ge=0, description="Oldest waiting vehicle duration on East-West in seconds")
    currentPhase: str = Field(..., description="Current active signal phase state")
    minGreen: Optional[int] = Field(10, ge=1, description="Minimum green duration constraint in seconds")
    maxGreen: Optional[int] = Field(60, ge=1, description="Maximum green duration constraint in seconds")
    starvationThreshold: Optional[int] = Field(50, ge=1, description="Wait time threshold for anti-starvation override")

class OptimizationMetrics(BaseModel):
    nsScore: float
    ewScore: float
    starvationThreshold: float

class OptimizationResponse(BaseModel):
    selectedPhase: str
    recommendedGreenDuration: int
    congestionStatus: str
    reason: str
    algorithm: str
    metrics: OptimizationMetrics

@app.get("/")
def root():
    return {
        "service": "FlowSync Adaptive Traffic Signal Optimization API",
        "status": "operational",
        "documentation": "/docs"
    }

@app.get("/api/health")
def health_check():
    return {
        "status": "healthy",
        "version": "1.0.0",
        "uptimeSeconds": round(time.time() - START_TIME, 1),
        "engine": "Deterministic Webster Heuristic (Non-ML)"
    }

@app.post("/api/optimize", response_model=OptimizationResponse)
def optimize_traffic(req: OptimizationRequest):
    """
    Deterministic rule-based traffic signal optimization.
    Prioritizes queue demand and density while strictly preventing corridor starvation.
    """
    min_green = req.minGreen if req.minGreen is not None else 10
    max_green = req.maxGreen if req.maxGreen is not None else 60
    if max_green < min_green:
        max_green = min_green

    starvation_threshold = req.starvationThreshold if req.starvationThreshold is not None else 50

    # Calculate composite demand scores
    ns_score = round(req.nsVehicles * 2.0 + req.nsDensity * 0.5 + req.nsMaxWaitTime * 1.5)
    ew_score = round(req.ewVehicles * 2.0 + req.ewDensity * 0.5 + req.ewMaxWaitTime * 1.5)

    # Congestion status determination
    total_veh = req.nsVehicles + req.ewVehicles
    max_density = max(req.nsDensity, req.ewDensity)

    if total_veh >= 36 or max_density >= 85:
        congestion = "CRITICAL"
    elif total_veh >= 22 or max_density >= 60:
        congestion = "HIGH"
    elif total_veh >= 10 or max_density >= 35:
        congestion = "MODERATE"
    else:
        congestion = "LOW"

    selected = "NORTH_SOUTH"
    recommended_green = min_green
    reason = ""

    # 1. Anti-starvation checks (Guaranteed priority if wait exceeds threshold)
    if req.ewMaxWaitTime >= starvation_threshold and req.nsMaxWaitTime >= starvation_threshold:
        # Both corridors starving: prioritize whichever approach has waited longer
        if req.ewMaxWaitTime >= req.nsMaxWaitTime:
            selected = "EAST_WEST"
            recommended_green = min(max_green, max(min_green, round(min_green + req.ewVehicles * 2.2)))
            reason = f"ANTI-STARVATION: Both corridors starving. East-West wait ({req.ewMaxWaitTime}s) >= North-South ({req.nsMaxWaitTime}s). Priority granted to East-West."
        else:
            selected = "NORTH_SOUTH"
            recommended_green = min(max_green, max(min_green, round(min_green + req.nsVehicles * 2.2)))
            reason = f"ANTI-STARVATION: Both corridors starving. North-South wait ({req.nsMaxWaitTime}s) >= East-West ({req.ewMaxWaitTime}s). Priority granted to North-South."
    elif req.ewMaxWaitTime >= starvation_threshold:
        selected = "EAST_WEST"
        recommended_green = min(max_green, max(min_green, round(min_green + req.ewVehicles * 2.2)))
        reason = f"ANTI-STARVATION OVERRIDE: East-West waiting queue reached {req.ewMaxWaitTime}s (threshold: {starvation_threshold}s). Priority granted to East-West."
    elif req.nsMaxWaitTime >= starvation_threshold:
        selected = "NORTH_SOUTH"
        recommended_green = min(max_green, max(min_green, round(min_green + req.nsVehicles * 2.2)))
        reason = f"ANTI-STARVATION OVERRIDE: North-South waiting queue reached {req.nsMaxWaitTime}s (threshold: {starvation_threshold}s). Priority granted to North-South."

    # 2. Clearance phase resolution (When current phase is ALL_RED or transition clearance)
    elif req.currentPhase == "ALL_RED" or "YELLOW" in req.currentPhase:
        if ew_score > ns_score:
            selected = "EAST_WEST"
            extra = round(req.ewVehicles * 2.0 + req.ewDensity * 0.2)
            recommended_green = min(max_green, max(min_green, min_green + extra))
            reason = f"CLEARANCE RESOLUTION: East-West corridor selected post-clearance based on higher demand score ({ew_score} vs {ns_score})."
        else:
            selected = "NORTH_SOUTH"
            extra = round(req.nsVehicles * 2.0 + req.nsDensity * 0.2)
            recommended_green = min(max_green, max(min_green, min_green + extra))
            reason = f"CLEARANCE RESOLUTION: North-South corridor selected post-clearance based on higher demand score ({ns_score} vs {ew_score})."

    # 3. Regular demand comparison with 25% hysteresis factor to prevent rapid cycling
    else:
        if "EAST_WEST" in req.currentPhase:
            if ns_score > ew_score * 1.25:
                selected = "NORTH_SOUTH"
                extra = round(req.nsVehicles * 2.0 + req.nsDensity * 0.2)
                recommended_green = min(max_green, max(min_green, min_green + extra))
                reason = f"DYNAMIC EXTENSION: North-South demand score ({ns_score}) exceeded East-West ({ew_score}) by 25%+ with {req.nsVehicles} vehicles queued. Transitioning corridor."
            else:
                selected = "EAST_WEST"
                extra = round(req.ewVehicles * 2.0 + req.ewDensity * 0.2)
                recommended_green = min(max_green, max(min_green, min_green + extra))
                reason = f"DEMAND RETENTION: East-West corridor flow maintained based on steady volume ({ew_score} pts)."
        else:
            # North-South active
            if ew_score > ns_score * 1.25:
                selected = "EAST_WEST"
                extra = round(req.ewVehicles * 2.0 + req.ewDensity * 0.2)
                recommended_green = min(max_green, max(min_green, min_green + extra))
                reason = f"DYNAMIC EXTENSION: East-West demand score ({ew_score}) exceeded North-South ({ns_score}) by 25%+ with {req.ewVehicles} vehicles queued. Transitioning corridor."
            else:
                selected = "NORTH_SOUTH"
                extra = round(req.nsVehicles * 2.0 + req.nsDensity * 0.2)
                recommended_green = min(max_green, max(min_green, min_green + extra))
                reason = f"DEMAND RETENTION: North-South arterial flow maintained based on steady volume ({ns_score} pts)."

    return OptimizationResponse(
        selectedPhase=selected,
        recommendedGreenDuration=recommended_green,
        congestionStatus=congestion,
        reason=reason,
        algorithm="Deterministic Heuristic Queue-Weighted Scoring (No ML/Neural Network)",
        metrics=OptimizationMetrics(
            nsScore=float(ns_score),
            ewScore=float(ew_score),
            starvationThreshold=float(starvation_threshold)
        )
    )

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)

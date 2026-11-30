from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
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
    nsVehicles: int
    ewVehicles: int
    nsDensity: int
    ewDensity: int
    nsMaxWaitTime: int
    ewMaxWaitTime: int
    currentPhase: str
    minGreen: Optional[int] = 10
    maxGreen: Optional[int] = 60
    starvationThreshold: Optional[int] = 50

class OptimizationResponse(BaseModel):
    selectedPhase: str
    recommendedGreenDuration: int
    congestionStatus: str
    reason: str
    algorithm: str
    metrics: Dict[str, float]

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
    ns_score = round(req.nsVehicles * 2.0 + req.nsDensity * 0.5 + req.nsMaxWaitTime * 1.5)
    ew_score = round(req.ewVehicles * 2.0 + req.ewDensity * 0.5 + req.ewMaxWaitTime * 1.5)

    starvation_threshold = req.starvationThreshold or 50
    min_green = req.minGreen or 10
    max_green = req.maxGreen or 60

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

    # Anti-starvation checks
    if req.ewMaxWaitTime >= starvation_threshold:
        selected = "EAST_WEST"
        recommended_green = min(max_green, max(min_green, round(min_green + req.ewVehicles * 2.2)))
        reason = f"ANTI-STARVATION: East-West waiting queue reached {req.ewMaxWaitTime}s (threshold: {starvation_threshold}s). Priority granted."
    elif req.nsMaxWaitTime >= starvation_threshold:
        selected = "NORTH_SOUTH"
        recommended_green = min(max_green, max(min_green, round(min_green + req.nsVehicles * 2.2)))
        reason = f"ANTI-STARVATION: North-South waiting queue reached {req.nsMaxWaitTime}s (threshold: {starvation_threshold}s). Priority granted."
    else:
        # Demand score comparison
        if ew_score > ns_score * 1.25:
            selected = "EAST_WEST"
            extra = round(req.ewVehicles * 2.0 + req.ewDensity * 0.2)
            recommended_green = min(max_green, max(min_green, min_green + extra))
            reason = f"DEMAND EXTENSION: East-West score ({ew_score}) exceeds North-South ({ns_score}) by 25%+ with {req.ewVehicles} vehicles queued."
        elif ns_score > ew_score * 1.25:
            selected = "NORTH_SOUTH"
            extra = round(req.nsVehicles * 2.0 + req.nsDensity * 0.2)
            recommended_green = min(max_green, max(min_green, min_green + extra))
            reason = f"DEMAND EXTENSION: North-South score ({ns_score}) exceeds East-West ({ew_score}) by 25%+ with {req.nsVehicles} vehicles queued."
        else:
            # Maintain current or pick highest
            if "EAST_WEST" in req.currentPhase:
                selected = "EAST_WEST"
                recommended_green = min(max_green, max(min_green, round(min_green + req.ewVehicles * 1.5)))
                reason = f"DEMAND RETENTION: East-West corridor flow maintained based on steady volume ({ew_score} pts)."
            else:
                selected = "NORTH_SOUTH"
                recommended_green = min(max_green, max(min_green, round(min_green + req.nsVehicles * 1.5)))
                reason = f"DEMAND RETENTION: North-South arterial flow maintained based on steady volume ({ns_score} pts)."

    return OptimizationResponse(
        selectedPhase=selected,
        recommendedGreenDuration=recommended_green,
        congestionStatus=congestion,
        reason=reason,
        algorithm="Deterministic Heuristic Queue-Weighted Scoring (No ML/Neural Network)",
        metrics={
            "nsScore": float(ns_score),
            "ewScore": float(ew_score),
            "starvationThreshold": float(starvation_threshold)
        }
    )

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)

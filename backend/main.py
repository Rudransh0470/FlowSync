from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator, model_validator
from typing import Optional, List, Dict, Literal
import time

try:
    from services.safety_validator import (
        VALID_SIGNAL_PHASES,
        enforce_safe_decision_bounds,
    )
    from services.prediction_engine import (
        PredictionRequestPayload,
        CongestionForecastResponse,
        CorridorPredictionRequestPayload,
        CorridorForecastResponse,
        compute_congestion_forecast,
        compute_corridor_forecasts,
    )
    from services.predictive_optimizer import (
        ApproachSnapshot,
        OptimizationStrategy,
        PredictiveOptimizationContextModel,
        StrategyOptimizationInputPayload,
        evaluate_strategy_optimization,
    )
    from services.emergency_service import (
        DEFAULT_EMERGENCY_SERVICE,
        BackendEmergencyTelemetryResult,
        EmergencyCorridorStatusResponse,
        EmergencySyncRequest,
        EmergencyTelemetryEnvelope,
        OperatorEmergencyRequestPayload,
    )
    from services.corridor_prediction import (
        DEFAULT_CORRIDOR_PREDICTOR,
        AdvancedCorridorPredictionRequestModel,
        AdvancedCorridorPredictionResponseModel,
    )
    from services.anomaly_service import (
        DEFAULT_ANOMALY_SERVICE,
        AnomalyEvaluationRequestModel,
        CorridorAnomalySnapshotModel,
    )
    from services.history_service import (
        DEFAULT_HISTORY_SERVICE,
        HistoricalAnalyticsSnapshotModel,
        HistoricalComparisonResponseModel,
        HistoricalIngestionResponseModel,
        HistoricalQueryRequestModel,
        HistoricalRecordBatchRequestModel,
        HistoricalTimeWindowSec,
        HistoricalTrendsResponseModel,
    )
    from services.performance_service import (
        DEFAULT_PERFORMANCE_SERVICE,
        PerformanceAnalyticsSnapshotModel,
        PerformanceBenchmarkSubmitRequestModel,
        PerformanceCompareRequestModel,
    )
except ImportError:
    from backend.services.safety_validator import (
        VALID_SIGNAL_PHASES,
        enforce_safe_decision_bounds,
    )
    from backend.services.prediction_engine import (
        PredictionRequestPayload,
        CongestionForecastResponse,
        CorridorPredictionRequestPayload,
        CorridorForecastResponse,
        compute_congestion_forecast,
        compute_corridor_forecasts,
    )
    from backend.services.predictive_optimizer import (
        ApproachSnapshot,
        OptimizationStrategy,
        PredictiveOptimizationContextModel,
        StrategyOptimizationInputPayload,
        evaluate_strategy_optimization,
    )
    from backend.services.emergency_service import (
        DEFAULT_EMERGENCY_SERVICE,
        BackendEmergencyTelemetryResult,
        EmergencyCorridorStatusResponse,
        EmergencySyncRequest,
        EmergencyTelemetryEnvelope,
        OperatorEmergencyRequestPayload,
    )
    from backend.services.corridor_prediction import (
        DEFAULT_CORRIDOR_PREDICTOR,
        AdvancedCorridorPredictionRequestModel,
        AdvancedCorridorPredictionResponseModel,
    )
    from backend.services.anomaly_service import (
        DEFAULT_ANOMALY_SERVICE,
        AnomalyEvaluationRequestModel,
        CorridorAnomalySnapshotModel,
    )
    from backend.services.history_service import (
        DEFAULT_HISTORY_SERVICE,
        HistoricalAnalyticsSnapshotModel,
        HistoricalComparisonResponseModel,
        HistoricalIngestionResponseModel,
        HistoricalQueryRequestModel,
        HistoricalRecordBatchRequestModel,
        HistoricalTimeWindowSec,
        HistoricalTrendsResponseModel,
    )
    from backend.services.performance_service import (
        DEFAULT_PERFORMANCE_SERVICE,
        PerformanceAnalyticsSnapshotModel,
        PerformanceBenchmarkSubmitRequestModel,
        PerformanceCompareRequestModel,
    )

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
    strategy: OptimizationStrategy = Field("webster", description="Optimization strategy: fixed, webster, or predictive")
    phaseElapsed: Optional[int] = Field(None, ge=0, description="Seconds elapsed in current active phase")
    targetPhase: Optional[str] = Field(None, description="Target green phase when in clearance")
    simulationSecond: Optional[int] = Field(None, ge=0, description="Simulation clock second when telemetry captured")
    forecast: Optional[CongestionForecastResponse] = Field(None, description="Optional Stage 3 forecast payload")
    nsAxisSlopePerSec: Optional[float] = Field(None, description="Optional NS directional queue slope (veh/s)")
    ewAxisSlopePerSec: Optional[float] = Field(None, description="Optional EW directional queue slope (veh/s)")

    @field_validator("currentPhase")
    @classmethod
    def validate_opt_current_phase(cls, v: str) -> str:
        if v not in VALID_SIGNAL_PHASES:
            raise ValueError(f"Unsupported currentPhase '{v}'. Must be one of {sorted(VALID_SIGNAL_PHASES)}")
        return v

    @field_validator("targetPhase")
    @classmethod
    def validate_opt_target_phase(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v not in VALID_SIGNAL_PHASES:
            raise ValueError(f"Unsupported targetPhase '{v}'. Must be one of {sorted(VALID_SIGNAL_PHASES)}")
        return v


class OptimizationMetrics(BaseModel):
    nsScore: float
    ewScore: float
    starvationThreshold: float


class OptimizationResponse(BaseModel):
    strategy: Optional[OptimizationStrategy] = None
    selectedPhase: str
    recommendedGreenDuration: int
    congestionStatus: str
    reason: str
    algorithm: str
    metrics: OptimizationMetrics
    predictiveContext: Optional[PredictiveOptimizationContextModel] = None


class CorridorNodeTelemetry(BaseModel):
    intersectionId: str = Field(..., min_length=1, description="Unique intersection identifier")
    nsVehicles: int = Field(..., ge=0, description="Total queued vehicles on North and South approaches")
    ewVehicles: int = Field(..., ge=0, description="Total queued vehicles on East and West approaches")
    nsDensity: int = Field(..., ge=0, le=100, description="Average North-South density (0-100%)")
    ewDensity: int = Field(..., ge=0, le=100, description="Average East-West density (0-100%)")
    nsMaxWaitTime: int = Field(..., ge=0, description="Max wait time on North-South in seconds")
    ewMaxWaitTime: int = Field(..., ge=0, description="Max wait time on East-West in seconds")
    currentPhase: str = Field(..., min_length=1, description="Current active signal phase state")
    phaseTimeElapsed: int = Field(..., ge=0, description="Seconds elapsed in current phase")
    minGreen: int = Field(10, ge=1, le=120, description="Minimum green duration constraint")
    maxGreen: int = Field(60, ge=1, le=300, description="Maximum green duration constraint")
    starvationThreshold: int = Field(50, ge=1, le=300, description="Anti-starvation wait threshold")
    emergencyDirection: Optional[Literal["north", "south", "east", "west"]] = Field(
        None, description="Active emergency preemption direction if any"
    )
    strategy: OptimizationStrategy = Field("webster", description="Per-intersection active strategy")
    forecast: Optional[CongestionForecastResponse] = Field(None, description="Optional Stage 3 forecast for predictive strategy")
    nsAxisSlopePerSec: Optional[float] = Field(None, description="Optional NS axis queue slope (veh/s)")
    ewAxisSlopePerSec: Optional[float] = Field(None, description="Optional EW axis queue slope (veh/s)")

    @field_validator("intersectionId")
    @classmethod
    def validate_intersection_id(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("intersectionId must not be empty")
        return v.strip()

    @field_validator("currentPhase")
    @classmethod
    def validate_current_phase(cls, v: str) -> str:
        if v not in VALID_SIGNAL_PHASES:
            raise ValueError(f"Unsupported currentPhase '{v}'. Must be one of {sorted(VALID_SIGNAL_PHASES)}")
        return v


class GreenWaveConfigPayload(BaseModel):
    progressionSpeedMps: float = Field(12.5, gt=0.0, le=50.0, description="Target arterial progression speed in m/s")
    platoonDetectionWindowSec: int = Field(8, ge=1, le=60, description="Arrival window (seconds) for platoon detection")
    minPlatoonSize: int = Field(2, ge=1, le=50, description="Minimum approaching vehicles to qualify as a platoon")
    maxGreenWaveBonus: float = Field(24.0, ge=0.0, le=100.0, description="Maximum bounded progression score bonus")
    spillbackDensityThreshold: int = Field(85, ge=20, le=100, description="Downstream density threshold triggering spillback suppression")
    minDownstreamCapacityPct: int = Field(15, ge=0, le=80, description="Minimum remaining downstream capacity (%) required")
    linkOffsetsSec: Dict[str, int] = Field(default_factory=dict, description="Optional link-specific travel-time offset overrides")


class CorridorLinkTelemetry(BaseModel):
    fromId: str = Field(..., min_length=1, description="Source intersection ID")
    toId: str = Field(..., min_length=1, description="Destination intersection ID")
    direction: Literal["north", "south", "east", "west"] = Field(..., description="Travel direction along link")
    adaptiveInTransit: int = Field(..., ge=0, description="Vehicles currently in adaptive transit buffer")
    fixedInTransit: int = Field(..., ge=0, description="Vehicles currently in fixed-time transit buffer")
    travelTimeSec: int = Field(..., ge=1, description="Estimated link transit travel time in seconds")
    downstreamDensity: int = Field(..., ge=0, le=100, description="Downstream approach density (0-100%)")
    arrivingSoonCount: int = Field(0, ge=0, description="Adaptive vehicles arriving within detection window")
    fixedArrivingSoonCount: int = Field(0, ge=0, description="Fixed-time vehicles arriving within detection window")
    earliestArrivalOffsetSec: Optional[int] = Field(None, ge=0, description="ETA offset (sec) of leading adaptive platoon vehicle")
    linkOffsetSec: Optional[int] = Field(None, ge=1, description="Configured link travel-time offset in seconds")


class CorridorOptimizationRequest(BaseModel):
    simulationSecond: int = Field(..., ge=0, description="Shared corridor simulation clock second")
    greenWaveEnabled: bool = Field(False, description="Whether green-wave coordination is enabled")
    greenWaveConfig: Optional[GreenWaveConfigPayload] = Field(None, description="Configurable green-wave parameters")
    corridorOrder: List[str] = Field(..., min_length=1, description="Ordered list of intersection IDs in corridor")
    links: List[CorridorLinkTelemetry] = Field(default_factory=list, description="Directed transit link states")
    intersections: List[CorridorNodeTelemetry] = Field(..., min_length=1, description="Per-intersection telemetry records")

    @model_validator(mode="after")
    def validate_corridor_consistency(self) -> "CorridorOptimizationRequest":
        seen_ids = set()
        for node in self.intersections:
            if node.intersectionId in seen_ids:
                raise ValueError(f"Duplicate intersectionId '{node.intersectionId}' in intersections list")
            seen_ids.add(node.intersectionId)

        missing_from_nodes = [cid for cid in self.corridorOrder if cid not in seen_ids]
        if missing_from_nodes:
            raise ValueError(f"corridorOrder references missing intersections: {missing_from_nodes}")

        return self


class IntersectionOptimizationDecision(BaseModel):
    intersectionId: str
    strategy: Optional[OptimizationStrategy] = None
    selectedPhase: Literal["NORTH_SOUTH", "EAST_WEST"]
    recommendedGreenDuration: int
    congestionStatus: Literal["LOW", "MODERATE", "HIGH", "CRITICAL"]
    greenWaveEligible: bool = False
    greenWaveApplied: bool
    spillbackThrottled: bool
    targetArrivalOffsetSec: int = 0
    appliedBonus: float = 0.0
    approachingPlatoonSize: int = 0
    suppressionReason: Optional[str] = None
    reason: str
    metrics: OptimizationMetrics
    predictiveContext: Optional[PredictiveOptimizationContextModel] = None


class CorridorMetricsSummary(BaseModel):
    targetProgressionOffsetSec: int
    nodeOffsetsSec: Dict[str, int] = Field(default_factory=dict)
    greenWaveActive: bool
    coordinatedNodes: List[str]
    bottleneckIntersectionId: Optional[str] = None
    totalInTransitAdaptive: int
    totalInTransitFixed: int


class CorridorOptimizationResponse(BaseModel):
    simulationSecond: int
    algorithm: str
    corridorMetrics: CorridorMetricsSummary
    decisions: Dict[str, IntersectionOptimizationDecision]


def evaluate_single_intersection_optimization(
    req: OptimizationRequest,
    emergency_direction: Optional[str] = None
) -> OptimizationResponse:
    """
    Core deterministic rule-based traffic signal optimization logic.
    Routes 'fixed' and 'predictive' requests via Step 1 predictive_optimizer while preserving
    the exact Webster heuristic baseline when strategy='webster' (default).
    """
    min_green = req.minGreen if req.minGreen is not None else 10
    max_green = req.maxGreen if req.maxGreen is not None else 60
    if max_green < min_green:
        max_green = min_green

    starvation_threshold = req.starvationThreshold if req.starvationThreshold is not None else 50
    active_strategy: OptimizationStrategy = req.strategy or "webster"

    if active_strategy in ("fixed", "predictive"):
        ns_n = req.nsVehicles // 2
        ns_s = req.nsVehicles - ns_n
        ew_e = req.ewVehicles // 2
        ew_w = req.ewVehicles - ew_e

        strategy_input = StrategyOptimizationInputPayload(
            strategy=active_strategy,
            north=ApproachSnapshot(vehicleCount=ns_n, trafficDensity=req.nsDensity, currentWaitTime=req.nsMaxWaitTime),
            south=ApproachSnapshot(vehicleCount=ns_s, trafficDensity=req.nsDensity, currentWaitTime=req.nsMaxWaitTime),
            east=ApproachSnapshot(vehicleCount=ew_e, trafficDensity=req.ewDensity, currentWaitTime=req.ewMaxWaitTime),
            west=ApproachSnapshot(vehicleCount=ew_w, trafficDensity=req.ewDensity, currentWaitTime=req.ewMaxWaitTime),
            currentPhase=req.currentPhase,  # type: ignore[arg-type]
            targetPhase=req.targetPhase,  # type: ignore[arg-type]
            phaseElapsed=req.phaseElapsed if req.phaseElapsed is not None else min_green,
            simulationSecond=req.simulationSecond if req.simulationSecond is not None else 0,
            minGreen=min_green,
            maxGreen=max_green,
            starvationThreshold=starvation_threshold,
            emergencyDirection=emergency_direction,  # type: ignore[arg-type]
            forecast=req.forecast,
            nsAxisSlopePerSec=req.nsAxisSlopePerSec,
            ewAxisSlopePerSec=req.ewAxisSlopePerSec,
        )
        strat_res = evaluate_strategy_optimization(strategy_input)

        safe_selected, safe_green, safe_congestion, safety_report = enforce_safe_decision_bounds(
            selected_phase=strat_res.selectedPhase,
            recommended_green_duration=strat_res.recommendedGreenDuration,
            congestion_status=strat_res.congestionStatus,
            current_phase=req.currentPhase,
            min_green=min_green,
            max_green=max_green,
            starvation_threshold=starvation_threshold,
            ns_max_wait=req.nsMaxWaitTime,
            ew_max_wait=req.ewMaxWaitTime,
            emergency_direction=emergency_direction,  # type: ignore[arg-type]
        )
        reason_out = strat_res.reason
        if safety_report.corrected:
            reason_out = f"{reason_out} [SAFETY GUARD ADJUSTED: {'; '.join(safety_report.violations)}]"

        algo_label = (
            "Deterministic Fixed-Time Primary Proposal (Validated Safety Gate)"
            if active_strategy == "fixed"
            else "Deterministic Predictive Adaptive Optimizer (Forecast-Weighted Heuristic, No ML)"
        )
        return OptimizationResponse(
            strategy=active_strategy,
            selectedPhase=safe_selected,
            recommendedGreenDuration=safe_green,
            congestionStatus=safe_congestion,
            reason=reason_out,
            algorithm=algo_label,
            metrics=OptimizationMetrics(
                nsScore=float(strat_res.nsScore),
                ewScore=float(strat_res.ewScore),
                starvationThreshold=float(starvation_threshold),
            ),
            predictiveContext=strat_res.predictiveContext,
        )

    # Calculate composite demand scores from this node's local telemetry only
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

    # 0. Emergency preemption priority if reported on this node
    if emergency_direction in ("north", "south"):
        selected = "NORTH_SOUTH"
        recommended_green = max(min_green, min(max_green, 45))
        reason = f"EMERGENCY PREEMPTION: Priority vehicle active on {emergency_direction.upper()} approach. Recommending North-South clearance."
    elif emergency_direction in ("east", "west"):
        selected = "EAST_WEST"
        recommended_green = max(min_green, min(max_green, 45))
        reason = f"EMERGENCY PREEMPTION: Priority vehicle active on {emergency_direction.upper()} approach. Recommending East-West clearance."

    # 1. Anti-starvation checks (Guaranteed priority if wait exceeds threshold)
    elif req.ewMaxWaitTime >= starvation_threshold and req.nsMaxWaitTime >= starvation_threshold:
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

    safe_selected, safe_green, safe_congestion, safety_report = enforce_safe_decision_bounds(
        selected_phase=selected,
        recommended_green_duration=recommended_green,
        congestion_status=congestion,
        current_phase=req.currentPhase,
        min_green=min_green,
        max_green=max_green,
        starvation_threshold=starvation_threshold,
        ns_max_wait=req.nsMaxWaitTime,
        ew_max_wait=req.ewMaxWaitTime,
        emergency_direction=emergency_direction,  # type: ignore[arg-type]
    )
    if safety_report.corrected:
        reason = f"{reason} [SAFETY GUARD ADJUSTED: {'; '.join(safety_report.violations)}]"

    return OptimizationResponse(
        strategy=active_strategy,
        selectedPhase=safe_selected,
        recommendedGreenDuration=safe_green,
        congestionStatus=safe_congestion,
        reason=reason,
        algorithm="Deterministic Heuristic Queue-Weighted Scoring (No ML/Neural Network)",
        metrics=OptimizationMetrics(
            nsScore=float(ns_score),
            ewScore=float(ew_score),
            starvationThreshold=float(starvation_threshold)
        )
    )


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
    Deterministic rule-based single-intersection traffic signal optimization.
    Prioritizes queue demand and density while strictly preventing corridor starvation.
    """
    return evaluate_single_intersection_optimization(req)


def compute_corridor_progression_offsets(
    req: CorridorOptimizationRequest,
    gw_cfg: GreenWaveConfigPayload
) -> Dict[str, int]:
    """
    Computes cumulative arterial progression offsets (seconds) along corridorOrder
    using actual configured link offsets / travel times rather than hardcoded constants.
    """
    offsets: Dict[str, int] = {}
    if not req.corridorOrder:
        return offsets

    offsets[req.corridorOrder[0]] = 0
    for idx in range(1, len(req.corridorOrder)):
        prev_id = req.corridorOrder[idx - 1]
        curr_id = req.corridorOrder[idx]
        pair_key = f"{prev_id}->{curr_id}"

        matching_link = next(
            (lnk for lnk in req.links if lnk.fromId == prev_id and lnk.toId == curr_id),
            None
        )
        if pair_key in gw_cfg.linkOffsetsSec and gw_cfg.linkOffsetsSec[pair_key] >= 1:
            step_offset = gw_cfg.linkOffsetsSec[pair_key]
        elif matching_link and matching_link.linkOffsetSec is not None:
            step_offset = matching_link.linkOffsetSec
        elif matching_link:
            step_offset = matching_link.travelTimeSec
        else:
            step_offset = max(1, round(150.0 / gw_cfg.progressionSpeedMps))

        offsets[curr_id] = offsets[prev_id] + step_offset

    return offsets


@app.post("/api/corridor/optimize", response_model=CorridorOptimizationResponse)
def optimize_corridor(req: CorridorOptimizationRequest):
    """
    Batched multi-intersection corridor optimization endpoint.
    Enforces strict priority hierarchy:
      Safety Interlocks > Emergency Preemption > Anti-Starvation > Spillback Protection > Green-Wave > Local Demand.
    """
    gw_cfg = req.greenWaveConfig or GreenWaveConfigPayload()
    node_offsets = compute_corridor_progression_offsets(req, gw_cfg)

    decisions: Dict[str, IntersectionOptimizationDecision] = {}
    coordinated_nodes: List[str] = []
    bottleneck_id: Optional[str] = None
    max_bottleneck_load = -1

    for node in req.intersections:
        min_green = node.minGreen
        max_green = node.maxGreen if node.maxGreen >= min_green else min_green
        starvation_threshold = node.starvationThreshold

        single_req = OptimizationRequest(
            nsVehicles=node.nsVehicles,
            ewVehicles=node.ewVehicles,
            nsDensity=node.nsDensity,
            ewDensity=node.ewDensity,
            nsMaxWaitTime=node.nsMaxWaitTime,
            ewMaxWaitTime=node.ewMaxWaitTime,
            currentPhase=node.currentPhase,
            minGreen=min_green,
            maxGreen=max_green,
            starvationThreshold=starvation_threshold,
            strategy=node.strategy,
            phaseElapsed=node.phaseTimeElapsed,
            simulationSecond=req.simulationSecond,
            forecast=node.forecast,
            nsAxisSlopePerSec=node.nsAxisSlopePerSec,
            ewAxisSlopePerSec=node.ewAxisSlopePerSec,
        )

        # Independent local optimization baseline under active per-node strategy
        base_result = evaluate_single_intersection_optimization(
            single_req,
            emergency_direction=node.emergencyDirection
        )

        # Evaluate incoming platoon records targeting this intersection along the arterial
        incoming_links = [lnk for lnk in req.links if lnk.toId == node.intersectionId]
        approaching_platoon_size = sum(lnk.arrivingSoonCount for lnk in incoming_links)
        max_incoming_link_density = max((lnk.downstreamDensity for lnk in incoming_links), default=node.nsDensity)
        target_offset_sec = node_offsets.get(node.intersectionId, 0)

        green_wave_eligible = False
        green_wave_applied = False
        spillback_throttled = False
        applied_bonus = 0.0
        suppression_reason: Optional[str] = None

        selected_phase = base_result.selectedPhase
        recommended_green = base_result.recommendedGreenDuration
        reason = base_result.reason

        if node.strategy == "fixed":
            suppression_reason = "Fixed-Time strategy active; green-wave progression skipped"
        elif not req.greenWaveEnabled:
            suppression_reason = "Green-wave synchronization disabled"
        elif node.emergencyDirection is not None:
            suppression_reason = f"Emergency preemption active on {node.emergencyDirection.upper()}"
        elif node.ewMaxWaitTime >= starvation_threshold or node.nsMaxWaitTime >= starvation_threshold:
            suppression_reason = "Anti-starvation threshold override active"
        elif approaching_platoon_size < gw_cfg.minPlatoonSize:
            suppression_reason = (
                f"No qualifying platoon approaching ({approaching_platoon_size} < min {gw_cfg.minPlatoonSize})"
            )
        else:
            effective_downstream_density = max(node.nsDensity, max_incoming_link_density)
            remaining_capacity_pct = 100 - effective_downstream_density
            if (
                effective_downstream_density >= gw_cfg.spillbackDensityThreshold
                or remaining_capacity_pct < gw_cfg.minDownstreamCapacityPct
            ):
                spillback_throttled = True
                suppression_reason = (
                    f"Spillback protection: downstream NS density {effective_downstream_density}% "
                    f"(remaining capacity {remaining_capacity_pct}%)"
                )
                reason = f"{base_result.reason} [GREEN-WAVE SUPPRESSED: {suppression_reason}]"
            else:
                # Downstream intersection satisfies all eligibility & safety gates
                green_wave_eligible = True
                raw_bonus = round(approaching_platoon_size * 4.0)
                applied_bonus = float(min(gw_cfg.maxGreenWaveBonus, raw_bonus))

                ns_local = base_result.metrics.nsScore
                ew_local = base_result.metrics.ewScore
                ns_boosted = ns_local + applied_bonus
                platoon_extension = min(8, approaching_platoon_size * 2)

                if "EAST_WEST" in node.currentPhase:
                    if ns_boosted > ew_local * 1.25:
                        selected_phase = "NORTH_SOUTH"
                        extra = round(node.nsVehicles * 2.0 + node.nsDensity * 0.2) + platoon_extension
                        recommended_green = min(max_green, max(min_green, min_green + extra))
                        green_wave_applied = True
                        coordinated_nodes.append(node.intersectionId)
                        reason = (
                            f"GREEN-WAVE PROGRESSION (+{target_offset_sec}s offset): Platoon of "
                            f"{approaching_platoon_size} vehicles arriving; +{applied_bonus:.0f} progression bonus "
                            f"selected North-South ({ns_boosted:.0f} vs {ew_local:.0f} EW)."
                        )
                    else:
                        suppression_reason = (
                            f"Local East-West demand ({ew_local:.0f}) exceeded green-wave boosted North-South ({ns_boosted:.0f})"
                        )
                elif node.currentPhase == "ALL_RED" or "YELLOW" in node.currentPhase:
                    if ns_boosted >= ew_local:
                        selected_phase = "NORTH_SOUTH"
                        extra = round(node.nsVehicles * 2.0 + node.nsDensity * 0.2) + platoon_extension
                        recommended_green = min(max_green, max(min_green, min_green + extra))
                        green_wave_applied = True
                        coordinated_nodes.append(node.intersectionId)
                        reason = (
                            f"GREEN-WAVE CLEARANCE (+{target_offset_sec}s offset): Platoon of "
                            f"{approaching_platoon_size} vehicles arriving; prioritized North-South post-clearance "
                            f"(+{applied_bonus:.0f} bonus)."
                        )
                    else:
                        suppression_reason = (
                            f"Local East-West clearance demand ({ew_local:.0f}) exceeded boosted North-South ({ns_boosted:.0f})"
                        )
                else:
                    # Currently NORTH_SOUTH_GREEN
                    if ew_local <= ns_boosted * 1.25:
                        selected_phase = "NORTH_SOUTH"
                        extra = round(node.nsVehicles * 2.0 + node.nsDensity * 0.2) + platoon_extension
                        recommended_green = min(max_green, max(min_green, min_green + extra))
                        green_wave_applied = True
                        coordinated_nodes.append(node.intersectionId)
                        reason = (
                            f"GREEN-WAVE HOLD (+{target_offset_sec}s offset): Platoon of "
                            f"{approaching_platoon_size} vehicles arriving; held North-South green {recommended_green}s "
                            f"(+{applied_bonus:.0f} bonus, bounded <= {max_green}s)."
                        )
                    else:
                        suppression_reason = (
                            f"Local East-West surge ({ew_local:.0f}) exceeded green-wave retention bonus (+{applied_bonus:.0f})"
                        )

        validated_phase, validated_green, validated_congestion, node_safety_report = enforce_safe_decision_bounds(
            selected_phase=selected_phase,
            recommended_green_duration=recommended_green,
            congestion_status=base_result.congestionStatus,
            current_phase=node.currentPhase,
            min_green=min_green,
            max_green=max_green,
            starvation_threshold=starvation_threshold,
            ns_max_wait=node.nsMaxWaitTime,
            ew_max_wait=node.ewMaxWaitTime,
            emergency_direction=node.emergencyDirection,
        )
        if node_safety_report.corrected:
            if green_wave_applied and node.intersectionId in coordinated_nodes:
                coordinated_nodes.remove(node.intersectionId)
            green_wave_applied = False
            applied_bonus = 0.0
            suppression_reason = "Safety validator rejected unsafe proposal before output"
            reason = f"{reason} [SAFETY GUARD: {'; '.join(node_safety_report.violations)}]"

        decisions[node.intersectionId] = IntersectionOptimizationDecision(
            intersectionId=node.intersectionId,
            strategy=node.strategy,
            selectedPhase=validated_phase,
            recommendedGreenDuration=validated_green,
            congestionStatus=validated_congestion,
            greenWaveEligible=green_wave_eligible,
            greenWaveApplied=green_wave_applied,
            spillbackThrottled=spillback_throttled,
            targetArrivalOffsetSec=target_offset_sec,
            appliedBonus=applied_bonus,
            approachingPlatoonSize=approaching_platoon_size,
            suppressionReason=suppression_reason,
            reason=reason,
            metrics=base_result.metrics,
            predictiveContext=base_result.predictiveContext,
        )

        total_node_veh = node.nsVehicles + node.ewVehicles
        if base_result.congestionStatus in ("HIGH", "CRITICAL") and total_node_veh > max_bottleneck_load:
            max_bottleneck_load = total_node_veh
            bottleneck_id = node.intersectionId

    total_adaptive_transit = sum(link.adaptiveInTransit for link in req.links)
    total_fixed_transit = sum(link.fixedInTransit for link in req.links)
    non_zero_offsets = [off for off in node_offsets.values() if off > 0]
    lead_offset = non_zero_offsets[0] if non_zero_offsets else (req.links[0].travelTimeSec if req.links else 12)

    return CorridorOptimizationResponse(
        simulationSecond=req.simulationSecond,
        algorithm=(
            "Deterministic Corridor Green-Wave & Queue-Weighted Heuristic (No ML)"
            if req.greenWaveEnabled
            else "Deterministic Batched Multi-Intersection Heuristic (Independent Node Evaluation, No ML)"
        ),
        corridorMetrics=CorridorMetricsSummary(
            targetProgressionOffsetSec=lead_offset,
            nodeOffsetsSec=node_offsets,
            greenWaveActive=req.greenWaveEnabled and len(coordinated_nodes) > 0,
            coordinatedNodes=coordinated_nodes,
            bottleneckIntersectionId=bottleneck_id,
            totalInTransitAdaptive=total_adaptive_transit,
            totalInTransitFixed=total_fixed_transit,
        ),
        decisions=decisions,
    )


@app.post("/api/predict", response_model=CongestionForecastResponse)
def predict_intersection_congestion(req: PredictionRequestPayload):
    """
    Deterministic, explainable congestion prediction (30s, 60s, 120s horizons)
    from rolling arrival/departure telemetry. Does not alter signal optimization.
    """
    return compute_congestion_forecast(req)


@app.post("/api/corridor/predict", response_model=CorridorForecastResponse)
def predict_corridor_congestion(req: CorridorPredictionRequestPayload):
    """
    Batched multi-intersection predictive congestion forecast endpoint.
    """
    return compute_corridor_forecasts(req)


# Stage 7.1: Advanced Corridor Congestion Prediction Endpoints

@app.post("/api/corridor/predict/advanced", response_model=AdvancedCorridorPredictionResponseModel)
def predict_advanced_corridor_congestion(req: AdvancedCorridorPredictionRequestModel):
    """
    Deterministic Stage 7.1 advanced corridor prediction integrating rolling telemetry,
    platoons, green-wave progression, spillback resistance, and emergency status.
    Advisory only; never alters signal control state.
    """
    try:
        return DEFAULT_CORRIDOR_PREDICTOR.evaluate(req)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@app.get("/api/corridor/predict/advanced/status")
def get_advanced_corridor_prediction_status():
    """
    Returns bounded prediction history & validation status for Stage 7.1 corridor prediction.
    """
    return DEFAULT_CORRIDOR_PREDICTOR.get_status_snapshot()


@app.post("/api/corridor/predict/advanced/reset")
def reset_advanced_corridor_prediction(simulationEpoch: int = 0):
    """
    Resets bounded Stage 7.1 corridor predictor state cleanly on simulation epoch resets.
    """
    DEFAULT_CORRIDOR_PREDICTOR.reset(epoch=simulationEpoch)
    return DEFAULT_CORRIDOR_PREDICTOR.get_status_snapshot()


# Stage 7.2: Intelligent Traffic Anomaly Detection Endpoints

@app.post("/api/anomalies/evaluate", response_model=CorridorAnomalySnapshotModel)
def evaluate_traffic_anomalies(req: AnomalyEvaluationRequestModel):
    """
    Deterministic Stage 7.2 anomaly detection endpoint validating epoch, strategyVersion,
    timestamps, duplicates, and known corridor intersections. Advisory only.
    """
    try:
        return DEFAULT_ANOMALY_SERVICE.evaluate(req)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@app.get("/api/anomalies/status", response_model=CorridorAnomalySnapshotModel)
def get_traffic_anomaly_status():
    """
    Returns active traffic anomalies, corridor-level correlated events, and bounded history.
    """
    return DEFAULT_ANOMALY_SERVICE.get_status_snapshot()


@app.post("/api/anomalies/reset", response_model=CorridorAnomalySnapshotModel)
def reset_traffic_anomaly_state(simulationEpoch: int = 0):
    """
    Resets Stage 7.2 anomaly detection state cleanly across simulation epoch resets.
    """
    DEFAULT_ANOMALY_SERVICE.reset(epoch=simulationEpoch)
    return DEFAULT_ANOMALY_SERVICE.get_status_snapshot()


# Stage 7.3: Historical Traffic Analysis Endpoints (Strictly Read-Only Analytics)

@app.post("/api/history/record", response_model=HistoricalIngestionResponseModel)
def record_historical_traffic_batch(req: HistoricalRecordBatchRequestModel):
    """
    Records deterministic interval telemetry snapshots and events for the active simulation epoch.
    Enforces strict schema validation, deduplication, monotonic timestamps, and bounded retention.
    """
    try:
        return DEFAULT_HISTORY_SERVICE.ingest_batch(req)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@app.post("/api/history/query", response_model=HistoricalAnalyticsSnapshotModel)
def query_historical_traffic(req: HistoricalQueryRequestModel):
    """
    Queries historical records, trends, comparisons, peaks, strategy history, and timeline
    filtered by simulation epoch, intersection, time window (60/300/900s), and second range.
    """
    return DEFAULT_HISTORY_SERVICE.query(req)


@app.get("/api/history/summary", response_model=HistoricalAnalyticsSnapshotModel)
def get_historical_traffic_summary(
    simulationEpoch: Optional[int] = None,
    intersectionId: Literal["all", "int-01", "int-02", "int-03"] = "all",
    windowSec: int = 60,
):
    """
    Returns deterministic Stage 7.3 historical summary and aggregated analytics snapshot.
    """
    if windowSec not in (60, 300, 900):
        raise HTTPException(status_code=422, detail="windowSec must be 60, 300, or 900.")
    return DEFAULT_HISTORY_SERVICE.query(
        HistoricalQueryRequestModel(
            simulationEpoch=simulationEpoch,
            intersectionId=intersectionId,
            windowSec=windowSec,  # type: ignore[arg-type]
        )
    )


@app.get("/api/history/trends", response_model=HistoricalTrendsResponseModel)
def get_historical_traffic_trends(
    simulationEpoch: Optional[int] = None,
    intersectionId: Literal["all", "int-01", "int-02", "int-03"] = "all",
    windowSec: int = 60,
):
    """
    Returns time-bucketed queue, wait, density, and throughput historical trends.
    """
    if windowSec not in (60, 300, 900):
        raise HTTPException(status_code=422, detail="windowSec must be 60, 300, or 900.")
    snap = DEFAULT_HISTORY_SERVICE.query(
        HistoricalQueryRequestModel(
            simulationEpoch=simulationEpoch,
            intersectionId=intersectionId,
            windowSec=windowSec,  # type: ignore[arg-type]
        )
    )
    return HistoricalTrendsResponseModel(
        simulationEpoch=snap.simulationEpoch,
        intersectionId=intersectionId,
        windowSec=windowSec,  # type: ignore[arg-type]
        trends=snap.trends,
    )


@app.get("/api/history/comparison", response_model=HistoricalComparisonResponseModel)
def get_historical_intersection_comparison(
    simulationEpoch: Optional[int] = None,
    windowSec: int = 60,
):
    """
    Returns historical side-by-side comparison across INT-01, INT-02, INT-03 and strategies.
    """
    if windowSec not in (60, 300, 900):
        raise HTTPException(status_code=422, detail="windowSec must be 60, 300, or 900.")
    snap = DEFAULT_HISTORY_SERVICE.query(
        HistoricalQueryRequestModel(
            simulationEpoch=simulationEpoch,
            windowSec=windowSec,  # type: ignore[arg-type]
        )
    )
    return HistoricalComparisonResponseModel(
        simulationEpoch=snap.simulationEpoch,
        windowSec=windowSec,  # type: ignore[arg-type]
        comparisons=snap.comparisons,
        peakAnalysis=snap.peakAnalysis,
        strategyHistory=snap.strategyHistory,
    )


@app.post("/api/history/reset", response_model=HistoricalAnalyticsSnapshotModel)
def reset_historical_traffic_epoch(simulationEpoch: int = 0):
    """
    Safely resets or transitions historical telemetry state for a new simulation epoch.
    """
    DEFAULT_HISTORY_SERVICE.reset_epoch(simulation_epoch=simulationEpoch)
    return DEFAULT_HISTORY_SERVICE.query(HistoricalQueryRequestModel(simulationEpoch=simulationEpoch))


# Stage 7.4: Performance Analytics and Strategy Comparison Endpoints (Advisory / Read-Only)

@app.post("/api/performance/benchmark", response_model=PerformanceAnalyticsSnapshotModel)
def submit_performance_benchmark(req: PerformanceBenchmarkSubmitRequestModel):
    """
    Validates and retains bounded matched-seed benchmark results & live observational performance snapshots.
    Strictly advisory / read-only; never issues traffic signal commands.
    """
    try:
        return DEFAULT_PERFORMANCE_SERVICE.submit_benchmark(req)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@app.post("/api/performance/compare")
def compare_strategy_performance(req: PerformanceCompareRequestModel):
    """
    Compares Fixed, Webster, and Predictive strategies separating controlled matched-seed runs
    from observational historical intervals.
    """
    return DEFAULT_PERFORMANCE_SERVICE.compare(req)


@app.get("/api/performance/summary", response_model=PerformanceAnalyticsSnapshotModel)
def get_performance_analytics_summary(
    simulationEpoch: Optional[int] = None,
    scenario: Optional[Literal["moderate", "rush_hour", "high_congestion"]] = None,
):
    """
    Returns Stage 7.4 combined performance summary (live observations separated from benchmark runs).
    """
    return DEFAULT_PERFORMANCE_SERVICE.get_summary_snapshot(
        simulation_epoch=simulationEpoch,
        scenario=scenario,
    )


@app.get("/api/performance/intersections")
def get_performance_intersections(simulationEpoch: Optional[int] = None):
    """
    Returns per-intersection comparison (INT-01..03), queue distribution, and bottleneck identification.
    """
    snap = DEFAULT_PERFORMANCE_SERVICE.get_summary_snapshot(simulation_epoch=simulationEpoch)
    return {
        "schemaVersion": snap.schemaVersion,
        "simulationEpoch": snap.simulationEpoch,
        "authoritativeAuthority": snap.authoritativeAuthority,
        "intersections": snap.liveObservation.intersections,
        "bottleneckIntersectionId": snap.liveObservation.bottleneckIntersectionId,
        "highestThroughputIntersectionId": snap.liveObservation.highestThroughputIntersectionId,
        "highestWaitIntersectionId": snap.liveObservation.highestWaitIntersectionId,
        "mostCongestedIntersectionId": snap.liveObservation.mostCongestedIntersectionId,
    }


@app.get("/api/performance/strategies")
def get_performance_strategies(simulationEpoch: Optional[int] = None):
    """
    Returns controlled matched-seed benchmark comparisons separately from observational historical strategy data.
    """
    snap = DEFAULT_PERFORMANCE_SERVICE.get_summary_snapshot(simulation_epoch=simulationEpoch)
    return {
        "schemaVersion": snap.schemaVersion,
        "simulationEpoch": snap.simulationEpoch,
        "authoritativeAuthority": snap.authoritativeAuthority,
        "controlledBenchmark": snap.latestBenchmark.strategyReports if snap.latestBenchmark else [],
        "historicalObservations": snap.liveObservation.historicalStrategyComparisons,
    }


@app.post("/api/performance/reset", response_model=PerformanceAnalyticsSnapshotModel)
def reset_performance_analytics(simulationEpoch: int = 0):
    """
    Resets bounded Stage 7.4 performance analytics state cleanly across epoch resets.
    """
    DEFAULT_PERFORMANCE_SERVICE.reset_epoch(simulation_epoch=simulationEpoch)
    return DEFAULT_PERFORMANCE_SERVICE.get_summary_snapshot(simulation_epoch=simulationEpoch)


# Stage 6.3: Versioned Backend Emergency Telemetry, Priority Sync & Operator Validation Endpoints

@app.post("/api/emergency/telemetry", response_model=BackendEmergencyTelemetryResult)
def receive_emergency_telemetry(payload: EmergencyTelemetryEnvelope):
    """
    Receives and validates versioned Stage 6.1/6.3 emergency vehicle telemetry,
    rejecting duplicate, stale, malformed, or out-of-order updates cleanly.
    """
    return DEFAULT_EMERGENCY_SERVICE.ingest_telemetry(payload)


@app.post("/api/emergency/sync", response_model=EmergencyCorridorStatusResponse)
def synchronize_emergency_corridor(req: EmergencySyncRequest):
    """
    Synchronizes emergency tracking & safety-validated priority advisories for the
    3-intersection corridor. Frontend coordinator retains final signal authority.
    """
    try:
        return DEFAULT_EMERGENCY_SERVICE.evaluate_corridor_sync(req)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@app.post("/api/emergency/operator", response_model=BackendEmergencyTelemetryResult)
def submit_operator_emergency_request(req: OperatorEmergencyRequestPayload):
    """
    Validates a manual operator emergency dispatch request under identical route,
    duplicate, stale, and epoch checks as automated detections.
    """
    return DEFAULT_EMERGENCY_SERVICE.handle_operator_request(req)


@app.get("/api/emergency/status", response_model=EmergencyCorridorStatusResponse)
def get_emergency_corridor_status():
    """
    Returns current backend emergency corridor coordination status plus active and completed requests.
    """
    return DEFAULT_EMERGENCY_SERVICE.get_status_snapshot()


@app.post("/api/emergency/reset", response_model=EmergencyCorridorStatusResponse)
def reset_emergency_corridor_state(simulationEpoch: int = 0):
    """
    Resets backend emergency tracking state cleanly across simulation epoch resets.
    """
    DEFAULT_EMERGENCY_SERVICE.reset(epoch=simulationEpoch)
    return DEFAULT_EMERGENCY_SERVICE.get_status_snapshot()


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)

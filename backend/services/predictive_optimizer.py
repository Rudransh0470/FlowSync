from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field

try:
    from services.prediction_engine import (
        CongestionForecastResponse,
        TelemetrySamplePayload,
        _round_half_up_int,
        round_half_up,
    )
except ImportError:
    from backend.services.prediction_engine import (
        CongestionForecastResponse,
        TelemetrySamplePayload,
        _round_half_up_int,
        round_half_up,
    )

OptimizationStrategy = Literal["fixed", "webster", "predictive"]
CongestionStatus = Literal["LOW", "MODERATE", "HIGH", "CRITICAL"]
SignalState = Literal[
    "NORTH_SOUTH_GREEN",
    "NORTH_SOUTH_YELLOW",
    "ALL_RED",
    "EAST_WEST_GREEN",
    "EAST_WEST_YELLOW",
]
Direction = Literal["north", "south", "east", "west"]

DEFAULT_FIXED_NS_GREEN = 38
DEFAULT_FIXED_EW_GREEN = 28
MAX_OPTIMIZER_FORECAST_AGE_SEC = 6
MIN_OPTIMIZER_FORECAST_SAMPLES = 4
MIN_OPTIMIZER_FORECAST_CONFIDENCE = 0.4
MAX_PREDICTIVE_SCORE_BONUS = 25
MIN_PREDICTIVE_GREEN_ADJUSTMENT = -3
MAX_PREDICTIVE_GREEN_ADJUSTMENT = 10

RISK_GREEN_BONUS: Dict[str, int] = {
    "LOW": 0,
    "MEDIUM": 2,
    "HIGH": 5,
    "CRITICAL": 8,
}


class PredictiveOptimizationContextModel(BaseModel):
    forecastUsed: bool
    forecastAgeSec: Optional[int] = None
    confidenceWeight: float
    nsPredictiveBonus: int
    ewPredictiveBonus: int
    greenAdjustmentSec: int
    nsAxisSlopePerSec: float
    ewAxisSlopePerSec: float
    fallbackReason: Optional[str] = None


class StrategyOptimizationDecisionModel(BaseModel):
    strategy: OptimizationStrategy
    selectedPhase: Literal["NORTH_SOUTH", "EAST_WEST"]
    targetState: SignalState
    recommendedGreenDuration: int
    congestionStatus: CongestionStatus
    reason: str
    nsScore: float
    ewScore: float
    starvationDetected: bool
    starvingDirection: Optional[Direction] = None
    predictiveContext: Optional[PredictiveOptimizationContextModel] = None


class ApproachSnapshot(BaseModel):
    vehicleCount: int = Field(..., ge=0)
    trafficDensity: int = Field(..., ge=0, le=100)
    currentWaitTime: int = Field(..., ge=0)


class StrategyOptimizationInputPayload(BaseModel):
    strategy: OptimizationStrategy = "webster"
    intersectionId: Optional[str] = None
    north: ApproachSnapshot
    south: ApproachSnapshot
    east: ApproachSnapshot
    west: ApproachSnapshot
    currentPhase: SignalState
    targetPhase: Optional[SignalState] = None
    phaseElapsed: int = Field(..., ge=0)
    simulationSecond: int = Field(0, ge=0)
    minGreen: int = Field(10, ge=1)
    maxGreen: int = Field(60, ge=1)
    starvationThreshold: int = Field(50, ge=1)
    emergencyDirection: Optional[Direction] = None
    nsFixedGreen: int = Field(DEFAULT_FIXED_NS_GREEN, ge=1)
    ewFixedGreen: int = Field(DEFAULT_FIXED_EW_GREEN, ge=1)
    forecast: Optional[CongestionForecastResponse] = None
    history: List[TelemetrySamplePayload] = Field(default_factory=list)
    nsAxisSlopePerSec: Optional[float] = None
    ewAxisSlopePerSec: Optional[float] = None


def _clamp(val: float, low: float, high: float) -> float:
    return max(low, min(high, val))


def _compute_ols_slope(values: List[int]) -> float:
    n = len(values)
    if n < 2:
        return 0.0
    mean_x = (n - 1) / 2.0
    mean_y = sum(values) / n
    num = sum((i - mean_x) * (v - mean_y) for i, v in enumerate(values))
    den = sum((i - mean_x) ** 2 for i in range(n))
    return num / den if den > 0 else 0.0


def compute_directional_queue_slopes(
    history: Optional[List[TelemetrySamplePayload]] = None,
) -> Dict[str, float]:
    if not history or len(history) < 2:
        return {"nsAxisSlopePerSec": 0.0, "ewAxisSlopePerSec": 0.0}
    ns_series = [s.nsQueued for s in history]
    ew_series = [s.ewQueued for s in history]
    return {
        "nsAxisSlopePerSec": float(round_half_up(_compute_ols_slope(ns_series), 4)),
        "ewAxisSlopePerSec": float(round_half_up(_compute_ols_slope(ew_series), 4)),
    }


def _classify_congestion(ns_vehicles: int, ew_vehicles: int, ns_density: int, ew_density: int) -> CongestionStatus:
    total_veh = ns_vehicles + ew_vehicles
    max_dens = max(ns_density, ew_density)
    if total_veh >= 36 or max_dens >= 85:
        return "CRITICAL"
    if total_veh >= 22 or max_dens >= 60:
        return "HIGH"
    if total_veh >= 10 or max_dens >= 35:
        return "MODERATE"
    return "LOW"


def _extract_aggregates(req: StrategyOptimizationInputPayload) -> Dict[str, int]:
    ns_vehicles = req.north.vehicleCount + req.south.vehicleCount
    ew_vehicles = req.east.vehicleCount + req.west.vehicleCount
    ns_density = _round_half_up_int((req.north.trafficDensity + req.south.trafficDensity) / 2.0)
    ew_density = _round_half_up_int((req.east.trafficDensity + req.west.trafficDensity) / 2.0)
    ns_max_wait = max(req.north.currentWaitTime, req.south.currentWaitTime)
    ew_max_wait = max(req.east.currentWaitTime, req.west.currentWaitTime)
    return {
        "nsVehicles": ns_vehicles,
        "ewVehicles": ew_vehicles,
        "nsDensity": ns_density,
        "ewDensity": ew_density,
        "nsMaxWaitTime": ns_max_wait,
        "ewMaxWaitTime": ew_max_wait,
    }


def validate_forecast_for_optimization(
    forecast: Optional[CongestionForecastResponse],
    simulation_second: int,
) -> Dict[str, object]:
    if forecast is None:
        return {
            "valid": False,
            "confidenceWeight": 0.0,
            "forecastAgeSec": None,
            "reason": "Forecast unavailable (null)",
        }

    age_sec = simulation_second - forecast.generatedAtSimSec
    if age_sec < 0:
        return {
            "valid": False,
            "confidenceWeight": 0.0,
            "forecastAgeSec": age_sec,
            "reason": "Forecast rejected: future-generated timestamp",
        }
    if age_sec > MAX_OPTIMIZER_FORECAST_AGE_SEC:
        return {
            "valid": False,
            "confidenceWeight": 0.0,
            "forecastAgeSec": age_sec,
            "reason": f"Forecast rejected: stale ({age_sec}s > {MAX_OPTIMIZER_FORECAST_AGE_SEC}s)",
        }
    if forecast.windowSamples < MIN_OPTIMIZER_FORECAST_SAMPLES:
        return {
            "valid": False,
            "confidenceWeight": 0.0,
            "forecastAgeSec": age_sec,
            "reason": f"Forecast rejected: insufficient samples ({forecast.windowSamples} < {MIN_OPTIMIZER_FORECAST_SAMPLES})",
        }
    if forecast.confidence < MIN_OPTIMIZER_FORECAST_CONFIDENCE:
        return {
            "valid": False,
            "confidenceWeight": 0.0,
            "forecastAgeSec": age_sec,
            "reason": f"Forecast rejected: low confidence ({forecast.confidence} < {MIN_OPTIMIZER_FORECAST_CONFIDENCE})",
        }

    weight = _clamp((forecast.confidence - 0.35) / 0.6, 0.0, 1.0)
    return {
        "valid": True,
        "confidenceWeight": float(round_half_up(weight, 4)),
        "forecastAgeSec": age_sec,
        "reason": None,
    }


def _evaluate_webster_baseline(req: StrategyOptimizationInputPayload) -> StrategyOptimizationDecisionModel:
    """Matches src/engine/adaptiveOptimizer.ts deterministically using round_half_up."""
    min_green = max(1, req.minGreen)
    max_green = max(min_green, req.maxGreen)
    agg = _extract_aggregates(req)
    ns_v, ew_v = agg["nsVehicles"], agg["ewVehicles"]
    ns_d, ew_d = agg["nsDensity"], agg["ewDensity"]
    ns_w, ew_w = agg["nsMaxWaitTime"], agg["ewMaxWaitTime"]

    ns_score = _round_half_up_int(ns_v * 2.0 + ns_d * 0.5 + ns_w * 1.5)
    ew_score = _round_half_up_int(ew_v * 2.0 + ew_d * 0.5 + ew_w * 1.5)

    starvation_detected = False
    starving_dir: Optional[Direction] = None
    if ew_w >= req.starvationThreshold:
        starvation_detected = True
        starving_dir = "east" if req.east.currentWaitTime >= req.west.currentWaitTime else "west"
    elif ns_w >= req.starvationThreshold:
        starvation_detected = True
        starving_dir = "north" if req.north.currentWaitTime >= req.south.currentWaitTime else "south"

    congestion = _classify_congestion(ns_v, ew_v, ns_d, ew_d)
    selected: Literal["NORTH_SOUTH", "EAST_WEST"]
    target_state: SignalState
    rec_green: int
    reason: str

    if req.emergencyDirection:
        if req.emergencyDirection in ("north", "south"):
            selected = "NORTH_SOUTH"
            target_state = "NORTH_SOUTH_GREEN"
            rec_green = int(_clamp(45, min_green, max_green))
            reason = f"EMERGENCY PREEMPTION: Priority vehicle detected on {req.emergencyDirection.upper()} approach. Forcing clearance for North-South corridor."
        else:
            selected = "EAST_WEST"
            target_state = "EAST_WEST_GREEN"
            rec_green = int(_clamp(45, min_green, max_green))
            reason = f"EMERGENCY PREEMPTION: Priority vehicle detected on {req.emergencyDirection.upper()} approach. Forcing clearance for East-West corridor."
    elif starvation_detected and starving_dir:
        if starving_dir in ("east", "west"):
            selected = "EAST_WEST"
            target_state = "EAST_WEST_GREEN"
            rec_green = int(_clamp(_round_half_up_int(min_green + ew_v * 2.2), min_green, max_green))
            reason = f"ANTI-STARVATION OVERRIDE: {starving_dir.upper()} waiting time reached {ew_w}s (threshold: {req.starvationThreshold}s). Priority granted to East-West corridor to prevent starvation."
        else:
            selected = "NORTH_SOUTH"
            target_state = "NORTH_SOUTH_GREEN"
            rec_green = int(_clamp(_round_half_up_int(min_green + ns_v * 2.2), min_green, max_green))
            reason = f"ANTI-STARVATION OVERRIDE: {starving_dir.upper()} waiting time reached {ns_w}s (threshold: {req.starvationThreshold}s). Priority granted to North-South corridor to prevent starvation."
    else:
        is_ns = req.currentPhase in ("NORTH_SOUTH_GREEN", "NORTH_SOUTH_YELLOW")
        is_ew = req.currentPhase in ("EAST_WEST_GREEN", "EAST_WEST_YELLOW")
        if is_ns:
            if ew_score > ns_score * 1.25 and req.phaseElapsed >= min_green:
                selected = "EAST_WEST"
                target_state = "EAST_WEST_GREEN"
                extra = _round_half_up_int(ew_v * 2.0 + ew_d * 0.2)
                rec_green = int(_clamp(min_green + extra, min_green, max_green))
                reason = f"DYNAMIC EXTENSION: East-West demand score ({ew_score}) exceeded North-South score ({ns_score}) by 25%+ with {ew_v} vehicles queued. Transitioning corridor."
            else:
                selected = "NORTH_SOUTH"
                target_state = "NORTH_SOUTH_GREEN"
                extra = _round_half_up_int(ns_v * 2.0 + ns_d * 0.2)
                rec_green = int(_clamp(min_green + extra, min_green, max_green))
                reason = f"DEMAND RETENTION: North-South corridor demand ({ns_score}) remains active ({ns_v} vehicles queued, {ns_d}% density). Maintaining green."
        elif is_ew:
            if ns_score > ew_score * 1.25 and req.phaseElapsed >= min_green:
                selected = "NORTH_SOUTH"
                target_state = "NORTH_SOUTH_GREEN"
                extra = _round_half_up_int(ns_v * 2.0 + ns_d * 0.2)
                rec_green = int(_clamp(min_green + extra, min_green, max_green))
                reason = f"DYNAMIC EXTENSION: North-South demand score ({ns_score}) exceeded East-West score ({ew_score}) by 25%+ with {ns_v} vehicles queued. Transitioning corridor."
            else:
                selected = "EAST_WEST"
                target_state = "EAST_WEST_GREEN"
                extra = _round_half_up_int(ew_v * 2.0 + ew_d * 0.2)
                rec_green = int(_clamp(min_green + extra, min_green, max_green))
                reason = f"DEMAND RETENTION: East-West corridor demand ({ew_score}) remains active ({ew_v} vehicles queued, {ew_d}% density). Maintaining green."
        else:
            if ew_score > ns_score:
                selected = "EAST_WEST"
                target_state = "EAST_WEST_GREEN"
                extra = _round_half_up_int(ew_v * 2.0 + ew_d * 0.2)
                rec_green = int(_clamp(min_green + extra, min_green, max_green))
                reason = f"CLEARANCE RESOLUTION: East-West corridor selected post-clearance based on higher demand score ({ew_score} vs {ns_score})."
            else:
                selected = "NORTH_SOUTH"
                target_state = "NORTH_SOUTH_GREEN"
                extra = _round_half_up_int(ns_v * 2.0 + ns_d * 0.2)
                rec_green = int(_clamp(min_green + extra, min_green, max_green))
                reason = f"CLEARANCE RESOLUTION: North-South corridor selected post-clearance based on higher demand score ({ns_score} vs {ew_score})."

    return StrategyOptimizationDecisionModel(
        strategy="webster",
        selectedPhase=selected,
        targetState=target_state,
        recommendedGreenDuration=rec_green,
        congestionStatus=congestion,
        reason=reason,
        nsScore=float(ns_score),
        ewScore=float(ew_score),
        starvationDetected=starvation_detected,
        starvingDirection=starving_dir,
    )


def run_fixed_proposal(req: StrategyOptimizationInputPayload) -> StrategyOptimizationDecisionModel:
    min_green = max(1, req.minGreen)
    max_green = max(min_green, req.maxGreen)
    ns_target = int(_clamp(_round_half_up_int(req.nsFixedGreen), min_green, max_green))
    ew_target = int(_clamp(_round_half_up_int(req.ewFixedGreen), min_green, max_green))

    agg = _extract_aggregates(req)
    ns_v, ew_v = agg["nsVehicles"], agg["ewVehicles"]
    ns_d, ew_d = agg["nsDensity"], agg["ewDensity"]
    ns_w, ew_w = agg["nsMaxWaitTime"], agg["ewMaxWaitTime"]

    ns_score = _round_half_up_int(ns_v * 2.0 + ns_d * 0.5 + ns_w * 1.5)
    ew_score = _round_half_up_int(ew_v * 2.0 + ew_d * 0.5 + ew_w * 1.5)
    congestion = _classify_congestion(ns_v, ew_v, ns_d, ew_d)

    starvation_detected = False
    starving_dir: Optional[Direction] = None
    if ew_w >= req.starvationThreshold:
        starvation_detected = True
        starving_dir = "east" if req.east.currentWaitTime >= req.west.currentWaitTime else "west"
    elif ns_w >= req.starvationThreshold:
        starvation_detected = True
        starving_dir = "north" if req.north.currentWaitTime >= req.south.currentWaitTime else "south"

    selected: Literal["NORTH_SOUTH", "EAST_WEST"]
    target_state: SignalState
    rec_green: int
    reason: str

    if req.emergencyDirection:
        if req.emergencyDirection in ("north", "south"):
            selected = "NORTH_SOUTH"
            target_state = "NORTH_SOUTH_GREEN"
            rec_green = int(_clamp(45, min_green, max_green))
            reason = f"FIXED-TIME EMERGENCY PREEMPTION: Priority vehicle on {req.emergencyDirection.upper()} approach. Granting North-South clearance."
        else:
            selected = "EAST_WEST"
            target_state = "EAST_WEST_GREEN"
            rec_green = int(_clamp(45, min_green, max_green))
            reason = f"FIXED-TIME EMERGENCY PREEMPTION: Priority vehicle on {req.emergencyDirection.upper()} approach. Granting East-West clearance."
    elif starvation_detected and starving_dir:
        if starving_dir in ("east", "west"):
            selected = "EAST_WEST"
            target_state = "EAST_WEST_GREEN"
            rec_green = ew_target
            reason = f"FIXED-TIME ANTI-STARVATION: {starving_dir.upper()} wait reached {ew_w}s (threshold: {req.starvationThreshold}s). Yielding to East-West."
        else:
            selected = "NORTH_SOUTH"
            target_state = "NORTH_SOUTH_GREEN"
            rec_green = ns_target
            reason = f"FIXED-TIME ANTI-STARVATION: {starving_dir.upper()} wait reached {ns_w}s (threshold: {req.starvationThreshold}s). Yielding to North-South."
    elif req.currentPhase == "NORTH_SOUTH_GREEN":
        if req.phaseElapsed < ns_target:
            selected = "NORTH_SOUTH"
            target_state = "NORTH_SOUTH_GREEN"
            rec_green = ns_target
            reason = f"FIXED-TIME CYCLE: Maintaining North-South green ({req.phaseElapsed}/{ns_target}s elapsed)."
        else:
            selected = "EAST_WEST"
            target_state = "EAST_WEST_GREEN"
            rec_green = ew_target
            reason = f"FIXED-TIME CYCLE: North-South fixed green completed ({ns_target}s). Switching cleanly to East-West ({ew_target}s)."
    elif req.currentPhase == "EAST_WEST_GREEN":
        if req.phaseElapsed < ew_target:
            selected = "EAST_WEST"
            target_state = "EAST_WEST_GREEN"
            rec_green = ew_target
            reason = f"FIXED-TIME CYCLE: Maintaining East-West green ({req.phaseElapsed}/{ew_target}s elapsed)."
        else:
            selected = "NORTH_SOUTH"
            target_state = "NORTH_SOUTH_GREEN"
            rec_green = ns_target
            reason = f"FIXED-TIME CYCLE: East-West fixed green completed ({ew_target}s). Switching cleanly to North-South ({ns_target}s)."
    elif req.currentPhase == "NORTH_SOUTH_YELLOW":
        selected = "EAST_WEST"
        target_state = "EAST_WEST_GREEN"
        rec_green = ew_target
        reason = f"FIXED-TIME CLEARANCE: Yellow clearance advancing toward East-West fixed green ({ew_target}s)."
    elif req.currentPhase == "EAST_WEST_YELLOW":
        selected = "NORTH_SOUTH"
        target_state = "NORTH_SOUTH_GREEN"
        rec_green = ns_target
        reason = f"FIXED-TIME CLEARANCE: Yellow clearance advancing toward North-South fixed green ({ns_target}s)."
    else:
        if req.targetPhase == "EAST_WEST_GREEN":
            selected = "EAST_WEST"
            target_state = "EAST_WEST_GREEN"
            rec_green = ew_target
            reason = f"FIXED-TIME CLEARANCE RESOLUTION: Activating East-West fixed cycle ({ew_target}s)."
        else:
            selected = "NORTH_SOUTH"
            target_state = "NORTH_SOUTH_GREEN"
            rec_green = ns_target
            reason = f"FIXED-TIME CLEARANCE RESOLUTION: Activating North-South fixed cycle ({ns_target}s)."

    return StrategyOptimizationDecisionModel(
        strategy="fixed",
        selectedPhase=selected,
        targetState=target_state,
        recommendedGreenDuration=rec_green,
        congestionStatus=congestion,
        reason=reason,
        nsScore=float(ns_score),
        ewScore=float(ew_score),
        starvationDetected=starvation_detected,
        starvingDirection=starving_dir,
    )


def run_predictive_optimization(req: StrategyOptimizationInputPayload) -> StrategyOptimizationDecisionModel:
    webster = _evaluate_webster_baseline(req)
    computed_slopes = compute_directional_queue_slopes(req.history)
    ns_slope = float(round_half_up(req.nsAxisSlopePerSec, 4)) if req.nsAxisSlopePerSec is not None else computed_slopes["nsAxisSlopePerSec"]
    ew_slope = float(round_half_up(req.ewAxisSlopePerSec, 4)) if req.ewAxisSlopePerSec is not None else computed_slopes["ewAxisSlopePerSec"]

    validity = validate_forecast_for_optimization(req.forecast, req.simulationSecond)
    if not validity["valid"] or req.forecast is None:
        return StrategyOptimizationDecisionModel(
            strategy="predictive",
            selectedPhase=webster.selectedPhase,
            targetState=webster.targetState,
            recommendedGreenDuration=webster.recommendedGreenDuration,
            congestionStatus=webster.congestionStatus,
            reason=webster.reason,
            nsScore=webster.nsScore,
            ewScore=webster.ewScore,
            starvationDetected=webster.starvationDetected,
            starvingDirection=webster.starvingDirection,
            predictiveContext=PredictiveOptimizationContextModel(
                forecastUsed=False,
                forecastAgeSec=validity["forecastAgeSec"],  # type: ignore[arg-type]
                confidenceWeight=0.0,
                nsPredictiveBonus=0,
                ewPredictiveBonus=0,
                greenAdjustmentSec=0,
                nsAxisSlopePerSec=ns_slope,
                ewAxisSlopePerSec=ew_slope,
                fallbackReason=validity["reason"],  # type: ignore[arg-type]
            ),
        )

    forecast = req.forecast
    min_green = max(1, req.minGreen)
    max_green = max(min_green, req.maxGreen)
    agg = _extract_aggregates(req)
    ns_v, ew_v = agg["nsVehicles"], agg["ewVehicles"]
    ns_d, ew_d = agg["nsDensity"], agg["ewDensity"]
    ns_w, ew_w = agg["nsMaxWaitTime"], agg["ewMaxWaitTime"]

    ns_base = _round_half_up_int(ns_v * 2.0 + ns_d * 0.5 + ns_w * 1.5)
    ew_base = _round_half_up_int(ew_v * 2.0 + ew_d * 0.5 + ew_w * 1.5)

    w = _clamp((forecast.confidence - 0.35) / 0.6, 0.0, 1.0)
    delta30 = forecast.horizons["30"].deltaFromCurrent
    delta60 = forecast.horizons["60"].deltaFromCurrent
    horizon_delta = max(0.0, 0.6 * delta30 + 0.4 * delta60)

    raw_ns = max(0.0, ns_slope) + 0.1 * ns_v
    raw_ew = max(0.0, ew_slope) + 0.1 * ew_v
    raw_sum = raw_ns + raw_ew
    ns_share = raw_ns / raw_sum if raw_sum > 0 else 0.5
    ew_share = raw_ew / raw_sum if raw_sum > 0 else 0.5

    ns_pred_raw = ns_share * horizon_delta * 1.8 + max(0.0, ns_slope) * 12.0
    ew_pred_raw = ew_share * horizon_delta * 1.8 + max(0.0, ew_slope) * 12.0

    ns_bonus = int(_clamp(_round_half_up_int(w * _clamp(ns_pred_raw, 0.0, MAX_PREDICTIVE_SCORE_BONUS)), 0, MAX_PREDICTIVE_SCORE_BONUS))
    ew_bonus = int(_clamp(_round_half_up_int(w * _clamp(ew_pred_raw, 0.0, MAX_PREDICTIVE_SCORE_BONUS)), 0, MAX_PREDICTIVE_SCORE_BONUS))

    ns_score = ns_base + ns_bonus
    ew_score = ew_base + ew_bonus

    if req.emergencyDirection or (webster.starvationDetected and webster.starvingDirection):
        fallback_reason = (
            "Emergency preemption active; timing lock preserved"
            if req.emergencyDirection
            else "Anti-starvation override active; safety duration preserved"
        )
        return StrategyOptimizationDecisionModel(
            strategy="predictive",
            selectedPhase=webster.selectedPhase,
            targetState=webster.targetState,
            recommendedGreenDuration=webster.recommendedGreenDuration,
            congestionStatus=webster.congestionStatus,
            reason=webster.reason,
            nsScore=float(ns_score),
            ewScore=float(ew_score),
            starvationDetected=webster.starvationDetected,
            starvingDirection=webster.starvingDirection,
            predictiveContext=PredictiveOptimizationContextModel(
                forecastUsed=True,
                forecastAgeSec=validity["forecastAgeSec"],  # type: ignore[arg-type]
                confidenceWeight=float(validity["confidenceWeight"]),  # type: ignore[arg-type]
                nsPredictiveBonus=ns_bonus,
                ewPredictiveBonus=ew_bonus,
                greenAdjustmentSec=0,
                nsAxisSlopePerSec=ns_slope,
                ewAxisSlopePerSec=ew_slope,
                fallbackReason=fallback_reason,
            ),
        )

    is_ns = req.currentPhase in ("NORTH_SOUTH_GREEN", "NORTH_SOUTH_YELLOW")
    is_ew = req.currentPhase in ("EAST_WEST_GREEN", "EAST_WEST_YELLOW")
    selected: Literal["NORTH_SOUTH", "EAST_WEST"]
    target_state: SignalState
    mode_label: str

    if is_ns:
        if ew_score > ns_score * 1.25 and req.phaseElapsed >= min_green:
            selected, target_state, mode_label = "EAST_WEST", "EAST_WEST_GREEN", "PREDICTIVE TRANSITION"
        else:
            selected, target_state, mode_label = "NORTH_SOUTH", "NORTH_SOUTH_GREEN", "PREDICTIVE RETENTION"
    elif is_ew:
        if ns_score > ew_score * 1.25 and req.phaseElapsed >= min_green:
            selected, target_state, mode_label = "NORTH_SOUTH", "NORTH_SOUTH_GREEN", "PREDICTIVE TRANSITION"
        else:
            selected, target_state, mode_label = "EAST_WEST", "EAST_WEST_GREEN", "PREDICTIVE RETENTION"
    else:
        if ew_score > ns_score:
            selected, target_state, mode_label = "EAST_WEST", "EAST_WEST_GREEN", "PREDICTIVE CLEARANCE"
        else:
            selected, target_state, mode_label = "NORTH_SOUTH", "NORTH_SOUTH_GREEN", "PREDICTIVE CLEARANCE"

    sel_v = ns_v if selected == "NORTH_SOUTH" else ew_v
    sel_d = ns_d if selected == "NORTH_SOUTH" else ew_d
    sel_slope = ns_slope if selected == "NORTH_SOUTH" else ew_slope
    sel_share = ns_share if selected == "NORTH_SOUTH" else ew_share

    raw_delta = 0
    if sel_slope > 0 or forecast.trend == "GROWING":
        risk_bonus = RISK_GREEN_BONUS[forecast.riskLevel]
        raw_delta = int(_clamp(risk_bonus + _round_half_up_int(sel_share * horizon_delta * 0.5), 0, MAX_PREDICTIVE_GREEN_ADJUSTMENT))
    elif forecast.trend == "DECREASING" and forecast.riskLevel == "LOW" and sel_slope <= 0:
        raw_delta = MIN_PREDICTIVE_GREEN_ADJUSTMENT

    weighted_adj = _round_half_up_int(w * _clamp(raw_delta, MIN_PREDICTIVE_GREEN_ADJUSTMENT, MAX_PREDICTIVE_GREEN_ADJUSTMENT))
    green_adj = int(_clamp(weighted_adj, MIN_PREDICTIVE_GREEN_ADJUSTMENT, MAX_PREDICTIVE_GREEN_ADJUSTMENT))

    base_extra = _round_half_up_int(sel_v * 2.0 + sel_d * 0.2)
    rec_green = int(_clamp(min_green + base_extra + green_adj, min_green, max_green))

    conf_pct = _round_half_up_int(forecast.confidence * 100.0)
    adj_sign = f"+{green_adj}" if green_adj >= 0 else f"{green_adj}"
    axis_label = "North-South" if selected == "NORTH_SOUTH" else "East-West"
    reason = (
        f"{mode_label}: Selected {axis_label} (NS {ns_score} vs EW {ew_score}; forecast bonuses +{ns_bonus}/+{ew_bonus} pts, "
        f"{forecast.riskLevel} risk @ {conf_pct}% confidence, {adj_sign}s green adj -> {rec_green}s)."
    )

    return StrategyOptimizationDecisionModel(
        strategy="predictive",
        selectedPhase=selected,
        targetState=target_state,
        recommendedGreenDuration=rec_green,
        congestionStatus=webster.congestionStatus,
        reason=reason,
        nsScore=float(ns_score),
        ewScore=float(ew_score),
        starvationDetected=webster.starvationDetected,
        starvingDirection=webster.starvingDirection,
        predictiveContext=PredictiveOptimizationContextModel(
            forecastUsed=True,
            forecastAgeSec=validity["forecastAgeSec"],  # type: ignore[arg-type]
            confidenceWeight=float(validity["confidenceWeight"]),  # type: ignore[arg-type]
            nsPredictiveBonus=ns_bonus,
            ewPredictiveBonus=ew_bonus,
            greenAdjustmentSec=green_adj,
            nsAxisSlopePerSec=ns_slope,
            ewAxisSlopePerSec=ew_slope,
            fallbackReason=None,
        ),
    )


def evaluate_strategy_optimization(req: StrategyOptimizationInputPayload) -> StrategyOptimizationDecisionModel:
    if req.strategy == "fixed":
        return run_fixed_proposal(req)
    if req.strategy == "predictive":
        return run_predictive_optimization(req)
    return _evaluate_webster_baseline(req)

import math
from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field

ForecastRiskLevel = Literal["LOW", "MEDIUM", "HIGH", "CRITICAL"]
QueueTrend = Literal["GROWING", "STABLE", "DECREASING"]

MAX_QUEUE_CAPACITY = 120
DAMPING_DECAY_K = 0.008
EMA_ALPHA = 0.25

RISK_ORDER: Dict[ForecastRiskLevel, int] = {
    "LOW": 0,
    "MEDIUM": 1,
    "HIGH": 2,
    "CRITICAL": 3,
}


class TelemetrySamplePayload(BaseModel):
    second: int = Field(..., ge=0)
    arrivals: int = Field(..., ge=0)
    departures: int = Field(..., ge=0)
    totalQueued: int = Field(..., ge=0)
    nsQueued: int = Field(0, ge=0)
    ewQueued: int = Field(0, ge=0)
    avgWaitTime: int = Field(0, ge=0)
    maxWaitTime: int = Field(0, ge=0)
    maxDensity: int = Field(0, ge=0, le=100)


class PredictionRequestPayload(BaseModel):
    intersectionId: str = Field(..., min_length=1)
    simulationSecond: int = Field(..., ge=0)
    currentQueue: int = Field(..., ge=0)
    maxDensity: int = Field(..., ge=0, le=100)
    averageWaitTime: int = Field(..., ge=0)
    maxWaitTime: int = Field(..., ge=0)
    history: List[TelemetrySamplePayload] = Field(default_factory=list, max_length=120)
    upstreamArrivingSoon: int = Field(0, ge=0)


class PredictionFactorModel(BaseModel):
    code: str
    label: str
    impact: Literal["increasing", "decreasing", "neutral"]
    detail: str


class HorizonPredictionModel(BaseModel):
    horizonSec: Literal[30, 60, 120]
    predictedQueue: int
    deltaFromCurrent: int
    predictedDensity: int
    riskLevel: ForecastRiskLevel


class CongestionForecastResponse(BaseModel):
    intersectionId: str
    generatedAtSimSec: int
    source: Literal["local", "backend"] = "backend"
    algorithm: str
    windowSamples: int
    currentQueue: int
    arrivalRatePerMin: float
    departureRatePerMin: float
    netFlowPerMin: float
    queueSlopePerMin: float
    averageWaitTime: int
    trend: QueueTrend
    riskLevel: ForecastRiskLevel
    confidence: float
    horizons: Dict[Literal["30", "60", "120"], HorizonPredictionModel]
    factors: List[PredictionFactorModel]
    summary: str


class CorridorPredictionRequestPayload(BaseModel):
    simulationSecond: int = Field(..., ge=0)
    intersections: List[PredictionRequestPayload] = Field(..., min_length=1)


class CorridorForecastResponse(BaseModel):
    simulationSecond: int
    source: Literal["local", "backend"] = "backend"
    totalCurrentQueue: int
    predictedTotalQueue30s: int
    predictedTotalQueue60s: int
    predictedTotalQueue120s: int
    corridorRiskLevel: ForecastRiskLevel
    averageConfidence: float
    highestRiskIntersectionId: Optional[str] = None
    nodeForecasts: Dict[str, CongestionForecastResponse]


def _clamp(val: float, low: float, high: float) -> float:
    return max(low, min(high, val))


def round_half_up(value: float, decimals: int = 0) -> float:
    """
    Deterministic half-toward-+infinity rounding matching JavaScript Math.round()
    semantics for both positive and negative values (including exact .5 ties).
    """
    scale = 10**decimals if decimals > 0 else 1
    scaled = float(value) * scale
    if not math.isfinite(scaled):
        return 0 if decimals == 0 else 0.0
    fl = math.floor(scaled)
    rounded_int = fl + 1 if (scaled - fl) >= 0.5 else fl
    if rounded_int == 0:
        return 0 if decimals == 0 else 0.0
    if decimals == 0:
        return int(rounded_int)
    return rounded_int / scale


def _round_half_up_int(value: float) -> int:
    return int(round_half_up(value, 0))


def _format_num(value: float) -> str:
    if value == 0:
        return "0"
    if value == int(value):
        return str(int(value))
    return str(value)


def _compute_ols_slope(values: List[int]) -> float:
    n = len(values)
    if n < 2:
        return 0.0
    mean_x = (n - 1) / 2.0
    mean_y = sum(values) / n
    num = sum((i - mean_x) * (v - mean_y) for i, v in enumerate(values))
    den = sum((i - mean_x) ** 2 for i in range(n))
    return num / den if den > 0 else 0.0


def _compute_ema(values: List[int], alpha: float) -> float:
    if not values:
        return 0.0
    ema = float(values[0])
    for v in values[1:]:
        ema = alpha * v + (1.0 - alpha) * ema
    return ema


def _horizon_damping(horizon_sec: int) -> float:
    kh = DAMPING_DECAY_K * horizon_sec
    return (1.0 - math.exp(-kh)) / kh if kh > 0 else 1.0


def classify_forecast_risk(
    queue_count: int,
    density_pct: int,
    max_wait_sec: int,
    net_growth_per_sec: float,
    horizon_sec: Optional[int] = None,
) -> ForecastRiskLevel:
    if queue_count >= 36 or density_pct >= 85 or max_wait_sec >= 55:
        return "CRITICAL"
    if (
        queue_count >= 22
        or density_pct >= 62
        or max_wait_sec >= 38
        or (net_growth_per_sec >= 0.2 and queue_count >= (18 if horizon_sec and horizon_sec >= 60 else 16))
    ):
        return "HIGH"
    if (
        queue_count >= 10
        or density_pct >= 35
        or max_wait_sec >= 22
        or (net_growth_per_sec >= 0.08 and queue_count >= 8)
    ):
        return "MEDIUM"
    return "LOW"


def _max_risk(levels: List[ForecastRiskLevel]) -> ForecastRiskLevel:
    highest: ForecastRiskLevel = "LOW"
    for lvl in levels:
        if RISK_ORDER[lvl] > RISK_ORDER[highest]:
            highest = lvl
    return highest


def compute_congestion_forecast(req: PredictionRequestPayload) -> CongestionForecastResponse:
    """
    Mirrors src/engine/predictionEngine.ts mathematically so online FastAPI predictions
    and in-browser offline fallback produce consistent, explainable 30/60/120s forecasts.
    """
    history = req.history
    n = len(history)
    arrival_series = [s.arrivals for s in history]
    departure_series = [s.departures for s in history]
    queue_series = [s.totalQueued for s in history]

    avg_arr = sum(arrival_series) / n if n > 0 else 0.0
    avg_dep = sum(departure_series) / n if n > 0 else 0.0

    ema_arr = _compute_ema(arrival_series, EMA_ALPHA) if n > 0 else 0.0
    ema_dep = _compute_ema(departure_series, EMA_ALPHA) if n > 0 else 0.0
    ema_net = ema_arr - ema_dep
    queue_slope = _compute_ols_slope(queue_series)

    recent_window = history[-min(6, n):] if n > 0 else []
    recent_arr = (
        sum(s.arrivals for s in recent_window) / len(recent_window) if recent_window else 0.0
    )
    baseline_arr = _compute_ema(arrival_series[:-6], EMA_ALPHA) if n > 6 else avg_arr
    surge_excess = (
        max(0.0, recent_arr - ema_arr)
        if len(recent_window) >= 3 and recent_arr > baseline_arr * 1.25
        else 0.0
    )

    if n >= 4:
        blended_rate = 0.55 * ema_net + 0.45 * queue_slope + 0.35 * surge_excess
    elif n > 0:
        warmup_weight = n / 4.0
        blended_rate = (0.5 * (avg_arr - avg_dep) + 0.5 * queue_slope) * warmup_weight
    else:
        blended_rate = 0.0

    blended_rate = _clamp(blended_rate, -1.5, 2.0)

    def build_horizon(horizon_sec: Literal[30, 60, 120]) -> HorizonPredictionModel:
        damping = _horizon_damping(horizon_sec)
        hint = (
            req.upstreamArrivingSoon * 0.5
            if horizon_sec == 30
            else req.upstreamArrivingSoon * 0.25 if horizon_sec == 60 else 0.0
        )
        raw_projected = req.currentQueue + blended_rate * horizon_sec * damping + hint
        predicted_q = int(_clamp(_round_half_up_int(raw_projected), 0, MAX_QUEUE_CAPACITY))
        delta = predicted_q - req.currentQueue
        predicted_density = int(_clamp(_round_half_up_int((predicted_q / 80.0) * 100.0), 0, 100))
        projected_wait = max(
            0,
            _round_half_up_int(req.maxWaitTime + (delta * 0.8 if delta > 0 else delta * 0.4)),
        )
        h_risk = classify_forecast_risk(
            predicted_q,
            max(req.maxDensity, predicted_density),
            projected_wait,
            blended_rate,
            horizon_sec,
        )
        return HorizonPredictionModel(
            horizonSec=horizon_sec,
            predictedQueue=predicted_q,
            deltaFromCurrent=delta,
            predictedDensity=predicted_density,
            riskLevel=h_risk,
        )

    h30 = build_horizon(30)
    h60 = build_horizon(60)
    h120 = build_horizon(120)

    delta_120 = h120.predictedQueue - req.currentQueue
    trend: QueueTrend = "STABLE"
    if blended_rate >= 0.04 or delta_120 >= 3:
        trend = "GROWING"
    elif blended_rate <= -0.04 or delta_120 <= -3:
        trend = "DECREASING"

    residual_sq_sum = 0.0
    residual_count = 0
    for i in range(1, n):
        step_delta = history[i].totalQueued - history[i - 1].totalQueued
        diff = step_delta - ema_net
        residual_sq_sum += diff * diff
        residual_count += 1

    residual_std = math.sqrt(residual_sq_sum / residual_count) if residual_count > 0 else 1.0
    history_coverage = _clamp(n / 20.0, 0.0, 1.0)
    stability_score = 1.0 / (1.0 + residual_std / 1.5)
    confidence = _clamp(round_half_up(0.30 + 0.40 * history_coverage + 0.25 * stability_score, 2), 0.25, 0.95)

    current_risk = classify_forecast_risk(
        req.currentQueue, req.maxDensity, req.maxWaitTime, blended_rate
    )
    risk_level = _max_risk([current_risk, h30.riskLevel, h60.riskLevel, h120.riskLevel])

    arrival_rate_min = float(round_half_up(ema_arr * 60.0, 1))
    departure_rate_min = float(round_half_up(ema_dep * 60.0, 1))
    net_flow_min = float(round_half_up(ema_net * 60.0, 1))
    queue_slope_min = float(round_half_up(queue_slope * 60.0, 1))

    arr_str = _format_num(arrival_rate_min)
    dep_str = _format_num(departure_rate_min)
    net_str = _format_num(net_flow_min)
    abs_net_str = _format_num(abs(net_flow_min))
    slope_str = _format_num(queue_slope_min)

    factors: List[PredictionFactorModel] = []
    if n < 5:
        factors.append(
            PredictionFactorModel(
                code="WARMUP_WINDOW",
                label="Telemetry Window Warming Up",
                impact="neutral",
                detail=f"Collected {n}s of rolling samples (target >= 20s for steady baseline).",
            )
        )

    if net_flow_min >= 1.5:
        factors.append(
            PredictionFactorModel(
                code="ARRIVAL_SURPLUS",
                label="Arrivals Exceed Departures",
                impact="increasing",
                detail=f"Inflow ({arr_str} veh/min) exceeds discharge ({dep_str} veh/min) by +{net_str} veh/min.",
            )
        )
    elif net_flow_min <= -1.5:
        factors.append(
            PredictionFactorModel(
                code="QUEUE_DRAINAGE",
                label="Discharge Exceeds Arrivals",
                impact="decreasing",
                detail=f"Outflow ({dep_str} veh/min) outpaces inflow ({arr_str} veh/min) by {abs_net_str} veh/min.",
            )
        )
    else:
        factors.append(
            PredictionFactorModel(
                code="FLOW_BALANCED",
                label="Balanced Arrival & Departure Flow",
                impact="neutral",
                detail=f"Inflow ({arr_str} veh/min) closely matches discharge ({dep_str} veh/min).",
            )
        )

    if surge_excess >= 0.08:
        recent_rate_min = float(round_half_up(recent_arr * 60.0, 1))
        factors.append(
            PredictionFactorModel(
                code="RECENT_SURGE",
                label="Short-Window Arrival Surge",
                impact="increasing",
                detail=f"Recent 6s arrival rate ({_format_num(recent_rate_min)} veh/min) is spiking above rolling baseline.",
            )
        )

    if abs(queue_slope_min) >= 1.8:
        factors.append(
            PredictionFactorModel(
                code="QUEUE_TREND_SLOPE",
                label="Sustained Queue Buildup" if queue_slope_min > 0 else "Sustained Queue Relief",
                impact="increasing" if queue_slope_min > 0 else "decreasing",
                detail=f"Rolling queue regression trend at {'+' if queue_slope_min > 0 else ''}{slope_str} veh/min.",
            )
        )

    if req.upstreamArrivingSoon >= 2:
        factors.append(
            PredictionFactorModel(
                code="UPSTREAM_PLATOON",
                label="Upstream Corridor Platoon Inbound",
                impact="increasing",
                detail=f"{req.upstreamArrivingSoon} corridor vehicles arriving within the detection window.",
            )
        )

    if req.maxDensity >= 65 or req.maxWaitTime >= 35:
        factors.append(
            PredictionFactorModel(
                code="SATURATION_PRESSURE",
                label="High Approach Density / Wait Pressure",
                impact="increasing",
                detail=f"Peak approach density {req.maxDensity}% and max wait {req.maxWaitTime}s amplify congestion risk.",
            )
        )

    summary = (
        f"{risk_level} congestion risk ({trend.lower()} trend): {req.currentQueue} queued now -> "
        f"{h30.predictedQueue} (30s), {h60.predictedQueue} (60s), {h120.predictedQueue} (120s) "
        f"at {_round_half_up_int(confidence * 100.0)}% confidence."
    )

    return CongestionForecastResponse(
        intersectionId=req.intersectionId,
        generatedAtSimSec=req.simulationSecond,
        source="backend",
        algorithm="Deterministic Rolling EMA + OLS Linear Queue Projection (No ML)",
        windowSamples=n,
        currentQueue=req.currentQueue,
        arrivalRatePerMin=arrival_rate_min,
        departureRatePerMin=departure_rate_min,
        netFlowPerMin=net_flow_min,
        queueSlopePerMin=queue_slope_min,
        averageWaitTime=req.averageWaitTime,
        trend=trend,
        riskLevel=risk_level,
        confidence=confidence,
        horizons={"30": h30, "60": h60, "120": h120},
        factors=factors,
        summary=summary,
    )


def compute_corridor_forecasts(req: CorridorPredictionRequestPayload) -> CorridorForecastResponse:
    node_forecasts: Dict[str, CongestionForecastResponse] = {}
    for node_req in req.intersections:
        node_forecasts[node_req.intersectionId] = compute_congestion_forecast(node_req)

    total_current = sum(f.currentQueue for f in node_forecasts.values())
    total_30 = sum(f.horizons["30"].predictedQueue for f in node_forecasts.values())
    total_60 = sum(f.horizons["60"].predictedQueue for f in node_forecasts.values())
    total_120 = sum(f.horizons["120"].predictedQueue for f in node_forecasts.values())

    corridor_risk = _max_risk([f.riskLevel for f in node_forecasts.values()])
    avg_conf = (
        float(round_half_up(sum(f.confidence for f in node_forecasts.values()) / len(node_forecasts), 2))
        if node_forecasts
        else 0.3
    )

    highest_node: Optional[str] = None
    best_key = (-1, -1)
    for node_id, forecast in node_forecasts.items():
        key = (RISK_ORDER[forecast.riskLevel], forecast.horizons["60"].predictedQueue)
        if key > best_key:
            best_key = key
            highest_node = node_id

    return CorridorForecastResponse(
        simulationSecond=req.simulationSecond,
        source="backend",
        totalCurrentQueue=total_current,
        predictedTotalQueue30s=total_30,
        predictedTotalQueue60s=total_60,
        predictedTotalQueue120s=total_120,
        corridorRiskLevel=corridor_risk,
        averageConfidence=avg_conf,
        highestRiskIntersectionId=highest_node,
        nodeForecasts=node_forecasts,
    )

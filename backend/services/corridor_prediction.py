import math
from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field, field_validator

try:
    from backend.services.prediction_engine import (
        EMA_ALPHA,
        MAX_QUEUE_CAPACITY,
        RISK_ORDER,
        ForecastRiskLevel,
        PredictionFactorModel,
        TelemetrySamplePayload,
        _clamp,
        _compute_ema,
        _compute_ols_slope,
        _horizon_damping,
        _max_risk,
        _round_half_up_int,
        classify_forecast_risk,
        round_half_up,
    )
except ImportError:
    from services.prediction_engine import (  # type: ignore[no-redef]
        EMA_ALPHA,
        MAX_QUEUE_CAPACITY,
        RISK_ORDER,
        ForecastRiskLevel,
        PredictionFactorModel,
        TelemetrySamplePayload,
        _clamp,
        _compute_ema,
        _compute_ols_slope,
        _horizon_damping,
        _max_risk,
        _round_half_up_int,
        classify_forecast_risk,
        round_half_up,
    )

SCHEMA_VERSION = "1.0.0"
MAX_TELEMETRY_STALE_AGE_SEC = 5
NOMINAL_CORRIDOR_QUEUE_SCALE = 80.0
MAX_RETAINED_PREDICTIONS = 32
MAX_SEEN_REQUEST_IDS = 100
MAX_RETAINED_REJECTIONS = 20
CORRIDOR_INTERSECTION_IDS = ("int-01", "int-02", "int-03")

STAGE_7_1_ALGORITHM = (
    "Deterministic Corridor Telemetry + Platoon + Spillback Multi-Horizon Predictor (No ML)"
)

CorridorCongestionTrend = Literal["increasing", "stable", "decreasing"]
TelemetryFreshnessStatus = Literal["fresh", "stale", "missing"]
SpillbackRiskLevel = Literal["NONE", "ELEVATED", "HIGH", "CRITICAL", "UNKNOWN"]
DownstreamCapacityStatus = Literal[
    "AVAILABLE", "CONSTRAINED", "RECOVERING", "SATURATED", "UNAVAILABLE"
]

SPILLBACK_ORDER: Dict[SpillbackRiskLevel, int] = {
    "NONE": 0,
    "UNKNOWN": 1,
    "ELEVATED": 2,
    "HIGH": 3,
    "CRITICAL": 4,
}


def _format_num(value: float) -> str:
    if value == 0:
        return "0"
    if value == int(value):
        return str(int(value))
    return str(value)


def _max_spillback_risk(levels: List[SpillbackRiskLevel]) -> SpillbackRiskLevel:
    highest: SpillbackRiskLevel = "NONE"
    for lvl in levels:
        if SPILLBACK_ORDER[lvl] > SPILLBACK_ORDER[highest]:
            highest = lvl
    return highest


def _escalate_congestion_for_spillback(
    base_risk: ForecastRiskLevel, spillback_risk: SpillbackRiskLevel
) -> ForecastRiskLevel:
    if spillback_risk == "CRITICAL":
        return _max_risk([base_risk, "HIGH"])
    if spillback_risk == "HIGH":
        return _max_risk([base_risk, "MEDIUM"])
    return base_risk


def classify_horizon_spillback_risk(
    predicted_density_pct: int,
    predicted_queue: int,
    downstream_occupancy_pct: int,
    effective_inbound_queue: int,
) -> SpillbackRiskLevel:
    if (
        predicted_density_pct >= 85
        or predicted_queue >= 68
        or (downstream_occupancy_pct >= 85 and predicted_queue >= 30)
    ):
        return "CRITICAL"
    if (
        predicted_density_pct >= 65
        or predicted_queue >= 48
        or downstream_occupancy_pct >= 75
    ):
        return "HIGH"
    if (
        predicted_density_pct >= 45
        or predicted_queue >= 26
        or (effective_inbound_queue >= 4 and predicted_queue >= 18)
    ):
        return "ELEVATED"
    return "NONE"


class AdvancedCorridorHorizonForecastModel(BaseModel):
    horizonSec: Literal[30, 60, 120]
    predictedQueueLength: int
    queueChangeFromCurrent: int
    predictedDensityPct: int
    predictedCongestionLevel: ForecastRiskLevel
    estimatedVehicleDemand: int
    estimatedDischargeCapacity: int
    predictedSpillbackRisk: SpillbackRiskLevel
    predictedWaitTimeSec: int


class AdvancedIntersectionPredictionModel(BaseModel):
    intersectionId: str
    generatedAtSimSec: int
    source: Literal["local", "backend"] = "backend"
    telemetryStatus: TelemetryFreshnessStatus
    telemetryAgeSec: Optional[int] = None
    windowSamples: int
    currentQueueLength: int
    currentDensityPct: int
    currentAverageWaitSec: int
    estimatedDemandPerMin: float
    estimatedDischargeCapacityPerMin: float
    congestionTrend: CorridorCongestionTrend
    predictedCongestionLevel: ForecastRiskLevel
    predictedSpillbackRisk: SpillbackRiskLevel
    predictedWaitTimeSec: int
    confidence: float
    inboundPlatoonVehicles: int
    downstreamOccupancyPct: int
    greenWaveBoostActive: bool
    spillbackThrottleActive: bool
    emergencyPreemptionActive: bool
    horizons: Dict[Literal["30", "60", "120"], AdvancedCorridorHorizonForecastModel]
    factors: List[PredictionFactorModel]
    summary: str


class AdvancedCorridorPredictionNodeInputModel(BaseModel):
    intersectionId: str = Field(..., min_length=1)
    simulationSecond: int = Field(..., ge=0)
    currentQueue: int = Field(..., ge=0)
    maxDensity: int = Field(..., ge=0, le=100)
    averageWaitTime: int = Field(..., ge=0)
    maxWaitTime: int = Field(..., ge=0)
    nsQueued: int = Field(0, ge=0)
    ewQueued: int = Field(0, ge=0)
    lastTelemetrySecond: Optional[int] = Field(None, ge=0)
    commAvailable: bool = True
    nodeTelemetryFresh: bool = True
    nodeTelemetryAgeSec: Optional[int] = Field(None, ge=0)
    inboundPlatoonVehicles: int = Field(0, ge=0)
    inboundTransitVehicles: int = Field(0, ge=0)
    upstreamQueueSlopePerSec: float = 0.0
    greenWaveActiveForNode: bool = False
    spillbackHoldActive: bool = False
    downstreamCapacityStatus: DownstreamCapacityStatus = "AVAILABLE"
    downstreamSpillbackRisk: SpillbackRiskLevel = "NONE"
    downstreamOccupancyPct: int = Field(0, ge=0, le=100)
    emergencyActive: bool = False
    history: List[TelemetrySamplePayload] = Field(default_factory=list, max_length=120)

    @field_validator("intersectionId")
    @classmethod
    def validate_node_id(cls, v: str) -> str:
        if v not in CORRIDOR_INTERSECTION_IDS:
            raise ValueError(f"Unknown corridor intersectionId '{v}'")
        return v


class AdvancedCorridorPredictionRequestModel(BaseModel):
    schemaVersion: str = Field(SCHEMA_VERSION)
    simulationEpoch: int = Field(..., ge=0)
    simulationSecond: int = Field(..., ge=0)
    strategyVersion: int = Field(0, ge=0)
    requestId: str = Field(..., min_length=1, max_length=96)
    intersections: List[AdvancedCorridorPredictionNodeInputModel] = Field(
        ..., min_length=1, max_length=6
    )

    @field_validator("schemaVersion")
    @classmethod
    def validate_schema(cls, v: str) -> str:
        if v != SCHEMA_VERSION:
            raise ValueError(f"Unsupported schemaVersion '{v}'. Expected '{SCHEMA_VERSION}'.")
        return v


class AdvancedCorridorPredictionResponseModel(BaseModel):
    schemaVersion: str = SCHEMA_VERSION
    simulationEpoch: int
    simulationSecond: int
    strategyVersion: int
    requestId: str
    authoritativeAuthority: Literal["advisory_only"] = "advisory_only"
    source: Literal["local", "backend"] = "backend"
    algorithm: str = STAGE_7_1_ALGORITHM
    staleNodeIds: List[str] = Field(default_factory=list)
    missingNodeIds: List[str] = Field(default_factory=list)
    rejectedReasons: List[str] = Field(default_factory=list)
    totalCurrentQueue: int
    predictedTotalQueue30s: int
    predictedTotalQueue60s: int
    predictedTotalQueue120s: int
    corridorCongestionLevel: ForecastRiskLevel
    corridorSpillbackRisk: SpillbackRiskLevel
    corridorTrend: CorridorCongestionTrend
    averageConfidence: float
    highestRiskIntersectionId: Optional[str] = None
    nodePredictions: Dict[str, AdvancedIntersectionPredictionModel]


def compute_advanced_intersection_prediction(
    inp: AdvancedCorridorPredictionNodeInputModel,
) -> AdvancedIntersectionPredictionModel:
    """
    Exact deterministic mirror of computeAdvancedIntersectionPrediction() in
    src/engine/corridorPrediction.ts. Strictly advisory; never mutates signals.
    """
    history = inp.history
    n = len(history)

    raw_age: Optional[int] = (
        max(0, inp.simulationSecond - inp.lastTelemetrySecond)
        if inp.lastTelemetrySecond is not None
        else None
    )
    effective_comm_age: Optional[int] = (
        max(0, inp.nodeTelemetryAgeSec) if inp.nodeTelemetryAgeSec is not None else raw_age
    )
    telemetry_age = effective_comm_age if effective_comm_age is not None else raw_age

    telemetry_missing = n == 0 or inp.lastTelemetrySecond is None
    telemetry_stale = (not telemetry_missing) and (
        (telemetry_age is not None and telemetry_age > MAX_TELEMETRY_STALE_AGE_SEC)
        or (not inp.commAvailable)
        or (not inp.nodeTelemetryFresh)
    )

    if telemetry_missing:
        telemetry_status: TelemetryFreshnessStatus = "missing"
        freshness_weight = 0.35
    elif telemetry_stale:
        telemetry_status = "stale"
        age_for_decay = telemetry_age if telemetry_age is not None else MAX_TELEMETRY_STALE_AGE_SEC
        freshness_weight = _clamp(
            1.0 - max(0, age_for_decay - MAX_TELEMETRY_STALE_AGE_SEC) / 20.0,
            0.35,
            0.85,
        )
    else:
        telemetry_status = "fresh"
        freshness_weight = 1.0

    arrival_series = [s.arrivals for s in history]
    departure_series = [s.departures for s in history]
    queue_series = [s.totalQueued for s in history]

    avg_arr = sum(arrival_series) / n if n > 0 else 0.0
    ema_arr = _compute_ema(arrival_series, EMA_ALPHA) if n > 0 else 0.0
    ema_dep = _compute_ema(departure_series, EMA_ALPHA) if n > 0 else 0.0
    ema_net = ema_arr - ema_dep
    queue_slope = _compute_ols_slope(queue_series)

    recent_window = history[-min(6, n) :] if n > 0 else []
    recent_arr = (
        sum(s.arrivals for s in recent_window) / len(recent_window) if recent_window else 0.0
    )
    baseline_arr = _compute_ema(arrival_series[:-6], EMA_ALPHA) if n > 6 else avg_arr
    surge_excess = (
        max(0.0, recent_arr - ema_arr)
        if len(recent_window) >= 3 and recent_arr > baseline_arr * 1.25
        else 0.0
    )

    observed_service_sec = (
        max(0.25, ema_dep) if n >= 4 and (ema_dep > 0.05 or inp.currentQueue >= 4) else 0.50
    )

    if (
        inp.spillbackHoldActive
        or inp.downstreamCapacityStatus == "SATURATED"
        or inp.downstreamSpillbackRisk == "CRITICAL"
        or inp.downstreamOccupancyPct >= 85
    ):
        downstream_throttle = 0.62
    elif (
        inp.downstreamCapacityStatus in ("RECOVERING", "CONSTRAINED")
        or inp.downstreamSpillbackRisk == "HIGH"
        or inp.downstreamOccupancyPct >= 65
    ):
        downstream_throttle = 0.78
    else:
        downstream_throttle = 1.0

    gw_boost = 1.08 if (inp.greenWaveActiveForNode and downstream_throttle == 1.0) else 1.0
    emg_factor = 0.92 if inp.emergencyActive else 1.0

    effective_discharge_sec = _clamp(
        observed_service_sec * downstream_throttle * gw_boost * emg_factor,
        0.15,
        1.25,
    )

    effective_inbound_queue = max(0, max(inp.inboundPlatoonVehicles, inp.inboundTransitVehicles))

    if n >= 4:
        local_demand_sec = ema_arr + 0.35 * surge_excess * freshness_weight
    elif n > 0:
        local_demand_sec = avg_arr
    else:
        local_demand_sec = 0.25

    warmup_factor = 1.0 if n >= 4 else (n / 4.0)
    raw_net_rate = (
        0.60 * (local_demand_sec - effective_discharge_sec) + 0.40 * queue_slope
    ) * warmup_factor
    if downstream_throttle <= 0.62 and raw_net_rate < 0.05:
        raw_net_rate += 0.12
    effective_net_rate = _clamp(raw_net_rate, -1.5, 2.2)

    upstream_spill_slope = max(0.0, float(inp.upstreamQueueSlopePerSec))
    backlog_penalty = (
        _round_half_up_int((1.0 - downstream_throttle) * 28.0)
        if downstream_throttle < 0.85
        else 0
    )

    def build_horizon(horizon_sec: Literal[30, 60, 120]) -> AdvancedCorridorHorizonForecastModel:
        damping = _horizon_damping(horizon_sec)
        platoon_weight = 0.55 if horizon_sec == 30 else (0.35 if horizon_sec == 60 else 0.15)
        inbound_demand_weight = 0.85 if horizon_sec == 30 else 1.0
        upstream_spill_weight = 0.05 if horizon_sec == 30 else (0.15 if horizon_sec == 60 else 0.25)

        raw_projected_q = (
            inp.currentQueue
            + effective_net_rate * horizon_sec * damping
            + effective_inbound_queue * platoon_weight
            + upstream_spill_slope * horizon_sec * upstream_spill_weight
        )
        predicted_q = int(_clamp(_round_half_up_int(raw_projected_q), 0, MAX_QUEUE_CAPACITY))
        delta = predicted_q - inp.currentQueue
        predicted_density = int(
            _clamp(_round_half_up_int((predicted_q / NOMINAL_CORRIDOR_QUEUE_SCALE) * 100.0), 0, 100)
        )

        est_demand = max(
            0,
            _round_half_up_int(
                local_demand_sec * horizon_sec * damping
                + effective_inbound_queue * inbound_demand_weight
                + upstream_spill_slope * 0.20 * horizon_sec
            ),
        )
        est_capacity = max(
            1,
            _round_half_up_int(effective_discharge_sec * horizon_sec * damping),
        )

        queue_wait_delta = delta * 0.95 if delta >= 0 else delta * 0.45
        predicted_wait = int(
            _clamp(
                _round_half_up_int(
                    inp.averageWaitTime
                    + queue_wait_delta * 0.75
                    + backlog_penalty * (horizon_sec / 120.0)
                ),
                0,
                240,
            )
        )

        pred_spillback = classify_horizon_spillback_risk(
            predicted_density, predicted_q, inp.downstreamOccupancyPct, effective_inbound_queue
        )
        raw_risk = classify_forecast_risk(
            predicted_q,
            max(inp.maxDensity, predicted_density),
            max(inp.maxWaitTime, predicted_wait),
            effective_net_rate,
            horizon_sec,
        )
        pred_cong = _escalate_congestion_for_spillback(raw_risk, pred_spillback)

        return AdvancedCorridorHorizonForecastModel(
            horizonSec=horizon_sec,
            predictedQueueLength=predicted_q,
            queueChangeFromCurrent=delta,
            predictedDensityPct=predicted_density,
            predictedCongestionLevel=pred_cong,
            estimatedVehicleDemand=est_demand,
            estimatedDischargeCapacity=est_capacity,
            predictedSpillbackRisk=pred_spillback,
            predictedWaitTimeSec=predicted_wait,
        )

    h30 = build_horizon(30)
    h60 = build_horizon(60)
    h120 = build_horizon(120)

    delta_120 = h120.predictedQueueLength - inp.currentQueue
    trend: CorridorCongestionTrend = "stable"
    if effective_net_rate >= 0.04 or delta_120 >= 3:
        trend = "increasing"
    elif effective_net_rate <= -0.04 or delta_120 <= -3:
        trend = "decreasing"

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
    raw_conf = (0.28 + 0.42 * history_coverage + 0.25 * stability_score) * freshness_weight
    confidence = (
        0.20 if telemetry_missing else _clamp(float(round_half_up(raw_conf, 2)), 0.15, 0.95)
    )

    current_base_risk = classify_forecast_risk(
        inp.currentQueue, inp.maxDensity, inp.maxWaitTime, effective_net_rate
    )
    overall_cong = _max_risk(
        [
            current_base_risk,
            h30.predictedCongestionLevel,
            h60.predictedCongestionLevel,
            h120.predictedCongestionLevel,
        ]
    )
    overall_spillback = _max_spillback_risk(
        [h30.predictedSpillbackRisk, h60.predictedSpillbackRisk, h120.predictedSpillbackRisk]
    )

    est_demand_min = float(
        round_half_up(
            (
                local_demand_sec
                + ((effective_inbound_queue / 30.0) * 0.55 if effective_inbound_queue > 0 else 0.0)
            )
            * 60.0,
            1,
        )
    )
    est_cap_min = float(round_half_up(effective_discharge_sec * 60.0, 1))

    factors: List[PredictionFactorModel] = []
    if telemetry_missing:
        factors.append(
            PredictionFactorModel(
                code="TELEMETRY_MISSING",
                label="Telemetry Missing — Cold-Start Baseline",
                impact="neutral",
                detail="No historical telemetry samples available; conservative fallback forecast active.",
            )
        )
    elif telemetry_stale:
        age_str = str(telemetry_age) if telemetry_age is not None else "?"
        factors.append(
            PredictionFactorModel(
                code="TELEMETRY_STALE",
                label="Stale Corridor Telemetry",
                impact="neutral",
                detail=f"Latest sample age ({age_str}s) or comm link degradation lowered confidence to {_round_half_up_int(confidence * 100.0)}%.",
            )
        )

    if 0 < n < 5:
        factors.append(
            PredictionFactorModel(
                code="WARMUP_WINDOW",
                label="Telemetry Window Warming Up",
                impact="neutral",
                detail=f"Collected {n}s of rolling telemetry (target >= 20s for steady baseline).",
            )
        )

    if downstream_throttle < 1.0:
        factors.append(
            PredictionFactorModel(
                code="DOWNSTREAM_SPILLBACK_THROTTLE",
                label="Downstream Spillback Resistance",
                impact="increasing",
                detail=f"Downstream status {inp.downstreamCapacityStatus} ({inp.downstreamOccupancyPct}% occupancy) reduces effective discharge to {_format_num(est_cap_min)} veh/min.",
            )
        )

    if effective_inbound_queue >= 2:
        factors.append(
            PredictionFactorModel(
                code="PLATOON_INBOUND_DEMAND",
                label="Inbound Corridor Platoons / Transit",
                impact="increasing",
                detail=f"{effective_inbound_queue} tracked corridor vehicles approaching within downstream horizon.",
            )
        )

    if surge_excess >= 0.08:
        factors.append(
            PredictionFactorModel(
                code="DEMAND_SPIKE",
                label="Short-Window Arrival Surge",
                impact="increasing",
                detail=f"Recent 6s arrival spike raises demand to {_format_num(est_demand_min)} veh/min.",
            )
        )

    if inp.greenWaveActiveForNode and downstream_throttle == 1.0:
        factors.append(
            PredictionFactorModel(
                code="GREEN_WAVE_PROGRESSION",
                label="Green-Wave Progression Active",
                impact="decreasing",
                detail=f"Coordinated green-wave window supports {_format_num(est_cap_min)} veh/min discharge.",
            )
        )

    if inp.emergencyActive:
        factors.append(
            PredictionFactorModel(
                code="EMERGENCY_PREEMPTION",
                label="Emergency Preemption Active",
                impact="neutral",
                detail="Stage 6 emergency priority shifts clearance capacity to the emergency axis.",
            )
        )

    if not factors:
        impact_dir: Literal["increasing", "decreasing", "neutral"] = (
            "decreasing"
            if trend == "decreasing"
            else ("increasing" if trend == "increasing" else "neutral")
        )
        factors.append(
            PredictionFactorModel(
                code="STEADY_CORRIDOR_FLOW",
                label="Balanced Corridor Demand & Capacity",
                impact=impact_dir,
                detail=f"Demand {_format_num(est_demand_min)} veh/min vs capacity {_format_num(est_cap_min)} veh/min.",
            )
        )

    summary = (
        f"{inp.intersectionId.upper()} {overall_cong} ({trend}): "
        f"Q {inp.currentQueue} -> {h30.predictedQueueLength} (30s), "
        f"{h60.predictedQueueLength} (60s), {h120.predictedQueueLength} (120s) | "
        f"Spillback {overall_spillback} | Conf {_round_half_up_int(confidence * 100.0)}%"
    )

    return AdvancedIntersectionPredictionModel(
        intersectionId=inp.intersectionId,
        generatedAtSimSec=inp.simulationSecond,
        source="backend",
        telemetryStatus=telemetry_status,
        telemetryAgeSec=telemetry_age,
        windowSamples=n,
        currentQueueLength=inp.currentQueue,
        currentDensityPct=inp.maxDensity,
        currentAverageWaitSec=inp.averageWaitTime,
        estimatedDemandPerMin=est_demand_min,
        estimatedDischargeCapacityPerMin=est_cap_min,
        congestionTrend=trend,
        predictedCongestionLevel=overall_cong,
        predictedSpillbackRisk=overall_spillback,
        predictedWaitTimeSec=h60.predictedWaitTimeSec,
        confidence=confidence,
        inboundPlatoonVehicles=effective_inbound_queue,
        downstreamOccupancyPct=inp.downstreamOccupancyPct,
        greenWaveBoostActive=bool(inp.greenWaveActiveForNode and downstream_throttle == 1.0),
        spillbackThrottleActive=downstream_throttle < 1.0,
        emergencyPreemptionActive=bool(inp.emergencyActive),
        horizons={"30": h30, "60": h60, "120": h120},
        factors=factors,
        summary=summary,
    )


class BackendCorridorPredictionService:
    """
    Bounded, epoch/strategy/requestId-validated Stage 7.1 backend corridor prediction service.
    Advisory only; never alters traffic signal control state.
    """

    def __init__(self) -> None:
        self.reset(epoch=0)

    def reset(self, epoch: int = 0) -> None:
        self.current_epoch: int = max(0, int(epoch))
        self.last_sim_second: int = -1
        self.last_strategy_version: int = 0
        self.last_request_id: str = "init"
        self.seen_request_ids: List[str] = []
        self.history_snapshots: List[AdvancedCorridorPredictionResponseModel] = []
        self.rejected_reasons: List[str] = []

    def _record_rejection(self, reason: str) -> None:
        self.rejected_reasons.insert(0, reason)
        if len(self.rejected_reasons) > MAX_RETAINED_REJECTIONS:
            self.rejected_reasons = self.rejected_reasons[:MAX_RETAINED_REJECTIONS]

    def _empty_fallback_response(
        self, req: Optional[AdvancedCorridorPredictionRequestModel], reason: str
    ) -> AdvancedCorridorPredictionResponseModel:
        return AdvancedCorridorPredictionResponseModel(
            schemaVersion=SCHEMA_VERSION,
            simulationEpoch=req.simulationEpoch if req else self.current_epoch,
            simulationSecond=max(0, self.last_sim_second),
            strategyVersion=self.last_strategy_version,
            requestId=req.requestId if req else self.last_request_id,
            authoritativeAuthority="advisory_only",
            source="backend",
            algorithm=STAGE_7_1_ALGORITHM,
            staleNodeIds=[],
            missingNodeIds=[],
            rejectedReasons=[reason],
            totalCurrentQueue=0,
            predictedTotalQueue30s=0,
            predictedTotalQueue60s=0,
            predictedTotalQueue120s=0,
            corridorCongestionLevel="LOW",
            corridorSpillbackRisk="NONE",
            corridorTrend="stable",
            averageConfidence=0.2,
            highestRiskIntersectionId=None,
            nodePredictions={},
        )

    def evaluate(
        self, req: AdvancedCorridorPredictionRequestModel
    ) -> AdvancedCorridorPredictionResponseModel:
        if req.simulationEpoch < self.current_epoch:
            raise ValueError(
                f"Stale simulationEpoch {req.simulationEpoch} < current epoch {self.current_epoch}"
            )
        if req.simulationEpoch > self.current_epoch:
            self.reset(epoch=req.simulationEpoch)

        if req.requestId in self.seen_request_ids:
            reason = f"DUPLICATE_PREDICTION_REQUEST:{req.requestId}"
            self._record_rejection(reason)
            if self.history_snapshots:
                return self.history_snapshots[0].model_copy(
                    update={"requestId": req.requestId, "rejectedReasons": [reason]}
                )
            return self._empty_fallback_response(req, reason)

        if req.strategyVersion < self.last_strategy_version:
            reason = f"STALE_STRATEGY_VERSION:{req.strategyVersion}<{self.last_strategy_version}"
            self._record_rejection(reason)
            if self.history_snapshots:
                return self.history_snapshots[0].model_copy(
                    update={"requestId": req.requestId, "rejectedReasons": [reason]}
                )
            return self._empty_fallback_response(req, reason)

        if self.last_sim_second >= 0 and req.simulationSecond < self.last_sim_second:
            reason = f"OUT_OF_ORDER_SIM_SECOND:{req.simulationSecond}<{self.last_sim_second}"
            self._record_rejection(reason)
            if self.history_snapshots:
                return self.history_snapshots[0].model_copy(
                    update={"requestId": req.requestId, "rejectedReasons": [reason]}
                )
            return self._empty_fallback_response(req, reason)

        self.seen_request_ids.append(req.requestId)
        if len(self.seen_request_ids) > MAX_SEEN_REQUEST_IDS:
            self.seen_request_ids = self.seen_request_ids[-MAX_SEEN_REQUEST_IDS:]

        node_predictions: Dict[str, AdvancedIntersectionPredictionModel] = {}
        stale_nodes: List[str] = []
        missing_nodes: List[str] = []
        batch_rejections: List[str] = []

        for node_inp in req.intersections:
            pred = compute_advanced_intersection_prediction(node_inp)
            node_predictions[node_inp.intersectionId] = pred
            if pred.telemetryStatus == "stale":
                stale_nodes.append(node_inp.intersectionId)
                r = f"STALE_TELEMETRY:{node_inp.intersectionId}"
                batch_rejections.append(r)
                self._record_rejection(r)
            elif pred.telemetryStatus == "missing":
                missing_nodes.append(node_inp.intersectionId)
                r = f"MISSING_TELEMETRY:{node_inp.intersectionId}"
                batch_rejections.append(r)
                self._record_rejection(r)

        preds = list(node_predictions.values())
        total_current = sum(p.currentQueueLength for p in preds)
        total_30 = sum(p.horizons["30"].predictedQueueLength for p in preds)
        total_60 = sum(p.horizons["60"].predictedQueueLength for p in preds)
        total_120 = sum(p.horizons["120"].predictedQueueLength for p in preds)

        corridor_cong = _max_risk([p.predictedCongestionLevel for p in preds]) if preds else "LOW"
        corridor_spill = (
            _max_spillback_risk([p.predictedSpillbackRisk for p in preds]) if preds else "NONE"
        )
        avg_conf = (
            float(round_half_up(sum(p.confidence for p in preds) / len(preds), 2))
            if preds
            else 0.2
        )

        net_delta_120 = total_120 - total_current
        corridor_trend: CorridorCongestionTrend = (
            "increasing"
            if net_delta_120 >= 6
            else ("decreasing" if net_delta_120 <= -6 else "stable")
        )

        highest_node: Optional[str] = None
        best_key = (-1, -1)
        for p in preds:
            key = (RISK_ORDER[p.predictedCongestionLevel], p.horizons["60"].predictedQueueLength)
            if key > best_key:
                best_key = key
                highest_node = p.intersectionId

        response = AdvancedCorridorPredictionResponseModel(
            schemaVersion=SCHEMA_VERSION,
            simulationEpoch=req.simulationEpoch,
            simulationSecond=req.simulationSecond,
            strategyVersion=req.strategyVersion,
            requestId=req.requestId,
            authoritativeAuthority="advisory_only",
            source="backend",
            algorithm=STAGE_7_1_ALGORITHM,
            staleNodeIds=stale_nodes,
            missingNodeIds=missing_nodes,
            rejectedReasons=batch_rejections,
            totalCurrentQueue=total_current,
            predictedTotalQueue30s=total_30,
            predictedTotalQueue60s=total_60,
            predictedTotalQueue120s=total_120,
            corridorCongestionLevel=corridor_cong,
            corridorSpillbackRisk=corridor_spill,
            corridorTrend=corridor_trend,
            averageConfidence=avg_conf,
            highestRiskIntersectionId=highest_node,
            nodePredictions=node_predictions,
        )

        self.last_sim_second = req.simulationSecond
        self.last_strategy_version = req.strategyVersion
        self.last_request_id = req.requestId
        self.history_snapshots.insert(0, response)
        if len(self.history_snapshots) > MAX_RETAINED_PREDICTIONS:
            self.history_snapshots = self.history_snapshots[:MAX_RETAINED_PREDICTIONS]

        return response

    def get_status_snapshot(self) -> Dict[str, object]:
        latest = self.history_snapshots[0] if self.history_snapshots else None
        return {
            "schemaVersion": SCHEMA_VERSION,
            "simulationEpoch": self.current_epoch,
            "simulationSecond": max(0, self.last_sim_second),
            "strategyVersion": self.last_strategy_version,
            "lastRequestId": self.last_request_id,
            "historyCount": len(self.history_snapshots),
            "rejectedReasons": list(self.rejected_reasons),
            "latestPrediction": latest.model_dump() if latest else None,
        }


DEFAULT_CORRIDOR_PREDICTOR = BackendCorridorPredictionService()

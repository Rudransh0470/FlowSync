from typing import Dict, List, Literal, Optional, Tuple
from pydantic import BaseModel, Field, field_validator

try:
    from backend.services.prediction_engine import (
        EMA_ALPHA,
        _clamp,
        _compute_ema,
        _compute_ols_slope,
        _round_half_up_int,
        round_half_up,
    )
    from backend.services.corridor_prediction import (
        SCHEMA_VERSION,
        AdvancedCorridorPredictionNodeInputModel,
        SpillbackRiskLevel,
    )
except ImportError:
    from services.prediction_engine import (  # type: ignore[no-redef]
        EMA_ALPHA,
        _clamp,
        _compute_ema,
        _compute_ols_slope,
        _round_half_up_int,
        round_half_up,
    )
    from services.corridor_prediction import (  # type: ignore[no-redef]
        SCHEMA_VERSION,
        AdvancedCorridorPredictionNodeInputModel,
        SpillbackRiskLevel,
    )

RESOLVE_HYSTERESIS_TICKS = 3
COOLDOWN_SEC = 10
STALE_EVENT_EXPIRY_SEC = 15
MAX_RECENT_HISTORY = 32
MAX_CORRIDOR_EVENTS = 16
MAX_COOLDOWN_ENTRIES = 64
MAX_SEEN_REQUEST_IDS = 100
MAX_RETAINED_REJECTIONS = 20

CORRIDOR_ADJACENCY: List[Tuple[str, str]] = [
    ("int-01", "int-02"),
    ("int-02", "int-03"),
]

AnomalyCategory = Literal[
    "TRAFFIC_SURGE",
    "ABNORMAL_QUEUE_GROWTH",
    "LOW_DISCHARGE_RATE",
    "UNEXPECTED_WAIT_TIME",
    "DENSITY_SPIKE",
    "SPILLBACK_RISK",
    "TELEMETRY_STALE",
    "COMMUNICATION_FAILURE",
    "UNEXPECTED_FLOW_DROP",
]
AnomalySeverity = Literal["LOW", "MEDIUM", "HIGH", "CRITICAL"]
AnomalyLifecycleStatus = Literal["DETECTED", "ACTIVE", "RESOLVING", "RESOLVED"]
CorridorAnomalyPattern = Literal[
    "CASCADE_SURGE_PROPAGATION",
    "UPSTREAM_SPILLBACK_BACKPRESSURE",
    "CORRIDOR_FLOW_COLLAPSE",
    "CORRIDOR_TELEMETRY_OUTAGE",
]
ArrivalRateLevel = Literal["light", "moderate", "rush_hour", "incident"]

SEVERITY_ORDER: Dict[AnomalySeverity, int] = {
    "LOW": 0,
    "MEDIUM": 1,
    "HIGH": 2,
    "CRITICAL": 3,
}

PROFILE_BASELINES: Dict[str, Dict[str, float]] = {
    "light": {"arrivalRateSec": 0.35, "waitBoostSec": 0, "densityBoostPct": 0, "minQueueGrowthTrigger": 10},
    "moderate": {"arrivalRateSec": 0.65, "waitBoostSec": 4, "densityBoostPct": 5, "minQueueGrowthTrigger": 10},
    "rush_hour": {"arrivalRateSec": 1.15, "waitBoostSec": 16, "densityBoostPct": 18, "minQueueGrowthTrigger": 18},
    "incident": {"arrivalRateSec": 1.35, "waitBoostSec": 18, "densityBoostPct": 20, "minQueueGrowthTrigger": 18},
}


def _format_num(value: float) -> str:
    if value == 0:
        return "0"
    if value == int(value):
        return str(int(value))
    return str(value)


def _max_severity(levels: List[AnomalySeverity]) -> AnomalySeverity:
    highest: AnomalySeverity = "LOW"
    for lvl in levels:
        if SEVERITY_ORDER[lvl] > SEVERITY_ORDER[highest]:
            highest = lvl
    return highest


def _map_ratio_to_severity(deviation: float, scale: float) -> AnomalySeverity:
    ratio = deviation / max(0.01, scale)
    if ratio >= 2.0:
        return "CRITICAL"
    if ratio >= 1.35:
        return "HIGH"
    if ratio >= 0.85:
        return "MEDIUM"
    return "LOW"


def _compute_stat_confidence(sample_count: int, ratio: float) -> float:
    coverage = _clamp(sample_count / 20.0, 0.0, 1.0)
    strength = _clamp(ratio / 2.2, 0.15, 1.0)
    return _clamp(float(round_half_up(0.35 + 0.35 * coverage + 0.25 * strength, 2)), 0.30, 0.96)


class DetectedTrafficAnomalyModel(BaseModel):
    anomalyId: str
    intersectionId: str
    category: AnomalyCategory
    severity: AnomalySeverity
    detectedAtSimSec: int
    lastUpdatedSimSec: int
    resolvedAtSimSec: Optional[int] = None
    measuredValue: float
    expectedValue: float
    deviationMagnitude: float
    unit: str
    confidence: float
    explanation: str
    lifecycleStatus: AnomalyLifecycleStatus
    consecutiveTicks: int
    cleanTicks: int
    suppressedDuplicates: int
    suppressedReason: Optional[str] = None


class CorridorCorrelatedAnomalyModel(BaseModel):
    corridorEventId: str
    pattern: CorridorAnomalyPattern
    severity: AnomalySeverity
    affectedIntersectionIds: List[str]
    relatedAnomalyIds: List[str]
    detectedAtSimSec: int
    confidence: float
    explanation: str


class AnomalyNodeEvaluationInputModel(BaseModel):
    nodeInput: AdvancedCorridorPredictionNodeInputModel
    arrivalRateLevel: ArrivalRateLevel = "moderate"
    activePhase: str = "NORTH_SOUTH_GREEN"
    phaseTimeElapsed: int = Field(0, ge=0)
    minGreenTime: int = Field(10, ge=1)
    predictedQueue60s: int = Field(0, ge=0)
    predictedSpillbackRisk: SpillbackRiskLevel = "NONE"


class AnomalyEvaluationRequestModel(BaseModel):
    schemaVersion: str = Field(SCHEMA_VERSION)
    simulationEpoch: int = Field(..., ge=0)
    simulationSecond: int = Field(..., ge=0)
    strategyVersion: int = Field(0, ge=0)
    requestId: str = Field(..., min_length=1, max_length=96)
    nodes: List[AnomalyNodeEvaluationInputModel] = Field(..., min_length=1, max_length=6)

    @field_validator("schemaVersion")
    @classmethod
    def validate_schema(cls, v: str) -> str:
        if v != SCHEMA_VERSION:
            raise ValueError(f"Unsupported schemaVersion '{v}'. Expected '{SCHEMA_VERSION}'.")
        return v


class CorridorAnomalySnapshotModel(BaseModel):
    schemaVersion: str = SCHEMA_VERSION
    simulationEpoch: int
    simulationSecond: int
    strategyVersion: int
    requestId: str
    authoritativeAuthority: Literal["advisory_only"] = "advisory_only"
    source: Literal["local", "backend"] = "backend"
    syncStatus: Literal["synced", "syncing", "offline", "fallback_local"] = "synced"
    lastBackendSyncSimSec: Optional[int] = None
    lastAcceptedRequestId: Optional[str] = None
    staleRejections: int = 0
    duplicateRejections: int = 0
    suppressedFalsePositivesCount: int = 0
    activeCount: int = 0
    severityDistribution: Dict[AnomalySeverity, int]
    activeAnomalies: List[DetectedTrafficAnomalyModel]
    recentHistory: List[DetectedTrafficAnomalyModel]
    corridorEvents: List[CorridorCorrelatedAnomalyModel]
    rejectedReasons: List[str] = Field(default_factory=list)
    lastError: Optional[str] = None


def evaluate_node_anomaly_signals(
    entry: AnomalyNodeEvaluationInputModel,
) -> Tuple[List[Dict[str, object]], int]:
    """
    Exact Python deterministic mirror of evaluateNodeAnomalySignals() in
    src/engine/anomalyDetector.ts.
    """
    inp = entry.nodeInput
    profile = PROFILE_BASELINES.get(entry.arrivalRateLevel, PROFILE_BASELINES["moderate"])
    history = inp.history
    n = len(history)
    sim_sec = inp.simulationSecond
    signals: List[Dict[str, object]] = []
    suppressed_count = 0

    platoon_exempt = inp.greenWaveActiveForNode and inp.inboundPlatoonVehicles >= 3
    spillback_managed = inp.spillbackHoldActive and inp.downstreamOccupancyPct < 88
    if inp.nodeTelemetryAgeSec is not None:
        raw_age: Optional[int] = inp.nodeTelemetryAgeSec
    elif inp.lastTelemetrySecond is not None:
        raw_age = max(0, sim_sec - inp.lastTelemetrySecond)
    else:
        raw_age = None

    if not inp.commAvailable and sim_sec >= 3:
        signals.append(
            {
                "intersectionId": inp.intersectionId,
                "category": "COMMUNICATION_FAILURE",
                "severity": "CRITICAL" if not inp.nodeTelemetryFresh else "HIGH",
                "measuredValue": 0.0,
                "expectedValue": 1.0,
                "deviationMagnitude": 1.0,
                "unit": "link",
                "confidence": 0.95,
                "explanation": f"Corridor communication link unavailable at {inp.intersectionId.upper()} (T+{sim_sec}s).",
            }
        )

    if sim_sec >= 6 and (inp.lastTelemetrySecond is None or (raw_age is not None and raw_age > 5)):
        measured_age = raw_age if raw_age is not None else sim_sec
        if measured_age >= 15 or inp.lastTelemetrySecond is None:
            sev: AnomalySeverity = "CRITICAL"
        elif measured_age >= 10:
            sev = "HIGH"
        else:
            sev = "MEDIUM"
        expl = (
            f"No rolling telemetry recorded for {inp.intersectionId.upper()} by T+{sim_sec}s."
            if inp.lastTelemetrySecond is None
            else f"Telemetry sample age ({measured_age}s) exceeds 5s freshness limit."
        )
        signals.append(
            {
                "intersectionId": inp.intersectionId,
                "category": "TELEMETRY_STALE",
                "severity": sev,
                "measuredValue": float(measured_age),
                "expectedValue": 5.0,
                "deviationMagnitude": float(max(1, measured_age - 5)),
                "unit": "s age",
                "confidence": 0.92,
                "explanation": expl,
            }
        )

    if n < 6:
        return signals, suppressed_count

    split_idx = max(2, n - 4)
    prior_hist = history[:split_idx]
    recent_hist = history[-min(4, n) :]

    baseline_arr = max(
        profile["arrivalRateSec"],
        _compute_ema([s.arrivals for s in prior_hist], EMA_ALPHA),
    )
    recent_arr = sum(s.arrivals for s in recent_hist) / len(recent_hist)

    baseline_dep = _compute_ema([s.departures for s in prior_hist], EMA_ALPHA)
    recent_dep = sum(s.departures for s in recent_hist) / len(recent_hist)

    prior_queue_ema = _compute_ema([s.totalQueued for s in prior_hist], EMA_ALPHA)
    recent_queue_slope = _compute_ols_slope([s.totalQueued for s in history[-min(6, n) :]])
    baseline_density = max(
        25.0 + profile["densityBoostPct"],
        _compute_ema([s.maxDensity for s in prior_hist], EMA_ALPHA),
    )

    surge_threshold = max(1.1, baseline_arr * 1.85 + 0.35)
    if recent_arr > surge_threshold:
        if inp.emergencyActive or (platoon_exempt and recent_arr <= baseline_arr * 2.4 + 0.8):
            suppressed_count += 1
        else:
            dev = float(round_half_up(recent_arr - baseline_arr, 2))
            sev = _map_ratio_to_severity(recent_arr - surge_threshold, max(0.4, baseline_arr * 0.6))
            meas_min = float(round_half_up(recent_arr * 60.0, 1))
            exp_min = float(round_half_up(baseline_arr * 60.0, 1))
            signals.append(
                {
                    "intersectionId": inp.intersectionId,
                    "category": "TRAFFIC_SURGE",
                    "severity": sev,
                    "measuredValue": meas_min,
                    "expectedValue": exp_min,
                    "deviationMagnitude": float(round_half_up(dev * 60.0, 1)),
                    "unit": "veh/min",
                    "confidence": _compute_stat_confidence(n, recent_arr / max(0.2, surge_threshold)),
                    "explanation": f"Recent arrival rate ({_format_num(meas_min)} veh/min) spiked above {entry.arrivalRateLevel} baseline ({_format_num(exp_min)} veh/min).",
                }
            )

    queue_delta = inp.currentQueue - prior_queue_ema
    if (recent_queue_slope >= 0.75 or queue_delta >= 8) and inp.currentQueue >= profile["minQueueGrowthTrigger"]:
        if inp.emergencyActive or inp.spillbackHoldActive or (platoon_exempt and inp.currentQueue < 22):
            suppressed_count += 1
        else:
            dev = float(round_half_up(max(recent_queue_slope * 10.0, queue_delta), 1))
            sev = _map_ratio_to_severity(max(recent_queue_slope - 0.5, queue_delta / 10.0), 0.75)
            signals.append(
                {
                    "intersectionId": inp.intersectionId,
                    "category": "ABNORMAL_QUEUE_GROWTH",
                    "severity": sev,
                    "measuredValue": float(inp.currentQueue),
                    "expectedValue": float(_round_half_up_int(prior_queue_ema)),
                    "deviationMagnitude": float(max(1, _round_half_up_int(queue_delta))),
                    "unit": "veh",
                    "confidence": _compute_stat_confidence(n, dev / 8.0),
                    "explanation": f"Queue grew abnormally to {inp.currentQueue} veh (baseline {_round_half_up_int(prior_queue_ema)} veh, slope +{_format_num(float(round_half_up(recent_queue_slope, 2)))} veh/s).",
                }
            )

    if inp.currentQueue >= 12 and baseline_dep >= 0.4 and recent_dep <= baseline_dep * 0.35 and recent_dep < 0.25:
        if inp.emergencyActive or inp.spillbackHoldActive:
            suppressed_count += 1
        else:
            dev_min = float(round_half_up((baseline_dep - recent_dep) * 60.0, 1))
            sev = _map_ratio_to_severity(baseline_dep - recent_dep, max(0.25, baseline_dep * 0.45))
            meas_min = float(round_half_up(recent_dep * 60.0, 1))
            exp_min = float(round_half_up(baseline_dep * 60.0, 1))
            signals.append(
                {
                    "intersectionId": inp.intersectionId,
                    "category": "LOW_DISCHARGE_RATE",
                    "severity": sev,
                    "measuredValue": meas_min,
                    "expectedValue": exp_min,
                    "deviationMagnitude": dev_min,
                    "unit": "veh/min",
                    "confidence": _compute_stat_confidence(n, (baseline_dep - recent_dep) / max(0.2, baseline_dep)),
                    "explanation": f"Discharge dropped to {_format_num(meas_min)} veh/min despite {inp.currentQueue} queued vehicles (expected {_format_num(exp_min)} veh/min).",
                }
            )

    expected_wait = max(18, int(20 + profile["waitBoostSec"]))
    if inp.maxWaitTime >= expected_wait + 16 or (inp.averageWaitTime >= expected_wait and inp.currentQueue >= 10):
        if inp.emergencyActive or inp.spillbackHoldActive:
            suppressed_count += 1
        else:
            measured_w = max(inp.maxWaitTime, inp.averageWaitTime)
            sev = _map_ratio_to_severity(measured_w - expected_wait, 18.0)
            signals.append(
                {
                    "intersectionId": inp.intersectionId,
                    "category": "UNEXPECTED_WAIT_TIME",
                    "severity": sev,
                    "measuredValue": float(measured_w),
                    "expectedValue": float(expected_wait),
                    "deviationMagnitude": float(max(1, measured_w - expected_wait)),
                    "unit": "s",
                    "confidence": _compute_stat_confidence(n, (measured_w - expected_wait) / 15.0),
                    "explanation": f"Peak waiting time ({measured_w}s) exceeded {entry.arrivalRateLevel} threshold ({expected_wait}s).",
                }
            )

    min_dens_trigger = 78 if entry.arrivalRateLevel in ("rush_hour", "incident") else 60
    dens_dev = inp.maxDensity - baseline_density
    if dens_dev >= 24 and inp.maxDensity >= min_dens_trigger:
        if (platoon_exempt and inp.maxDensity < 85) or (inp.emergencyActive and inp.maxDensity < 88):
            suppressed_count += 1
        else:
            sev = _map_ratio_to_severity(dens_dev, 22.0)
            signals.append(
                {
                    "intersectionId": inp.intersectionId,
                    "category": "DENSITY_SPIKE",
                    "severity": sev,
                    "measuredValue": float(inp.maxDensity),
                    "expectedValue": float(_round_half_up_int(baseline_density)),
                    "deviationMagnitude": float(_round_half_up_int(dens_dev)),
                    "unit": "%",
                    "confidence": _compute_stat_confidence(n, dens_dev / 25.0),
                    "explanation": f"Approach density spiked to {inp.maxDensity}% above expected {_round_half_up_int(baseline_density)}% baseline.",
                }
            )

    spillback_triggered = (
        inp.downstreamCapacityStatus == "SATURATED"
        or inp.downstreamSpillbackRisk == "CRITICAL"
        or inp.downstreamOccupancyPct >= 82
        or (entry.predictedSpillbackRisk == "CRITICAL" and inp.downstreamOccupancyPct >= 75)
    )
    if spillback_triggered:
        if spillback_managed or (inp.emergencyActive and inp.downstreamOccupancyPct < 90):
            suppressed_count += 1
        else:
            sev = (
                "CRITICAL"
                if (inp.downstreamOccupancyPct >= 90 or inp.downstreamSpillbackRisk == "CRITICAL")
                else "HIGH"
            )
            signals.append(
                {
                    "intersectionId": inp.intersectionId,
                    "category": "SPILLBACK_RISK",
                    "severity": sev,
                    "measuredValue": float(inp.downstreamOccupancyPct),
                    "expectedValue": 75.0,
                    "deviationMagnitude": float(max(1, inp.downstreamOccupancyPct - 75)),
                    "unit": "% occ",
                    "confidence": 0.9,
                    "explanation": f"Downstream link occupancy at {inp.downstreamOccupancyPct}% ({inp.downstreamCapacityStatus}) poses spillback blockage risk.",
                }
            )

    if (
        entry.arrivalRateLevel != "light"
        and baseline_arr >= 0.45
        and recent_arr <= baseline_arr * 0.25
        and recent_arr <= 0.15
        and recent_dep <= 0.25
        and inp.currentQueue >= 6
    ):
        if inp.emergencyActive or inp.spillbackHoldActive:
            suppressed_count += 1
        else:
            sev = _map_ratio_to_severity(baseline_arr - recent_arr, max(0.3, baseline_arr * 0.5))
            meas_flow = float(round_half_up((recent_arr + recent_dep) * 30.0, 1))
            exp_flow = float(round_half_up((baseline_arr + baseline_dep) * 30.0, 1))
            dev_flow = float(round_half_up(((baseline_arr + baseline_dep) - (recent_arr + recent_dep)) * 30.0, 1))
            in_m = _format_num(float(round_half_up(recent_arr * 60.0, 1)))
            out_m = _format_num(float(round_half_up(recent_dep * 60.0, 1)))
            signals.append(
                {
                    "intersectionId": inp.intersectionId,
                    "category": "UNEXPECTED_FLOW_DROP",
                    "severity": sev,
                    "measuredValue": meas_flow,
                    "expectedValue": exp_flow,
                    "deviationMagnitude": dev_flow,
                    "unit": "veh/min",
                    "confidence": _compute_stat_confidence(n, (baseline_arr - recent_arr) / max(0.2, baseline_arr)),
                    "explanation": f"Corridor flow collapsed unexpectedly (inflow {in_m}, outflow {out_m} veh/min) despite queued demand.",
                }
            )

    return signals, suppressed_count


def detect_correlated_corridor_events(
    active_anomalies: List[DetectedTrafficAnomalyModel], sim_sec: int
) -> List[CorridorCorrelatedAnomalyModel]:
    by_node: Dict[str, List[DetectedTrafficAnomalyModel]] = {}
    for a in active_anomalies:
        by_node.setdefault(a.intersectionId, []).append(a)

    events: List[CorridorCorrelatedAnomalyModel] = []

    def find_cat(node_id: str, cats: Tuple[str, ...]) -> Optional[DetectedTrafficAnomalyModel]:
        for item in by_node.get(node_id, []):
            if item.category in cats:
                return item
        return None

    for up_id, down_id in CORRIDOR_ADJACENCY:
        up_surge = find_cat(up_id, ("TRAFFIC_SURGE", "ABNORMAL_QUEUE_GROWTH"))
        down_growth = find_cat(down_id, ("ABNORMAL_QUEUE_GROWTH", "DENSITY_SPIKE", "SPILLBACK_RISK"))
        if up_surge and down_growth:
            events.append(
                CorridorCorrelatedAnomalyModel(
                    corridorEventId=f"cevt-cascade-{up_id}-{down_id}-{up_surge.detectedAtSimSec}",
                    pattern="CASCADE_SURGE_PROPAGATION",
                    severity=_max_severity([up_surge.severity, down_growth.severity]),
                    affectedIntersectionIds=[up_id, down_id],
                    relatedAnomalyIds=[up_surge.anomalyId, down_growth.anomalyId],
                    detectedAtSimSec=min(up_surge.detectedAtSimSec, down_growth.detectedAtSimSec),
                    confidence=float(round_half_up(min(up_surge.confidence, down_growth.confidence), 2)),
                    explanation=f"Upstream {up_surge.category} at {up_id.upper()} correlates with downstream {down_growth.category} at {down_id.upper()}.",
                )
            )

        down_spill = find_cat(down_id, ("SPILLBACK_RISK", "LOW_DISCHARGE_RATE"))
        up_back = find_cat(up_id, ("ABNORMAL_QUEUE_GROWTH", "UNEXPECTED_WAIT_TIME", "LOW_DISCHARGE_RATE"))
        if down_spill and up_back:
            events.append(
                CorridorCorrelatedAnomalyModel(
                    corridorEventId=f"cevt-backpressure-{up_id}-{down_id}-{down_spill.detectedAtSimSec}",
                    pattern="UPSTREAM_SPILLBACK_BACKPRESSURE",
                    severity=_max_severity([down_spill.severity, up_back.severity]),
                    affectedIntersectionIds=[down_id, up_id],
                    relatedAnomalyIds=[down_spill.anomalyId, up_back.anomalyId],
                    detectedAtSimSec=min(down_spill.detectedAtSimSec, up_back.detectedAtSimSec),
                    confidence=float(round_half_up((down_spill.confidence + up_back.confidence) / 2.0, 2)),
                    explanation=f"Downstream {down_spill.category} at {down_id.upper()} is propagating congestion back into {up_id.upper()}.",
                )
            )

    flow_drops = [a for a in active_anomalies if a.category in ("UNEXPECTED_FLOW_DROP", "LOW_DISCHARGE_RATE")]
    flow_nodes = sorted({a.intersectionId for a in flow_drops})
    if len(flow_nodes) >= 2:
        events.append(
            CorridorCorrelatedAnomalyModel(
                corridorEventId=f"cevt-flow-collapse-{flow_drops[0].detectedAtSimSec}",
                pattern="CORRIDOR_FLOW_COLLAPSE",
                severity=_max_severity([a.severity for a in flow_drops]),
                affectedIntersectionIds=flow_nodes,
                relatedAnomalyIds=[a.anomalyId for a in flow_drops],
                detectedAtSimSec=min(a.detectedAtSimSec for a in flow_drops),
                confidence=float(round_half_up(sum(a.confidence for a in flow_drops) / len(flow_drops), 2)),
                explanation=f"Synchronized throughput collapse detected across {len(flow_nodes)} intersections ({', '.join(flow_nodes)}).",
            )
        )

    outage_anoms = [a for a in active_anomalies if a.category in ("COMMUNICATION_FAILURE", "TELEMETRY_STALE")]
    outage_nodes = sorted({a.intersectionId for a in outage_anoms})
    if len(outage_nodes) >= 2:
        events.append(
            CorridorCorrelatedAnomalyModel(
                corridorEventId=f"cevt-telemetry-outage-{outage_anoms[0].detectedAtSimSec}",
                pattern="CORRIDOR_TELEMETRY_OUTAGE",
                severity=_max_severity([a.severity for a in outage_anoms]),
                affectedIntersectionIds=outage_nodes,
                relatedAnomalyIds=[a.anomalyId for a in outage_anoms],
                detectedAtSimSec=min(a.detectedAtSimSec for a in outage_anoms),
                confidence=0.92,
                explanation=f"Corridor visibility degraded at {', '.join(outage_nodes)} (T+{sim_sec}s).",
            )
        )

    events.sort(key=lambda e: (-SEVERITY_ORDER[e.severity], e.corridorEventId))
    return events[:MAX_CORRIDOR_EVENTS]


class BackendAnomalyDetectionService:
    """
    Bounded, epoch/strategy/requestId-validated FastAPI mirror of FlowSync Stage 7.2
    anomaly detection. Advisory only; never modifies traffic signal timing.
    """

    def __init__(self) -> None:
        self.reset(epoch=0)

    def reset(self, epoch: int = 0) -> None:
        self.current_epoch: int = max(0, int(epoch))
        self.last_sim_second: int = -1
        self.last_strategy_version: int = 0
        self.last_request_id: str = "init"
        self.seen_request_ids: List[str] = []
        self.active_by_key: Dict[str, DetectedTrafficAnomalyModel] = {}
        self.recent_history: List[DetectedTrafficAnomalyModel] = []
        self.cooldown_until_by_key: Dict[str, int] = {}
        self.occurrence_counter_by_key: Dict[str, int] = {}
        self.suppressed_fp_count: int = 0
        self.stale_rejections: int = 0
        self.duplicate_rejections: int = 0
        self.latest_corridor_events: List[CorridorCorrelatedAnomalyModel] = []
        self.rejected_reasons: List[str] = []

    def _record_rejection(self, reason: str) -> None:
        self.rejected_reasons.insert(0, reason)
        if len(self.rejected_reasons) > MAX_RETAINED_REJECTIONS:
            self.rejected_reasons = self.rejected_reasons[:MAX_RETAINED_REJECTIONS]

    def _archive_resolved(
        self, item: DetectedTrafficAnomalyModel, sim_sec: int, suffix: Optional[str] = None
    ) -> None:
        expl = f"{item.explanation} [{suffix}]" if suffix else item.explanation
        resolved = item.model_copy(
            update={
                "lifecycleStatus": "RESOLVED",
                "resolvedAtSimSec": sim_sec,
                "lastUpdatedSimSec": sim_sec,
                "explanation": expl,
            }
        )
        self.recent_history.insert(0, resolved)
        if len(self.recent_history) > MAX_RECENT_HISTORY:
            self.recent_history = self.recent_history[:MAX_RECENT_HISTORY]
        key = f"{item.intersectionId}::{item.category}"
        self.cooldown_until_by_key[key] = sim_sec + COOLDOWN_SEC
        if len(self.cooldown_until_by_key) > MAX_COOLDOWN_ENTRIES:
            for k in list(self.cooldown_until_by_key.keys()):
                if self.cooldown_until_by_key[k] <= sim_sec or len(self.cooldown_until_by_key) > MAX_COOLDOWN_ENTRIES:
                    self.cooldown_until_by_key.pop(k, None)

    def get_status_snapshot(
        self,
        request_id: Optional[str] = None,
        batch_rejections: Optional[List[str]] = None,
    ) -> CorridorAnomalySnapshotModel:
        active_list = sorted(
            list(self.active_by_key.values()),
            key=lambda a: (-SEVERITY_ORDER[a.severity], a.detectedAtSimSec, a.anomalyId),
        )
        dist: Dict[AnomalySeverity, int] = {"LOW": 0, "MEDIUM": 0, "HIGH": 0, "CRITICAL": 0}
        for a in active_list:
            dist[a.severity] += 1

        sim_sec = max(0, self.last_sim_second)
        return CorridorAnomalySnapshotModel(
            schemaVersion=SCHEMA_VERSION,
            simulationEpoch=self.current_epoch,
            simulationSecond=sim_sec,
            strategyVersion=self.last_strategy_version,
            requestId=request_id or self.last_request_id,
            authoritativeAuthority="advisory_only",
            source="backend",
            syncStatus="synced",
            lastBackendSyncSimSec=sim_sec if self.last_sim_second >= 0 else None,
            lastAcceptedRequestId=self.last_request_id if self.last_sim_second >= 0 else None,
            staleRejections=self.stale_rejections,
            duplicateRejections=self.duplicate_rejections,
            suppressedFalsePositivesCount=self.suppressed_fp_count,
            activeCount=len(active_list),
            severityDistribution=dist,
            activeAnomalies=active_list,
            recentHistory=list(self.recent_history),
            corridorEvents=list(self.latest_corridor_events),
            rejectedReasons=batch_rejections if batch_rejections is not None else list(self.rejected_reasons),
            lastError=None,
        )

    def evaluate(self, req: AnomalyEvaluationRequestModel) -> CorridorAnomalySnapshotModel:
        if req.simulationEpoch < self.current_epoch:
            raise ValueError(
                f"Stale simulationEpoch {req.simulationEpoch} < current epoch {self.current_epoch}"
            )
        if req.simulationEpoch > self.current_epoch:
            self.reset(epoch=req.simulationEpoch)

        if req.requestId in self.seen_request_ids:
            self.duplicate_rejections += 1
            reason = f"DUPLICATE_ANOMALY_REQUEST:{req.requestId}"
            self._record_rejection(reason)
            return self.get_status_snapshot(request_id=req.requestId, batch_rejections=[reason])

        if req.strategyVersion < self.last_strategy_version:
            self.stale_rejections += 1
            reason = f"STALE_STRATEGY_VERSION:{req.strategyVersion}<{self.last_strategy_version}"
            self._record_rejection(reason)
            return self.get_status_snapshot(request_id=req.requestId, batch_rejections=[reason])

        if self.last_sim_second >= 0 and req.simulationSecond < self.last_sim_second:
            self.stale_rejections += 1
            reason = f"OUT_OF_ORDER_SIM_SECOND:{req.simulationSecond}<{self.last_sim_second}"
            self._record_rejection(reason)
            return self.get_status_snapshot(request_id=req.requestId, batch_rejections=[reason])

        self.seen_request_ids.append(req.requestId)
        if len(self.seen_request_ids) > MAX_SEEN_REQUEST_IDS:
            self.seen_request_ids = self.seen_request_ids[-MAX_SEEN_REQUEST_IDS:]

        sim_sec = req.simulationSecond
        triggered: Dict[str, Dict[str, object]] = {}
        batch_rejections: List[str] = []

        for entry in req.nodes:
            sigs, sup_cnt = evaluate_node_anomaly_signals(entry)
            self.suppressed_fp_count += sup_cnt
            for sig in sigs:
                key = f"{sig['intersectionId']}::{sig['category']}"
                triggered[key] = sig

        for key, open_item in list(self.active_by_key.items()):
            if sim_sec - open_item.lastUpdatedSimSec > STALE_EVENT_EXPIRY_SEC:
                self.active_by_key.pop(key, None)
                self._archive_resolved(open_item, sim_sec, "Expired stale")
                r = f"EXPIRED_STALE_ANOMALY:{open_item.anomalyId}"
                batch_rejections.append(r)
                self._record_rejection(r)

        for key, existing in list(self.active_by_key.items()):
            sig = triggered.pop(key, None)
            if sig is not None:
                next_consec = existing.consecutiveTicks + 1
                self.active_by_key[key] = existing.model_copy(
                    update={
                        "severity": _max_severity([existing.severity, sig["severity"]]),  # type: ignore[list-item]
                        "lastUpdatedSimSec": sim_sec,
                        "measuredValue": sig["measuredValue"],
                        "expectedValue": sig["expectedValue"],
                        "deviationMagnitude": sig["deviationMagnitude"],
                        "confidence": sig["confidence"],
                        "explanation": sig["explanation"],
                        "lifecycleStatus": "ACTIVE" if next_consec >= 2 else existing.lifecycleStatus,
                        "consecutiveTicks": next_consec,
                        "cleanTicks": 0,
                        "suppressedDuplicates": existing.suppressedDuplicates + 1,
                    }
                )
            else:
                next_clean = existing.cleanTicks + 1
                if next_clean >= RESOLVE_HYSTERESIS_TICKS:
                    self.active_by_key.pop(key, None)
                    self._archive_resolved(existing, sim_sec)
                else:
                    self.active_by_key[key] = existing.model_copy(
                        update={
                            "lastUpdatedSimSec": sim_sec,
                            "lifecycleStatus": "RESOLVING",
                            "cleanTicks": next_clean,
                        }
                    )

        for key, sig in triggered.items():
            cooldown_until = self.cooldown_until_by_key.get(key, -1)
            if sim_sec < cooldown_until:
                self.suppressed_fp_count += 1
                continue
            occ = self.occurrence_counter_by_key.get(key, 0) + 1
            self.occurrence_counter_by_key[key] = occ
            cat_str = str(sig["category"]).lower()
            anom_id = f"anom-e{self.current_epoch}-{sig['intersectionId']}-{cat_str}-c{occ}"
            self.active_by_key[key] = DetectedTrafficAnomalyModel(
                anomalyId=anom_id,
                intersectionId=str(sig["intersectionId"]),
                category=sig["category"],  # type: ignore[arg-type]
                severity=sig["severity"],  # type: ignore[arg-type]
                detectedAtSimSec=sim_sec,
                lastUpdatedSimSec=sim_sec,
                resolvedAtSimSec=None,
                measuredValue=float(sig["measuredValue"]),  # type: ignore[arg-type]
                expectedValue=float(sig["expectedValue"]),  # type: ignore[arg-type]
                deviationMagnitude=float(sig["deviationMagnitude"]),  # type: ignore[arg-type]
                unit=str(sig["unit"]),
                confidence=float(sig["confidence"]),  # type: ignore[arg-type]
                explanation=str(sig["explanation"]),
                lifecycleStatus="DETECTED",
                consecutiveTicks=1,
                cleanTicks=0,
                suppressedDuplicates=0,
            )

        active_sorted = sorted(
            list(self.active_by_key.values()),
            key=lambda a: (-SEVERITY_ORDER[a.severity], a.detectedAtSimSec, a.anomalyId),
        )
        self.latest_corridor_events = detect_correlated_corridor_events(active_sorted, sim_sec)
        self.last_sim_second = sim_sec
        self.last_strategy_version = req.strategyVersion
        self.last_request_id = req.requestId

        return self.get_status_snapshot(request_id=req.requestId, batch_rejections=batch_rejections)


DEFAULT_ANOMALY_SERVICE = BackendAnomalyDetectionService()

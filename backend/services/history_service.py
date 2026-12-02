import math
from typing import Dict, List, Literal, Optional, Set, Tuple
from pydantic import BaseModel, Field, field_validator

try:
    from backend.services.prediction_engine import round_half_up
    from backend.services.safety_validator import VALID_SIGNAL_PHASES
    from backend.services.corridor_prediction import CORRIDOR_INTERSECTION_IDS, SCHEMA_VERSION
except ImportError:
    from services.prediction_engine import round_half_up  # type: ignore[no-redef]
    from services.safety_validator import VALID_SIGNAL_PHASES  # type: ignore[no-redef]
    from services.corridor_prediction import (  # type: ignore[no-redef]
        CORRIDOR_INTERSECTION_IDS,
        SCHEMA_VERSION,
    )

DEFAULT_COLLECTION_INTERVAL_SEC = 5
MAX_EPOCHS_RETAINED = 4
MAX_RECORDS_PER_EPOCH = 540
MAX_EVENTS_PER_EPOCH = 48
MAX_SEEN_REQUEST_IDS = 100
MAX_RETAINED_REJECTIONS = 20

CongestionStatus = Literal["LOW", "MODERATE", "HIGH", "CRITICAL"]
OptimizationStrategy = Literal["fixed", "webster", "predictive"]
HistoricalTimeWindowSec = Literal[60, 300, 900]


def _round_1(val: float) -> float:
    return float(round_half_up(val, 1))


def _window_label(start_sec: int, end_sec: int) -> str:
    return f"T+{start_sec}s..{end_sec}s"


class HistoricalRecordModel(BaseModel):
    recordId: str = Field(..., min_length=1, max_length=96)
    schemaVersion: str = Field(SCHEMA_VERSION)
    simulationEpoch: int = Field(..., ge=0)
    simulationSecond: int = Field(..., ge=0)
    wallTimestampMs: int = Field(..., ge=0)
    intersectionId: str = Field(..., min_length=1)
    nsVehicles: int = Field(..., ge=0)
    ewVehicles: int = Field(..., ge=0)
    totalQueueLength: int = Field(..., ge=0)
    averageWaitTimeSec: int = Field(..., ge=0)
    trafficDensityPct: int = Field(..., ge=0, le=100)
    vehicleThroughputInterval: int = Field(..., ge=0)
    cumulativeVehiclesServed: int = Field(..., ge=0)
    congestionLevel: CongestionStatus
    signalPhase: str
    phaseTimeElapsed: int = Field(..., ge=0)
    greenDurationScheduled: int = Field(..., ge=1)
    emergencyEventCount: int = Field(0, ge=0)
    spillbackEventCount: int = Field(0, ge=0)
    anomalyCount: int = Field(0, ge=0)
    optimizationStrategy: OptimizationStrategy

    @field_validator("schemaVersion")
    @classmethod
    def validate_schema(cls, v: str) -> str:
        if v != SCHEMA_VERSION:
            raise ValueError(f"Unsupported schemaVersion '{v}'. Expected '{SCHEMA_VERSION}'.")
        return v

    @field_validator("intersectionId")
    @classmethod
    def validate_node_id(cls, v: str) -> str:
        if v not in CORRIDOR_INTERSECTION_IDS:
            raise ValueError(f"Unknown corridor intersectionId '{v}'")
        return v

    @field_validator("signalPhase")
    @classmethod
    def validate_phase(cls, v: str) -> str:
        if v not in VALID_SIGNAL_PHASES:
            raise ValueError(f"Invalid signalPhase '{v}'")
        return v


class HistoricalEventTimelineEntryModel(BaseModel):
    eventId: str = Field(..., min_length=1, max_length=96)
    simulationEpoch: int = Field(..., ge=0)
    simulationSecond: int = Field(..., ge=0)
    intersectionId: str = Field(..., min_length=1)
    eventType: Literal["EMERGENCY", "SPILLBACK", "ANOMALY"]
    severity: Literal["LOW", "MEDIUM", "HIGH", "CRITICAL"]
    title: str
    detail: str

    @field_validator("intersectionId")
    @classmethod
    def validate_event_node(cls, v: str) -> str:
        if v not in CORRIDOR_INTERSECTION_IDS:
            raise ValueError(f"Unknown corridor intersectionId '{v}'")
        return v


class HistoricalRecordBatchRequestModel(BaseModel):
    schemaVersion: str = Field(SCHEMA_VERSION)
    simulationEpoch: int = Field(..., ge=0)
    simulationSecond: int = Field(..., ge=0)
    requestId: str = Field(..., min_length=1, max_length=96)
    records: List[HistoricalRecordModel] = Field(..., min_length=1, max_length=36)
    events: List[HistoricalEventTimelineEntryModel] = Field(default_factory=list, max_length=36)

    @field_validator("schemaVersion")
    @classmethod
    def validate_req_schema(cls, v: str) -> str:
        if v != SCHEMA_VERSION:
            raise ValueError(f"Unsupported schemaVersion '{v}'. Expected '{SCHEMA_VERSION}'.")
        return v


class HistoricalQueryRequestModel(BaseModel):
    simulationEpoch: Optional[int] = Field(None, ge=0)
    intersectionId: Literal["all", "int-01", "int-02", "int-03"] = "all"
    windowSec: HistoricalTimeWindowSec = 60
    startSimSec: Optional[int] = Field(None, ge=0)
    endSimSec: Optional[int] = Field(None, ge=0)


class HistoricalTrendBucketModel(BaseModel):
    bucketIndex: int
    windowSec: HistoricalTimeWindowSec
    windowStartSimSec: int
    windowEndSimSec: int
    label: str
    sampleCount: int
    avgQueueLength: float
    avgWaitTimeSec: float
    avgDensityPct: float
    totalThroughput: int
    congestionFrequencyPct: float
    peakQueueLength: int
    emergencyEvents: int
    spillbackEvents: int
    anomalyEvents: int


class IntersectionHistoricalComparisonModel(BaseModel):
    intersectionId: str
    recordCount: int
    avgWaitTimeSec: float
    avgQueueLength: float
    totalThroughput: int
    congestionFrequencyPct: float
    emergencyEventCount: int
    spillbackEventCount: int
    anomalyEventCount: int
    maxDensityPct: int


class PeakTrafficAnalysisModel(BaseModel):
    highestCongestionWindow: Optional[str] = None
    highestCongestionPct: float
    highestAvgQueueWindow: Optional[str] = None
    highestAvgQueueLength: float
    highestWaitWindow: Optional[str] = None
    highestAvgWaitSec: float
    peakTrafficIntersectionId: Optional[str] = None
    unusualIncreaseWindows: List[str] = Field(default_factory=list)


class StrategyHistoricalComparisonModel(BaseModel):
    strategy: OptimizationStrategy
    recordCount: int
    distinctSimSeconds: int
    sufficientData: bool
    avgQueueLength: Optional[float] = None
    avgWaitTimeSec: Optional[float] = None
    totalThroughput: int
    congestionFrequencyPct: Optional[float] = None


class HistoricalSummaryReportModel(BaseModel):
    simulationEpoch: int
    windowSec: HistoricalTimeWindowSec
    intersectionFilter: str
    totalRecordsCollected: int
    recordsPerIntersection: Dict[str, int]
    totalVehiclesServed: int
    overallAvgWaitSec: float
    overallAvgQueueLength: float
    totalCongestionIncidents: int
    mostCongestedIntersectionId: Optional[str] = None
    longestWaitWindowLabel: Optional[str] = None
    highestThroughputIntersectionId: Optional[str] = None
    congestionDirection: Literal["increasing", "decreasing", "stable", "insufficient_data"]
    comparableStrategiesCount: int
    strategyComparisonNote: str
    summarySentences: List[str]


class HistoricalAnalyticsSnapshotModel(BaseModel):
    schemaVersion: str = SCHEMA_VERSION
    simulationEpoch: int
    simulationSecond: int
    authoritativeAuthority: Literal["analytics_read_only"] = "analytics_read_only"
    source: Literal["local", "backend"] = "backend"
    syncStatus: Literal["synced", "syncing", "offline", "fallback_local"] = "synced"
    lastBackendSyncSimSec: Optional[int] = None
    lastAcceptedRequestId: Optional[str] = None
    staleRejections: int = 0
    duplicateRejections: int = 0
    retainedRecordsCount: int = 0
    retainedEpochs: List[int] = Field(default_factory=list)
    collectionIntervalSec: int = DEFAULT_COLLECTION_INTERVAL_SEC
    filteredRecordsCount: int = 0
    trends: List[HistoricalTrendBucketModel] = Field(default_factory=list)
    comparisons: List[IntersectionHistoricalComparisonModel] = Field(default_factory=list)
    peakAnalysis: PeakTrafficAnalysisModel
    strategyHistory: List[StrategyHistoricalComparisonModel] = Field(default_factory=list)
    eventTimeline: List[HistoricalEventTimelineEntryModel] = Field(default_factory=list)
    summary: HistoricalSummaryReportModel
    lastError: Optional[str] = None


class HistoricalIngestionResponseModel(BaseModel):
    schemaVersion: str = SCHEMA_VERSION
    authoritativeAuthority: Literal["analytics_read_only"] = "analytics_read_only"
    acceptedRecords: int
    duplicateRejections: int
    staleRejections: int
    rejectedReasons: List[str] = Field(default_factory=list)
    snapshot: HistoricalAnalyticsSnapshotModel


class HistoricalComparisonResponseModel(BaseModel):
    schemaVersion: str = SCHEMA_VERSION
    simulationEpoch: int
    windowSec: HistoricalTimeWindowSec
    authoritativeAuthority: Literal["analytics_read_only"] = "analytics_read_only"
    comparisons: List[IntersectionHistoricalComparisonModel]
    peakAnalysis: PeakTrafficAnalysisModel
    strategyHistory: List[StrategyHistoricalComparisonModel]


class HistoricalTrendsResponseModel(BaseModel):
    schemaVersion: str = SCHEMA_VERSION
    simulationEpoch: int
    intersectionId: str
    windowSec: HistoricalTimeWindowSec
    authoritativeAuthority: Literal["analytics_read_only"] = "analytics_read_only"
    trends: List[HistoricalTrendBucketModel]


def _is_congested(rec: HistoricalRecordModel) -> bool:
    return rec.congestionLevel in ("HIGH", "CRITICAL")


def compute_historical_analytics(
    records: List[HistoricalRecordModel],
    events: List[HistoricalEventTimelineEntryModel],
    epoch: int,
    current_second: int,
    retained_epochs: List[int],
    intersection_id: str = "all",
    window_sec: HistoricalTimeWindowSec = 60,
    start_sim_sec: Optional[int] = None,
    end_sim_sec: Optional[int] = None,
    collection_interval_sec: int = DEFAULT_COLLECTION_INTERVAL_SEC,
    stale_rejections: int = 0,
    duplicate_rejections: int = 0,
    last_request_id: Optional[str] = None,
) -> HistoricalAnalyticsSnapshotModel:
    epoch_records = [r for r in records if r.simulationEpoch == epoch]
    epoch_events = [e for e in events if e.simulationEpoch == epoch]

    def _matches_time_and_node(r_node: str, r_sec: int, apply_node: bool = True) -> bool:
        if apply_node and intersection_id != "all" and r_node != intersection_id:
            return False
        if start_sim_sec is not None and r_sec < start_sim_sec:
            return False
        if end_sim_sec is not None and r_sec > end_sim_sec:
            return False
        return True

    filtered = [r for r in epoch_records if _matches_time_and_node(r.intersectionId, r.simulationSecond, True)]
    filtered_events = sorted(
        [e for e in epoch_events if _matches_time_and_node(e.intersectionId, e.simulationSecond, True)],
        key=lambda e: (-e.simulationSecond, e.eventId),
    )

    bucket_map: Dict[int, List[HistoricalRecordModel]] = {}
    for rec in filtered:
        idx = math.floor(max(0, rec.simulationSecond - 1) / window_sec)
        bucket_map.setdefault(idx, []).append(rec)

    trends: List[HistoricalTrendBucketModel] = []
    for b_idx in sorted(bucket_map.keys()):
        grp = bucket_map[b_idx]
        cnt = len(grp)
        start_s = b_idx * window_sec
        end_s = (b_idx + 1) * window_sec
        cong_cnt = sum(1 for r in grp if _is_congested(r))
        trends.append(
            HistoricalTrendBucketModel(
                bucketIndex=b_idx,
                windowSec=window_sec,
                windowStartSimSec=start_s,
                windowEndSimSec=end_s,
                label=_window_label(start_s, end_s),
                sampleCount=cnt,
                avgQueueLength=_round_1(sum(r.totalQueueLength for r in grp) / cnt),
                avgWaitTimeSec=_round_1(sum(r.averageWaitTimeSec for r in grp) / cnt),
                avgDensityPct=_round_1(sum(r.trafficDensityPct for r in grp) / cnt),
                totalThroughput=sum(r.vehicleThroughputInterval for r in grp),
                congestionFrequencyPct=_round_1((cong_cnt / cnt) * 100.0),
                peakQueueLength=max(r.totalQueueLength for r in grp),
                emergencyEvents=sum(r.emergencyEventCount for r in grp),
                spillbackEvents=sum(r.spillbackEventCount for r in grp),
                anomalyEvents=sum(r.anomalyCount for r in grp),
            )
        )

    comparisons: List[IntersectionHistoricalComparisonModel] = []
    for node_id in CORRIDOR_INTERSECTION_IDS:
        n_recs = [r for r in epoch_records if r.intersectionId == node_id and _matches_time_and_node(r.intersectionId, r.simulationSecond, False)]
        cnt = len(n_recs)
        if cnt == 0:
            comparisons.append(
                IntersectionHistoricalComparisonModel(
                    intersectionId=node_id,
                    recordCount=0,
                    avgWaitTimeSec=0.0,
                    avgQueueLength=0.0,
                    totalThroughput=0,
                    congestionFrequencyPct=0.0,
                    emergencyEventCount=0,
                    spillbackEventCount=0,
                    anomalyEventCount=0,
                    maxDensityPct=0,
                )
            )
        else:
            cong_cnt = sum(1 for r in n_recs if _is_congested(r))
            comparisons.append(
                IntersectionHistoricalComparisonModel(
                    intersectionId=node_id,
                    recordCount=cnt,
                    avgWaitTimeSec=_round_1(sum(r.averageWaitTimeSec for r in n_recs) / cnt),
                    avgQueueLength=_round_1(sum(r.totalQueueLength for r in n_recs) / cnt),
                    totalThroughput=sum(r.vehicleThroughputInterval for r in n_recs),
                    congestionFrequencyPct=_round_1((cong_cnt / cnt) * 100.0),
                    emergencyEventCount=sum(r.emergencyEventCount for r in n_recs),
                    spillbackEventCount=sum(r.spillbackEventCount for r in n_recs),
                    anomalyEventCount=sum(r.anomalyCount for r in n_recs),
                    maxDensityPct=max(r.trafficDensityPct for r in n_recs),
                )
            )

    highest_cong_win: Optional[str] = None
    highest_cong_pct = 0.0
    highest_q_win: Optional[str] = None
    highest_q_len = 0.0
    highest_w_win: Optional[str] = None
    highest_w_sec = 0.0
    unusual_windows: List[str] = []

    for i, b in enumerate(trends):
        if highest_cong_win is None or b.congestionFrequencyPct > highest_cong_pct:
            highest_cong_win = b.label
            highest_cong_pct = b.congestionFrequencyPct
        if highest_q_win is None or b.avgQueueLength > highest_q_len:
            highest_q_win = b.label
            highest_q_len = b.avgQueueLength
        if highest_w_win is None or b.avgWaitTimeSec > highest_w_sec:
            highest_w_win = b.label
            highest_w_sec = b.avgWaitTimeSec
        if i > 0:
            prev = trends[i - 1]
            if (b.avgQueueLength - prev.avgQueueLength) >= 6 and b.avgQueueLength >= prev.avgQueueLength * 1.4:
                unusual_windows.append(b.label)

    peak_node: Optional[str] = None
    best_peak_score = -1.0
    for c in comparisons:
        if c.recordCount > 0:
            sc = c.congestionFrequencyPct * 100.0 + c.avgQueueLength
            if sc > best_peak_score:
                best_peak_score = sc
                peak_node = c.intersectionId

    peak_analysis = PeakTrafficAnalysisModel(
        highestCongestionWindow=highest_cong_win,
        highestCongestionPct=highest_cong_pct,
        highestAvgQueueWindow=highest_q_win,
        highestAvgQueueLength=highest_q_len,
        highestWaitWindow=highest_w_win,
        highestAvgWaitSec=highest_w_sec,
        peakTrafficIntersectionId=peak_node,
        unusualIncreaseWindows=unusual_windows,
    )

    strategy_history: List[StrategyHistoricalComparisonModel] = []
    for strat in ("fixed", "webster", "predictive"):
        s_recs = [r for r in filtered if r.optimizationStrategy == strat]
        distinct_sec = len({r.simulationSecond for r in s_recs})
        sufficient = distinct_sec >= 3 and len(s_recs) >= 3
        if not sufficient:
            strategy_history.append(
                StrategyHistoricalComparisonModel(
                    strategy=strat,  # type: ignore[arg-type]
                    recordCount=len(s_recs),
                    distinctSimSeconds=distinct_sec,
                    sufficientData=False,
                    avgQueueLength=None,
                    avgWaitTimeSec=None,
                    totalThroughput=sum(r.vehicleThroughputInterval for r in s_recs),
                    congestionFrequencyPct=None,
                )
            )
        else:
            c_cnt = sum(1 for r in s_recs if _is_congested(r))
            strategy_history.append(
                StrategyHistoricalComparisonModel(
                    strategy=strat,  # type: ignore[arg-type]
                    recordCount=len(s_recs),
                    distinctSimSeconds=distinct_sec,
                    sufficientData=True,
                    avgQueueLength=_round_1(sum(r.totalQueueLength for r in s_recs) / len(s_recs)),
                    avgWaitTimeSec=_round_1(sum(r.averageWaitTimeSec for r in s_recs) / len(s_recs)),
                    totalThroughput=sum(r.vehicleThroughputInterval for r in s_recs),
                    congestionFrequencyPct=_round_1((c_cnt / len(s_recs)) * 100.0),
                )
            )

    comparable_cnt = sum(1 for s in strategy_history if s.sufficientData)
    strat_note = (
        "Observational intervals across strategies reflect different simulation windows and loads; use matched seeds for causal benchmarking."
        if comparable_cnt >= 2
        else "Collect at least 3 distinct intervals across 2+ strategies to compare strategy history."
    )

    recs_per_node = {nid: 0 for nid in CORRIDOR_INTERSECTION_IDS}
    for r in epoch_records:
        recs_per_node[r.intersectionId] = recs_per_node.get(r.intersectionId, 0) + 1

    total_served = sum(r.vehicleThroughputInterval for r in filtered)
    avg_wait = _round_1(sum(r.averageWaitTimeSec for r in filtered) / len(filtered)) if filtered else 0.0
    avg_q = _round_1(sum(r.totalQueueLength for r in filtered) / len(filtered)) if filtered else 0.0
    total_cong_inc = sum(1 for r in filtered if _is_congested(r))

    highest_tp_node: Optional[str] = None
    best_tp = -1
    for c in comparisons:
        if c.recordCount > 0 and c.totalThroughput > best_tp:
            best_tp = c.totalThroughput
            highest_tp_node = c.intersectionId

    cong_dir: Literal["increasing", "decreasing", "stable", "insufficient_data"] = "insufficient_data"
    if len(filtered) >= 4:
        ordered = sorted(filtered, key=lambda r: r.simulationSecond)
        mid = len(ordered) // 2
        first_q = sum(r.totalQueueLength for r in ordered[:mid]) / mid
        second_q = sum(r.totalQueueLength for r in ordered[mid:]) / (len(ordered) - mid)
        delta_q = second_q - first_q
        if delta_q >= 3.0:
            cong_dir = "increasing"
        elif delta_q <= -3.0:
            cong_dir = "decreasing"
        else:
            cong_dir = "stable"

    sentences: List[str] = []
    if not filtered:
        sentences.append("No historical intervals recorded for the current filter selection yet.")
    else:
        if peak_node:
            freq = next((c.congestionFrequencyPct for c in comparisons if c.intersectionId == peak_node), 0.0)
            sentences.append(
                f"Most congested intersection: {peak_node.upper()} ({freq}% high/critical intervals)."
            )
        if highest_w_win:
            sentences.append(
                f"Longest average waiting window: {highest_w_win} ({highest_w_sec}s avg wait)."
            )
        if highest_tp_node:
            sentences.append(
                f"Highest vehicle throughput: {highest_tp_node.upper()} ({best_tp} vehicles processed across retained intervals)."
            )
        if cong_dir != "insufficient_data":
            sentences.append(f"Overall queue congestion trend across selection: {cong_dir}.")

    return HistoricalAnalyticsSnapshotModel(
        schemaVersion=SCHEMA_VERSION,
        simulationEpoch=epoch,
        simulationSecond=current_second,
        authoritativeAuthority="analytics_read_only",
        source="backend",
        syncStatus="synced",
        lastBackendSyncSimSec=current_second if epoch_records else None,
        lastAcceptedRequestId=last_request_id,
        staleRejections=stale_rejections,
        duplicateRejections=duplicate_rejections,
        retainedRecordsCount=len(epoch_records),
        retainedEpochs=retained_epochs,
        collectionIntervalSec=collection_interval_sec,
        filteredRecordsCount=len(filtered),
        trends=trends,
        comparisons=comparisons,
        peakAnalysis=peak_analysis,
        strategyHistory=strategy_history,
        eventTimeline=filtered_events,
        summary=HistoricalSummaryReportModel(
            simulationEpoch=epoch,
            windowSec=window_sec,
            intersectionFilter=intersection_id,
            totalRecordsCollected=len(epoch_records),
            recordsPerIntersection=recs_per_node,
            totalVehiclesServed=total_served,
            overallAvgWaitSec=avg_wait,
            overallAvgQueueLength=avg_q,
            totalCongestionIncidents=total_cong_inc,
            mostCongestedIntersectionId=peak_node,
            longestWaitWindowLabel=highest_w_win,
            highestThroughputIntersectionId=highest_tp_node,
            congestionDirection=cong_dir,
            comparableStrategiesCount=comparable_cnt,
            strategyComparisonNote=strat_note,
            summarySentences=sentences,
        ),
        lastError=None,
    )


class BackendHistoricalTrafficService:
    """
    Bounded, epoch-isolated in-memory Stage 7.3 FastAPI historical traffic repository.
    Strictly read-only analytics; never influences signal controllers or safety rules.
    """

    def __init__(self) -> None:
        self.clear_all()

    def clear_all(self) -> None:
        self.active_epoch: int = 0
        self.active_second: int = 0
        self.records_by_epoch: Dict[int, List[HistoricalRecordModel]] = {0: []}
        self.events_by_epoch: Dict[int, List[HistoricalEventTimelineEntryModel]] = {0: []}
        self.seen_keys_by_epoch: Dict[int, Set[str]] = {0: set()}
        self.last_sim_sec_by_epoch_node: Dict[Tuple[int, str], int] = {}
        self.seen_request_ids: List[str] = []
        self.last_request_id: Optional[str] = None
        self.stale_rejections: int = 0
        self.duplicate_rejections: int = 0
        self.rejected_reasons: List[str] = []

    def reset_epoch(self, simulation_epoch: int = 0) -> None:
        epoch = max(0, int(simulation_epoch))
        self.active_epoch = epoch
        self.active_second = 0
        self.records_by_epoch[epoch] = []
        self.events_by_epoch[epoch] = []
        self.seen_keys_by_epoch[epoch] = set()
        for k in list(self.last_sim_sec_by_epoch_node.keys()):
            if k[0] == epoch:
                self.last_sim_sec_by_epoch_node.pop(k, None)
        self._prune_old_epochs(preserve_epoch=epoch)

    def _ensure_epoch(self, epoch: int) -> None:
        if epoch not in self.records_by_epoch:
            self.records_by_epoch[epoch] = []
            self.events_by_epoch[epoch] = []
            self.seen_keys_by_epoch[epoch] = set()
            self._prune_old_epochs(preserve_epoch=epoch)

    def _prune_old_epochs(self, preserve_epoch: int) -> None:
        while len(self.records_by_epoch) > MAX_EPOCHS_RETAINED:
            oldest = min(k for k in self.records_by_epoch.keys() if k != preserve_epoch)
            self.records_by_epoch.pop(oldest, None)
            self.events_by_epoch.pop(oldest, None)
            self.seen_keys_by_epoch.pop(oldest, None)
            for k in list(self.last_sim_sec_by_epoch_node.keys()):
                if k[0] == oldest:
                    self.last_sim_sec_by_epoch_node.pop(k, None)

    def _record_rejection(self, reason: str) -> None:
        self.rejected_reasons.insert(0, reason)
        if len(self.rejected_reasons) > MAX_RETAINED_REJECTIONS:
            self.rejected_reasons = self.rejected_reasons[:MAX_RETAINED_REJECTIONS]

    def ingest_batch(self, req: HistoricalRecordBatchRequestModel) -> HistoricalIngestionResponseModel:
        if req.simulationEpoch < self.active_epoch:
            raise ValueError(
                f"Stale simulationEpoch {req.simulationEpoch} < current epoch {self.active_epoch}"
            )
        if req.simulationEpoch > self.active_epoch:
            self.active_epoch = req.simulationEpoch
            self.active_second = 0
        self._ensure_epoch(req.simulationEpoch)

        if req.requestId in self.seen_request_ids:
            self.duplicate_rejections += 1
            reason = f"DUPLICATE_HISTORY_REQUEST:{req.requestId}"
            self._record_rejection(reason)
            return HistoricalIngestionResponseModel(
                acceptedRecords=0,
                duplicateRejections=self.duplicate_rejections,
                staleRejections=self.stale_rejections,
                rejectedReasons=[reason],
                snapshot=self.query(HistoricalQueryRequestModel(simulationEpoch=req.simulationEpoch)),
            )

        self.seen_request_ids.append(req.requestId)
        if len(self.seen_request_ids) > MAX_SEEN_REQUEST_IDS:
            self.seen_request_ids = self.seen_request_ids[-MAX_SEEN_REQUEST_IDS:]

        accepted = 0
        batch_rejections: List[str] = []

        for rec in req.records:
            if rec.simulationEpoch != req.simulationEpoch:
                self.stale_rejections += 1
                r = f"RECORD_EPOCH_MISMATCH:{rec.intersectionId}:{rec.simulationEpoch}"
                batch_rejections.append(r)
                self._record_rejection(r)
                continue
            key = f"{rec.simulationSecond}::{rec.intersectionId}"
            seen = self.seen_keys_by_epoch[rec.simulationEpoch]
            if key in seen:
                self.duplicate_rejections += 1
                r = f"DUPLICATE_RECORD:{rec.intersectionId}:t={rec.simulationSecond}"
                batch_rejections.append(r)
                self._record_rejection(r)
                continue
            prev_sec = self.last_sim_sec_by_epoch_node.get((rec.simulationEpoch, rec.intersectionId), -1)
            if rec.simulationSecond < prev_sec:
                self.stale_rejections += 1
                r = f"OUT_OF_ORDER_RECORD:{rec.intersectionId}:{rec.simulationSecond}<{prev_sec}"
                batch_rejections.append(r)
                self._record_rejection(r)
                continue

            seen.add(key)
            self.last_sim_sec_by_epoch_node[(rec.simulationEpoch, rec.intersectionId)] = rec.simulationSecond
            self.active_second = max(self.active_second, rec.simulationSecond)
            rec_list = self.records_by_epoch[rec.simulationEpoch]
            rec_list.append(rec)
            if len(rec_list) > MAX_RECORDS_PER_EPOCH:
                evicted = rec_list.pop(0)
                seen.discard(f"{evicted.simulationSecond}::{evicted.intersectionId}")
            accepted += 1

        ev_list = self.events_by_epoch[req.simulationEpoch]
        for evt in req.events:
            if evt.simulationEpoch != req.simulationEpoch:
                continue
            if not any(existing.eventId == evt.eventId for existing in ev_list):
                ev_list.insert(0, evt)
                if len(ev_list) > MAX_EVENTS_PER_EPOCH:
                    del ev_list[MAX_EVENTS_PER_EPOCH:]

        self.last_request_id = req.requestId
        return HistoricalIngestionResponseModel(
            acceptedRecords=accepted,
            duplicateRejections=self.duplicate_rejections,
            staleRejections=self.stale_rejections,
            rejectedReasons=batch_rejections,
            snapshot=self.query(HistoricalQueryRequestModel(simulationEpoch=req.simulationEpoch)),
        )

    def query(self, q: Optional[HistoricalQueryRequestModel] = None) -> HistoricalAnalyticsSnapshotModel:
        params = q or HistoricalQueryRequestModel()
        target_epoch = params.simulationEpoch if params.simulationEpoch is not None else self.active_epoch
        records = self.records_by_epoch.get(target_epoch, [])
        events = self.events_by_epoch.get(target_epoch, [])
        current_sec = max((r.simulationSecond for r in records), default=(self.active_second if target_epoch == self.active_epoch else 0))
        return compute_historical_analytics(
            records=records,
            events=events,
            epoch=target_epoch,
            current_second=current_sec,
            retained_epochs=sorted(self.records_by_epoch.keys()),
            intersection_id=params.intersectionId,
            window_sec=params.windowSec,
            start_sim_sec=params.startSimSec,
            end_sim_sec=params.endSimSec,
            stale_rejections=self.stale_rejections,
            duplicate_rejections=self.duplicate_rejections,
            last_request_id=self.last_request_id,
        )


DEFAULT_HISTORY_SERVICE = BackendHistoricalTrafficService()

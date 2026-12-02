import math
from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field, field_validator

try:
    from backend.services.prediction_engine import round_half_up
    from backend.services.corridor_prediction import CORRIDOR_INTERSECTION_IDS, SCHEMA_VERSION
    from backend.services.history_service import (
        DEFAULT_COLLECTION_INTERVAL_SEC,
        DEFAULT_HISTORY_SERVICE,
        HistoricalRecordModel,
        OptimizationStrategy,
    )
except ImportError:
    from services.prediction_engine import round_half_up  # type: ignore[no-redef]
    from services.corridor_prediction import (  # type: ignore[no-redef]
        CORRIDOR_INTERSECTION_IDS,
        SCHEMA_VERSION,
    )
    from services.history_service import (  # type: ignore[no-redef]
        DEFAULT_COLLECTION_INTERVAL_SEC,
        DEFAULT_HISTORY_SERVICE,
        HistoricalRecordModel,
        OptimizationStrategy,
    )

MAX_BENCHMARK_RUNS = 12
MAX_SEEN_REQUEST_IDS = 100
MAX_RETAINED_REJECTIONS = 20

BenchmarkScenarioProfile = Literal["moderate", "rush_hour", "high_congestion"]


def _round_to(val: float, decimals: int) -> float:
    return float(round_half_up(val, decimals))


def _round_int(val: float) -> int:
    return int(round_half_up(val, 0))


class PerformanceEfficiencyMetricsModel(BaseModel):
    uniqueCorridorVehiclesServed: int
    intersectionPassesServed: int
    avgThroughputPerMin: float
    avgQueueLength: float
    maxQueueLength: int
    avgWaitTimeSec: float
    maxWaitTimeSec: int
    avgDensityPct: float
    maxDensityPct: int


class PerformanceCongestionMetricsModel(BaseModel):
    congestionIntervals: int
    congestionDurationSec: int
    congestionFrequencyPct: float
    spillbackIncidents: int
    downstreamSaturationDurationSec: int


class PerformanceEmergencyMetricsModel(BaseModel):
    totalEmergencyUnits: int
    completedEmergencyUnits: int
    emergencyCompletionRatePct: Optional[float] = None
    avgEmergencyResponseTimeSec: Optional[float] = None
    avgEmergencyClearanceTimeSec: Optional[float] = None
    emergencyPreemptionActivations: int
    safetyInvariantViolations: int


class PerformanceCorridorMetricsModel(BaseModel):
    transitArrivalsCount: int
    avgCorridorTravelTimeSec: Optional[float] = None
    platoonArrivalRatePct: Optional[float] = None
    greenWaveArrivalRatePct: Optional[float] = None
    stopsPerVehicle: Optional[float] = None


class StrategyVariabilityStatsModel(BaseModel):
    avgQueueStdDev: float
    avgWaitStdDev: float
    throughputStdDev: float


class StrategyPerformanceReportModel(BaseModel):
    strategy: OptimizationStrategy
    sampleCount: int
    runCount: int
    durationSec: int
    dataOrigin: Literal["controlled_benchmark", "historical_observation"]
    sufficientData: bool
    efficiency: PerformanceEfficiencyMetricsModel
    congestion: PerformanceCongestionMetricsModel
    emergency: PerformanceEmergencyMetricsModel
    corridor: PerformanceCorridorMetricsModel
    variability: Optional[StrategyVariabilityStatsModel] = None
    confidenceNote: str


class IntersectionPerformanceReportModel(BaseModel):
    intersectionId: str
    recordCount: int
    totalServed: int
    throughputSharePct: float
    avgQueueLength: float
    maxQueueLength: int
    queueSharePct: float
    avgWaitTimeSec: float
    maxWaitTimeSec: int
    avgDensityPct: float
    congestionFrequencyPct: float
    spillbackIncidents: int
    emergencyActivations: int
    bottleneckScore: float
    roles: List[str] = Field(default_factory=list)


class FeatureSummaryValuesModel(BaseModel):
    uniqueVehiclesServed: int
    avgQueueLength: float
    avgWaitTimeSec: float
    congestionFrequencyPct: float
    spillbackIncidents: int
    greenWaveArrivalRatePct: Optional[float] = None
    avgEmergencyClearanceSec: Optional[float] = None
    safetyViolations: int


class FeatureDeltaModel(BaseModel):
    avgWaitDeltaSec: float
    avgQueueDelta: float
    throughputDelta: int
    spillbackDelta: int


class FeatureImpactComparisonModel(BaseModel):
    featureName: Literal["green_wave", "spillback_protection", "emergency_preemption"]
    label: str
    available: bool
    unavailableReason: Optional[str] = None
    scenario: BenchmarkScenarioProfile
    baseSeed: int
    durationSec: int
    strategy: OptimizationStrategy
    enabledSummary: Optional[FeatureSummaryValuesModel] = None
    disabledSummary: Optional[FeatureSummaryValuesModel] = None
    deltas: Optional[FeatureDeltaModel] = None


class BenchmarkConfigSpecModel(BaseModel):
    scenario: BenchmarkScenarioProfile
    durationSec: int = Field(..., ge=10, le=3600)
    baseSeed: int = Field(..., ge=0)
    collectionIntervalSec: int = Field(5, ge=1, le=60)
    greenWaveEnabled: bool = True
    enableSpillbackProtection: bool = True
    enableCorridorEmergencyPreemption: bool = True
    repeatedRuns: int = Field(1, ge=1, le=10)


class BenchmarkSuiteResultModel(BaseModel):
    benchmarkId: str = Field(..., min_length=1, max_length=96)
    schemaVersion: str = Field(SCHEMA_VERSION)
    simulationEpoch: int = Field(..., ge=0)
    generatedAtSimSec: int = Field(..., ge=0)
    authoritativeAuthority: Literal["analytics_read_only"] = "analytics_read_only"
    config: BenchmarkConfigSpecModel
    strategyReports: List[StrategyPerformanceReportModel] = Field(..., min_length=1, max_length=6)
    intersectionReports: List[IntersectionPerformanceReportModel] = Field(default_factory=list, max_length=6)
    featureImpacts: List[FeatureImpactComparisonModel] = Field(default_factory=list, max_length=6)
    bestThroughputStrategy: Optional[OptimizationStrategy] = None
    lowestWaitStrategy: Optional[OptimizationStrategy] = None
    bottleneckIntersectionId: Optional[str] = None
    highestThroughputIntersectionId: Optional[str] = None
    highestWaitIntersectionId: Optional[str] = None
    mostCongestedIntersectionId: Optional[str] = None
    safetyInvariantVerified: bool = True
    methodologyNote: str

    @field_validator("schemaVersion")
    @classmethod
    def validate_schema(cls, v: str) -> str:
        if v != SCHEMA_VERSION:
            raise ValueError(f"Unsupported schemaVersion '{v}'. Expected '{SCHEMA_VERSION}'.")
        return v


class LiveCorridorPerformanceTelemetryModel(BaseModel):
    simulationEpoch: int = Field(..., ge=0)
    simulationSecond: int = Field(..., ge=0)
    durationSec: int = Field(..., ge=0)
    uniqueCorridorVehiclesServed: int = Field(0, ge=0)
    intersectionPassesServed: int = Field(0, ge=0)
    maxQueueByNode: Dict[str, int] = Field(default_factory=dict)
    maxWaitByNode: Dict[str, int] = Field(default_factory=dict)
    saturationSecondsTotal: int = Field(0, ge=0)
    transitArrivalsCount: int = Field(0, ge=0)
    transitTravelTimeSumSec: int = Field(0, ge=0)
    transitStopsOnArrivalCount: int = Field(0, ge=0)
    platoonDetectedCount: int = Field(0, ge=0)
    platoonArrivedCount: int = Field(0, ge=0)
    platoonVehiclesArrivedTotal: int = Field(0, ge=0)
    platoonVehiclesArrivedOnGreen: int = Field(0, ge=0)
    emergencyUnitsTotal: int = Field(0, ge=0)
    emergencyUnitsCompleted: int = Field(0, ge=0)
    emergencyResponseTimeSamplesSec: List[int] = Field(default_factory=list)
    emergencyClearanceTimeSamplesSec: List[int] = Field(default_factory=list)
    emergencyPreemptionActivations: int = Field(0, ge=0)
    safetyInvariantViolations: int = Field(0, ge=0)
    strategyPerNode: Dict[str, OptimizationStrategy] = Field(default_factory=dict)
    globalStrategy: OptimizationStrategy = "webster"


class PerformanceBenchmarkSubmitRequestModel(BaseModel):
    schemaVersion: str = Field(SCHEMA_VERSION)
    simulationEpoch: int = Field(..., ge=0)
    simulationSecond: int = Field(..., ge=0)
    requestId: str = Field(..., min_length=1, max_length=96)
    benchmark: BenchmarkSuiteResultModel
    liveTelemetry: Optional[LiveCorridorPerformanceTelemetryModel] = None

    @field_validator("schemaVersion")
    @classmethod
    def validate_req_schema(cls, v: str) -> str:
        if v != SCHEMA_VERSION:
            raise ValueError(f"Unsupported schemaVersion '{v}'. Expected '{SCHEMA_VERSION}'.")
        return v


class PerformanceCompareRequestModel(BaseModel):
    schemaVersion: str = Field(SCHEMA_VERSION)
    simulationEpoch: int = Field(0, ge=0)
    strategies: List[OptimizationStrategy] = Field(..., min_length=2, max_length=3)
    benchmarkId: Optional[str] = None
    includeHistorical: bool = True

    @field_validator("schemaVersion")
    @classmethod
    def validate_cmp_schema(cls, v: str) -> str:
        if v != SCHEMA_VERSION:
            raise ValueError(f"Unsupported schemaVersion '{v}'. Expected '{SCHEMA_VERSION}'.")
        return v


class PerformanceLiveObservationModel(BaseModel):
    efficiency: PerformanceEfficiencyMetricsModel
    congestion: PerformanceCongestionMetricsModel
    emergency: PerformanceEmergencyMetricsModel
    corridor: PerformanceCorridorMetricsModel
    intersections: List[IntersectionPerformanceReportModel]
    historicalStrategyComparisons: List[StrategyPerformanceReportModel]
    bottleneckIntersectionId: Optional[str] = None
    highestThroughputIntersectionId: Optional[str] = None
    highestWaitIntersectionId: Optional[str] = None
    mostCongestedIntersectionId: Optional[str] = None


class PerformanceAnalyticsSnapshotModel(BaseModel):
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
    liveObservation: PerformanceLiveObservationModel
    benchmarkRuns: List[BenchmarkSuiteResultModel] = Field(default_factory=list)
    latestBenchmark: Optional[BenchmarkSuiteResultModel] = None
    lastError: Optional[str] = None


def build_intersection_performance_reports(
    records: List[HistoricalRecordModel],
    live_telemetry: LiveCorridorPerformanceTelemetryModel,
) -> List[IntersectionPerformanceReportModel]:
    """
    Exact Python parity mirror of buildIntersectionPerformanceReports() in
    src/engine/performanceAnalytics.ts.
    """
    total_passes_all = 0
    if records:
        for nid in CORRIDOR_INTERSECTION_IDS:
            n_recs = [r for r in records if r.intersectionId == nid]
            if n_recs:
                total_passes_all += n_recs[-1].cumulativeVehiclesServed

    avg_q_by_node: Dict[str, float] = {}
    sum_avg_q = 0.0
    base_reports: List[IntersectionPerformanceReportModel] = []

    for node_id in CORRIDOR_INTERSECTION_IDS:
        n_recs = [r for r in records if r.intersectionId == node_id]
        cnt = len(n_recs)
        latest = n_recs[-1] if cnt > 0 else None
        total_served = latest.cumulativeVehiclesServed if latest else 0
        avg_q = _round_to(sum(r.totalQueueLength for r in n_recs) / cnt, 1) if cnt > 0 else 0.0
        max_q = max(
            live_telemetry.maxQueueByNode.get(node_id, 0),
            max((r.totalQueueLength for r in n_recs), default=0),
        )
        avg_w = _round_to(sum(r.averageWaitTimeSec for r in n_recs) / cnt, 1) if cnt > 0 else 0.0
        max_w = live_telemetry.maxWaitByNode.get(node_id, 0)
        avg_d = _round_to(sum(r.trafficDensityPct for r in n_recs) / cnt, 1) if cnt > 0 else 0.0
        cong_cnt = sum(1 for r in n_recs if r.congestionLevel in ("HIGH", "CRITICAL"))
        cong_freq = _round_to((cong_cnt / cnt) * 100.0, 1) if cnt > 0 else 0.0
        spillbacks = sum(r.spillbackEventCount for r in n_recs)
        emgs = sum(r.emergencyEventCount for r in n_recs)
        bottleneck_score = _round_to(cong_freq * 0.6 + avg_w * 0.8 + avg_q * 0.5, 1)

        avg_q_by_node[node_id] = avg_q
        sum_avg_q += avg_q
        base_reports.append(
            IntersectionPerformanceReportModel(
                intersectionId=node_id,
                recordCount=cnt,
                totalServed=total_served,
                throughputSharePct=_round_to((total_served / total_passes_all) * 100.0, 1)
                if total_passes_all > 0
                else 0.0,
                avgQueueLength=avg_q,
                maxQueueLength=max_q,
                queueSharePct=0.0,
                avgWaitTimeSec=avg_w,
                maxWaitTimeSec=max_w,
                avgDensityPct=avg_d,
                congestionFrequencyPct=cong_freq,
                spillbackIncidents=spillbacks,
                emergencyActivations=emgs,
                bottleneckScore=bottleneck_score,
                roles=[],
            )
        )

    for rep in base_reports:
        rep.queueSharePct = (
            _round_to((avg_q_by_node[rep.intersectionId] / sum_avg_q) * 100.0, 1)
            if sum_avg_q > 0
            else 0.0
        )

    active = [r for r in base_reports if r.recordCount > 0]
    if active:
        hi_tp = sorted(active, key=lambda r: (-r.totalServed, r.intersectionId))[0]
        hi_w = sorted(active, key=lambda r: (-r.avgWaitTimeSec, r.intersectionId))[0]
        hi_cong = sorted(active, key=lambda r: (-r.congestionFrequencyPct, r.intersectionId))[0]
        bottleneck = sorted(active, key=lambda r: (-r.bottleneckScore, r.intersectionId))[0]
        hi_tp.roles.append("Highest Throughput")
        hi_w.roles.append("Highest Avg Wait")
        hi_cong.roles.append("Most Congested")
        bottleneck.roles.append("Primary Bottleneck")

    return base_reports


def evaluate_single_run_performance(
    strategy: OptimizationStrategy,
    epoch_records: List[HistoricalRecordModel],
    live_telemetry: LiveCorridorPerformanceTelemetryModel,
    collection_interval_sec: int = DEFAULT_COLLECTION_INTERVAL_SEC,
    data_origin: Literal["controlled_benchmark", "historical_observation"] = "historical_observation",
) -> StrategyPerformanceReportModel:
    """
    Exact Python parity mirror of evaluateSingleRunPerformance() in
    src/engine/performanceAnalytics.ts.
    """
    cnt = len(epoch_records)
    duration_sec = max(0, live_telemetry.durationSec)
    duration_min = duration_sec / 60.0 if duration_sec > 0 else 0.0

    avg_q = _round_to(sum(r.totalQueueLength for r in epoch_records) / cnt, 1) if cnt > 0 else 0.0
    max_q = max(
        [0, *live_telemetry.maxQueueByNode.values(), *[r.totalQueueLength for r in epoch_records]]
    )
    avg_w = _round_to(sum(r.averageWaitTimeSec for r in epoch_records) / cnt, 1) if cnt > 0 else 0.0
    max_w = max([0, *live_telemetry.maxWaitByNode.values()])
    avg_d = _round_to(sum(r.trafficDensityPct for r in epoch_records) / cnt, 1) if cnt > 0 else 0.0
    max_d = max((r.trafficDensityPct for r in epoch_records), default=0)

    unique_served = live_telemetry.uniqueCorridorVehiclesServed
    passes_served = live_telemetry.intersectionPassesServed
    efficiency = PerformanceEfficiencyMetricsModel(
        uniqueCorridorVehiclesServed=unique_served,
        intersectionPassesServed=passes_served,
        avgThroughputPerMin=_round_to(unique_served / duration_min, 1) if duration_min > 0 else 0.0,
        avgQueueLength=avg_q,
        maxQueueLength=max_q,
        avgWaitTimeSec=avg_w,
        maxWaitTimeSec=max_w,
        avgDensityPct=avg_d,
        maxDensityPct=max_d,
    )

    cong_recs = [r for r in epoch_records if r.congestionLevel in ("HIGH", "CRITICAL")]
    cong_intervals = len(cong_recs)
    cong_distinct_secs = len({r.simulationSecond for r in cong_recs})
    congestion = PerformanceCongestionMetricsModel(
        congestionIntervals=cong_intervals,
        congestionDurationSec=cong_distinct_secs * collection_interval_sec,
        congestionFrequencyPct=_round_to((cong_intervals / cnt) * 100.0, 1) if cnt > 0 else 0.0,
        spillbackIncidents=sum(r.spillbackEventCount for r in epoch_records),
        downstreamSaturationDurationSec=live_telemetry.saturationSecondsTotal,
    )

    em_total = live_telemetry.emergencyUnitsTotal
    em_done = live_telemetry.emergencyUnitsCompleted
    resp_samples = live_telemetry.emergencyResponseTimeSamplesSec
    clear_samples = live_telemetry.emergencyClearanceTimeSamplesSec
    emergency = PerformanceEmergencyMetricsModel(
        totalEmergencyUnits=em_total,
        completedEmergencyUnits=em_done,
        emergencyCompletionRatePct=_round_to((em_done / em_total) * 100.0, 1) if em_total > 0 else None,
        avgEmergencyResponseTimeSec=_round_to(sum(resp_samples) / len(resp_samples), 1)
        if resp_samples
        else None,
        avgEmergencyClearanceTimeSec=_round_to(sum(clear_samples) / len(clear_samples), 1)
        if clear_samples
        else None,
        emergencyPreemptionActivations=live_telemetry.emergencyPreemptionActivations,
        safetyInvariantViolations=live_telemetry.safetyInvariantViolations,
    )

    tr_cnt = live_telemetry.transitArrivalsCount
    pl_total = live_telemetry.platoonDetectedCount
    pl_arr = live_telemetry.platoonArrivedCount
    pl_veh_tot = live_telemetry.platoonVehiclesArrivedTotal
    pl_veh_grn = live_telemetry.platoonVehiclesArrivedOnGreen
    corridor = PerformanceCorridorMetricsModel(
        transitArrivalsCount=tr_cnt,
        avgCorridorTravelTimeSec=_round_to(live_telemetry.transitTravelTimeSumSec / tr_cnt, 1)
        if tr_cnt > 0
        else None,
        platoonArrivalRatePct=_round_to((pl_arr / pl_total) * 100.0, 1) if pl_total > 0 else None,
        greenWaveArrivalRatePct=_round_to((pl_veh_grn / pl_veh_tot) * 100.0, 1)
        if pl_veh_tot > 0
        else None,
        stopsPerVehicle=_round_to(live_telemetry.transitStopsOnArrivalCount / tr_cnt, 2)
        if tr_cnt > 0
        else None,
    )

    sufficient = cnt >= 3 and duration_sec >= collection_interval_sec * 3
    note = (
        f"Controlled simulation (1 matched-seed run, {duration_sec}s each); valid only for this scenario profile."
        if data_origin == "controlled_benchmark"
        else (
            f"Observational history ({cnt} intervals across {duration_sec}s in Epoch {live_telemetry.simulationEpoch}); non-causal."
            if sufficient
            else "Insufficient intervals recorded for reliable strategy comparison."
        )
    )

    return StrategyPerformanceReportModel(
        strategy=strategy,
        sampleCount=cnt,
        runCount=1,
        durationSec=duration_sec,
        dataOrigin=data_origin,
        sufficientData=sufficient,
        efficiency=efficiency,
        congestion=congestion,
        emergency=emergency,
        corridor=corridor,
        variability=None,
        confidenceNote=note,
    )


class BackendPerformanceAnalyticsService:
    """
    Bounded, epoch-isolated FastAPI service for Stage 7.4 performance analytics and
    strategy comparison benchmarks. Strictly advisory/read-only.
    """

    def __init__(self) -> None:
        self.clear_all()

    def clear_all(self) -> None:
        self.active_epoch: int = 0
        self.last_sim_second: int = 0
        self.last_request_id: Optional[str] = None
        self.seen_request_ids: List[str] = []
        self.benchmark_runs: List[BenchmarkSuiteResultModel] = []
        self.latest_live_by_epoch: Dict[int, LiveCorridorPerformanceTelemetryModel] = {}
        self.stale_rejections: int = 0
        self.duplicate_rejections: int = 0
        self.rejected_reasons: List[str] = []

    def reset_epoch(self, simulation_epoch: int = 0) -> None:
        ep = max(0, int(simulation_epoch))
        self.active_epoch = ep
        self.last_sim_second = 0
        self.benchmark_runs = [b for b in self.benchmark_runs if b.simulationEpoch == ep]
        self.latest_live_by_epoch.pop(ep, None)

    def _record_rejection(self, reason: str) -> None:
        self.rejected_reasons.insert(0, reason)
        if len(self.rejected_reasons) > MAX_RETAINED_REJECTIONS:
            self.rejected_reasons = self.rejected_reasons[:MAX_RETAINED_REJECTIONS]

    def submit_benchmark(
        self, req: PerformanceBenchmarkSubmitRequestModel
    ) -> PerformanceAnalyticsSnapshotModel:
        if req.simulationEpoch < self.active_epoch:
            raise ValueError(
                f"Stale simulationEpoch {req.simulationEpoch} < current epoch {self.active_epoch}"
            )
        if req.benchmark.simulationEpoch != req.simulationEpoch:
            raise ValueError("Benchmark simulationEpoch mismatch with request envelope.")
        if req.simulationEpoch > self.active_epoch:
            self.active_epoch = req.simulationEpoch
            self.last_sim_second = 0

        if req.requestId in self.seen_request_ids:
            self.duplicate_rejections += 1
            self._record_rejection(f"DUPLICATE_BENCHMARK_REQUEST:{req.requestId}")
            return self.get_summary_snapshot(simulation_epoch=req.simulationEpoch)

        if req.simulationSecond < self.last_sim_second:
            self.stale_rejections += 1
            self._record_rejection(
                f"OUT_OF_ORDER_BENCHMARK_SEC:{req.simulationSecond}<{self.last_sim_second}"
            )
            return self.get_summary_snapshot(simulation_epoch=req.simulationEpoch)

        self.seen_request_ids.append(req.requestId)
        if len(self.seen_request_ids) > MAX_SEEN_REQUEST_IDS:
            self.seen_request_ids = self.seen_request_ids[-MAX_SEEN_REQUEST_IDS:]

        self.benchmark_runs = [
            b for b in self.benchmark_runs if b.benchmarkId != req.benchmark.benchmarkId
        ]
        self.benchmark_runs.insert(0, req.benchmark)
        if len(self.benchmark_runs) > MAX_BENCHMARK_RUNS:
            self.benchmark_runs = self.benchmark_runs[:MAX_BENCHMARK_RUNS]

        if req.liveTelemetry is not None:
            self.latest_live_by_epoch[req.simulationEpoch] = req.liveTelemetry

        self.last_sim_second = req.simulationSecond
        self.last_request_id = req.requestId
        return self.get_summary_snapshot(simulation_epoch=req.simulationEpoch)

    def get_summary_snapshot(
        self, simulation_epoch: Optional[int] = None, scenario: Optional[str] = None
    ) -> PerformanceAnalyticsSnapshotModel:
        ep = simulation_epoch if simulation_epoch is not None else self.active_epoch
        epoch_records = DEFAULT_HISTORY_SERVICE.records_by_epoch.get(ep, [])
        live_telem = self.latest_live_by_epoch.get(
            ep,
            LiveCorridorPerformanceTelemetryModel(
                simulationEpoch=ep,
                simulationSecond=max((r.simulationSecond for r in epoch_records), default=0),
                durationSec=max((r.simulationSecond for r in epoch_records), default=0),
            ),
        )
        intersections = build_intersection_performance_reports(epoch_records, live_telem)
        live_rep = evaluate_single_run_performance(
            strategy=live_telem.globalStrategy,
            epoch_records=epoch_records,
            live_telemetry=live_telem,
            data_origin="historical_observation",
        )
        hist_strats = [
            evaluate_single_run_performance(
                strategy=st,  # type: ignore[arg-type]
                epoch_records=[r for r in epoch_records if r.optimizationStrategy == st],
                live_telemetry=live_telem,
                data_origin="historical_observation",
            )
            for st in ("fixed", "webster", "predictive")
        ]

        def find_role(role: str) -> Optional[str]:
            for rep in intersections:
                if role in rep.roles:
                    return rep.intersectionId
            return None

        filtered_runs = [
            b
            for b in self.benchmark_runs
            if (simulation_epoch is None or b.simulationEpoch == ep)
            and (scenario is None or b.config.scenario == scenario)
        ]

        return PerformanceAnalyticsSnapshotModel(
            schemaVersion=SCHEMA_VERSION,
            simulationEpoch=ep,
            simulationSecond=live_telem.simulationSecond,
            authoritativeAuthority="analytics_read_only",
            source="backend",
            syncStatus="synced",
            lastBackendSyncSimSec=live_telem.simulationSecond if self.last_request_id else None,
            lastAcceptedRequestId=self.last_request_id,
            staleRejections=self.stale_rejections,
            duplicateRejections=self.duplicate_rejections,
            liveObservation=PerformanceLiveObservationModel(
                efficiency=live_rep.efficiency,
                congestion=live_rep.congestion,
                emergency=live_rep.emergency,
                corridor=live_rep.corridor,
                intersections=intersections,
                historicalStrategyComparisons=hist_strats,
                bottleneckIntersectionId=find_role("Primary Bottleneck"),
                highestThroughputIntersectionId=find_role("Highest Throughput"),
                highestWaitIntersectionId=find_role("Highest Avg Wait"),
                mostCongestedIntersectionId=find_role("Most Congested"),
            ),
            benchmarkRuns=filtered_runs,
            latestBenchmark=filtered_runs[0] if filtered_runs else None,
            lastError=None,
        )

    def compare(self, req: PerformanceCompareRequestModel) -> Dict[str, object]:
        ep_runs = [b for b in self.benchmark_runs if b.simulationEpoch == req.simulationEpoch]
        selected_bench = (
            next((b for b in ep_runs if b.benchmarkId == req.benchmarkId), None)
            if req.benchmarkId
            else (ep_runs[0] if ep_runs else None)
        )
        benchmark_comparisons = (
            [r.model_dump() for r in selected_bench.strategyReports if r.strategy in req.strategies]
            if selected_bench
            else []
        )
        summary = self.get_summary_snapshot(simulation_epoch=req.simulationEpoch)
        historical_comparisons = (
            [
                r.model_dump()
                for r in summary.liveObservation.historicalStrategyComparisons
                if r.strategy in req.strategies
            ]
            if req.includeHistorical
            else []
        )
        return {
            "schemaVersion": SCHEMA_VERSION,
            "simulationEpoch": req.simulationEpoch,
            "authoritativeAuthority": "analytics_read_only",
            "benchmarkId": selected_bench.benchmarkId if selected_bench else None,
            "controlledBenchmarkComparisons": benchmark_comparisons,
            "historicalObservationalComparisons": historical_comparisons,
            "experimentalVsObservationalWarning": (
                "Controlled benchmark runs use matched random seeds; historical comparisons reflect unequal real simulation periods."
            ),
        }


DEFAULT_PERFORMANCE_SERVICE = BackendPerformanceAnalyticsService()

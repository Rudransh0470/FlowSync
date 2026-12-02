from __future__ import annotations

from typing import Dict, List, Literal, Optional, Tuple
from pydantic import BaseModel, Field, field_validator

try:
    from services.safety_validator import (
        VALID_SIGNAL_PHASES,
        enforce_safe_decision_bounds,
    )
except ImportError:
    from backend.services.safety_validator import (
        VALID_SIGNAL_PHASES,
        enforce_safe_decision_bounds,
    )

EMERGENCY_SCHEMA_VERSION: Literal["1.0.0"] = "1.0.0"

EmergencyVehicleCategory = Literal["ambulance", "fire_truck", "police"]
CategorySource = Literal["explicit", "inferred"]
Direction = Literal["north", "south", "east", "west"]
AxisPhase = Literal["NORTH_SOUTH", "EAST_WEST"]
EmergencyTrackingStatus = Literal[
    "detected", "approaching", "in_transit", "arrived", "cleared", "expired"
]
EmergencyPriorityLifecycleStatus = Literal[
    "active", "preparing", "serving", "passed", "completed", "released_timeout", "rejected"
]

CATEGORY_WEIGHT: Dict[EmergencyVehicleCategory, int] = {
    "ambulance": 300,
    "fire_truck": 200,
    "police": 100,
}

STATUS_PRIORITY_ORDER: Dict[EmergencyTrackingStatus, int] = {
    "approaching": 0,
    "in_transit": 1,
    "detected": 2,
    "arrived": 3,
    "cleared": 4,
    "expired": 5,
}

LIFECYCLE_PROGRESSION_ORDER: Dict[EmergencyTrackingStatus, int] = {
    "detected": 0,
    "in_transit": 1,
    "approaching": 2,
    "arrived": 3,
    "cleared": 4,
    "expired": 4,
}

TERMINAL_TRACKING_STATUSES = {"cleared", "expired"}

CORRIDOR_INTERSECTION_IDS = {"int-01", "int-02", "int-03"}

# Directed corridor topology matching TypeScript CorridorCoordinator link graph
CORRIDOR_ROUTE_EDGES: Dict[Tuple[str, Direction], str] = {
    ("int-01", "south"): "int-02",
    ("int-02", "south"): "int-03",
    ("int-03", "north"): "int-02",
    ("int-02", "north"): "int-01",
}

DEFAULT_PREP_LOOKAHEAD_SEC = 12
DEFAULT_STALE_TELEMETRY_AGE_SEC = 6
MAX_RETAINED_REQUESTS = 32


def axis_for_direction(direction: Direction) -> AxisPhase:
    return "NORTH_SOUTH" if direction in ("north", "south") else "EAST_WEST"


def is_axis_green(current_phase: str, axis: AxisPhase) -> bool:
    return current_phase == ("NORTH_SOUTH_GREEN" if axis == "NORTH_SOUTH" else "EAST_WEST_GREEN")


class EmergencyTelemetryEnvelope(BaseModel):
    schemaVersion: Literal["1.0.0"] = Field(EMERGENCY_SCHEMA_VERSION)
    simulationEpoch: int = Field(0, ge=0)
    simulationSecond: int = Field(..., ge=0)
    requestId: Optional[str] = Field(None)
    vehicleId: str = Field(..., min_length=1)
    category: EmergencyVehicleCategory
    categorySource: CategorySource = Field("explicit")
    currentIntersectionId: str = Field(..., min_length=1)
    travelDirection: Direction
    intendedNextIntersectionId: Optional[str] = None
    detectionTimestampSec: int = Field(..., ge=0)
    lastUpdateTimestampSec: int = Field(..., ge=0)
    estimatedArrivalSecond: Optional[int] = Field(None, ge=0)
    trackingStatus: EmergencyTrackingStatus
    sequenceNumber: int = Field(1, ge=1)

    @field_validator("vehicleId")
    @classmethod
    def validate_non_blank_id(cls, v: str) -> str:
        trimmed = v.strip()
        if not trimmed:
            raise ValueError("vehicleId must not be empty or whitespace.")
        return trimmed


class EmergencyIntersectionSnapshotInput(BaseModel):
    intersectionId: str = Field(..., min_length=1)
    currentPhase: str
    phaseTimeElapsed: int = Field(..., ge=0)
    minGreen: int = Field(10, ge=1)
    maxGreen: int = Field(60, ge=1)
    starvationThreshold: int = Field(50, ge=1)
    nsMaxWaitTime: int = Field(0, ge=0)
    ewMaxWaitTime: int = Field(0, ge=0)
    emergencyDirection: Optional[Direction] = None
    strategy: Literal["fixed", "webster", "predictive"] = "webster"
    strategyVersion: int = Field(0, ge=0)

    @field_validator("currentPhase")
    @classmethod
    def validate_phase(cls, v: str) -> str:
        if v not in VALID_SIGNAL_PHASES:
            raise ValueError(f"Unsupported currentPhase '{v}'.")
        return v


class EmergencySyncRequest(BaseModel):
    schemaVersion: Literal["1.0.0"] = Field(EMERGENCY_SCHEMA_VERSION)
    simulationEpoch: int = Field(..., ge=0)
    simulationSecond: int = Field(..., ge=0)
    strategyVersion: int = Field(0, ge=0)
    requestId: str = Field(..., min_length=1)
    telemetry: List[EmergencyTelemetryEnvelope] = Field(default_factory=list)
    intersections: List[EmergencyIntersectionSnapshotInput] = Field(..., min_length=1)


class OperatorEmergencyRequestPayload(BaseModel):
    schemaVersion: Literal["1.0.0"] = Field(EMERGENCY_SCHEMA_VERSION)
    simulationEpoch: int = Field(..., ge=0)
    simulationSecond: int = Field(..., ge=0)
    requestId: str = Field(..., min_length=1)
    vehicleId: str = Field(..., min_length=1)
    category: EmergencyVehicleCategory
    intersectionId: str = Field(..., min_length=1)
    travelDirection: Direction
    intendedNextIntersectionId: Optional[str] = None

    @field_validator("vehicleId")
    @classmethod
    def validate_veh_id(cls, v: str) -> str:
        trimmed = v.strip()
        if not trimmed:
            raise ValueError("vehicleId must not be empty or whitespace.")
        return trimmed


class BackendTrackedEmergencyRecord(BaseModel):
    vehicleId: str
    category: EmergencyVehicleCategory
    categorySource: CategorySource
    currentIntersectionId: str
    travelDirection: Direction
    intendedNextIntersectionId: Optional[str]
    detectionTimestampSec: int
    lastUpdateTimestampSec: int
    estimatedArrivalSecond: Optional[int]
    remainingTravelTimeSec: Optional[int]
    trackingStatus: EmergencyTrackingStatus
    sequenceNumber: int


class BackendEmergencyPriorityAdvisory(BaseModel):
    requestId: str
    vehicleId: str
    category: EmergencyVehicleCategory
    categorySource: CategorySource
    targetIntersectionId: str
    requestedAxis: AxisPhase
    recommendedPhase: AxisPhase
    priorityScore: int
    etaSecond: Optional[int]
    remainingEtaSec: int
    status: EmergencyPriorityLifecycleStatus
    safetyValidated: bool
    reason: str


class BackendEmergencyTelemetryResult(BaseModel):
    schemaVersion: Literal["1.0.0"] = EMERGENCY_SCHEMA_VERSION
    accepted: bool
    rejectionReason: Optional[str] = None
    vehicle: Optional[BackendTrackedEmergencyRecord] = None
    activeCount: int = 0
    rejectedCount: int = 0


class EmergencyCorridorStatusResponse(BaseModel):
    schemaVersion: Literal["1.0.0"] = EMERGENCY_SCHEMA_VERSION
    simulationEpoch: int
    simulationSecond: int
    strategyVersion: int
    requestId: str
    authoritativeAuthority: str = "frontend_coordinator_primary"
    acceptedTelemetryCount: int
    rejectedTelemetryCount: int
    activeVehicles: List[BackendTrackedEmergencyRecord]
    recentVehicles: List[BackendTrackedEmergencyRecord]
    advisoriesByIntersection: Dict[str, BackendEmergencyPriorityAdvisory]
    activeRequests: List[BackendEmergencyPriorityAdvisory]
    recentRequests: List[BackendEmergencyPriorityAdvisory]
    rejectedReasons: List[str]


class BackendEmergencySyncService:
    """
    Deterministic, safety-validated FastAPI mirror of FlowSync Stage 6.1/6.2 emergency
    telemetry tracking and priority ranking. Provides advisories to the frontend while
    the frontend Coordinator & safetyStateMachine.ts retain final signal authority.
    """

    def __init__(self) -> None:
        self.reset(epoch=0)

    def reset(self, epoch: int = 0) -> None:
        self.current_epoch: int = max(0, int(epoch))
        self.last_sim_second: int = 0
        self.last_strategy_version: int = 0
        self.last_request_id: str = "init"
        self.ordinal: int = 0
        self.seen_request_ids: List[str] = []
        self.seen_operator_request_ids: List[str] = []
        self.active_by_vehicle: Dict[str, BackendTrackedEmergencyRecord] = {}
        self.history_vehicles: List[BackendTrackedEmergencyRecord] = []
        self.history_requests: List[BackendEmergencyPriorityAdvisory] = []
        self.latest_advisories: Dict[str, BackendEmergencyPriorityAdvisory] = {}
        self.accepted_telemetry_count: int = 0
        self.rejected_telemetry_count: int = 0
        self.rejected_reasons: List[str] = []

    def _record_rejection(self, reason: str) -> BackendEmergencyTelemetryResult:
        self.rejected_telemetry_count += 1
        self.rejected_reasons.insert(0, reason)
        if len(self.rejected_reasons) > 20:
            self.rejected_reasons = self.rejected_reasons[:20]
        return BackendEmergencyTelemetryResult(
            accepted=False,
            rejectionReason=reason,
            vehicle=None,
            activeCount=len(self.active_by_vehicle),
            rejectedCount=self.rejected_telemetry_count,
        )

    def _validate_route(
        self,
        current_id: str,
        direction: Direction,
        next_id: Optional[str],
    ) -> Tuple[bool, Optional[str]]:
        if current_id not in CORRIDOR_INTERSECTION_IDS:
            return False, f"UNKNOWN_INTERSECTION:{current_id}"
        if next_id is None:
            return True, None
        trimmed_next = next_id.strip()
        if not trimmed_next or trimmed_next == current_id or trimmed_next not in CORRIDOR_INTERSECTION_IDS:
            return False, f"INVALID_NEXT_INTERSECTION:{next_id}"
        expected = CORRIDOR_ROUTE_EDGES.get((current_id, direction))
        if expected != trimmed_next:
            return False, f"INVALID_ROUTE:{current_id}:{direction}->{trimmed_next}"
        return True, None

    def _push_vehicle_history(self, rec: BackendTrackedEmergencyRecord) -> None:
        self.history_vehicles = [v for v in self.history_vehicles if v.vehicleId != rec.vehicleId]
        self.history_vehicles.insert(0, rec)
        if len(self.history_vehicles) > MAX_RETAINED_REQUESTS:
            self.history_vehicles = self.history_vehicles[:MAX_RETAINED_REQUESTS]

    def _push_request_history(self, adv: BackendEmergencyPriorityAdvisory) -> None:
        self.history_requests = [
            r for r in self.history_requests
            if not (r.targetIntersectionId == adv.targetIntersectionId and r.vehicleId == adv.vehicleId and r.requestId == adv.requestId)
        ]
        self.history_requests.insert(0, adv)
        if len(self.history_requests) > MAX_RETAINED_REQUESTS:
            self.history_requests = self.history_requests[:MAX_RETAINED_REQUESTS]

    def _handle_epoch_transition(self, epoch: int) -> None:
        if epoch > self.current_epoch:
            self.reset(epoch=epoch)

    def ingest_telemetry(self, env: EmergencyTelemetryEnvelope) -> BackendEmergencyTelemetryResult:
        if env.simulationEpoch < self.current_epoch:
            return self._record_rejection(f"STALE_EPOCH:{env.simulationEpoch}<{self.current_epoch}")
        self._handle_epoch_transition(env.simulationEpoch)

        if env.lastUpdateTimestampSec > env.simulationSecond:
            return self._record_rejection(
                f"FUTURE_TIMESTAMP:{env.lastUpdateTimestampSec}>{env.simulationSecond}"
            )
        if env.lastUpdateTimestampSec < env.detectionTimestampSec:
            return self._record_rejection(
                f"TIMESTAMP_BEFORE_DETECTION:{env.lastUpdateTimestampSec}<{env.detectionTimestampSec}"
            )
        age = env.simulationSecond - env.lastUpdateTimestampSec
        if age > DEFAULT_STALE_TELEMETRY_AGE_SEC:
            return self._record_rejection(f"STALE_TIMESTAMP:age={age}>{DEFAULT_STALE_TELEMETRY_AGE_SEC}")

        if env.estimatedArrivalSecond is not None and env.estimatedArrivalSecond < env.detectionTimestampSec:
            return self._record_rejection("INVALID_ETA_BEFORE_DETECTION")

        route_ok, route_err = self._validate_route(
            env.currentIntersectionId, env.travelDirection, env.intendedNextIntersectionId
        )
        if not route_ok:
            return self._record_rejection(route_err or "INVALID_ROUTE")

        prior = self.active_by_vehicle.get(env.vehicleId) or next(
            (v for v in self.history_vehicles if v.vehicleId == env.vehicleId), None
        )
        if prior is not None:
            if env.lastUpdateTimestampSec < prior.lastUpdateTimestampSec:
                return self._record_rejection(
                    f"OUT_OF_ORDER_TIMESTAMP:{env.lastUpdateTimestampSec}<{prior.lastUpdateTimestampSec}"
                )
            if env.sequenceNumber <= prior.sequenceNumber:
                return self._record_rejection(
                    f"OUT_OF_ORDER_SEQUENCE:{env.sequenceNumber}<={prior.sequenceNumber}"
                )
            if prior.trackingStatus in TERMINAL_TRACKING_STATUSES:
                return self._record_rejection(f"TERMINAL_VEHICLE_CANNOT_RESUME:{prior.trackingStatus}")
            if (
                env.currentIntersectionId == prior.currentIntersectionId
                and env.intendedNextIntersectionId == prior.intendedNextIntersectionId
                and LIFECYCLE_PROGRESSION_ORDER[env.trackingStatus]
                < LIFECYCLE_PROGRESSION_ORDER[prior.trackingStatus]
            ):
                return self._record_rejection(
                    f"INVALID_LIFECYCLE_REGRESSION:{prior.trackingStatus}->{env.trackingStatus}"
                )
            if (
                env.lastUpdateTimestampSec == prior.lastUpdateTimestampSec
                and env.currentIntersectionId == prior.currentIntersectionId
                and env.travelDirection == prior.travelDirection
                and env.intendedNextIntersectionId == prior.intendedNextIntersectionId
                and env.trackingStatus == prior.trackingStatus
            ):
                return self._record_rejection(f"DUPLICATE_UPDATE:{env.vehicleId}")

        rem_eta: Optional[int] = (
            max(0, round(env.estimatedArrivalSecond - env.lastUpdateTimestampSec))
            if env.estimatedArrivalSecond is not None
            else None
        )

        record = BackendTrackedEmergencyRecord(
            vehicleId=env.vehicleId,
            category=env.category,
            categorySource=env.categorySource,
            currentIntersectionId=env.currentIntersectionId,
            travelDirection=env.travelDirection,
            intendedNextIntersectionId=env.intendedNextIntersectionId,
            detectionTimestampSec=env.detectionTimestampSec,
            lastUpdateTimestampSec=env.lastUpdateTimestampSec,
            estimatedArrivalSecond=env.estimatedArrivalSecond,
            remainingTravelTimeSec=rem_eta,
            trackingStatus=env.trackingStatus,
            sequenceNumber=env.sequenceNumber,
        )

        self.accepted_telemetry_count += 1
        if env.trackingStatus in TERMINAL_TRACKING_STATUSES:
            self.active_by_vehicle.pop(env.vehicleId, None)
        else:
            self.active_by_vehicle[env.vehicleId] = record
            # Cap active entries to bounded max 24
            if len(self.active_by_vehicle) > 24:
                oldest_id = sorted(
                    self.active_by_vehicle.values(),
                    key=lambda item: (item.lastUpdateTimestampSec, item.vehicleId),
                )[0].vehicleId
                self.active_by_vehicle.pop(oldest_id, None)

        self._push_vehicle_history(record)
        self.last_sim_second = max(self.last_sim_second, env.simulationSecond)

        return BackendEmergencyTelemetryResult(
            accepted=True,
            rejectionReason=None,
            vehicle=record,
            activeCount=len(self.active_by_vehicle),
            rejectedCount=self.rejected_telemetry_count,
        )

    def _sort_tracked_vehicles(
        self, vehicles: List[BackendTrackedEmergencyRecord]
    ) -> List[BackendTrackedEmergencyRecord]:
        return sorted(
            vehicles,
            key=lambda v: (
                STATUS_PRIORITY_ORDER[v.trackingStatus],
                v.estimatedArrivalSecond if v.estimatedArrivalSecond is not None else float("inf"),
                v.detectionTimestampSec,
                v.vehicleId,
            ),
        )

    def evaluate_corridor_sync(self, req: EmergencySyncRequest) -> EmergencyCorridorStatusResponse:
        if req.simulationEpoch < self.current_epoch:
            raise ValueError(f"Stale simulationEpoch {req.simulationEpoch} < {self.current_epoch}")
        self._handle_epoch_transition(req.simulationEpoch)

        batch_rejections: List[str] = []
        # Reject duplicate sync requestId if replayed on same epoch
        if req.requestId in self.seen_request_ids:
            self._record_rejection(f"DUPLICATE_SYNC_REQUEST:{req.requestId}")
            batch_rejections.append(f"DUPLICATE_SYNC_REQUEST:{req.requestId}")
            return self.get_status_snapshot(request_id=req.requestId, batch_rejections=batch_rejections)

        # Reject out-of-order sync simulationSecond within the same epoch without regressing state
        if req.simulationSecond < self.last_sim_second:
            reason = f"OUT_OF_ORDER_SYNC_SECOND:{req.simulationSecond}<{self.last_sim_second}"
            self._record_rejection(reason)
            batch_rejections.append(reason)
            return self.get_status_snapshot(request_id=req.requestId, batch_rejections=batch_rejections)

        self.seen_request_ids.append(req.requestId)
        if len(self.seen_request_ids) > 100:
            self.seen_request_ids = self.seen_request_ids[-100:]

        # Snapshot telemetry sync: replace active snapshot cleanly with valid incoming records in this frame
        # (authoritative simulation state comes from the coordinator each sync cycle)
        valid_active_records: Dict[str, BackendTrackedEmergencyRecord] = {}
        for item in req.telemetry:
            if item.simulationEpoch != req.simulationEpoch:
                reason = f"EPOCH_MISMATCH:{item.vehicleId}"
                self._record_rejection(reason)
                batch_rejections.append(reason)
                continue
            age = req.simulationSecond - item.lastUpdateTimestampSec
            if age < 0 or age > DEFAULT_STALE_TELEMETRY_AGE_SEC:
                reason = f"STALE_TELEMETRY:{item.vehicleId}:age={age}"
                self._record_rejection(reason)
                batch_rejections.append(reason)
                continue
            route_ok, route_err = self._validate_route(
                item.currentIntersectionId, item.travelDirection, item.intendedNextIntersectionId
            )
            if not route_ok:
                reason = route_err or f"INVALID_ROUTE:{item.vehicleId}"
                self._record_rejection(reason)
                batch_rejections.append(reason)
                continue

            rem_eta = (
                max(0, round(item.estimatedArrivalSecond - req.simulationSecond))
                if item.estimatedArrivalSecond is not None
                else None
            )
            rec = BackendTrackedEmergencyRecord(
                vehicleId=item.vehicleId,
                category=item.category,
                categorySource=item.categorySource,
                currentIntersectionId=item.currentIntersectionId,
                travelDirection=item.travelDirection,
                intendedNextIntersectionId=item.intendedNextIntersectionId,
                detectionTimestampSec=item.detectionTimestampSec,
                lastUpdateTimestampSec=item.lastUpdateTimestampSec,
                estimatedArrivalSecond=item.estimatedArrivalSecond,
                remainingTravelTimeSec=rem_eta,
                trackingStatus=item.trackingStatus,
                sequenceNumber=item.sequenceNumber,
            )
            self.accepted_telemetry_count += 1
            if item.trackingStatus not in TERMINAL_TRACKING_STATUSES:
                valid_active_records[rec.vehicleId] = rec
            self._push_vehicle_history(rec)

        # Mark previously active records absent from a full sync snapshot as completed/cleared if expired
        for prev_id, prev_rec in list(self.active_by_vehicle.items()):
            if prev_id not in valid_active_records and not any(t.vehicleId == prev_id for t in req.telemetry):
                cleared_rec = prev_rec.model_copy(
                    update={"trackingStatus": "cleared", "lastUpdateTimestampSec": req.simulationSecond}
                )
                self._push_vehicle_history(cleared_rec)
        if len(valid_active_records) > 24:
            sorted_keep = self._sort_tracked_vehicles(list(valid_active_records.values()))[:24]
            valid_active_records = {item.vehicleId: item for item in sorted_keep}
        self.active_by_vehicle = valid_active_records

        node_map = {n.intersectionId: n for n in req.intersections}
        candidates_by_target: Dict[str, List[Tuple[int, int, int, str, BackendTrackedEmergencyRecord, Optional[int], str]]] = {}

        for v in self.active_by_vehicle.values():
            axis = axis_for_direction(v.travelDirection)
            cat_w = CATEGORY_WEIGHT.get(v.category, 100)

            if v.trackingStatus in ("detected", "arrived") and v.currentIntersectionId in node_map:
                urgency_tier = 3
                score = urgency_tier * 1000 + cat_w
                candidates_by_target.setdefault(v.currentIntersectionId, []).append(
                    (
                        score,
                        0,
                        v.detectionTimestampSec,
                        v.vehicleId,
                        v,
                        req.simulationSecond,
                        f"Backend priority advisory: {v.category.upper()} ({v.vehicleId}) on {v.currentIntersectionId} {v.travelDirection.upper()}",
                    )
                )

            if (
                v.intendedNextIntersectionId
                and v.intendedNextIntersectionId in node_map
                and v.trackingStatus in ("in_transit", "approaching")
            ):
                rem = (
                    max(0, round(v.estimatedArrivalSecond - req.simulationSecond))
                    if v.estimatedArrivalSecond is not None
                    else (v.remainingTravelTimeSec if v.remainingTravelTimeSec is not None else 999)
                )
                if rem <= DEFAULT_PREP_LOOKAHEAD_SEC:
                    urgency_tier = 2 if v.trackingStatus == "approaching" else 1
                    score = urgency_tier * 1000 + cat_w - min(99, rem * 5)
                    candidates_by_target.setdefault(v.intendedNextIntersectionId, []).append(
                        (
                            score,
                            rem,
                            v.detectionTimestampSec,
                            v.vehicleId,
                            v,
                            v.estimatedArrivalSecond,
                            f"Backend downstream prep at {v.intendedNextIntersectionId} for {v.vehicleId} (ETA T+{v.estimatedArrivalSecond}s)",
                        )
                    )

        advisories: Dict[str, BackendEmergencyPriorityAdvisory] = {}
        active_requests: List[BackendEmergencyPriorityAdvisory] = []

        for node_id, node_ctx in node_map.items():
            cand_list = candidates_by_target.get(node_id, [])
            if not cand_list:
                continue

            # Identical deterministic priority ranking as TypeScript EmergencyPriorityManager:
            # score desc -> rem_eta asc -> detected asc -> vehicleId lex
            cand_list.sort(key=lambda c: (-c[0], c[1], c[2], c[3]))
            winner_score, winner_rem, _, _, winner_veh, winner_eta, winner_reason = cand_list[0]
            req_axis = axis_for_direction(winner_veh.travelDirection)

            # Mandatory safety check via safety_validator before emitting advisory
            safe_phase, _, _, safety_report = enforce_safe_decision_bounds(
                selected_phase=req_axis,
                recommended_green_duration=min(node_ctx.maxGreen, max(node_ctx.minGreen, 26)),
                congestion_status="HIGH",
                current_phase=node_ctx.currentPhase,
                min_green=node_ctx.minGreen,
                max_green=node_ctx.maxGreen,
                starvation_threshold=node_ctx.starvationThreshold,
                ns_max_wait=node_ctx.nsMaxWaitTime,
                ew_max_wait=node_ctx.ewMaxWaitTime,
                emergency_direction=node_ctx.emergencyDirection,
            )

            if safety_report.corrected:
                status_val: EmergencyPriorityLifecycleStatus = "active"
                reason_val = (
                    f"{winner_reason} [FAIRNESS / SAFETY HOLD: {'; '.join(safety_report.violations)}]"
                )
            else:
                status_val = "serving" if is_axis_green(node_ctx.currentPhase, req_axis) else "preparing"
                reason_val = winner_reason

            self.ordinal += 1
            adv = BackendEmergencyPriorityAdvisory(
                requestId=req.requestId,
                vehicleId=winner_veh.vehicleId,
                category=winner_veh.category,
                categorySource=winner_veh.categorySource,
                targetIntersectionId=node_id,
                requestedAxis=req_axis,
                recommendedPhase=safe_phase,  # type: ignore[arg-type]
                priorityScore=winner_score,
                etaSecond=winner_eta,
                remainingEtaSec=winner_rem,
                status=status_val,
                safetyValidated=not safety_report.corrected,
                reason=reason_val,
            )
            advisories[node_id] = adv
            active_requests.append(adv)
            self._push_request_history(adv)

        self.latest_advisories = advisories
        self.last_sim_second = req.simulationSecond
        self.last_strategy_version = req.strategyVersion
        self.last_request_id = req.requestId

        return self.get_status_snapshot(request_id=req.requestId, batch_rejections=batch_rejections)

    def handle_operator_request(
        self, op_req: OperatorEmergencyRequestPayload
    ) -> BackendEmergencyTelemetryResult:
        if op_req.simulationEpoch < self.current_epoch:
            return self._record_rejection(f"STALE_EPOCH:{op_req.simulationEpoch}<{self.current_epoch}")
        self._handle_epoch_transition(op_req.simulationEpoch)
        if op_req.requestId in self.seen_operator_request_ids:
            return self._record_rejection(f"DUPLICATE_OPERATOR_REQUEST:{op_req.requestId}")

        env = EmergencyTelemetryEnvelope(
            schemaVersion=op_req.schemaVersion,
            simulationEpoch=op_req.simulationEpoch,
            simulationSecond=op_req.simulationSecond,
            requestId=op_req.requestId,
            vehicleId=op_req.vehicleId,
            category=op_req.category,
            categorySource="explicit",
            currentIntersectionId=op_req.intersectionId,
            travelDirection=op_req.travelDirection,
            intendedNextIntersectionId=op_req.intendedNextIntersectionId,
            detectionTimestampSec=op_req.simulationSecond,
            lastUpdateTimestampSec=op_req.simulationSecond,
            estimatedArrivalSecond=None,
            trackingStatus="detected",
            sequenceNumber=1,
        )
        result = self.ingest_telemetry(env)
        if result.accepted:
            self.seen_operator_request_ids.append(op_req.requestId)
            if len(self.seen_operator_request_ids) > 100:
                self.seen_operator_request_ids = self.seen_operator_request_ids[-100:]
        return result

    def get_status_snapshot(
        self,
        request_id: Optional[str] = None,
        batch_rejections: Optional[List[str]] = None,
    ) -> EmergencyCorridorStatusResponse:
        sorted_active = self._sort_tracked_vehicles(list(self.active_by_vehicle.values()))
        sorted_recent = self._sort_tracked_vehicles(list(self.history_vehicles))
        active_reqs = sorted(
            list(self.latest_advisories.values()),
            key=lambda r: (-r.priorityScore, r.vehicleId),
        )
        return EmergencyCorridorStatusResponse(
            simulationEpoch=self.current_epoch,
            simulationSecond=self.last_sim_second,
            strategyVersion=self.last_strategy_version,
            requestId=request_id or self.last_request_id,
            authoritativeAuthority="frontend_coordinator_primary",
            acceptedTelemetryCount=self.accepted_telemetry_count,
            rejectedTelemetryCount=self.rejected_telemetry_count,
            activeVehicles=sorted_active,
            recentVehicles=sorted_recent,
            advisoriesByIntersection=dict(self.latest_advisories),
            activeRequests=active_reqs,
            recentRequests=list(self.history_requests),
            rejectedReasons=batch_rejections if batch_rejections is not None else list(self.rejected_reasons),
        )


DEFAULT_EMERGENCY_SERVICE = BackendEmergencySyncService()

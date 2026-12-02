import sys
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app  # noqa: E402
from services.emergency_service import BackendEmergencySyncService, EmergencySyncRequest  # noqa: E402


def make_intersections(phase: str = "EAST_WEST_GREEN", ew_wait: int = 10):
    return [
        {
            "intersectionId": nid,
            "currentPhase": phase,
            "phaseTimeElapsed": 12,
            "minGreen": 10,
            "maxGreen": 60,
            "starvationThreshold": 50,
            "nsMaxWaitTime": 12,
            "ewMaxWaitTime": ew_wait,
            "emergencyDirection": None,
            "strategy": "webster",
            "strategyVersion": 0,
        }
        for nid in ("int-01", "int-02", "int-03")
    ]


class Stage63BackendEmergencyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def setUp(self) -> None:
        self.client.post("/api/emergency/reset?simulationEpoch=0")

    def test_valid_and_invalid_telemetry_ingestion(self) -> None:
        # 1. Valid explicit ambulance telemetry accepted
        ok_res = self.client.post(
            "/api/emergency/telemetry",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 10,
                "vehicleId": "amb-py-1",
                "category": "ambulance",
                "categorySource": "explicit",
                "currentIntersectionId": "int-01",
                "travelDirection": "south",
                "intendedNextIntersectionId": "int-02",
                "detectionTimestampSec": 8,
                "lastUpdateTimestampSec": 10,
                "estimatedArrivalSecond": 20,
                "trackingStatus": "in_transit",
                "sequenceNumber": 1,
            },
        )
        self.assertEqual(ok_res.status_code, 200)
        body = ok_res.json()
        self.assertTrue(body["accepted"])
        self.assertEqual(body["vehicle"]["category"], "ambulance")
        self.assertEqual(body["vehicle"]["remainingTravelTimeSec"], 10)

        # 2. Duplicate same-tick/same-state rejected
        dup_res = self.client.post(
            "/api/emergency/telemetry",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 10,
                "vehicleId": "amb-py-1",
                "category": "ambulance",
                "categorySource": "explicit",
                "currentIntersectionId": "int-01",
                "travelDirection": "south",
                "intendedNextIntersectionId": "int-02",
                "detectionTimestampSec": 8,
                "lastUpdateTimestampSec": 10,
                "estimatedArrivalSecond": 20,
                "trackingStatus": "in_transit",
                "sequenceNumber": 2,
            },
        )
        self.assertEqual(dup_res.status_code, 200)
        self.assertFalse(dup_res.json()["accepted"])
        self.assertIn("DUPLICATE_UPDATE", dup_res.json()["rejectionReason"])

        # 3. Stale timestamp rejected
        stale_res = self.client.post(
            "/api/emergency/telemetry",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 25,
                "vehicleId": "amb-stale",
                "category": "fire_truck",
                "currentIntersectionId": "int-01",
                "travelDirection": "south",
                "intendedNextIntersectionId": "int-02",
                "detectionTimestampSec": 2,
                "lastUpdateTimestampSec": 5,
                "trackingStatus": "detected",
                "sequenceNumber": 1,
            },
        )
        self.assertFalse(stale_res.json()["accepted"])
        self.assertIn("STALE_TIMESTAMP", stale_res.json()["rejectionReason"])

        # 4. Out-of-order sequence rejected
        ooo_res = self.client.post(
            "/api/emergency/telemetry",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 12,
                "vehicleId": "amb-py-1",
                "category": "ambulance",
                "currentIntersectionId": "int-01",
                "travelDirection": "south",
                "intendedNextIntersectionId": "int-02",
                "detectionTimestampSec": 8,
                "lastUpdateTimestampSec": 12,
                "estimatedArrivalSecond": 17,
                "trackingStatus": "approaching",
                "sequenceNumber": 1,  # <= existing seq 1
            },
        )
        self.assertFalse(ooo_res.json()["accepted"])
        self.assertIn("OUT_OF_ORDER_SEQUENCE", ooo_res.json()["rejectionReason"])

        # 5. Same-leg lifecycle regression rejected (in_transit -> detected on same node/leg)
        reg_res = self.client.post(
            "/api/emergency/telemetry",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 12,
                "vehicleId": "amb-py-1",
                "category": "ambulance",
                "currentIntersectionId": "int-01",
                "travelDirection": "south",
                "intendedNextIntersectionId": "int-02",
                "detectionTimestampSec": 8,
                "lastUpdateTimestampSec": 12,
                "trackingStatus": "detected",
                "sequenceNumber": 5,
            },
        )
        self.assertFalse(reg_res.json()["accepted"])
        self.assertIn("INVALID_LIFECYCLE_REGRESSION", reg_res.json()["rejectionReason"])

        # 6. Invalid route hop rejected (int-01 south cannot jump directly to int-03)
        bad_route = self.client.post(
            "/api/emergency/telemetry",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 12,
                "vehicleId": "pol-bad-route",
                "category": "police",
                "currentIntersectionId": "int-01",
                "travelDirection": "south",
                "intendedNextIntersectionId": "int-03",
                "detectionTimestampSec": 12,
                "lastUpdateTimestampSec": 12,
                "trackingStatus": "detected",
                "sequenceNumber": 1,
            },
        )
        self.assertFalse(bad_route.json()["accepted"])
        self.assertIn("INVALID_ROUTE", bad_route.json()["rejectionReason"])

        # 7. Malformed Pydantic schema returns HTTP 422
        bad_schema = self.client.post(
            "/api/emergency/telemetry",
            json={
                "schemaVersion": "2.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 12,
                "vehicleId": "amb-x",
                "category": "helicopter",
                "currentIntersectionId": "int-01",
                "travelDirection": "south",
                "detectionTimestampSec": 10,
                "lastUpdateTimestampSec": 12,
                "trackingStatus": "detected",
            },
        )
        self.assertEqual(bad_schema.status_code, 422)

    def test_corridor_sync_priority_ranking_parity_and_safety_bounds(self) -> None:
        # Police vs Ambulance competing at int-02 at identical ETA -> Ambulance must win deterministically
        sync_res = self.client.post(
            "/api/emergency/sync",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 1,
                "simulationSecond": 20,
                "strategyVersion": 2,
                "requestId": "sync-e1-v2-t20-r1",
                "telemetry": [
                    {
                        "schemaVersion": "1.0.0",
                        "simulationEpoch": 1,
                        "simulationSecond": 20,
                        "vehicleId": "pol-ew",
                        "category": "police",
                        "categorySource": "explicit",
                        "currentIntersectionId": "int-02",
                        "travelDirection": "east",
                        "intendedNextIntersectionId": None,
                        "detectionTimestampSec": 18,
                        "lastUpdateTimestampSec": 20,
                        "estimatedArrivalSecond": None,
                        "trackingStatus": "detected",
                        "sequenceNumber": 1,
                    },
                    {
                        "schemaVersion": "1.0.0",
                        "simulationEpoch": 1,
                        "simulationSecond": 20,
                        "vehicleId": "amb-ns",
                        "category": "ambulance",
                        "categorySource": "explicit",
                        "currentIntersectionId": "int-02",
                        "travelDirection": "south",
                        "intendedNextIntersectionId": "int-03",
                        "detectionTimestampSec": 18,
                        "lastUpdateTimestampSec": 20,
                        "estimatedArrivalSecond": None,
                        "trackingStatus": "detected",
                        "sequenceNumber": 2,
                    },
                ],
                "intersections": make_intersections(phase="EAST_WEST_GREEN", ew_wait=10),
            },
        )
        self.assertEqual(sync_res.status_code, 200)
        body = sync_res.json()
        self.assertEqual(body["authoritativeAuthority"], "frontend_coordinator_primary")
        self.assertIn("int-02", body["advisoriesByIntersection"])
        adv = body["advisoriesByIntersection"]["int-02"]
        self.assertEqual(adv["vehicleId"], "amb-ns")
        self.assertEqual(adv["requestedAxis"], "NORTH_SOUTH")
        self.assertEqual(adv["recommendedPhase"], "NORTH_SOUTH")
        self.assertEqual(adv["status"], "preparing")
        self.assertTrue(adv["safetyValidated"])

        # Duplicate sync requestId rejected cleanly
        dup_sync = self.client.post(
            "/api/emergency/sync",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 1,
                "simulationSecond": 20,
                "strategyVersion": 2,
                "requestId": "sync-e1-v2-t20-r1",
                "telemetry": [],
                "intersections": make_intersections(),
            },
        )
        self.assertEqual(dup_sync.status_code, 200)
        self.assertTrue(any("DUPLICATE_SYNC_REQUEST" in r for r in dup_sync.json()["rejectedReasons"]))

        # Starvation fairness safety guard: when EW wait >= starvationThreshold (50s),
        # safety_validator forbids overriding starving EW axis
        starv_sync = self.client.post(
            "/api/emergency/sync",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 1,
                "simulationSecond": 22,
                "strategyVersion": 2,
                "requestId": "sync-e1-v2-t22-r2",
                "telemetry": [
                    {
                        "schemaVersion": "1.0.0",
                        "simulationEpoch": 1,
                        "simulationSecond": 22,
                        "vehicleId": "amb-ns-2",
                        "category": "ambulance",
                        "categorySource": "explicit",
                        "currentIntersectionId": "int-02",
                        "travelDirection": "south",
                        "intendedNextIntersectionId": "int-03",
                        "detectionTimestampSec": 20,
                        "lastUpdateTimestampSec": 22,
                        "estimatedArrivalSecond": None,
                        "trackingStatus": "detected",
                        "sequenceNumber": 3,
                    },
                ],
                "intersections": make_intersections(phase="EAST_WEST_GREEN", ew_wait=52),
            },
        )
        self.assertEqual(starv_sync.status_code, 200)
        starv_adv = starv_sync.json()["advisoriesByIntersection"]["int-02"]
        self.assertEqual(starv_adv["recommendedPhase"], "EAST_WEST")
        self.assertFalse(starv_adv["safetyValidated"])

        # Stale epoch rejected with HTTP 409
        stale_epoch = self.client.post(
            "/api/emergency/sync",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 25,
                "strategyVersion": 2,
                "requestId": "sync-old-epoch",
                "telemetry": [],
                "intersections": make_intersections(),
            },
        )
        self.assertEqual(stale_epoch.status_code, 409)

    def test_operator_dispatch_and_status_endpoint(self) -> None:
        # Valid operator fire truck dispatch
        op_ok = self.client.post(
            "/api/emergency/operator",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 2,
                "simulationSecond": 15,
                "requestId": "op-1",
                "vehicleId": "op-fire-15",
                "category": "fire_truck",
                "intersectionId": "int-01",
                "travelDirection": "south",
                "intendedNextIntersectionId": "int-02",
            },
        )
        self.assertEqual(op_ok.status_code, 200)
        self.assertTrue(op_ok.json()["accepted"])

        # Invalid hop rejected identically to automated telemetry
        op_bad = self.client.post(
            "/api/emergency/operator",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 2,
                "simulationSecond": 16,
                "requestId": "op-2",
                "vehicleId": "op-fire-bad",
                "category": "fire_truck",
                "intersectionId": "int-01",
                "travelDirection": "south",
                "intendedNextIntersectionId": "int-03",
            },
        )
        self.assertEqual(op_bad.status_code, 200)
        self.assertFalse(op_bad.json()["accepted"])
        self.assertIn("INVALID_ROUTE", op_bad.json()["rejectionReason"])

        status_res = self.client.get("/api/emergency/status")
        self.assertEqual(status_res.status_code, 200)
        self.assertEqual(status_res.json()["simulationEpoch"], 2)
        self.assertEqual(len(status_res.json()["activeVehicles"]), 1)

        # Duplicate operator requestId rejected even for distinct vehicleId
        op_dup_req = self.client.post(
            "/api/emergency/operator",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 2,
                "simulationSecond": 17,
                "requestId": "op-1",
                "vehicleId": "op-fire-duplicate-reqid",
                "category": "fire_truck",
                "intersectionId": "int-01",
                "travelDirection": "south",
                "intendedNextIntersectionId": "int-02",
            },
        )
        self.assertEqual(op_dup_req.status_code, 200)
        self.assertFalse(op_dup_req.json()["accepted"])
        self.assertIn("DUPLICATE_OPERATOR_REQUEST", op_dup_req.json()["rejectionReason"])

    def test_out_of_order_sync_simultaneous_intersections_and_bounded_memory(self) -> None:
        # 1. Advance sync to simulationSecond=30 with two simultaneous emergencies at int-01 and int-03
        res_t30 = self.client.post(
            "/api/emergency/sync",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 3,
                "simulationSecond": 30,
                "strategyVersion": 1,
                "requestId": "sync-e3-t30",
                "telemetry": [
                    {
                        "schemaVersion": "1.0.0",
                        "simulationEpoch": 3,
                        "simulationSecond": 30,
                        "vehicleId": "amb-int01",
                        "category": "ambulance",
                        "categorySource": "explicit",
                        "currentIntersectionId": "int-01",
                        "travelDirection": "south",
                        "intendedNextIntersectionId": "int-02",
                        "detectionTimestampSec": 28,
                        "lastUpdateTimestampSec": 30,
                        "estimatedArrivalSecond": None,
                        "trackingStatus": "detected",
                        "sequenceNumber": 1,
                    },
                    {
                        "schemaVersion": "1.0.0",
                        "simulationEpoch": 3,
                        "simulationSecond": 30,
                        "vehicleId": "fire-int03",
                        "category": "fire_truck",
                        "categorySource": "explicit",
                        "currentIntersectionId": "int-03",
                        "travelDirection": "west",
                        "intendedNextIntersectionId": None,
                        "detectionTimestampSec": 29,
                        "lastUpdateTimestampSec": 30,
                        "estimatedArrivalSecond": None,
                        "trackingStatus": "detected",
                        "sequenceNumber": 1,
                    },
                ],
                "intersections": make_intersections(),
            },
        )
        self.assertEqual(res_t30.status_code, 200)
        body30 = res_t30.json()
        self.assertIn("int-01", body30["advisoriesByIntersection"])
        self.assertIn("int-03", body30["advisoriesByIntersection"])
        self.assertEqual(body30["advisoriesByIntersection"]["int-01"]["vehicleId"], "amb-int01")
        self.assertEqual(body30["advisoriesByIntersection"]["int-03"]["vehicleId"], "fire-int03")

        # 2. Out-of-order sync (t=18 < last_sim_second=30) with new requestId must NOT regress state
        res_ooo = self.client.post(
            "/api/emergency/sync",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 3,
                "simulationSecond": 18,
                "strategyVersion": 1,
                "requestId": "sync-e3-t18-delayed",
                "telemetry": [],
                "intersections": make_intersections(),
            },
        )
        self.assertEqual(res_ooo.status_code, 200)
        ooo_body = res_ooo.json()
        self.assertEqual(ooo_body["simulationSecond"], 30)
        self.assertEqual(len(ooo_body["activeVehicles"]), 2)
        self.assertTrue(any("OUT_OF_ORDER_SYNC_SECOND" in r for r in ooo_body["rejectedReasons"]))

        # 3. Simulated backend restart (fresh service instance reconstructs cleanly from next sync)
        fresh = BackendEmergencySyncService()
        reconstructed = fresh.evaluate_corridor_sync(
            EmergencySyncRequest(
                schemaVersion="1.0.0",
                simulationEpoch=3,
                simulationSecond=32,
                strategyVersion=2,
                requestId="sync-after-restart",
                telemetry=[
                    {
                        "schemaVersion": "1.0.0",
                        "simulationEpoch": 3,
                        "simulationSecond": 32,
                        "vehicleId": v["vehicleId"],
                        "category": v["category"],
                        "categorySource": v["categorySource"],
                        "currentIntersectionId": v["currentIntersectionId"],
                        "travelDirection": v["travelDirection"],
                        "intendedNextIntersectionId": v["intendedNextIntersectionId"],
                        "detectionTimestampSec": v["detectionTimestampSec"],
                        "lastUpdateTimestampSec": 32,
                        "estimatedArrivalSecond": v["estimatedArrivalSecond"],
                        "trackingStatus": v["trackingStatus"],
                        "sequenceNumber": v["sequenceNumber"] + 1,
                    }
                    for v in body30["activeVehicles"]
                ],  # type: ignore[arg-type]
                intersections=make_intersections(),  # type: ignore[arg-type]
            )
        )
        self.assertEqual(reconstructed.simulationEpoch, 3)
        self.assertEqual(reconstructed.simulationSecond, 32)
        self.assertEqual(len(reconstructed.activeVehicles), 2)

        # 4. Bounded memory soak check across >120 syncs and >40 distinct vehicles
        for i in range(120):
            sec = 40 + i
            v_list = [
                {
                    "schemaVersion": "1.0.0",
                    "simulationEpoch": 3,
                    "simulationSecond": sec,
                    "vehicleId": f"soak-veh-{(i + k) % 40}",
                    "category": "ambulance" if k % 2 == 0 else "police",
                    "categorySource": "explicit",
                    "currentIntersectionId": "int-01",
                    "travelDirection": "south",
                    "intendedNextIntersectionId": "int-02",
                    "detectionTimestampSec": sec - 1,
                    "lastUpdateTimestampSec": sec,
                    "estimatedArrivalSecond": None,
                    "trackingStatus": "detected",
                    "sequenceNumber": i + 1,
                }
                for k in range(30)
            ]
            fresh.evaluate_corridor_sync(
                EmergencySyncRequest(
                    schemaVersion="1.0.0",
                    simulationEpoch=3,
                    simulationSecond=sec,
                    strategyVersion=2,
                    requestId=f"soak-req-{i}",
                    telemetry=v_list,  # type: ignore[arg-type]
                    intersections=make_intersections(),  # type: ignore[arg-type]
                )
            )
        self.assertLessEqual(len(fresh.active_by_vehicle), 24)
        self.assertLessEqual(len(fresh.history_vehicles), 32)
        self.assertLessEqual(len(fresh.history_requests), 32)
        self.assertLessEqual(len(fresh.seen_request_ids), 100)
        self.assertLessEqual(len(fresh.rejected_reasons), 20)


if __name__ == "__main__":
    unittest.main()

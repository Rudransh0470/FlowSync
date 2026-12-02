import sys
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app  # noqa: E402
from services.corridor_prediction import DEFAULT_CORRIDOR_PREDICTOR  # noqa: E402


def make_history(samples=15, base_arr=2, base_dep=2, start_q=10, step_delta=0):
    hist = []
    q = start_q
    for i in range(samples):
        q = max(0, q + step_delta)
        hist.append(
            {
                "second": i + 1,
                "arrivals": base_arr,
                "departures": base_dep,
                "totalQueued": q,
                "nsQueued": q // 2,
                "ewQueued": q - (q // 2),
                "avgWaitTime": 12,
                "maxWaitTime": 24,
                "maxDensity": min(100, q * 2),
            }
        )
    return hist


def make_node_input(
    node_id: str,
    sim_sec: int = 20,
    current_q: int = 16,
    max_density: int = 42,
    avg_wait: int = 16,
    max_wait: int = 28,
    last_telem_sec: int | None = 20,
    comm_available: bool = True,
    node_fresh: bool = True,
    inbound_platoon: int = 0,
    downstream_occ: int = 35,
    downstream_status: str = "AVAILABLE",
    downstream_spill: str = "NONE",
    spillback_hold: bool = False,
    green_wave: bool = False,
    emergency: bool = False,
    history=None,
):
    return {
        "intersectionId": node_id,
        "simulationSecond": sim_sec,
        "currentQueue": current_q,
        "maxDensity": max_density,
        "averageWaitTime": avg_wait,
        "maxWaitTime": max_wait,
        "nsQueued": current_q // 2,
        "ewQueued": current_q - (current_q // 2),
        "lastTelemetrySecond": last_telem_sec,
        "commAvailable": comm_available,
        "nodeTelemetryFresh": node_fresh,
        "nodeTelemetryAgeSec": (sim_sec - last_telem_sec) if last_telem_sec is not None else None,
        "inboundPlatoonVehicles": inbound_platoon,
        "inboundTransitVehicles": inbound_platoon,
        "upstreamQueueSlopePerSec": 0.1 if inbound_platoon > 0 else 0.0,
        "greenWaveActiveForNode": green_wave,
        "spillbackHoldActive": spillback_hold,
        "downstreamCapacityStatus": downstream_status,
        "downstreamSpillbackRisk": downstream_spill,
        "downstreamOccupancyPct": downstream_occ,
        "emergencyActive": emergency,
        "history": make_history() if history is None else history,
    }


class Stage71BackendCorridorPredictionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def setUp(self) -> None:
        self.client.post("/api/corridor/predict/advanced/reset?simulationEpoch=0")

    def test_valid_three_intersection_prediction_and_determinism(self) -> None:
        payload = {
            "schemaVersion": "1.0.0",
            "simulationEpoch": 0,
            "simulationSecond": 20,
            "strategyVersion": 1,
            "requestId": "advpred-e0-v1-t20-s1",
            "intersections": [
                make_node_input("int-01", current_q=14, green_wave=True),
                make_node_input(
                    "int-02",
                    current_q=26,
                    max_density=68,
                    inbound_platoon=6,
                    downstream_occ=78,
                    downstream_status="CONSTRAINED",
                    downstream_spill="HIGH",
                ),
                make_node_input("int-03", current_q=10, max_density=25),
            ],
        }
        r1 = self.client.post("/api/corridor/predict/advanced", json=payload)
        self.assertEqual(r1.status_code, 200)
        b1 = r1.json()
        self.assertEqual(b1["authoritativeAuthority"], "advisory_only")
        self.assertEqual(sorted(b1["nodePredictions"].keys()), ["int-01", "int-02", "int-03"])
        for nid in ("int-01", "int-02", "int-03"):
            node = b1["nodePredictions"][nid]
            self.assertIn("30", node["horizons"])
            self.assertIn("60", node["horizons"])
            self.assertIn("120", node["horizons"])
            self.assertIn(node["congestionTrend"], ("increasing", "stable", "decreasing"))
        self.assertIn(b1["nodePredictions"]["int-02"]["predictedSpillbackRisk"], ("HIGH", "CRITICAL"))

        # Deterministic replay after reset produces identical output
        self.client.post("/api/corridor/predict/advanced/reset?simulationEpoch=0")
        r2 = self.client.post("/api/corridor/predict/advanced", json=payload)
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(b1, r2.json())

    def test_validation_epoch_strategy_duplicate_and_out_of_order(self) -> None:
        base = {
            "schemaVersion": "1.0.0",
            "simulationEpoch": 2,
            "simulationSecond": 30,
            "strategyVersion": 3,
            "requestId": "adv-e2-t30",
            "intersections": [
                make_node_input("int-01", sim_sec=30, last_telem_sec=30),
                make_node_input("int-02", sim_sec=30, last_telem_sec=30),
                make_node_input("int-03", sim_sec=30, last_telem_sec=30),
            ],
        }
        ok = self.client.post("/api/corridor/predict/advanced", json=base)
        self.assertEqual(ok.status_code, 200)

        # Stale epoch -> HTTP 409
        stale_epoch = self.client.post(
            "/api/corridor/predict/advanced",
            json={**base, "simulationEpoch": 1, "requestId": "adv-e1-stale"},
        )
        self.assertEqual(stale_epoch.status_code, 409)

        # Duplicate requestId -> rejected cleanly without regressing
        dup = self.client.post("/api/corridor/predict/advanced", json=base)
        self.assertEqual(dup.status_code, 200)
        self.assertTrue(any("DUPLICATE_PREDICTION_REQUEST" in r for r in dup.json()["rejectedReasons"]))

        # Stale strategyVersion -> rejected cleanly
        old_strat = self.client.post(
            "/api/corridor/predict/advanced",
            json={**base, "strategyVersion": 2, "simulationSecond": 32, "requestId": "adv-old-strat"},
        )
        self.assertEqual(old_strat.status_code, 200)
        self.assertTrue(any("STALE_STRATEGY_VERSION" in r for r in old_strat.json()["rejectedReasons"]))

        # Out-of-order simulationSecond -> rejected without regressing last_sim_second
        ooo = self.client.post(
            "/api/corridor/predict/advanced",
            json={**base, "simulationSecond": 12, "requestId": "adv-ooo-sec"},
        )
        self.assertEqual(ooo.status_code, 200)
        self.assertEqual(ooo.json()["simulationSecond"], 30)
        self.assertTrue(any("OUT_OF_ORDER_SIM_SECOND" in r for r in ooo.json()["rejectedReasons"]))

        # Invalid schemaVersion / unknown intersection -> HTTP 422
        bad_schema = self.client.post(
            "/api/corridor/predict/advanced",
            json={**base, "schemaVersion": "9.9.9", "requestId": "bad-schema"},
        )
        self.assertEqual(bad_schema.status_code, 422)
        bad_node = self.client.post(
            "/api/corridor/predict/advanced",
            json={**base, "requestId": "bad-node", "intersections": [make_node_input("int-99")]},
        )
        self.assertEqual(bad_node.status_code, 422)

    def test_stale_missing_telemetry_and_bounded_memory(self) -> None:
        res = self.client.post(
            "/api/corridor/predict/advanced",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 1,
                "simulationSecond": 40,
                "strategyVersion": 0,
                "requestId": "adv-stale-miss",
                "intersections": [
                    make_node_input("int-01", sim_sec=40, last_telem_sec=40),
                    make_node_input("int-02", sim_sec=40, last_telem_sec=25, node_fresh=False),
                    make_node_input("int-03", sim_sec=40, last_telem_sec=None, history=[]),
                ],
            },
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertIn("int-02", body["staleNodeIds"])
        self.assertIn("int-03", body["missingNodeIds"])
        self.assertEqual(body["nodePredictions"]["int-02"]["telemetryStatus"], "stale")
        self.assertEqual(body["nodePredictions"]["int-03"]["telemetryStatus"], "missing")
        self.assertLessEqual(body["nodePredictions"]["int-03"]["confidence"], 0.25)

        # Soak > 120 requests and verify strictly bounded history
        for i in range(120):
            sec = 41 + i
            self.client.post(
                "/api/corridor/predict/advanced",
                json={
                    "schemaVersion": "1.0.0",
                    "simulationEpoch": 1,
                    "simulationSecond": sec,
                    "strategyVersion": 0,
                    "requestId": f"adv-soak-{i}",
                    "intersections": [
                        make_node_input("int-01", sim_sec=sec, last_telem_sec=sec),
                        make_node_input("int-02", sim_sec=sec, last_telem_sec=sec - 12, node_fresh=False),
                        make_node_input("int-03", sim_sec=sec, last_telem_sec=sec),
                    ],
                },
            )
        self.assertLessEqual(len(DEFAULT_CORRIDOR_PREDICTOR.history_snapshots), 32)
        self.assertLessEqual(len(DEFAULT_CORRIDOR_PREDICTOR.seen_request_ids), 100)
        self.assertLessEqual(len(DEFAULT_CORRIDOR_PREDICTOR.rejected_reasons), 20)


if __name__ == "__main__":
    unittest.main()

import sys
import time
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app  # noqa: E402
from services.history_service import DEFAULT_HISTORY_SERVICE  # noqa: E402


def make_rec(
    node_id="int-01",
    epoch=0,
    sim_sec=5,
    q=12,
    wait=14,
    dens=35,
    tp=6,
    served=6,
    cong="MODERATE",
    strat="webster",
    emg=0,
    spill=0,
    anom=0,
):
    return {
        "recordId": f"hrec-e{epoch}-{node_id}-t{sim_sec}",
        "schemaVersion": "1.0.0",
        "simulationEpoch": epoch,
        "simulationSecond": sim_sec,
        "wallTimestampMs": 1700000000000 + sim_sec * 1000,
        "intersectionId": node_id,
        "nsVehicles": q // 2,
        "ewVehicles": q - (q // 2),
        "totalQueueLength": q,
        "averageWaitTimeSec": wait,
        "trafficDensityPct": dens,
        "vehicleThroughputInterval": tp,
        "cumulativeVehiclesServed": served,
        "congestionLevel": cong,
        "signalPhase": "NORTH_SOUTH_GREEN",
        "phaseTimeElapsed": 6,
        "greenDurationScheduled": 28,
        "emergencyEventCount": emg,
        "spillbackEventCount": spill,
        "anomalyCount": anom,
        "optimizationStrategy": strat,
    }


class Stage73BackendHistoricalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def setUp(self) -> None:
        DEFAULT_HISTORY_SERVICE.clear_all()

    def test_empty_dataset_and_schema_validation(self) -> None:
        s_empty = self.client.get("/api/history/summary")
        self.assertEqual(s_empty.status_code, 200)
        b = s_empty.json()
        self.assertEqual(b["authoritativeAuthority"], "analytics_read_only")
        self.assertEqual(b["retainedRecordsCount"], 0)
        self.assertEqual(b["trends"], [])
        self.assertEqual(b["summary"]["congestionDirection"], "insufficient_data")

        # Malformed schema / unknown intersection / invalid phase -> HTTP 422
        bad_node = self.client.post(
            "/api/history/record",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 5,
                "requestId": "bad-node-1",
                "records": [make_rec(node_id="int-99")],
            },
        )
        self.assertEqual(bad_node.status_code, 422)

    def test_record_query_trends_comparison_dedup_ooo_and_epoch_reset(self) -> None:
        # Ingest records spanning 1m, 5m, 15m buckets across all 3 nodes
        tp_totals = {"int-01": 0, "int-02": 0, "int-03": 0}
        for idx, sim_sec in enumerate((5, 65, 125, 305)):
            batch = []
            for nid in ("int-01", "int-02", "int-03"):
                tp = 8 if nid == "int-01" else 5
                tp_totals[nid] += tp
                q = 26 if (nid == "int-02" and sim_sec == 125) else (10 + idx * 3)
                wait = 32 if (nid == "int-02" and sim_sec == 125) else (12 + idx * 2)
                cong = "HIGH" if q >= 22 else "MODERATE"
                batch.append(
                    make_rec(
                        node_id=nid,
                        epoch=1,
                        sim_sec=sim_sec,
                        q=q,
                        wait=wait,
                        dens=min(100, q * 3),
                        tp=tp,
                        served=tp_totals[nid],
                        cong=cong,
                        strat="webster" if sim_sec < 125 else "predictive",
                    )
                )
            res = self.client.post(
                "/api/history/record",
                json={
                    "schemaVersion": "1.0.0",
                    "simulationEpoch": 1,
                    "simulationSecond": sim_sec,
                    "requestId": f"hreq-e1-t{sim_sec}",
                    "records": batch,
                },
            )
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()["acceptedRecords"], 3)

        # Duplicate requestId rejected cleanly
        dup_req = self.client.post(
            "/api/history/record",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 1,
                "simulationSecond": 305,
                "requestId": "hreq-e1-t305",
                "records": [make_rec(epoch=1, sim_sec=305)],
            },
        ).json()
        self.assertEqual(dup_req["acceptedRecords"], 0)
        self.assertGreaterEqual(dup_req["duplicateRejections"], 1)

        # Out-of-order timestamp rejected without corrupting timeline
        ooo = self.client.post(
            "/api/history/record",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 1,
                "simulationSecond": 310,
                "requestId": "hreq-e1-ooo",
                "records": [make_rec(node_id="int-01", epoch=1, sim_sec=50)],
            },
        ).json()
        self.assertEqual(ooo["acceptedRecords"], 0)
        self.assertTrue(any("OUT_OF_ORDER_RECORD" in r for r in ooo["rejectedReasons"]))

        # Verify 1m (60s), 5m (300s), 15m (900s) aggregations
        t60 = self.client.get("/api/history/trends?simulationEpoch=1&windowSec=60").json()
        t300 = self.client.get("/api/history/trends?simulationEpoch=1&windowSec=300").json()
        t900 = self.client.get("/api/history/trends?simulationEpoch=1&windowSec=900").json()
        self.assertEqual(len(t60["trends"]), 4)
        self.assertEqual(len(t300["trends"]), 2)
        self.assertEqual(len(t900["trends"]), 1)

        comp = self.client.get("/api/history/comparison?simulationEpoch=1&windowSec=60").json()
        self.assertEqual(len(comp["comparisons"]), 3)
        self.assertEqual(comp["peakAnalysis"]["highestAvgQueueWindow"], "T+120s..180s")

        q_res = self.client.post(
            "/api/history/query",
            json={"simulationEpoch": 1, "intersectionId": "int-02", "windowSec": 60, "startSimSec": 60, "endSimSec": 200},
        ).json()
        self.assertEqual(q_res["filteredRecordsCount"], 2)

        # Reset epoch -> 2 isolates and rejects stale epoch 1 batch with HTTP 409
        rst = self.client.post("/api/history/reset?simulationEpoch=2")
        self.assertEqual(rst.status_code, 200)
        stale_ep = self.client.post(
            "/api/history/record",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 1,
                "simulationSecond": 320,
                "requestId": "hreq-stale-epoch",
                "records": [make_rec(epoch=1, sim_sec=320)],
            },
        )
        self.assertEqual(stale_ep.status_code, 409)

    def test_bounded_retention_and_backend_latency(self) -> None:
        t0 = time.perf_counter()
        # Ingest 200 intervals * 3 nodes = 600 records on epoch 3 (cap MAX_RECORDS_PER_EPOCH = 540)
        for i in range(200):
            sec = (i + 1) * 5
            self.client.post(
                "/api/history/record",
                json={
                    "schemaVersion": "1.0.0",
                    "simulationEpoch": 3,
                    "simulationSecond": sec,
                    "requestId": f"hsoak-{i}",
                    "records": [
                        make_rec(node_id=nid, epoch=3, sim_sec=sec, tp=4, served=4 * (i + 1))
                        for nid in ("int-01", "int-02", "int-03")
                    ],
                },
            )
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self.assertEqual(len(DEFAULT_HISTORY_SERVICE.records_by_epoch[3]), 540)
        self.assertLessEqual(len(DEFAULT_HISTORY_SERVICE.seen_request_ids), 100)
        self.assertLess(elapsed_ms / 200.0, 25.0)


if __name__ == "__main__":
    unittest.main()

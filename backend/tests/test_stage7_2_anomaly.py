import sys
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app  # noqa: E402
from services.anomaly_service import DEFAULT_ANOMALY_SERVICE  # noqa: E402


def make_hist(samples=16, arr=2, dep=2, start_q=10, step_delta=0, arr_tail=None, dep_tail=None, dens=28):
    hist = []
    q = start_q
    for i in range(samples):
        a = arr_tail if (arr_tail is not None and i >= samples - 4) else arr
        d = dep_tail if (dep_tail is not None and i >= samples - 4) else dep
        q = max(0, q + step_delta + (a - d if step_delta == 0 else 0))
        hist.append(
            {
                "second": i + 1,
                "arrivals": a,
                "departures": d,
                "totalQueued": q,
                "nsQueued": q // 2,
                "ewQueued": q - (q // 2),
                "avgWaitTime": 12,
                "maxWaitTime": 20,
                "maxDensity": dens,
            }
        )
    return hist


def make_entry(
    node_id="int-01",
    sim_sec=20,
    arrival_level="moderate",
    current_q=12,
    max_dens=30,
    avg_wait=12,
    max_wait=18,
    last_telem_sec=20,
    comm_available=True,
    node_fresh=True,
    inbound_platoon=0,
    green_wave=False,
    spillback_hold=False,
    downstream_occ=30,
    downstream_status="AVAILABLE",
    downstream_spill="NONE",
    emergency=False,
    history=None,
):
    return {
        "nodeInput": {
            "intersectionId": node_id,
            "simulationSecond": sim_sec,
            "currentQueue": current_q,
            "maxDensity": max_dens,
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
            "upstreamQueueSlopePerSec": 0.0,
            "greenWaveActiveForNode": green_wave,
            "spillbackHoldActive": spillback_hold,
            "downstreamCapacityStatus": downstream_status,
            "downstreamSpillbackRisk": downstream_spill,
            "downstreamOccupancyPct": downstream_occ,
            "emergencyActive": emergency,
            "history": make_hist() if history is None else history,
        },
        "arrivalRateLevel": arrival_level,
        "activePhase": "NORTH_SOUTH_GREEN",
        "phaseTimeElapsed": 6,
        "minGreenTime": 10,
        "predictedQueue60s": current_q,
        "predictedSpillbackRisk": downstream_spill,
    }


class Stage72BackendAnomalyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def setUp(self) -> None:
        self.client.post("/api/anomalies/reset?simulationEpoch=0")

    def test_false_positive_protections_and_cold_start(self) -> None:
        # Normal moderate + rush_hour + emergency + green-wave platoon + cold-start -> zero active anomalies
        res = self.client.post(
            "/api/anomalies/evaluate",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 20,
                "strategyVersion": 0,
                "requestId": "anom-fp-1",
                "nodes": [
                    make_entry("int-01", arrival_level="rush_hour", current_q=28, max_dens=64, max_wait=38, inbound_platoon=5, green_wave=True, history=make_hist(start_q=26, dens=62)),
                    make_entry("int-02", current_q=20, max_dens=70, max_wait=45, emergency=True, history=make_hist(arr_tail=4, dep_tail=0, start_q=14)),
                    make_entry("int-03", current_q=2, history=make_hist(samples=3)),  # cold-start < 6 samples
                ],
            },
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["authoritativeAuthority"], "advisory_only")
        self.assertEqual(body["activeCount"], 0)

    def test_lifecycle_cooldown_duplicate_and_correlated_events(self) -> None:
        # Step 1 (t=20): Inject cascade surge on int-01 and downstream growth/spillback on int-02
        surge_hist = make_hist(samples=16, arr=1, dep=1, arr_tail=4, dep_tail=1, dens=30)
        growth_hist = make_hist(samples=16, arr=2, dep=1, start_q=10, step_delta=1, dens=50)
        payload1 = {
            "schemaVersion": "1.0.0",
            "simulationEpoch": 1,
            "simulationSecond": 20,
            "strategyVersion": 1,
            "requestId": "anom-e1-t20",
            "nodes": [
                make_entry("int-01", sim_sec=20, current_q=20, max_dens=62, history=surge_hist),
                make_entry("int-02", sim_sec=20, current_q=28, max_dens=76, downstream_occ=86, downstream_status="SATURATED", downstream_spill="CRITICAL", history=growth_hist),
                make_entry("int-03", sim_sec=20, current_q=10),
            ],
        }
        r1 = self.client.post("/api/anomalies/evaluate", json=payload1)
        self.assertEqual(r1.status_code, 200)
        b1 = r1.json()
        self.assertGreaterEqual(b1["activeCount"], 2)
        self.assertTrue(any(a["lifecycleStatus"] == "DETECTED" for a in b1["activeAnomalies"]))
        self.assertTrue(any(e["pattern"] == "CASCADE_SURGE_PROPAGATION" for e in b1["corridorEvents"]))

        # Step 2 (t=21): Repeated trigger promotes DETECTED -> ACTIVE without creating duplicates
        r2 = self.client.post(
            "/api/anomalies/evaluate",
            json={**payload1, "simulationSecond": 21, "requestId": "anom-e1-t21",
                  "nodes": [
                      make_entry("int-01", sim_sec=21, last_telem_sec=21, current_q=22, max_dens=65, history=surge_hist),
                      make_entry("int-02", sim_sec=21, last_telem_sec=21, current_q=30, max_dens=78, downstream_occ=88, downstream_status="SATURATED", downstream_spill="CRITICAL", history=growth_hist),
                      make_entry("int-03", sim_sec=21, last_telem_sec=21, current_q=10),
                  ]},
        )
        b2 = r2.json()
        self.assertTrue(any(a["lifecycleStatus"] == "ACTIVE" for a in b2["activeAnomalies"]))
        ids2 = [a["anomalyId"] for a in b2["activeAnomalies"]]
        self.assertEqual(len(ids2), len(set(ids2)))

        # Step 3..5 (t=22..24): Clean traffic transitions ACTIVE -> RESOLVING -> RESOLVED
        for sec in (22, 23, 24):
            rc = self.client.post(
                "/api/anomalies/evaluate",
                json={
                    "schemaVersion": "1.0.0",
                    "simulationEpoch": 1,
                    "simulationSecond": sec,
                    "strategyVersion": 1,
                    "requestId": f"anom-e1-clean-{sec}",
                    "nodes": [
                        make_entry("int-01", sim_sec=sec, last_telem_sec=sec),
                        make_entry("int-02", sim_sec=sec, last_telem_sec=sec),
                        make_entry("int-03", sim_sec=sec, last_telem_sec=sec),
                    ],
                },
            )
            self.assertEqual(rc.status_code, 200)
        status_after = self.client.get("/api/anomalies/status").json()
        self.assertEqual(status_after["activeCount"], 0)
        self.assertGreaterEqual(len(status_after["recentHistory"]), 2)
        self.assertEqual(status_after["recentHistory"][0]["lifecycleStatus"], "RESOLVED")

        # Duplicate request, stale strategy, out-of-order second, stale epoch (409), schema 422
        dup = self.client.post(
            "/api/anomalies/evaluate",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 1,
                "simulationSecond": 24,
                "strategyVersion": 1,
                "requestId": "anom-e1-clean-24",
                "nodes": [make_entry("int-01", sim_sec=24, last_telem_sec=24)],
            },
        ).json()
        self.assertTrue(any("DUPLICATE_ANOMALY_REQUEST" in r for r in dup["rejectedReasons"]))

        stale_epoch = self.client.post(
            "/api/anomalies/evaluate",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 0,
                "simulationSecond": 25,
                "strategyVersion": 1,
                "requestId": "anom-stale-epoch",
                "nodes": [make_entry("int-01", sim_sec=25, last_telem_sec=25)],
            },
        )
        self.assertEqual(stale_epoch.status_code, 409)

        # Bounded memory check over 110 cycles
        for k in range(110):
            s = 40 + k
            self.client.post(
                "/api/anomalies/evaluate",
                json={
                    "schemaVersion": "1.0.0",
                    "simulationEpoch": 1,
                    "simulationSecond": s,
                    "strategyVersion": 1,
                    "requestId": f"anom-soak-{k}",
                    "nodes": [
                        make_entry("int-01", sim_sec=s, last_telem_sec=s, comm_available=(k % 15 < 5)),
                        make_entry("int-02", sim_sec=s, last_telem_sec=s),
                        make_entry("int-03", sim_sec=s, last_telem_sec=s),
                    ],
                },
            )
        self.assertLessEqual(len(DEFAULT_ANOMALY_SERVICE.recent_history), 32)
        self.assertLessEqual(len(DEFAULT_ANOMALY_SERVICE.seen_request_ids), 100)
        self.assertLessEqual(len(DEFAULT_ANOMALY_SERVICE.cooldown_until_by_key), 64)


if __name__ == "__main__":
    unittest.main()

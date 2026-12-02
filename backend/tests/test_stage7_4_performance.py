import sys
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app  # noqa: E402
from services.history_service import DEFAULT_HISTORY_SERVICE  # noqa: E402
from services.performance_service import DEFAULT_PERFORMANCE_SERVICE  # noqa: E402


def make_strategy_rep(strat="webster", served=120, avg_q=14.0, avg_w=16.0):
    return {
        "strategy": strat,
        "sampleCount": 24,
        "runCount": 1,
        "durationSec": 120,
        "dataOrigin": "controlled_benchmark",
        "sufficientData": True,
        "efficiency": {
            "uniqueCorridorVehiclesServed": served,
            "intersectionPassesServed": served + 40,
            "avgThroughputPerMin": round(served / 2.0, 1),
            "avgQueueLength": avg_q,
            "maxQueueLength": int(avg_q * 2),
            "avgWaitTimeSec": avg_w,
            "maxWaitTimeSec": int(avg_w * 2.5),
            "avgDensityPct": 38.0,
            "maxDensityPct": 72,
        },
        "congestion": {
            "congestionIntervals": 4,
            "congestionDurationSec": 20,
            "congestionFrequencyPct": 16.7,
            "spillbackIncidents": 1,
            "downstreamSaturationDurationSec": 12,
        },
        "emergency": {
            "totalEmergencyUnits": 1,
            "completedEmergencyUnits": 1,
            "emergencyCompletionRatePct": 100.0,
            "avgEmergencyResponseTimeSec": 2.0,
            "avgEmergencyClearanceTimeSec": 45.0,
            "emergencyPreemptionActivations": 2,
            "safetyInvariantViolations": 0,
        },
        "corridor": {
            "transitArrivalsCount": 40,
            "avgCorridorTravelTimeSec": 15.0,
            "platoonArrivalRatePct": 85.0,
            "greenWaveArrivalRatePct": 65.0,
            "stopsPerVehicle": 0.35,
        },
        "variability": None,
        "confidenceNote": "Controlled simulation test fixture.",
    }


def make_benchmark_payload(bench_id="bench-e1-moderate-s8400-d120-r1", epoch=1, scenario="moderate", sim_sec=20, req_id="perf-req-1"):
    return {
        "schemaVersion": "1.0.0",
        "simulationEpoch": epoch,
        "simulationSecond": sim_sec,
        "requestId": req_id,
        "benchmark": {
            "benchmarkId": bench_id,
            "schemaVersion": "1.0.0",
            "simulationEpoch": epoch,
            "generatedAtSimSec": sim_sec,
            "authoritativeAuthority": "analytics_read_only",
            "config": {
                "scenario": scenario,
                "durationSec": 120,
                "baseSeed": 8400,
                "collectionIntervalSec": 5,
                "greenWaveEnabled": True,
                "enableSpillbackProtection": True,
                "enableCorridorEmergencyPreemption": True,
                "repeatedRuns": 1,
            },
            "strategyReports": [
                make_strategy_rep("fixed", 110, 18.0, 22.0),
                make_strategy_rep("webster", 122, 15.0, 17.5),
                make_strategy_rep("predictive", 128, 13.5, 15.8),
            ],
            "intersectionReports": [
                {
                    "intersectionId": nid,
                    "recordCount": 8,
                    "totalServed": 45 if nid == "int-01" else 40,
                    "throughputSharePct": 36.0 if nid == "int-01" else 32.0,
                    "avgQueueLength": 16.0 if nid == "int-02" else 12.0,
                    "maxQueueLength": 28,
                    "queueSharePct": 40.0 if nid == "int-02" else 30.0,
                    "avgWaitTimeSec": 21.0 if nid == "int-02" else 14.0,
                    "maxWaitTimeSec": 45,
                    "avgDensityPct": 42.0,
                    "congestionFrequencyPct": 25.0 if nid == "int-02" else 12.5,
                    "spillbackIncidents": 1 if nid == "int-02" else 0,
                    "emergencyActivations": 1,
                    "bottleneckScore": 39.8 if nid == "int-02" else 24.7,
                    "roles": ["Primary Bottleneck"] if nid == "int-02" else [],
                }
                for nid in ("int-01", "int-02", "int-03")
            ],
            "featureImpacts": [],
            "bestThroughputStrategy": "predictive",
            "lowestWaitStrategy": "predictive",
            "bottleneckIntersectionId": "int-02",
            "highestThroughputIntersectionId": "int-01",
            "highestWaitIntersectionId": "int-02",
            "mostCongestedIntersectionId": "int-02",
            "safetyInvariantVerified": True,
            "methodologyNote": "Test controlled run.",
        },
        "liveTelemetry": {
            "simulationEpoch": epoch,
            "simulationSecond": sim_sec,
            "durationSec": sim_sec,
            "uniqueCorridorVehiclesServed": 25,
            "intersectionPassesServed": 34,
            "maxQueueByNode": {"int-01": 10, "int-02": 14, "int-03": 9},
            "maxWaitByNode": {"int-01": 18, "int-02": 22, "int-03": 15},
            "saturationSecondsTotal": 0,
            "transitArrivalsCount": 0,
            "transitTravelTimeSumSec": 0,
            "transitStopsOnArrivalCount": 0,
            "platoonDetectedCount": 0,
            "platoonArrivedCount": 0,
            "platoonVehiclesArrivedTotal": 0,
            "platoonVehiclesArrivedOnGreen": 0,
            "emergencyUnitsTotal": 0,
            "emergencyUnitsCompleted": 0,
            "emergencyResponseTimeSamplesSec": [],
            "emergencyClearanceTimeSamplesSec": [],
            "emergencyPreemptionActivations": 0,
            "safetyInvariantViolations": 0,
            "strategyPerNode": {"int-01": "webster", "int-02": "webster", "int-03": "webster"},
            "globalStrategy": "webster",
        },
    }


class Stage74BackendPerformanceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def setUp(self) -> None:
        DEFAULT_HISTORY_SERVICE.clear_all()
        DEFAULT_PERFORMANCE_SERVICE.clear_all()

    def test_empty_state_no_fabrication_and_endpoints(self) -> None:
        sum_res = self.client.get("/api/performance/summary")
        self.assertEqual(sum_res.status_code, 200)
        b = sum_res.json()
        self.assertEqual(b["authoritativeAuthority"], "analytics_read_only")
        # Unsupported transit / emergency metrics remain None instead of fabricated zeros
        self.assertIsNone(b["liveObservation"]["corridor"]["avgCorridorTravelTimeSec"])
        self.assertIsNone(b["liveObservation"]["corridor"]["stopsPerVehicle"])
        self.assertIsNone(b["liveObservation"]["emergency"]["avgEmergencyResponseTimeSec"])

        inter_res = self.client.get("/api/performance/intersections")
        self.assertEqual(inter_res.status_code, 200)
        self.assertEqual(len(inter_res.json()["intersections"]), 3)

        strat_res = self.client.get("/api/performance/strategies")
        self.assertEqual(strat_res.status_code, 200)
        self.assertEqual(strat_res.json()["controlledBenchmark"], [])

    def test_benchmark_submission_compare_dedup_stale_epoch_and_bounded_storage(self) -> None:
        payload = make_benchmark_payload()
        sub = self.client.post("/api/performance/benchmark", json=payload)
        self.assertEqual(sub.status_code, 200)
        sb = sub.json()
        self.assertEqual(len(sb["benchmarkRuns"]), 1)
        self.assertEqual(sb["latestBenchmark"]["bestThroughputStrategy"], "predictive")

        # Duplicate requestId rejected cleanly
        dup = self.client.post("/api/performance/benchmark", json=payload)
        self.assertEqual(dup.status_code, 200)
        self.assertGreaterEqual(dup.json()["duplicateRejections"], 1)

        # Out-of-order simulationSecond rejected cleanly
        ooo = self.client.post(
            "/api/performance/benchmark",
            json=make_benchmark_payload(bench_id="bench-ooo", sim_sec=5, req_id="perf-ooo"),
        )
        self.assertEqual(ooo.status_code, 200)
        self.assertGreaterEqual(ooo.json()["staleRejections"], 1)

        # Compare endpoint separates controlled vs historical
        cmp_res = self.client.post(
            "/api/performance/compare",
            json={
                "schemaVersion": "1.0.0",
                "simulationEpoch": 1,
                "strategies": ["fixed", "webster", "predictive"],
                "includeHistorical": True,
            },
        )
        self.assertEqual(cmp_res.status_code, 200)
        self.assertEqual(len(cmp_res.json()["controlledBenchmarkComparisons"]), 3)

        # Stale epoch -> HTTP 409
        stale_ep = self.client.post(
            "/api/performance/benchmark",
            json=make_benchmark_payload(bench_id="bench-e0", epoch=0, sim_sec=25, req_id="perf-stale-ep"),
        )
        self.assertEqual(stale_ep.status_code, 409)

        # Malformed schema -> HTTP 422
        bad_schema = self.client.post(
            "/api/performance/benchmark",
            json={**payload, "schemaVersion": "9.9.9", "requestId": "perf-bad-schema"},
        )
        self.assertEqual(bad_schema.status_code, 422)

        # Bounded retention: submit 16 distinct benchmarks -> capped at 12
        for i in range(16):
            self.client.post(
                "/api/performance/benchmark",
                json=make_benchmark_payload(
                    bench_id=f"bench-soak-{i}",
                    epoch=1,
                    sim_sec=30 + i,
                    req_id=f"perf-soak-req-{i}",
                ),
            )
        self.assertLessEqual(len(DEFAULT_PERFORMANCE_SERVICE.benchmark_runs), 12)
        self.assertLessEqual(len(DEFAULT_PERFORMANCE_SERVICE.seen_request_ids), 100)

        # Reset epoch -> 2 isolates clean
        rst = self.client.post("/api/performance/reset?simulationEpoch=2")
        self.assertEqual(rst.status_code, 200)
        self.assertEqual(rst.json()["simulationEpoch"], 2)
        self.assertEqual(rst.json()["benchmarkRuns"], [])


if __name__ == "__main__":
    unittest.main()

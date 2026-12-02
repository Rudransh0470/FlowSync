import sys
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app  # noqa: E402
from services.prediction_engine import round_half_up  # noqa: E402


def build_samples(arrivals_list, departures_list, start_queue=4):
    samples = []
    q = start_queue
    for idx, (arr, dep) in enumerate(zip(arrivals_list, departures_list), start=1):
        q = max(0, q + arr - dep)
        samples.append(
            {
                "second": idx,
                "arrivals": arr,
                "departures": dep,
                "totalQueued": q,
                "nsQueued": q // 2,
                "ewQueued": q - q // 2,
                "avgWaitTime": min(40, q),
                "maxWaitTime": min(60, q * 2),
                "maxDensity": min(100, q * 3),
            }
        )
    return samples


class Stage3BackendPredictionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def test_empty_and_low_traffic_predict_endpoint(self) -> None:
        history = build_samples([0] * 15, [0] * 15, start_queue=0)
        res = self.client.post(
            "/api/predict",
            json={
                "intersectionId": "int-01",
                "simulationSecond": 15,
                "currentQueue": 0,
                "maxDensity": 0,
                "averageWaitTime": 0,
                "maxWaitTime": 0,
                "history": history,
            },
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["riskLevel"], "LOW")
        self.assertEqual(body["trend"], "STABLE")
        self.assertEqual(body["horizons"]["30"]["predictedQueue"], 0)
        self.assertEqual(body["horizons"]["60"]["predictedQueue"], 0)
        self.assertEqual(body["horizons"]["120"]["predictedQueue"], 0)
        self.assertGreaterEqual(body["confidence"], 0.25)
        self.assertLessEqual(body["confidence"], 0.95)

    def test_increasing_decreasing_and_surge_predictions(self) -> None:
        # Increasing queue scenario
        inc_history = build_samples([2] * 20, [1] * 20, start_queue=6)
        inc_last_q = inc_history[-1]["totalQueued"]
        inc_res = self.client.post(
            "/api/predict",
            json={
                "intersectionId": "int-02",
                "simulationSecond": 20,
                "currentQueue": inc_last_q,
                "maxDensity": 75,
                "averageWaitTime": 25,
                "maxWaitTime": 42,
                "history": inc_history,
            },
        )
        self.assertEqual(inc_res.status_code, 200)
        inc_body = inc_res.json()
        self.assertEqual(inc_body["trend"], "GROWING")
        self.assertIn(inc_body["riskLevel"], ("HIGH", "CRITICAL"))
        self.assertGreater(inc_body["horizons"]["30"]["predictedQueue"], inc_last_q)
        self.assertGreater(inc_body["horizons"]["60"]["predictedQueue"], inc_body["horizons"]["30"]["predictedQueue"])

        # Decreasing queue scenario
        dec_history = build_samples([0] * 20, [1] * 20, start_queue=24)
        dec_last_q = dec_history[-1]["totalQueued"]
        dec_res = self.client.post(
            "/api/predict",
            json={
                "intersectionId": "int-02",
                "simulationSecond": 20,
                "currentQueue": dec_last_q,
                "maxDensity": 15,
                "averageWaitTime": 8,
                "maxWaitTime": 12,
                "history": dec_history,
            },
        )
        self.assertEqual(dec_res.status_code, 200)
        dec_body = dec_res.json()
        self.assertEqual(dec_body["trend"], "DECREASING")
        self.assertLessEqual(dec_body["horizons"]["60"]["predictedQueue"], dec_last_q)

        # Sudden surge detection
        surge_arr = [0] * 14 + [4, 5, 4, 5, 5, 4]
        surge_dep = [1] * 20
        surge_history = build_samples(surge_arr, surge_dep, start_queue=14)
        surge_res = self.client.post(
            "/api/predict",
            json={
                "intersectionId": "int-03",
                "simulationSecond": 20,
                "currentQueue": surge_history[-1]["totalQueued"],
                "maxDensity": 80,
                "averageWaitTime": 22,
                "maxWaitTime": 40,
                "history": surge_history,
            },
        )
        self.assertEqual(surge_res.status_code, 200)
        surge_body = surge_res.json()
        factor_codes = [f["code"] for f in surge_body["factors"]]
        self.assertIn("RECENT_SURGE", factor_codes)

    def test_corridor_predict_endpoint_multi_intersection(self) -> None:
        h1 = build_samples([1] * 12, [1] * 12, start_queue=6)
        h2 = build_samples([2] * 12, [1] * 12, start_queue=12)
        h3 = build_samples([0] * 12, [1] * 12, start_queue=14)
        res = self.client.post(
            "/api/corridor/predict",
            json={
                "simulationSecond": 12,
                "intersections": [
                    {
                        "intersectionId": "int-01",
                        "simulationSecond": 12,
                        "currentQueue": h1[-1]["totalQueued"],
                        "maxDensity": 25,
                        "averageWaitTime": 10,
                        "maxWaitTime": 15,
                        "history": h1,
                    },
                    {
                        "intersectionId": "int-02",
                        "simulationSecond": 12,
                        "currentQueue": h2[-1]["totalQueued"],
                        "maxDensity": 72,
                        "averageWaitTime": 24,
                        "maxWaitTime": 42,
                        "history": h2,
                        "upstreamArrivingSoon": 4,
                    },
                    {
                        "intersectionId": "int-03",
                        "simulationSecond": 12,
                        "currentQueue": h3[-1]["totalQueued"],
                        "maxDensity": 20,
                        "averageWaitTime": 8,
                        "maxWaitTime": 12,
                        "history": h3,
                    },
                ],
            },
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(set(body["nodeForecasts"].keys()), {"int-01", "int-02", "int-03"})
        self.assertEqual(body["highestRiskIntersectionId"], "int-02")
        self.assertIn(body["corridorRiskLevel"], ("HIGH", "CRITICAL"))

    def test_positive_and_negative_halfway_rounding_parity(self) -> None:
        # Positive halfway cases match JS Math.round()
        self.assertEqual(round_half_up(0.5), 1)
        self.assertEqual(round_half_up(2.5), 3)
        self.assertEqual(round_half_up(3.5), 4)
        self.assertEqual(round_half_up(12.5), 13)
        self.assertEqual(round_half_up(0.465, 2), 0.47)

        # Negative halfway cases match JS Math.round() (-0.5 -> 0, -1.5 -> -1, -2.5 -> -2)
        self.assertEqual(round_half_up(-0.5), 0)
        self.assertEqual(round_half_up(-1.5), -1)
        self.assertEqual(round_half_up(-2.5), -2)
        self.assertEqual(round_half_up(-56.25, 1), -56.2)
        self.assertEqual(round_half_up(-56.35, 1), -56.3)

        # Verify endpoint on empty odd upstream hint (2 + 0.5 = 2.5 -> 3, density 3*1.25 = 3.75 -> 4)
        res = self.client.post(
            "/api/predict",
            json={
                "intersectionId": "int-02",
                "simulationSecond": 5,
                "currentQueue": 2,
                "maxDensity": 10,
                "averageWaitTime": 4,
                "maxWaitTime": 6,
                "history": [],
                "upstreamArrivingSoon": 1,
            },
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["horizons"]["30"]["predictedQueue"], 3)
        self.assertEqual(body["horizons"]["30"]["predictedDensity"], 4)
        self.assertEqual(body["horizons"]["60"]["predictedDensity"], 3)
        self.assertEqual(
            body["factors"][1]["detail"],
            "Inflow (0 veh/min) closely matches discharge (0 veh/min).",
        )


if __name__ == "__main__":
    unittest.main()

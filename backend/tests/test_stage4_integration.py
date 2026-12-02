import sys
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app  # noqa: E402
from services.prediction_engine import PredictionRequestPayload, TelemetrySamplePayload, compute_congestion_forecast  # noqa: E402


def make_samples(n: int = 12):
    return [
        TelemetrySamplePayload(
            second=i,
            arrivals=2,
            departures=1,
            totalQueued=5 + i,
            nsQueued=3 + i // 2,
            ewQueued=2 + i // 2,
            avgWaitTime=10,
            maxWaitTime=18,
            maxDensity=45,
        ).model_dump()
        for i in range(1, n + 1)
    ]


class Stage4BackendIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def test_backward_compatibility_and_invalid_strategy_rejection(self) -> None:
        # Legacy Phase 1 payload without strategy field defaults cleanly to webster
        legacy = self.client.post(
            "/api/optimize",
            json={
                "nsVehicles": 10,
                "ewVehicles": 4,
                "nsDensity": 45,
                "ewDensity": 20,
                "nsMaxWaitTime": 14,
                "ewMaxWaitTime": 10,
                "currentPhase": "NORTH_SOUTH_GREEN",
            },
        )
        self.assertEqual(legacy.status_code, 200)
        body = legacy.json()
        self.assertEqual(body["strategy"], "webster")
        self.assertEqual(body["selectedPhase"], "NORTH_SOUTH")

        # Invalid strategy value rejected with HTTP 422
        bad = self.client.post(
            "/api/optimize",
            json={
                "strategy": "neural_magic",
                "nsVehicles": 6,
                "ewVehicles": 4,
                "nsDensity": 30,
                "ewDensity": 20,
                "nsMaxWaitTime": 10,
                "ewMaxWaitTime": 10,
                "currentPhase": "NORTH_SOUTH_GREEN",
            },
        )
        self.assertEqual(bad.status_code, 422)

    def test_single_endpoint_fixed_and_predictive_routing(self) -> None:
        # Fixed strategy at elapsed=38 triggers switch from NS -> EW with 28s
        res_fixed = self.client.post(
            "/api/optimize",
            json={
                "strategy": "fixed",
                "nsVehicles": 12,
                "ewVehicles": 2,
                "nsDensity": 60,
                "ewDensity": 10,
                "nsMaxWaitTime": 12,
                "ewMaxWaitTime": 8,
                "currentPhase": "NORTH_SOUTH_GREEN",
                "phaseElapsed": 38,
                "minGreen": 10,
                "maxGreen": 60,
                "starvationThreshold": 50,
            },
        )
        self.assertEqual(res_fixed.status_code, 200)
        fixed_body = res_fixed.json()
        self.assertEqual(fixed_body["strategy"], "fixed")
        self.assertEqual(fixed_body["selectedPhase"], "EAST_WEST")
        self.assertEqual(fixed_body["recommendedGreenDuration"], 28)

        # Predictive strategy with fresh growing forecast uses predictiveContext
        history = make_samples(12)
        forecast = compute_congestion_forecast(
            PredictionRequestPayload(
                intersectionId="int-01",
                simulationSecond=12,
                currentQueue=17,
                maxDensity=65,
                averageWaitTime=14,
                maxWaitTime=22,
                history=[TelemetrySamplePayload(**s) for s in history],
            )
        ).model_dump()

        res_pred = self.client.post(
            "/api/optimize",
            json={
                "strategy": "predictive",
                "nsVehicles": 10,
                "ewVehicles": 4,
                "nsDensity": 50,
                "ewDensity": 20,
                "nsMaxWaitTime": 14,
                "ewMaxWaitTime": 10,
                "currentPhase": "NORTH_SOUTH_GREEN",
                "phaseElapsed": 15,
                "simulationSecond": 12,
                "minGreen": 10,
                "maxGreen": 80,
                "starvationThreshold": 50,
                "forecast": forecast,
                "nsAxisSlopePerSec": 0.45,
                "ewAxisSlopePerSec": 0.1,
            },
        )
        self.assertEqual(res_pred.status_code, 200)
        pred_body = res_pred.json()
        self.assertEqual(pred_body["strategy"], "predictive")
        self.assertTrue(pred_body["predictiveContext"]["forecastUsed"])
        self.assertGreater(pred_body["predictiveContext"]["nsPredictiveBonus"], 0)
        self.assertGreater(pred_body["predictiveContext"]["greenAdjustmentSec"], 0)

    def test_corridor_mixed_strategies_respect_safety_and_fixed_skip_greenwave(self) -> None:
        history = make_samples(12)
        forecast = compute_congestion_forecast(
            PredictionRequestPayload(
                intersectionId="int-01",
                simulationSecond=20,
                currentQueue=17,
                maxDensity=65,
                averageWaitTime=14,
                maxWaitTime=22,
                history=[TelemetrySamplePayload(**s) for s in history],
            )
        ).model_dump()

        res = self.client.post(
            "/api/corridor/optimize",
            json={
                "simulationSecond": 20,
                "greenWaveEnabled": True,
                "corridorOrder": ["int-01", "int-02", "int-03"],
                "links": [
                    {
                        "fromId": "int-01",
                        "toId": "int-02",
                        "direction": "south",
                        "adaptiveInTransit": 4,
                        "fixedInTransit": 4,
                        "travelTimeSec": 12,
                        "downstreamDensity": 30,
                        "arrivingSoonCount": 3,
                    },
                    {
                        "fromId": "int-02",
                        "toId": "int-03",
                        "direction": "south",
                        "adaptiveInTransit": 4,
                        "fixedInTransit": 4,
                        "travelTimeSec": 12,
                        "downstreamDensity": 25,
                        "arrivingSoonCount": 3,
                    },
                ],
                "intersections": [
                    {
                        "intersectionId": "int-01",
                        "strategy": "predictive",
                        "nsVehicles": 10,
                        "ewVehicles": 4,
                        "nsDensity": 45,
                        "ewDensity": 20,
                        "nsMaxWaitTime": 12,
                        "ewMaxWaitTime": 10,
                        "currentPhase": "NORTH_SOUTH_GREEN",
                        "phaseTimeElapsed": 14,
                        "minGreen": 10,
                        "maxGreen": 60,
                        "starvationThreshold": 50,
                        "forecast": forecast,
                        "nsAxisSlopePerSec": 0.4,
                        "ewAxisSlopePerSec": 0.1,
                    },
                    {
                        "intersectionId": "int-02",
                        "strategy": "webster",
                        "nsVehicles": 6,
                        "ewVehicles": 4,
                        "nsDensity": 30,
                        "ewDensity": 20,
                        "nsMaxWaitTime": 10,
                        "ewMaxWaitTime": 56,
                        "currentPhase": "NORTH_SOUTH_GREEN",
                        "phaseTimeElapsed": 15,
                        "minGreen": 10,
                        "maxGreen": 60,
                        "starvationThreshold": 50,
                    },
                    {
                        "intersectionId": "int-03",
                        "strategy": "fixed",
                        "nsVehicles": 8,
                        "ewVehicles": 3,
                        "nsDensity": 35,
                        "ewDensity": 15,
                        "nsMaxWaitTime": 12,
                        "ewMaxWaitTime": 10,
                        "currentPhase": "NORTH_SOUTH_GREEN",
                        "phaseTimeElapsed": 20,
                        "minGreen": 10,
                        "maxGreen": 60,
                        "starvationThreshold": 50,
                    },
                ],
            },
        )
        self.assertEqual(res.status_code, 200)
        decisions = res.json()["decisions"]

        self.assertEqual(decisions["int-01"]["strategy"], "predictive")
        self.assertTrue(decisions["int-01"]["predictiveContext"]["forecastUsed"])

        # int-02 anti-starvation wins over green-wave & demand
        self.assertEqual(decisions["int-02"]["strategy"], "webster")
        self.assertEqual(decisions["int-02"]["selectedPhase"], "EAST_WEST")
        self.assertFalse(decisions["int-02"]["greenWaveApplied"])

        # int-03 fixed skips green-wave and holds 38s
        self.assertEqual(decisions["int-03"]["strategy"], "fixed")
        self.assertEqual(decisions["int-03"]["recommendedGreenDuration"], 38)
        self.assertFalse(decisions["int-03"]["greenWaveApplied"])

    def test_corridor_spillback_protection_blocks_greenwave_across_strategies(self) -> None:
        history = make_samples(12)
        forecast = compute_congestion_forecast(
            PredictionRequestPayload(
                intersectionId="int-01",
                simulationSecond=20,
                currentQueue=17,
                maxDensity=65,
                averageWaitTime=14,
                maxWaitTime=22,
                history=[TelemetrySamplePayload(**s) for s in history],
            )
        ).model_dump()

        for strat in ("fixed", "webster", "predictive"):
            res = self.client.post(
                "/api/corridor/optimize",
                json={
                    "simulationSecond": 20,
                    "greenWaveEnabled": True,
                    "corridorOrder": ["int-01", "int-02", "int-03"],
                    "links": [
                        {
                            "fromId": "int-01",
                            "toId": "int-02",
                            "direction": "south",
                            "adaptiveInTransit": 4,
                            "fixedInTransit": 4,
                            "travelTimeSec": 12,
                            "downstreamDensity": 92,  # Spillback!
                            "arrivingSoonCount": 3,
                        },
                    ],
                    "intersections": [
                        {
                            "intersectionId": "int-01",
                            "strategy": "webster",
                            "nsVehicles": 8,
                            "ewVehicles": 4,
                            "nsDensity": 40,
                            "ewDensity": 20,
                            "nsMaxWaitTime": 12,
                            "ewMaxWaitTime": 10,
                            "currentPhase": "NORTH_SOUTH_GREEN",
                            "phaseTimeElapsed": 15,
                            "minGreen": 10,
                            "maxGreen": 60,
                            "starvationThreshold": 50,
                        },
                        {
                            "intersectionId": "int-02",
                            "strategy": strat,
                            "nsVehicles": 18,
                            "ewVehicles": 4,
                            "nsDensity": 92,  # Exceeds default 85% spillback threshold!
                            "ewDensity": 25,
                            "nsMaxWaitTime": 18,
                            "ewMaxWaitTime": 12,
                            "currentPhase": "NORTH_SOUTH_GREEN",
                            "phaseTimeElapsed": 15,
                            "minGreen": 10,
                            "maxGreen": 60,
                            "starvationThreshold": 50,
                            **({"forecast": forecast} if strat == "predictive" else {}),
                        },
                        {
                            "intersectionId": "int-03",
                            "strategy": "webster",
                            "nsVehicles": 6,
                            "ewVehicles": 4,
                            "nsDensity": 30,
                            "ewDensity": 20,
                            "nsMaxWaitTime": 10,
                            "ewMaxWaitTime": 10,
                            "currentPhase": "NORTH_SOUTH_GREEN",
                            "phaseTimeElapsed": 15,
                            "minGreen": 10,
                            "maxGreen": 60,
                            "starvationThreshold": 50,
                        },
                    ],
                },
            )
            self.assertEqual(res.status_code, 200)
            dec = res.json()["decisions"]["int-02"]
            self.assertEqual(dec["strategy"], strat)
            self.assertFalse(dec["greenWaveApplied"], f"Green-wave must be blocked on spillback for {strat}")
            if strat != "fixed":
                self.assertTrue(dec["spillbackThrottled"], f"Spillback flag expected on adaptive {strat}")


if __name__ == "__main__":
    unittest.main()

import sys
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from services.prediction_engine import PredictionRequestPayload, TelemetrySamplePayload, compute_congestion_forecast  # noqa: E402
from services.predictive_optimizer import (  # noqa: E402
    ApproachSnapshot,
    StrategyOptimizationInputPayload,
    evaluate_strategy_optimization,
    run_fixed_proposal,
    run_predictive_optimization,
    validate_forecast_for_optimization,
)


def make_growing_history():
    return [
        TelemetrySamplePayload(
            second=i,
            arrivals=2,
            departures=1,
            totalQueued=4 + i,
            nsQueued=2 + (i * 7) // 10,
            ewQueued=2 + (i * 3 + 9) // 10,
            avgWaitTime=8 + i // 2,
            maxWaitTime=12 + i,
            maxDensity=min(100, (4 + i) * 3),
        )
        for i in range(1, 21)
    ]


def make_draining_history():
    out = []
    for i in range(1, 21):
        q = max(2, 22 - i)
        out.append(
            TelemetrySamplePayload(
                second=i,
                arrivals=0,
                departures=1,
                totalQueued=q,
                nsQueued=q // 2,
                ewQueued=q - q // 2,
                avgWaitTime=6,
                maxWaitTime=8,
                maxDensity=min(100, q * 3),
            )
        )
    return out


class Stage4OptimizerTests(unittest.TestCase):
    def _approaches(self, n, s, e, w, nw=8, sw=8, ew=10, ww=10):
        return {
            "north": ApproachSnapshot(vehicleCount=n, trafficDensity=min(100, n * 5), currentWaitTime=nw),
            "south": ApproachSnapshot(vehicleCount=s, trafficDensity=min(100, s * 5), currentWaitTime=sw),
            "east": ApproachSnapshot(vehicleCount=e, trafficDensity=min(100, e * 5), currentWaitTime=ew),
            "west": ApproachSnapshot(vehicleCount=w, trafficDensity=min(100, w * 5), currentWaitTime=ww),
        }

    def test_fixed_proposal_cycle_and_bounds(self) -> None:
        ap = self._approaches(4, 4, 3, 3)
        hold = run_fixed_proposal(
            StrategyOptimizationInputPayload(strategy="fixed", phaseElapsed=20, currentPhase="NORTH_SOUTH_GREEN", **ap)
        )
        self.assertEqual(hold.selectedPhase, "NORTH_SOUTH")
        self.assertEqual(hold.recommendedGreenDuration, 38)

        switch_ew = run_fixed_proposal(
            StrategyOptimizationInputPayload(strategy="fixed", phaseElapsed=38, currentPhase="NORTH_SOUTH_GREEN", **ap)
        )
        self.assertEqual(switch_ew.selectedPhase, "EAST_WEST")
        self.assertEqual(switch_ew.recommendedGreenDuration, 28)

        clamped = run_fixed_proposal(
            StrategyOptimizationInputPayload(
                strategy="fixed", phaseElapsed=10, currentPhase="NORTH_SOUTH_GREEN", minGreen=15, maxGreen=25, **ap
            )
        )
        self.assertEqual(clamped.recommendedGreenDuration, 25)

    def test_predictive_growing_and_draining_behavior(self) -> None:
        grow_hist = make_growing_history()
        grow_forecast = compute_congestion_forecast(
            PredictionRequestPayload(
                intersectionId="int-02",
                simulationSecond=20,
                currentQueue=24,
                maxDensity=72,
                averageWaitTime=18,
                maxWaitTime=32,
                history=grow_hist,
            )
        )
        ap = self._approaches(8, 7, 4, 3, 12, 10, 8, 8)
        webster = evaluate_strategy_optimization(
            StrategyOptimizationInputPayload(
                strategy="webster",
                phaseElapsed=12,
                currentPhase="NORTH_SOUTH_GREEN",
                simulationSecond=20,
                maxGreen=80,
                **ap,
            )
        )
        pred = run_predictive_optimization(
            StrategyOptimizationInputPayload(
                strategy="predictive",
                intersectionId="int-02",
                phaseElapsed=12,
                currentPhase="NORTH_SOUTH_GREEN",
                simulationSecond=20,
                maxGreen=80,
                forecast=grow_forecast,
                history=grow_hist,
                **ap,
            )
        )
        self.assertTrue(pred.predictiveContext.forecastUsed)
        self.assertGreater(pred.predictiveContext.nsPredictiveBonus, 0)
        self.assertGreater(pred.predictiveContext.greenAdjustmentSec, 0)
        self.assertGreaterEqual(pred.recommendedGreenDuration, webster.recommendedGreenDuration)

        drain_hist = make_draining_history()
        drain_forecast = compute_congestion_forecast(
            PredictionRequestPayload(
                intersectionId="int-02",
                simulationSecond=20,
                currentQueue=2,
                maxDensity=10,
                averageWaitTime=6,
                maxWaitTime=8,
                history=drain_hist,
            )
        )
        ap_drain = self._approaches(3, 2, 1, 1, 5, 5, 4, 4)
        pred_drain = run_predictive_optimization(
            StrategyOptimizationInputPayload(
                strategy="predictive",
                intersectionId="int-02",
                phaseElapsed=12,
                currentPhase="NORTH_SOUTH_GREEN",
                simulationSecond=20,
                forecast=drain_forecast,
                history=drain_hist,
                **ap_drain,
            )
        )
        self.assertTrue(pred_drain.predictiveContext.forecastUsed)
        self.assertLessEqual(pred_drain.predictiveContext.greenAdjustmentSec, 0)
        self.assertGreaterEqual(pred_drain.predictiveContext.greenAdjustmentSec, -3)

    def test_invalid_forecast_cases_fallback_identically_to_webster(self) -> None:
        hist = make_growing_history()
        valid_forecast = compute_congestion_forecast(
            PredictionRequestPayload(
                intersectionId="int-01",
                simulationSecond=20,
                currentQueue=24,
                maxDensity=72,
                averageWaitTime=18,
                maxWaitTime=32,
                history=hist,
            )
        )
        ap = self._approaches(7, 6, 4, 4, 14, 10, 9, 8)
        webster = evaluate_strategy_optimization(
            StrategyOptimizationInputPayload(
                strategy="webster",
                phaseElapsed=12,
                currentPhase="NORTH_SOUTH_GREEN",
                simulationSecond=20,
                **ap,
            )
        )

        # Confidence weighting formula check
        self.assertEqual(
            validate_forecast_for_optimization(valid_forecast.model_copy(update={"confidence": 0.95}), 20)["confidenceWeight"],
            1.0,
        )
        self.assertEqual(
            validate_forecast_for_optimization(valid_forecast.model_copy(update={"confidence": 0.65}), 20)["confidenceWeight"],
            0.5,
        )

        invalid_variants = [
            ("null", 20, None),
            ("future", 20, valid_forecast.model_copy(update={"generatedAtSimSec": 21})),
            ("stale", 27, valid_forecast.model_copy(update={"generatedAtSimSec": 20})),
            ("insufficient_samples", 20, valid_forecast.model_copy(update={"windowSamples": 3})),
            ("low_confidence", 20, valid_forecast.model_copy(update={"confidence": 0.39})),
        ]

        for label, sim_sec, f_variant in invalid_variants:
            out = run_predictive_optimization(
                StrategyOptimizationInputPayload(
                    strategy="predictive",
                    phaseElapsed=12,
                    currentPhase="NORTH_SOUTH_GREEN",
                    simulationSecond=sim_sec,
                    forecast=f_variant,
                    history=hist,
                    **ap,
                )
            )
            self.assertEqual(out.selectedPhase, webster.selectedPhase, label)
            self.assertEqual(out.recommendedGreenDuration, webster.recommendedGreenDuration, label)
            self.assertEqual(out.nsScore, webster.nsScore, label)
            self.assertEqual(out.ewScore, webster.ewScore, label)
            self.assertEqual(out.reason, webster.reason, label)
            self.assertFalse(out.predictiveContext.forecastUsed, label)
            self.assertEqual(out.predictiveContext.confidenceWeight, 0.0, label)

    def test_emergency_starvation_and_bounds(self) -> None:
        hist = make_growing_history()
        forecast = compute_congestion_forecast(
            PredictionRequestPayload(
                intersectionId="int-01",
                simulationSecond=20,
                currentQueue=24,
                maxDensity=72,
                averageWaitTime=25,
                maxWaitTime=55,
                history=hist,
            )
        )

        # Emergency override on east
        ap_emg = self._approaches(20, 20, 2, 2, 25, 25, 5, 5)
        for strat in ("fixed", "webster", "predictive"):
            out = evaluate_strategy_optimization(
                StrategyOptimizationInputPayload(
                    strategy=strat,
                    phaseElapsed=15,
                    currentPhase="NORTH_SOUTH_GREEN",
                    emergencyDirection="east",
                    simulationSecond=20,
                    forecast=forecast,
                    history=hist,
                    **ap_emg,
                )
            )
            self.assertEqual(out.selectedPhase, "EAST_WEST")

        # Anti-starvation override on east
        ap_stv = self._approaches(18, 16, 3, 2, 10, 10, 55, 20)
        for strat in ("fixed", "webster", "predictive"):
            out = evaluate_strategy_optimization(
                StrategyOptimizationInputPayload(
                    strategy=strat,
                    phaseElapsed=15,
                    currentPhase="NORTH_SOUTH_GREEN",
                    simulationSecond=20,
                    forecast=forecast,
                    history=hist,
                    **ap_stv,
                )
            )
            self.assertEqual(out.selectedPhase, "EAST_WEST")


if __name__ == "__main__":
    unittest.main()

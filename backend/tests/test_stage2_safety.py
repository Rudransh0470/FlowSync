import sys
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app  # noqa: E402
from services.safety_validator import (  # noqa: E402
    enforce_safe_decision_bounds,
    get_direction_lights,
    is_valid_transition,
    validate_optimization_decision,
    verify_signal_safety,
)


class Stage2BackendSafetyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def test_health_endpoint_ok(self) -> None:
        res = self.client.get("/api/health")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["status"], "healthy")

    def test_signal_safety_and_transitions(self) -> None:
        # Conflicting lights must be rejected
        safe, _ = verify_signal_safety({"north": "GREEN", "south": "GREEN", "east": "GREEN", "west": "RED"})
        self.assertFalse(safe)

        safe_ok, _ = verify_signal_safety(get_direction_lights("NORTH_SOUTH_GREEN"))
        self.assertTrue(safe_ok)

        # Direct green-to-green transitions prohibited
        self.assertFalse(is_valid_transition("NORTH_SOUTH_GREEN", "EAST_WEST_GREEN"))
        self.assertFalse(is_valid_transition("EAST_WEST_GREEN", "NORTH_SOUTH_GREEN"))
        self.assertFalse(is_valid_transition("NORTH_SOUTH_YELLOW", "NORTH_SOUTH_GREEN"))

        # Valid Yellow -> All-Red -> Opposing Green chain
        self.assertTrue(is_valid_transition("NORTH_SOUTH_GREEN", "NORTH_SOUTH_YELLOW"))
        self.assertTrue(is_valid_transition("NORTH_SOUTH_YELLOW", "ALL_RED"))
        self.assertTrue(is_valid_transition("ALL_RED", "EAST_WEST_GREEN"))

    def test_validator_catches_and_corrects_unsafe_proposals(self) -> None:
        # Duration out of bounds
        report = validate_optimization_decision(
            selected_phase="NORTH_SOUTH",
            recommended_green_duration=120,
            congestion_status="HIGH",
            current_phase="NORTH_SOUTH_GREEN",
            min_green=10,
            max_green=60,
            starvation_threshold=50,
            ns_max_wait=12,
            ew_max_wait=10,
        )
        self.assertFalse(report.valid)

        safe_phase, safe_dur, _, corrected = enforce_safe_decision_bounds(
            selected_phase="EAST_WEST",
            recommended_green_duration=120,
            congestion_status="HIGH",
            current_phase="NORTH_SOUTH_GREEN",
            min_green=10,
            max_green=60,
            starvation_threshold=50,
            ns_max_wait=12,
            ew_max_wait=10,
            emergency_direction="north",
        )
        self.assertTrue(corrected.corrected)
        self.assertEqual(safe_phase, "NORTH_SOUTH")
        self.assertEqual(safe_dur, 60)

        # Anti-starvation override enforcement
        starv_phase, _, _, starv_report = enforce_safe_decision_bounds(
            selected_phase="NORTH_SOUTH",
            recommended_green_duration=25,
            congestion_status="MODERATE",
            current_phase="NORTH_SOUTH_GREEN",
            min_green=10,
            max_green=60,
            starvation_threshold=50,
            ns_max_wait=8,
            ew_max_wait=55,
            emergency_direction=None,
        )
        self.assertTrue(starv_report.corrected)
        self.assertEqual(starv_phase, "EAST_WEST")

    def test_optimize_endpoint_rejects_invalid_phase_and_preserves_bounds(self) -> None:
        bad_res = self.client.post(
            "/api/optimize",
            json={
                "nsVehicles": 5,
                "ewVehicles": 4,
                "nsDensity": 25,
                "ewDensity": 20,
                "nsMaxWaitTime": 10,
                "ewMaxWaitTime": 12,
                "currentPhase": "INVALID_FLASH",
            },
        )
        self.assertEqual(bad_res.status_code, 422)

        ok_res = self.client.post(
            "/api/optimize",
            json={
                "nsVehicles": 4,
                "ewVehicles": 18,
                "nsDensity": 20,
                "ewDensity": 85,
                "nsMaxWaitTime": 10,
                "ewMaxWaitTime": 58,
                "currentPhase": "NORTH_SOUTH_GREEN",
                "minGreen": 10,
                "maxGreen": 60,
                "starvationThreshold": 50,
            },
        )
        self.assertEqual(ok_res.status_code, 200)
        body = ok_res.json()
        self.assertEqual(body["selectedPhase"], "EAST_WEST")
        self.assertGreaterEqual(body["recommendedGreenDuration"], 10)
        self.assertLessEqual(body["recommendedGreenDuration"], 60)

    def test_corridor_endpoint_safety_hierarchy(self) -> None:
        payload = {
            "simulationSecond": 40,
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
                    "downstreamDensity": 92,
                    "arrivingSoonCount": 3,
                },
            ],
            "intersections": [
                {
                    "intersectionId": "int-01",
                    "nsVehicles": 6,
                    "ewVehicles": 4,
                    "nsDensity": 30,
                    "ewDensity": 20,
                    "nsMaxWaitTime": 10,
                    "ewMaxWaitTime": 12,
                    "currentPhase": "NORTH_SOUTH_GREEN",
                    "phaseTimeElapsed": 14,
                    "minGreen": 10,
                    "maxGreen": 60,
                    "starvationThreshold": 50,
                    "emergencyDirection": None,
                },
                {
                    "intersectionId": "int-02",
                    "nsVehicles": 8,
                    "ewVehicles": 3,
                    "nsDensity": 40,
                    "ewDensity": 15,
                    "nsMaxWaitTime": 8,
                    "ewMaxWaitTime": 10,
                    "currentPhase": "EAST_WEST_GREEN",
                    "phaseTimeElapsed": 15,
                    "minGreen": 10,
                    "maxGreen": 60,
                    "starvationThreshold": 50,
                    "emergencyDirection": "east",
                },
                {
                    "intersectionId": "int-03",
                    "nsVehicles": 18,
                    "ewVehicles": 5,
                    "nsDensity": 92,
                    "ewDensity": 25,
                    "nsMaxWaitTime": 15,
                    "ewMaxWaitTime": 54,
                    "currentPhase": "NORTH_SOUTH_GREEN",
                    "phaseTimeElapsed": 20,
                    "minGreen": 10,
                    "maxGreen": 60,
                    "starvationThreshold": 50,
                    "emergencyDirection": None,
                },
            ],
        }

        res = self.client.post("/api/corridor/optimize", json=payload)
        self.assertEqual(res.status_code, 200)
        body = res.json()
        decisions = body["decisions"]

        # int-02 has emergency on east -> must keep EAST_WEST & suppress green-wave
        self.assertEqual(decisions["int-02"]["selectedPhase"], "EAST_WEST")
        self.assertFalse(decisions["int-02"]["greenWaveApplied"])

        # int-03 has EW starvation (>=50) & high downstream density -> must yield to EAST_WEST & suppress green-wave
        self.assertEqual(decisions["int-03"]["selectedPhase"], "EAST_WEST")
        self.assertFalse(decisions["int-03"]["greenWaveApplied"])


if __name__ == "__main__":
    unittest.main()

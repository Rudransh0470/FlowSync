from typing import Dict, List, Literal, Optional, Tuple
from pydantic import BaseModel

VALID_SIGNAL_PHASES = {
    "NORTH_SOUTH_GREEN",
    "NORTH_SOUTH_YELLOW",
    "ALL_RED",
    "EAST_WEST_GREEN",
    "EAST_WEST_YELLOW",
}

VALID_TARGET_PHASES = {"NORTH_SOUTH", "EAST_WEST"}
VALID_CONGESTION_STATUSES = {"LOW", "MODERATE", "HIGH", "CRITICAL"}


class SafetyValidationReport(BaseModel):
    valid: bool
    violations: List[str]
    corrected: bool = False


def get_direction_lights(phase: str) -> Dict[str, str]:
    """Mirrors frontend safetyStateMachine.getDirectionLights invariant."""
    if phase == "NORTH_SOUTH_GREEN":
        return {"north": "GREEN", "south": "GREEN", "east": "RED", "west": "RED"}
    if phase == "NORTH_SOUTH_YELLOW":
        return {"north": "YELLOW", "south": "YELLOW", "east": "RED", "west": "RED"}
    if phase == "EAST_WEST_GREEN":
        return {"north": "RED", "south": "RED", "east": "GREEN", "west": "GREEN"}
    if phase == "EAST_WEST_YELLOW":
        return {"north": "RED", "south": "RED", "east": "YELLOW", "west": "YELLOW"}
    return {"north": "RED", "south": "RED", "east": "RED", "west": "RED"}


def verify_signal_safety(lights: Dict[str, str]) -> Tuple[bool, Optional[str]]:
    """Verifies NS and EW approaches can never simultaneously be non-RED."""
    ns_has_go = lights.get("north") != "RED" or lights.get("south") != "RED"
    ew_has_go = lights.get("east") != "RED" or lights.get("west") != "RED"
    if ns_has_go and ew_has_go:
        return False, "CRITICAL SAFETY FAULT: Simultaneous NS and EW non-RED lights detected."
    return True, None


def is_valid_transition(from_phase: str, to_phase: str) -> bool:
    """Mirrors frontend safetyStateMachine.isValidTransition without allowing direct green-to-green jumps."""
    if from_phase == to_phase:
        return from_phase in VALID_SIGNAL_PHASES
    allowed = {
        "NORTH_SOUTH_GREEN": {"NORTH_SOUTH_YELLOW"},
        "NORTH_SOUTH_YELLOW": {"ALL_RED"},
        "ALL_RED": {"NORTH_SOUTH_GREEN", "EAST_WEST_GREEN"},
        "EAST_WEST_GREEN": {"EAST_WEST_YELLOW"},
        "EAST_WEST_YELLOW": {"ALL_RED"},
    }
    return to_phase in allowed.get(from_phase, set())


def validate_optimization_decision(
    selected_phase: str,
    recommended_green_duration: int,
    congestion_status: str,
    current_phase: str,
    min_green: int,
    max_green: int,
    starvation_threshold: int,
    ns_max_wait: int,
    ew_max_wait: int,
    emergency_direction: Optional[Literal["north", "south", "east", "west"]] = None,
) -> SafetyValidationReport:
    """
    Validates every backend optimization decision consistently with the frontend
    safetyStateMachine and safetyValidator constraints before returning to clients.
    """
    violations: List[str] = []

    if current_phase not in VALID_SIGNAL_PHASES:
        violations.append(f"Unsupported currentPhase '{current_phase}'.")

    if selected_phase not in VALID_TARGET_PHASES:
        violations.append(f"Invalid selectedPhase '{selected_phase}'.")
    else:
        target_signal = "NORTH_SOUTH_GREEN" if selected_phase == "NORTH_SOUTH" else "EAST_WEST_GREEN"
        safe_lights, light_err = verify_signal_safety(get_direction_lights(target_signal))
        if not safe_lights and light_err:
            violations.append(light_err)

        # Verify opposing transitions respect Yellow -> All-Red intermediate safety path
        if current_phase == "NORTH_SOUTH_GREEN" and target_signal == "EAST_WEST_GREEN":
            if is_valid_transition(current_phase, target_signal):
                violations.append("Safety transition bug: direct NS->EW green jump allowed.")
            if not (
                is_valid_transition("NORTH_SOUTH_GREEN", "NORTH_SOUTH_YELLOW")
                and is_valid_transition("NORTH_SOUTH_YELLOW", "ALL_RED")
                and is_valid_transition("ALL_RED", "EAST_WEST_GREEN")
            ):
                violations.append("Clearance transition chain invalid for NS->EW.")
        elif current_phase == "EAST_WEST_GREEN" and target_signal == "NORTH_SOUTH_GREEN":
            if is_valid_transition(current_phase, target_signal):
                violations.append("Safety transition bug: direct EW->NS green jump allowed.")
            if not (
                is_valid_transition("EAST_WEST_GREEN", "EAST_WEST_YELLOW")
                and is_valid_transition("EAST_WEST_YELLOW", "ALL_RED")
                and is_valid_transition("ALL_RED", "NORTH_SOUTH_GREEN")
            ):
                violations.append("Clearance transition chain invalid for EW->NS.")

    if congestion_status not in VALID_CONGESTION_STATUSES:
        violations.append(f"Invalid congestionStatus '{congestion_status}'.")

    effective_min = max(1, min_green)
    effective_max = max(effective_min, max_green)
    if recommended_green_duration < effective_min or recommended_green_duration > effective_max:
        violations.append(
            f"recommendedGreenDuration {recommended_green_duration}s outside [{effective_min}, {effective_max}]."
        )

    if emergency_direction in ("north", "south") and selected_phase != "NORTH_SOUTH":
        violations.append(
            f"Emergency direction '{emergency_direction}' requires NORTH_SOUTH, got {selected_phase}."
        )
    elif emergency_direction in ("east", "west") and selected_phase != "EAST_WEST":
        violations.append(
            f"Emergency direction '{emergency_direction}' requires EAST_WEST, got {selected_phase}."
        )
    elif emergency_direction is None:
        ew_starving = ew_max_wait >= starvation_threshold
        ns_starving = ns_max_wait >= starvation_threshold
        if ew_starving and not ns_starving and selected_phase != "EAST_WEST":
            violations.append(
                f"Anti-starvation violation: EW wait {ew_max_wait}s >= {starvation_threshold}s requires EAST_WEST."
            )
        elif ns_starving and not ew_starving and selected_phase != "NORTH_SOUTH":
            violations.append(
                f"Anti-starvation violation: NS wait {ns_max_wait}s >= {starvation_threshold}s requires NORTH_SOUTH."
            )

    return SafetyValidationReport(valid=len(violations) == 0, violations=violations)


def enforce_safe_decision_bounds(
    selected_phase: str,
    recommended_green_duration: int,
    congestion_status: str,
    current_phase: str,
    min_green: int,
    max_green: int,
    starvation_threshold: int,
    ns_max_wait: int,
    ew_max_wait: int,
    emergency_direction: Optional[Literal["north", "south", "east", "west"]] = None,
) -> Tuple[Literal["NORTH_SOUTH", "EAST_WEST"], int, Literal["LOW", "MODERATE", "HIGH", "CRITICAL"], SafetyValidationReport]:
    """
    Runs validate_optimization_decision and applies safe deterministic remediation if any invariant fails,
    guaranteeing no unsafe or out-of-bounds decision can leave the backend API.
    """
    report = validate_optimization_decision(
        selected_phase=selected_phase,
        recommended_green_duration=recommended_green_duration,
        congestion_status=congestion_status,
        current_phase=current_phase,
        min_green=min_green,
        max_green=max_green,
        starvation_threshold=starvation_threshold,
        ns_max_wait=ns_max_wait,
        ew_max_wait=ew_max_wait,
        emergency_direction=emergency_direction,
    )

    if report.valid:
        return (
            selected_phase,  # type: ignore[return-value]
            recommended_green_duration,
            congestion_status,  # type: ignore[return-value]
            report,
        )

    effective_min = max(1, min_green)
    effective_max = max(effective_min, max_green)
    safe_duration = max(effective_min, min(effective_max, int(recommended_green_duration)))
    safe_congestion = congestion_status if congestion_status in VALID_CONGESTION_STATUSES else "MODERATE"

    if emergency_direction in ("north", "south"):
        safe_phase: Literal["NORTH_SOUTH", "EAST_WEST"] = "NORTH_SOUTH"
    elif emergency_direction in ("east", "west"):
        safe_phase = "EAST_WEST"
    elif ew_max_wait >= starvation_threshold and (ew_max_wait >= ns_max_wait):
        safe_phase = "EAST_WEST"
    elif ns_max_wait >= starvation_threshold:
        safe_phase = "NORTH_SOUTH"
    elif selected_phase in VALID_TARGET_PHASES:
        safe_phase = selected_phase  # type: ignore[assignment]
    else:
        safe_phase = "EAST_WEST" if "EAST_WEST" in current_phase else "NORTH_SOUTH"

    corrected_report = SafetyValidationReport(
        valid=False,
        violations=report.violations,
        corrected=True,
    )
    return (
        safe_phase,
        safe_duration,
        safe_congestion,  # type: ignore[return-value]
        corrected_report,
    )

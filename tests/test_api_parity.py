"""What the Streamlit dashboard showed, the run view now carries too (UI revamp plan §13 Phase 5): each
feasible bid's energy arithmetic, rebuilt from the recorded files and shown only when it gives the recorded
number, and the objects a mission could not use."""
import json
import shutil
from pathlib import Path

from synergia.api.views import bid_cost, run_view

RUNS = Path(__file__).parent / "fixtures" / "runs"


def _bids(run: str) -> list[dict]:
    return [b for r in run_view(RUNS / run)["rounds"] for b in r["bids"]]


def test_a_feasible_bids_energy_is_rebuilt_exactly_from_the_recorded_files():
    b = next(b for b in _bids("uc2_ex2_success") if (b["robot"], b["task"]) == ("R2", "t1"))
    c = b["cost"]
    assert (c["drive_m"], c["carry_m"], c["robot_kg"], c["object_kg"], c["c_r"], c["manip_J"]) == (
        1.5, 1.5, 81.0, 2.5, 0.196, 4.0)
    assert c["energy_J"] == b["energy_J"] == 52.363
    assert round(c["c_r"] * (c["robot_kg"] * c["drive_m"] + (c["robot_kg"] + c["object_kg"]) * c["carry_m"])
                 + c["manip_J"], 3) == 52.363
    # a bid the robot could not make has no arithmetic
    assert all(b["cost"] is None for b in _bids("uc2_ex2_success") if not b["feasible"])


def test_arithmetic_that_does_not_give_the_recorded_number_is_not_shown():
    # the task graph was changed after the run: its masses no longer give what the robots bid
    assert [b["cost"] for b in _bids("tampered_graph_old_hash") if b["feasible"] and b["task"] == "t1"] == [None, None]
    bid = {"feasible": True, "at": [0.0, -0.7], "energy_mJ": 99999, "robot": "R2", "task": "t1"}
    task = {"src": "a", "dst": "b", "mass_kg": 1.0}
    places = {"a": {"pos": [0.0, 0.8]}, "b": {"pos": [1.0, 0.8]}}
    energy = {"c_r": 0.196, "manip_J": 4.0}
    assert bid_cost(bid, task, {"mass_kg": 80.0}, places, energy) is None
    assert bid_cost(bid, task, {"mass_kg": 80.0}, places, None) is None        # no recorded energy model
    assert bid_cost({**bid, "at": None}, task, {"mass_kg": 80.0}, places, energy) is None


def test_objects_the_mission_could_not_use_are_listed_with_why(tmp_path):
    run = tmp_path / "lost"
    shutil.copytree(RUNS / "uc2_ex2_success", run)
    info = json.loads((run / "run.json").read_text())
    info["unavailable_objects"] = {"cyl_c": "still held by a robot", "box_b": "not on any place (at x=+0.10, y=-2.00)"}
    (run / "run.json").write_text(json.dumps(info))
    assert run_view(run)["unavailable_objects"] == [
        {"object": "box_b", "label": "box b", "why": "not on any place (at x=+0.10, y=-2.00)"},
        {"object": "cyl_c", "label": "cylinder c", "why": "still held by a robot"}]
    assert run_view(RUNS / "uc2_ex2_success")["unavailable_objects"] == []

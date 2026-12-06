"""Live session: user-chosen team, persistent world, missions planned from the observed state."""
import random

import numpy as np
import pytest

from synergia.allocation import lexicographic_assign
from synergia.contracts import Bid
from synergia.scene import team_layout, with_team
from synergia.ui.explain import capability_text, rank_assignments


# ---------------------------------------------------------------- no physics
def test_with_team_names_docks_and_checks(cat, scene):
    sc = scene("uc2_ex2")
    t = with_team(sc, ["panda", "ur5e", "panda"], cat)
    assert [(r.name, r.profile) for r in t.robots.values()] == [("R1", "panda"), ("R2", "ur5e"), ("R3", "panda")]
    ys = {r.pos[1] for r in t.robots.values()}
    assert len(ys) == 1 and ys.pop() < min(p.pos[1] for p in sc.places.values()) - 1.0   # docked in front
    xs = sorted(r.pos[0] for r in t.robots.values())
    assert min(b - a for a, b in zip(xs, xs[1:])) >= 1.29                                   # spaced apart
    assert t.objects == sc.objects and t.places == sc.places
    with pytest.raises(ValueError):
        with_team(sc, ["no_such_robot"], cat)
    with pytest.raises(ValueError):
        with_team(sc, [], cat)
    with pytest.raises(ValueError):
        with_team(sc, ["panda"] * 7, cat)
    assert len(team_layout(sc, 1)) == 1


def test_explanation_ranking_agrees_with_the_robots_allocator():
    """The dashboard's 'every possible assignment, ranked' must put the robots' award first."""
    rng = random.Random(7)
    for _ in range(200):
        robots = [f"R{i}" for i in range(1, rng.randint(1, 4) + 1)]
        tasks = [f"t{i}" for i in range(1, rng.randint(1, 4) + 1)]
        bids = []
        for r in robots:
            for t in tasks:
                if rng.random() < 0.75:
                    bids.append({"robot": r, "task": t, "feasible": True,
                                 "energy_mJ": rng.choice([1000, 2000, 2500, 3000]), "time_ms": rng.choice([5, 9])})
                else:
                    bids.append({"robot": r, "task": t, "feasible": False, "reason": "payload"})
        award = lexicographic_assign([Bid(b["robot"], b["task"], b["feasible"], b.get("energy_mJ", 0),
                                          b.get("time_ms", 0), b.get("reason", "")) for b in bids]).assignment
        rank = rank_assignments(bids, robots, prefer=award)
        assert rank[0]["assignment"] == award                   # optimal (first among any exact ties)
        plain = rank_assignments(bids, robots)
        assert plain[0]["key"] == rank[0]["key"]


def test_capability_text_reports_both_checks():
    task = {"payload_kg": 3.125, "grippers": ["wide", "adaptive"], "object": "box_b"}
    ok, why = capability_text(task, {"payload_kg": 0.75, "grippers": ["parallel"]})
    assert not ok and "0.75 kg < needed 3.125 kg" in why and "cannot hold" in why
    ok, why = capability_text(task, {"payload_kg": 5.0, "grippers": ["adaptive"]})
    assert ok and "adaptive fits" in why


@pytest.mark.parametrize("model", ["vx300s", "panda", "gen3", "ur5e", "ur10e"])
def test_ik_is_deterministic_and_upright(model):
    """Same inputs give the same joints whatever was solved before, and the posture keeps the
    elbow up (the heavy-box regression: a folded-down UR10e elbow could not lift 3 kg)."""
    from synergia.adapters.mobile_manip.ik import ArmIK
    from synergia.adapters.mobile_manip.models import robot_model
    rm = robot_model(model)
    ik = ArmIK(rm)
    target = [rm.standoff, 0.0, 0.205]
    q1, e1 = ik.solve(target, 0.0, seed=rm.home)
    ik.solve([rm.standoff - 0.05, 0.08, 0.07], 0.3, seed=q1)          # unrelated solve in between
    q2, e2 = ik.solve(target, 0.0, seed=rm.home)
    assert e1 < 0.01 and np.allclose(q1, q2)
    ik._solve_from(q1, target, 0.0, 400)
    assert ik._upright()
    qa, ea = ik.solve([rm.standoff, 0.0, 0.065], 0.0, seed=q1)          # down to the object
    assert ea < 0.01 and float(np.max(np.abs(qa - q1))) < 1.0           # no branch jump on the way down


# ---------------------------------------------------------------- physics
@pytest.mark.sim
def test_session_plans_the_second_instruction_from_the_observed_world():
    from synergia.session import LiveSession
    s = LiveSession("carrier_uc2_ex2", viewer=None, write=False, realtime=False)
    try:
        assert s.submit("move block a to station 1")
        assert not s.submit("move box b to station 2")          # busy: refused, not queued
        assert s.wait(300)
        snap = s.snapshot()
        assert snap["history"][-1]["status"] == "SUCCESS", snap["history"][-1]
        assert s.submit("put block a on pickup a")
        assert s.wait(300)
        snap = s.snapshot()
        assert snap["mission"]["objects_before"]["block_a"] == "station_1"   # read back from physics
        assert snap["history"][-1]["status"] == "SUCCESS", snap["history"][-1]
        assert snap["mission"]["plan"]["steps"] == ["transfer_to_slot(block_a, station_1, pick_a)"]
        r1 = snap["mission"]["rounds"]["1"]
        assert r1["commit"]["award"] and all("at" in b for bs in r1["bids"].values() for b in bs)
        assert snap["error"] is None and snap["status"] == "idle"
    finally:
        s.close()


@pytest.mark.sim
def test_user_team_real_robots_two_missions():
    """A team the scene file does not define (Panda + UR5e), then a second mission on the same world."""
    from synergia.session import LiveSession
    s = LiveSession("uc2_ex2", ["panda", "ur5e"], viewer=None, write=False, realtime=False)
    try:
        s.submit("move block a to station 1 and box b to station 2")
        s.wait(600)
        first = s.snapshot()
        assert first["history"][-1]["status"] == "SUCCESS", first["history"][-1]
        by_task = first["mission"]["result"]["assignment"]
        assert sorted(by_task.values()) == ["R1", "R2"]        # box needs the UR5e: Panda payload too low
        assert all(v["state"] == "idle" for v in first["robots"].values())
        s.submit("put block a on pickup a, and box b on pickup b")
        s.wait(600)
        second = s.snapshot()
        assert second["history"][-1]["status"] == "SUCCESS", second["history"][-1]
    finally:
        s.close()


@pytest.mark.sim
def test_heavy_box_with_chosen_team():
    from synergia.pipeline import run
    s = run("put box 1 on station 1", "uc1_heavy", write=False, team=["panda", "ur10e"])
    assert s.status == "SUCCESS", s.message
    assert s.details["assignment"] == {"t1": "R2"}

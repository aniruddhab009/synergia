import random

from synergia.allocation import eligibility, estimate, lexicographic_assign, mission_search
from synergia.contracts import Bid, Task, TaskGraph


def _bids(table):
    return [Bid(r, t, True, e, tm) for (r, t), (e, tm) in table.items()]


def test_small_job_goes_to_small_robot():
    """The team's definition of optimal: do not waste the 10 kg robot on a 2 kg job."""
    a = lexicographic_assign(_bids({("H", "P"): (72_600, 14_750), ("L", "P"): (27_900, 25_500)}))
    assert a.assignment == {"P": "L"}


def test_big_robot_takes_the_job_only_it_can_do():
    bids = _bids({("H", "P"): (72_600, 14_750), ("L", "P"): (27_900, 25_500), ("H", "Q"): (90_000, 16_000)})
    assert lexicographic_assign(bids).assignment == {"P": "L", "Q": "H"}


def test_more_tasks_started_beats_lower_energy():
    # R1 alone on A is cheapest, but R1->B + R2->A starts two tasks
    bids = _bids({("R1", "A"): (1_000, 1_000), ("R1", "B"): (50_000, 9_000), ("R2", "A"): (60_000, 9_000)})
    assert lexicographic_assign(bids).assignment == {"A": "R2", "B": "R1"}


def test_energy_tie_broken_by_time_then_robot():
    by_time = _bids({("R1", "A"): (5_000, 9_000), ("R2", "A"): (5_000, 8_000)})
    assert lexicographic_assign(by_time).assignment == {"A": "R2"}
    full_tie = _bids({("R2", "A"): (5_000, 8_000), ("R1", "A"): (5_000, 8_000)})
    assert lexicographic_assign(full_tie).assignment == {"A": "R1"}


def test_deterministic_under_input_order():
    table = {("R1", "A"): (25_100, 18_200), ("R2", "A"): (61_000, 12_400),
             ("R2", "B"): (88_300, 16_000), ("R3", "C"): (30_200, 15_100)}
    ref = lexicographic_assign(_bids(table)).assignment
    assert ref == {"A": "R1", "B": "R2", "C": "R3"}
    for seed in range(20):
        bids = _bids(table)
        random.Random(seed).shuffle(bids)
        assert lexicographic_assign(bids).assignment == ref


def test_ineligible_task_reported_with_reason():
    a = lexicographic_assign([Bid("R1", "T", False, reason="payload 1.0 kg < required 3.75 kg")])
    assert a.assignment == {} and "payload" in a.unassigned["T"]


def test_eligibility_uses_safety_factor_and_gripper(cat):
    t = Task("t1", "transfer_to_slot", (), "box", "a", "b", 2.0, ("wide",), 2.5)
    assert eligibility(cat.robot_profiles["small"], t).ok          # 2.5 kg rated, wide gripper
    assert not eligibility(cat.robot_profiles["light"], t).ok      # 1 kg
    t2 = Task("t2", "transfer_to_slot", (), "cyl", "a", "b", 0.5, ("cylindrical",), 0.625)
    assert "gripper" in eligibility(cat.robot_profiles["light"], t2).reason


def test_estimate_is_integer_and_grows_with_robot_mass(cat, scene):
    sc = scene("energy_2kg")
    t = Task("t1", "transfer_to_slot", (), "parcel", "pick_1", "station_1", 2.0, ("wide",), 2.5)
    e_big = estimate(cat.robot_profiles["big"], (0.0, -0.8), t, sc, cat)
    e_small = estimate(cat.robot_profiles["small"], (0.0, -0.8), t, sc, cat)
    assert isinstance(e_big.energy_mJ, int) and e_big.energy_mJ > e_small.energy_mJ


def _line_graph(m, edges=()):
    tasks = tuple(Task(f"t{i}", "op", (), f"o{i}", "s", "d", 1.0, ("wide",), 1.25) for i in range(1, m + 1))
    return TaskGraph(tasks, tuple(edges))


def test_mission_search_matches_counts_and_respects_alpha():
    g = _line_graph(4)
    # R1 cheap but slow, R2 expensive but fast
    cost = lambda r, t, prev: (1_000, 10_000) if r == "R1" else (3_000, 4_000)
    res = mission_search(["R1", "R2", "R3"], g, lambda r, t, p: cost(r, t, p) if r != "R3" else None)
    assert res.evaluated == 360                                     # (3+4-1)!/(3-1)!
    loose = mission_search(["R1", "R2"], g, cost, alpha=10.0)
    assert loose.sequences["R1"] and not loose.sequences["R2"]      # energy only: all on R1
    tight = mission_search(["R1", "R2"], g, cost, alpha=0.2)
    assert tight.sequences["R2"] and tight.makespan_ms < loose.makespan_ms


def test_mission_search_respects_precedence():
    g = _line_graph(3, edges=[("t1", "t2"), ("t2", "t3")])
    res = mission_search(["R1", "R2"], g, lambda r, t, p: (1_000, 1_000), alpha=0.0)
    assert res.makespan_ms == 3_000                                  # a chain cannot be parallel

import pytest

from synergia.contracts import Atom, Goal
from synergia.planner import PlanningError, build_task_graph, solve
from synergia.planner.plan import initial_facts


def _goal(*atoms):
    return Goal(tuple(Atom(p, tuple(a)) for p, *a in [(x[0], *x[1:]) for x in atoms]))


def _apply(scene, cat, steps):
    facts = set(initial_facts(scene))
    for s in steps:
        pre, add, dele = cat.operators[s.operator].ground(dict(s.binding))
        assert pre <= facts, f"{s} applied without its preconditions"
        facts = (facts - dele) | add
    return facts


def test_swap_discovers_buffer_and_parallel_task(cat, scene):
    sc = scene("swap_trays")
    goal = _goal(("at", "block_a", "tray_2"), ("at", "block_b", "tray_1"), ("at", "block_c", "station_3"))
    steps = solve(sc, cat, goal)
    facts = _apply(sc, cat, steps)
    assert all((a.pred, a.args) in facts for a in goal.atoms)
    assert len(steps) == 4
    # The swap needs a free slot the user never named. pyperplan's choice depends on Python's hash
    # seed: usually buffer_1, sometimes pick_3 (free once block C has left). Both are valid.
    parked = [s.args[2] for s in steps if s.args[0] in ("block_a", "block_b") and s.args[2] not in ("tray_1", "tray_2")]
    assert parked and parked[0] in ("buffer_1", "pick_3"), "planner must park one block in a free slot"
    g = build_task_graph(steps, sc, cat)
    c_task = next(t.id for t in g.tasks if t.object == "block_c")
    if parked[0] == "buffer_1":
        assert not any(c_task in e for e in g.edges), "block C's move is independent of the swap"
    else:
        assert any(e[0] == c_task for e in g.edges), "pick_3 is free only after block C has left"


def test_any_linearisation_of_task_graph_reaches_goal(cat, scene):
    """Edges are sufficient: running the tasks in another order allowed by the graph still works."""
    from synergia.planner import PlanStep
    sc = scene("swap_trays")
    goal = _goal(("at", "block_a", "tray_2"), ("at", "block_b", "tray_1"), ("at", "block_c", "station_3"))
    g = build_task_graph(solve(sc, cat, goal), sc, cat)
    for pick in (min, max):                       # two different topological orders
        done, seq = [], []
        while len(done) < len(g.tasks):
            ready = [t.id for t in g.tasks if t.id not in done and set(g.predecessors(t.id)) <= set(done)]
            t = g.task(pick(ready))
            done.append(t.id)
            seq.append(PlanStep(t.operator, tuple(zip(cat.operators[t.operator].params, t.args))))
        facts = _apply(sc, cat, seq)
        assert all((a.pred, a.args) in facts for a in goal.atoms)


def test_clear_place_goal(cat, scene):
    sc = scene("uc2_ex2")
    steps = solve(sc, cat, _goal(("free", "pick_b")))
    assert len(steps) == 1 and steps[0].args[0] == "box_b"


def test_goal_already_true_needs_no_plan(cat, scene):
    assert solve(scene("uc1_ex1"), cat, _goal(("at", "fruit_1", "pick_1"))) == []


def test_unreachable_goal_raises(cat, scene):
    sc = scene("uc1_ex1")                 # two slots, one object: cannot also free pick_1 and tray_1
    with pytest.raises(PlanningError):
        solve(sc, cat, _goal(("free", "pick_1"), ("free", "tray_1")))


def test_task_graph_hash_is_stable(cat, scene):
    sc = scene("uc2_ex2")
    goal = _goal(("at", "block_a", "station_1"), ("at", "box_b", "station_2"))
    h1 = build_task_graph(solve(sc, cat, goal), sc, cat).hash
    h2 = build_task_graph(solve(sc, cat, goal), sc, cat).hash
    assert h1 == h2 and len(h1) == 64


def test_task_ids_do_not_depend_on_hash_seed():
    """Run the planner in fresh interpreters with different PYTHONHASHSEED values."""
    import os, subprocess, sys
    code = ("from synergia.catalogue import load_catalogue; from synergia.scene import load_scene;"
            "from synergia.contracts import Atom, Goal; from synergia.planner import solve, build_task_graph;"
            "c=load_catalogue(); s=load_scene('uc2_ex2', c);"
            "g=Goal((Atom('at',('block_a','station_1')),Atom('at',('box_b','station_2')),Atom('at',('cyl_c','station_3'))));"
            "print(build_task_graph(solve(s,c,g),s,c).hash)")
    hashes = set()
    for seed in ("1", "2", "3", "4"):
        env = dict(os.environ, PYTHONHASHSEED=seed)
        hashes.add(subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True,
                                  check=True).stdout.strip())
    assert len(hashes) == 1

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
    # The swap needs a free slot the user never named. Of the two free slots, buffer_1 gives the
    # shorter total carry, and the deterministic planner always picks it.
    parked = [s.args[2] for s in steps if s.args[0] in ("block_a", "block_b") and s.args[2] not in ("tray_1", "tray_2")]
    assert parked == ["buffer_1"], "planner must park one block in the free buffer slot"
    g = build_task_graph(steps, sc, cat)
    c_task = next(t.id for t in g.tasks if t.object == "block_c")
    assert not any(c_task in e for e in g.edges), "block C's move is independent of the swap"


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


def test_plans_do_not_depend_on_hash_seed():
    """The same plan in fresh interpreters with different PYTHONHASHSEED values (the swap used to take
    49 s or 71 s depending on the seed, because the planner's choice of buffer changed)."""
    import os, subprocess, sys
    code = ("from synergia.catalogue import load_catalogue; from synergia.scene import load_scene;"
            "from synergia.contracts import Atom, Goal; from synergia.planner import solve, build_task_graph;"
            "c=load_catalogue(); s=load_scene('swap_trays', c);"
            "g=Goal((Atom('at',('block_a','tray_2')),Atom('at',('block_b','tray_1')),Atom('at',('block_c','station_3'))));"
            "st=solve(s,c,g); print([str(x) for x in st], build_task_graph(st,s,c).hash)")
    outs = set()
    for seed in ("0", "1", "2", "3"):
        env = dict(os.environ, PYTHONHASHSEED=seed)
        outs.add(subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True,
                                check=True).stdout.strip())
    assert len(outs) == 1, outs


def test_empty_bin_that_is_already_empty_needs_nothing(cat, scene):
    sc = scene("kitchen_counter")
    bowl = next(n for n, p in sc.places.items() if p.kind == "bin" and not any(o.at == n for o in sc.objects.values()))
    assert solve(sc, cat, _goal(("free", bowl))) == []


def test_emptying_a_bin_moves_exactly_its_objects(cat, scene):
    from dataclasses import replace
    sc = scene("uc2_fruits")
    basket = next(n for n, p in sc.places.items() if p.kind == "bin")
    sc = replace(sc, objects={n: replace(o, at=basket) if n in ("fruit_1", "fruit_2") else o
                              for n, o in sc.objects.items()})
    steps = solve(sc, cat, _goal(("free", basket)))
    assert sorted(s.args[0] for s in steps) == ["fruit_1", "fruit_2"]
    facts = _apply(sc, cat, steps)
    assert not any(f[0] == "at" and f[1][1] == basket for f in facts)


def test_object_in_a_bin_that_must_be_empty_is_a_contradiction(cat, scene):
    from synergia.compiler.validator import validate
    sc = scene("uc2_fruits")
    basket = next(n for n, p in sc.places.items() if p.kind == "bin")
    goal, errors = validate({"goal": [{"pred": "at", "args": ["fruit_1", basket]},
                                      {"pred": "free", "args": [basket]}]}, sc, cat)
    assert goal is None and "cannot be both empty and hold fruit_1" in errors[0]


def test_pyperplan_engine_still_reaches_the_goal(cat, scene):
    sc = scene("uc2_ex2")
    goal = _goal(("at", "block_a", "station_1"), ("at", "box_b", "station_2"))
    steps = solve(sc, cat, goal, engine="pyperplan")
    facts = _apply(sc, cat, steps)
    assert all((a.pred, a.args) in facts for a in goal.atoms) and len(steps) == 2

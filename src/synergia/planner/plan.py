"""Goal + scene + catalogue operators -> sequential plan.

The planner is robot-free: it decides *what* must happen. Who does it is decided by bidding.

Default engine ("astar"): a deterministic A* search over the catalogue's STRIPS operators.
  - Cost of a step = 1000 + carrying distance in mm. So the plan has the fewest moves, and among
    those the shortest total carrying distance (a physical tie-break, not an arbitrary one).
  - Heuristic = number of objects that still have to move (each step moves exactly one object), so
    it never overestimates and the plan is optimal for that cost.
  - Every choice is made in a fixed order (sorted entities, sorted actions, insertion counter); no
    set or dict is ever iterated in hash order. The plan is the same for every PYTHONHASHSEED, which
    makes allocator comparisons fair: they all see the same task graph.
Optional engine ("pyperplan", through Unified Planning) is kept for cross-checks. Its plan depends on
Python's hash seed, so it is not used by default.

Places: a slot holds one object, a bin holds any number. The goal free(p) means "p ends up empty".
For a slot that is the fact free(p); for a bin it means no object is at p (STRIPS cannot count, so
this is checked directly).
"""
from __future__ import annotations

import heapq
import itertools
import math
from dataclasses import dataclass

from synergia.catalogue import Catalogue
from synergia.contracts import Goal
from synergia.scene import Scene

_TYPES = ("object", "place")
_SIGNATURES = {"at": ("object", "place"), "free": ("place",), "slot": ("place",), "bin": ("place",)}
STEP_COST = 1000                       # per move, in "mm-equivalents": one move outweighs 1 m of carrying
MAX_NODES = 200_000


class PlanningError(RuntimeError):
    pass


@dataclass(frozen=True)
class PlanStep:
    operator: str
    binding: tuple[tuple[str, str], ...]        # (parameter, entity), in parameter order

    @property
    def args(self) -> tuple[str, ...]:
        return tuple(v for _, v in self.binding)

    def __str__(self) -> str:
        return f"{self.operator}({', '.join(self.args)})"


def initial_facts(scene: Scene) -> set[tuple[str, tuple[str, ...]]]:
    facts = set()
    occupied = {o.at for o in scene.objects.values()}
    for p in scene.places.values():
        facts.add((p.kind, (p.name,)))                          # slot(p) or bin(p)
        if p.kind == "slot" and p.name not in occupied:
            facts.add(("free", (p.name,)))
    for o in scene.objects.values():
        facts.add(("at", (o.name, o.at)))
    return facts


def _split_goal(goal: Goal, scene: Scene) -> tuple[list[tuple], list[str]]:
    """Goal atoms -> (facts that must hold, bins that must end up empty)."""
    facts, empty_bins = [], []
    for a in goal.atoms:
        if a.pred == "free" and scene.places[a.args[0]].kind == "bin":
            empty_bins.append(a.args[0])
        else:
            facts.append((a.pred, tuple(a.args)))
    return sorted(facts), sorted(empty_bins)


def goal_holds(goal: Goal, scene: Scene, facts: set | frozenset | None = None) -> bool:
    facts = initial_facts(scene) if facts is None else facts
    need, empty = _split_goal(goal, scene)
    return all(f in facts for f in need) and not any(
        ("at", (o, b)) in facts for b in empty for o in scene.objects)


def solve(scene: Scene, cat: Catalogue, goal: Goal, engine: str = "astar") -> list[PlanStep]:
    """Return a sequential plan. Raises PlanningError if the goal is unreachable."""
    if not goal.atoms:
        raise PlanningError("empty goal")
    if goal_holds(goal, scene):
        return []                                               # already true: nothing to do
    if engine == "astar":
        return _astar(scene, cat, goal)
    if engine == "pyperplan":
        return _pyperplan(scene, cat, goal)
    raise PlanningError(f"unknown planning engine {engine!r}")


# ---------------------------------------------------------------------------------- A* (default)
def _ground_actions(scene: Scene, cat: Catalogue, static: frozenset):
    """Every applicable-in-principle action, in a fixed order, with its static preconditions checked."""
    ents = {"object": sorted(scene.objects), "place": sorted(scene.places)}
    dynamic_preds = {p for op in cat.operators.values() for p, _ in (*op.add, *op.dele)}
    out = []
    for name in sorted(cat.operators):
        op = cat.operators[name]
        params = list(op.params)
        for values in itertools.product(*(ents[op.params[p]] for p in params)):
            if len(set(values)) < len(values):
                continue                                         # distinct arguments only
            binding = dict(zip(params, values))
            pre, add, dele = op.ground(binding)
            if any(f not in static for f in pre if f[0] not in dynamic_preds):
                continue
            dyn_pre = tuple(sorted(f for f in pre if f[0] in dynamic_preds))
            src, dst = binding[op.task["src"]], binding[op.task["dst"]]
            a, b = scene.places[src].pos, scene.places[dst].pos
            cost = STEP_COST + round(1000 * math.dist(a, b))
            out.append((dyn_pre, frozenset(add), frozenset(dele), cost,
                        PlanStep(op.name, tuple(zip(params, values))), binding[op.task["object"]]))
    return out


def _astar(scene: Scene, cat: Catalogue, goal: Goal) -> list[PlanStep]:
    facts0 = initial_facts(scene)
    static_preds = {"slot", "bin"}
    static = frozenset(f for f in facts0 if f[0] in static_preds)
    start = frozenset(f for f in facts0 if f[0] not in static_preds)
    need, empty_bins = _split_goal(goal, scene)
    need_set = frozenset(need)
    objects = sorted(scene.objects)
    want_at = {f[1][0]: f[1][1] for f in need if f[0] == "at"}
    must_leave = sorted({f[1][0] for f in need if f[0] == "free"} | set(empty_bins))

    actions = _ground_actions(scene, cat, static)
    by_trigger: dict[tuple, list] = {}
    for act in actions:                                          # index by the first dynamic precondition
        by_trigger.setdefault(act[0][0] if act[0] else ("*", ()), []).append(act)
    triggers = sorted(by_trigger)

    def where(state, o):
        for p in sorted(scene.places):
            if ("at", (o, p)) in state:
                return p
        return None

    def h(state) -> int:
        moves = 0
        for o in objects:
            at = where(state, o)
            if (o in want_at and at != want_at[o]) or (o not in want_at and at in must_leave):
                moves += 1
        return moves * STEP_COST

    def done(state) -> bool:
        return need_set <= state and not any(("at", (o, b)) in state for b in empty_bins for o in objects)

    counter = itertools.count()
    frontier = [(h(start), h(start), next(counter), start)]
    best_g = {start: 0}
    parent: dict[frozenset, tuple] = {}
    expanded = 0
    while frontier:
        f, _, _, state = heapq.heappop(frontier)
        g = best_g[state]
        if f > g + h(state):
            continue                                             # stale queue entry
        if done(state):
            steps = []
            while state in parent:
                state, step = parent[state]
                steps.append(step)
            return steps[::-1]
        expanded += 1
        if expanded > MAX_NODES:
            raise PlanningError(f"search limit reached ({MAX_NODES} states) before the goal was found")
        for trig in triggers:
            if trig[0] != "*" and trig not in state:
                continue
            for pre, add, dele, cost, step, _obj in by_trigger[trig]:
                if not all(p in state for p in pre):
                    continue
                nxt = (state - dele) | add
                ng = g + cost
                if ng < best_g.get(nxt, math.inf):
                    best_g[nxt] = ng
                    parent[nxt] = (state, step)
                    hn = h(nxt)
                    heapq.heappush(frontier, (ng + hn, hn, next(counter), nxt))
    raise PlanningError("no plan reaches the goal; check that every target slot can be freed")


# ---------------------------------------------------------------------------------- pyperplan (optional)
def build_problem(scene: Scene, cat: Catalogue, goal: Goal):
    from unified_planning.shortcuts import And, BoolType, Fluent, InstantaneousAction, Object, Problem, UserType
    types = {t: UserType(t.capitalize()) for t in _TYPES}
    fluents = {n: Fluent(n, BoolType(), **{f"a{i}": types[t] for i, t in enumerate(sig)})
               for n, sig in _SIGNATURES.items()}

    pb = Problem(f"synergia_{scene.name}")
    for f in fluents.values():
        pb.add_fluent(f, default_initial_value=False)

    for op in cat.operators.values():
        act = InstantaneousAction(op.name, **{p: types[t] for p, t in op.params.items()})
        par = {p: act.parameter(p) for p in op.params}
        for pred, args in op.pre:
            act.add_precondition(fluents[pred](*(par[a] for a in args)))
        for pred, args in op.dele:
            act.add_effect(fluents[pred](*(par[a] for a in args)), False)
        for pred, args in op.add:
            act.add_effect(fluents[pred](*(par[a] for a in args)), True)
        pb.add_action(act)

    objs = {n: Object(n, types["object"]) for n in sorted(scene.objects)}
    objs.update({n: Object(n, types["place"]) for n in sorted(scene.places)})
    pb.add_objects(list(objs.values()))
    for pred, args in sorted(initial_facts(scene)):
        pb.set_initial_value(fluents[pred](*(objs[a] for a in args)), True)
    need, empty_bins = _split_goal(goal, scene)
    if empty_bins:
        raise PlanningError("the pyperplan engine cannot express 'empty bin' goals; use the default engine")
    pb.add_goal(And(*(fluents[p](*(objs[x] for x in args)) for p, args in need)))
    return pb


def _pyperplan(scene: Scene, cat: Catalogue, goal: Goal) -> list[PlanStep]:
    from unified_planning.engines import PlanGenerationResultStatus as Status
    from unified_planning.shortcuts import OneshotPlanner, get_environment
    get_environment().credits_stream = None
    pb = build_problem(scene, cat, goal)
    with OneshotPlanner(name="pyperplan") as planner:
        res = planner.solve(pb)
    if res.status not in (Status.SOLVED_SATISFICING, Status.SOLVED_OPTIMALLY):
        raise PlanningError(f"no plan reaches the goal ({res.status.name}); "
                            "check that every target slot can be freed")
    steps = []
    for ai in res.plan.actions:
        op = cat.operators[ai.action.name]
        vals = [str(p) for p in ai.actual_parameters]
        steps.append(PlanStep(op.name, tuple(zip(op.params.keys(), vals))))
    return steps

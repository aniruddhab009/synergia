"""Goal + scene + catalogue operators -> Unified Planning problem -> sequential plan.

The planner is robot-free: it decides *what* must happen. Who does it is decided by bidding.
"""
from __future__ import annotations

from dataclasses import dataclass

from unified_planning.shortcuts import (
    And, BoolType, Fluent, InstantaneousAction, Object, OneshotPlanner, Problem, UserType,
    get_environment,
)
from unified_planning.engines import PlanGenerationResultStatus as Status

from synergia.catalogue import Catalogue
from synergia.contracts import Goal
from synergia.scene import Scene

get_environment().credits_stream = None

_TYPES = ("object", "place")
_SIGNATURES = {"at": ("object", "place"), "free": ("place",), "slot": ("place",), "bin": ("place",)}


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


def build_problem(scene: Scene, cat: Catalogue, goal: Goal) -> Problem:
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
    pb.add_goal(And(*(fluents[a.pred](*(objs[x] for x in a.args)) for a in goal.atoms)))
    return pb


def solve(scene: Scene, cat: Catalogue, goal: Goal, engine: str = "pyperplan") -> list[PlanStep]:
    """Return a sequential plan. Raises PlanningError if the goal is unreachable."""
    if not goal.atoms:
        raise PlanningError("empty goal")
    if all(_holds(a, scene) for a in goal.atoms):
        return []                                               # already true: nothing to do
    pb = build_problem(scene, cat, goal)
    with OneshotPlanner(name=engine) as planner:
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


def _holds(atom, scene: Scene) -> bool:
    return (_SIGNATURES.get(atom.pred) is not None
            and tuple(atom.args) in {args for p, args in initial_facts(scene) if p == atom.pred})

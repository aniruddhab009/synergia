"""Exact whole-mission allocation for small missions (m <= 6 tasks).

Enumerates every ordered allocation (each robot gets a sequence of tasks), simulates the
schedule with precedence edges, and picks, among allocations whose makespan is within
(1 + alpha) of the best makespan, the one with least energy (then makespan, then a canonical
order). The epsilon-constraint stops "give everything to the most efficient robot".
Count = (n + m - 1)! / (n - 1)!  e.g. 6 tasks / 4 robots = 60,480 (about 0.5 s in Python).
"""
from __future__ import annotations

import itertools
from dataclasses import dataclass
from typing import Callable

from synergia.contracts import TaskGraph

MAX_TASKS = 6


@dataclass(frozen=True)
class MissionResult:
    sequences: dict[str, tuple[str, ...]]   # robot -> ordered task ids
    energy_mJ: int
    makespan_ms: int
    evaluated: int


# cost(robot, task, previous_task_or_None) -> (energy_mJ, time_ms) or None if ineligible
CostFn = Callable[[str, str, "str | None"], "tuple[int, int] | None"]


def _schedule(seqs, graph: TaskGraph, cost: CostFn):
    preds = {t.id: set(graph.predecessors(t.id)) for t in graph.tasks}
    finish: dict[str, int] = {}
    ptr = {r: 0 for r in seqs}
    free_at = {r: 0 for r in seqs}
    prev = {r: None for r in seqs}
    energy, remaining = 0, sum(len(s) for s in seqs.values())
    while remaining:
        progressed = False
        for r in sorted(seqs):
            if ptr[r] >= len(seqs[r]):
                continue
            t = seqs[r][ptr[r]]
            if not preds[t] <= finish.keys():
                continue
            c = cost(r, t, prev[r])
            if c is None:
                return None
            e, dt = c
            start = max([free_at[r]] + [finish[p] for p in preds[t]])
            finish[t] = start + dt
            free_at[r], prev[r] = finish[t], t
            energy += e
            ptr[r] += 1
            remaining -= 1
            progressed = True
        if not progressed:
            return None                       # cross-robot wait cycle: infeasible ordering
    return energy, max(finish.values(), default=0)


def mission_search(robots: list[str], graph: TaskGraph, cost: CostFn, alpha: float = 0.20) -> MissionResult:
    tids = [t.id for t in graph.tasks]
    m, robots = len(tids), sorted(robots)
    if m > MAX_TASKS:
        raise ValueError(f"exact mission search is limited to {MAX_TASKS} tasks (got {m})")
    results, count = [], 0
    for perm in itertools.permutations(tids):
        for cuts in itertools.combinations_with_replacement(range(m + 1), len(robots) - 1):
            bounds = (0, *cuts, m)
            seqs = {r: perm[bounds[k]:bounds[k + 1]] for k, r in enumerate(robots)}
            count += 1
            out = _schedule(seqs, graph, cost)
            if out is not None:
                results.append((out[0], out[1], tuple(seqs[r] for r in robots)))
    if not results:
        raise ValueError("no feasible mission allocation (some task has no eligible robot)")
    best_ms = min(r[1] for r in results)
    bound = best_ms * (1 + alpha)
    e, ms, seq = min(r for r in results if r[1] <= bound)
    return MissionResult(dict(zip(robots, seq)), e, ms, count)

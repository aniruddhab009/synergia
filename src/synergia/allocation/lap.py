"""Exact lexicographic assignment for one bidding round.

Priority (strict): 1. most tasks started  2. least total predicted energy
                   3. least total predicted time  4. lowest robot index (deterministic tie-break)

The four levels are folded into one integer cost with weights large enough that a lower
level can never outweigh a higher one, then solved exactly with the Hungarian method
(scipy.optimize.linear_sum_assignment). scipy works in float64, so the weights are checked
to stay below 2**53, where every integer is exact.
"""
from __future__ import annotations

import numpy as np
from scipy.optimize import linear_sum_assignment

from synergia.contracts import Award, Bid

_EXACT = 2 ** 53


def lexicographic_assign(bids: list[Bid], graph_hash: str = "") -> Award:
    robots = sorted({b.robot for b in bids})
    tasks = sorted({b.task for b in bids})
    feas = {(b.robot, b.task): b for b in bids if b.feasible}
    unassigned = {}
    for t in tasks:
        if not any((r, t) in feas for r in robots):
            reasons = sorted({f"{b.robot}: {b.reason}" for b in bids if b.task == t and not b.feasible})
            unassigned[t] = "no eligible robot (" + "; ".join(reasons) + ")"
    if not feas:
        return Award({}, unassigned, graph_hash, {"tasks": 0, "energy_mJ": 0, "time_ms": 0})

    n, k = len(robots), min(len(robots), len(tasks))
    e_max = max(b.energy_mJ for b in feas.values())
    t_max = max(b.time_ms for b in feas.values())
    w_t = k * n + 1                                  # time outweighs any sum of robot indices
    w_e = k * (t_max * w_t + n) + 1                  # energy outweighs any sum of time terms
    big = k * (e_max * w_e + t_max * w_t + n) + 1    # one more task outweighs everything else
    if big * (k + 1) >= _EXACT:
        raise OverflowError("cost weights exceed exact float range; reduce cost units")

    C = np.zeros((n, len(tasks)), dtype=np.float64)
    for i, r in enumerate(robots):
        for j, t in enumerate(tasks):
            b = feas.get((r, t))
            if b is not None:
                C[i, j] = -big + b.energy_mJ * w_e + b.time_ms * w_t + i
    rows, cols = linear_sum_assignment(C)
    assignment = {tasks[c]: robots[r] for r, c in zip(rows, cols) if (robots[r], tasks[c]) in feas}
    for t in tasks:
        if t not in assignment and t not in unassigned:
            unassigned[t] = "deferred: robots busy this round"
    chosen = [feas[(r, t)] for t, r in assignment.items()]
    objective = {"tasks": len(chosen), "energy_mJ": sum(b.energy_mJ for b in chosen),
                 "time_ms": sum(b.time_ms for b in chosen)}
    return Award(dict(sorted(assignment.items())), unassigned, graph_hash, objective)

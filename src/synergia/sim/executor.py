"""Mission execution with rolling bidding rounds (G0 form).

Whenever a robot is idle and tasks are ready (all predecessors done), a bidding round runs
over (idle robots x ready tasks): every idle robot bids its eligibility and integer cost
estimate, and the exact lexicographic assignment decides. Bidding happens even with one robot.

In G1/G2 this loop is replaced by robot agents that exchange signed bids over the bus and each
compute the same award; the executor then only steps physics. The decision function is shared.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

from synergia.allocation import lexicographic_assign
from synergia.contracts import Award, Bid, SkillState, TaskGraph

from .world import World


@dataclass
class MissionLog:
    rounds: list[dict] = field(default_factory=list)
    events: list[dict] = field(default_factory=list)
    done: list[str] = field(default_factory=list)
    failed: dict[str, str] = field(default_factory=dict)
    unassignable: dict[str, str] = field(default_factory=dict)
    sim_time: float = 0.0


def run_mission(world: World, graph: TaskGraph, max_sim_s: float = 600.0,
                on_tick: Callable[[World], None] | None = None) -> MissionLog:
    log = MissionLog()
    adapters = world.adapters
    pending = {t.id for t in graph.tasks}
    running: dict[str, str] = {}                     # robot -> task
    rnd = 0
    while (pending or running) and world.time < max_sim_s:
        idle = sorted(r for r in adapters if r not in running)
        ready = sorted(t for t in pending if set(graph.predecessors(t)) <= set(log.done))
        if idle and ready:
            bids = []
            for r in idle:
                for tid in ready:
                    task = graph.task(tid)
                    el = adapters[r].check(task)
                    if el.ok:
                        est = adapters[r].estimate(task, world)
                        bids.append(Bid(r, tid, True, est.energy_mJ, est.time_ms))
                    else:
                        bids.append(Bid(r, tid, False, reason=el.reason))
            award: Award = lexicographic_assign(bids, graph.hash)
            rnd += 1
            log.rounds.append({"round": rnd, "t": round(world.time, 3), "idle": idle, "ready": ready,
                               "bids": [b.__dict__ for b in bids], "assignment": award.assignment,
                               "unassigned": award.unassigned, "objective": award.objective})
            for tid, r in award.assignment.items():
                adapters[r].start(graph.task(tid), world)
                running[r] = tid
                pending.discard(tid)
                log.events.append({"t": round(world.time, 3), "robot": r, "task": tid, "event": "start"})
            # a ready task nobody is eligible for can never be done: stop waiting for it
            for tid, why in award.unassigned.items():
                if why.startswith("no eligible robot") and len(idle) == len(adapters):
                    log.unassignable[tid] = why
                    pending.discard(tid)
            _drop_blocked(graph, pending, log)
            if not running and not award.assignment:
                break                                   # nothing can make progress
        if not running and pending and not any(set(graph.predecessors(t)) <= set(log.done) for t in pending):
            break
        world.step_control()
        if on_tick:
            on_tick(world)
        for r, tid in list(running.items()):
            st = adapters[r].status()
            if st.state in (SkillState.DONE, SkillState.FAILED):
                ev = "done" if st.state == SkillState.DONE else "failed"
                log.events.append({"t": round(world.time, 3), "robot": r, "task": tid, "event": ev,
                                   "reason": st.reason})
                (log.done.append(tid) if ev == "done" else log.failed.__setitem__(tid, st.reason))
                adapters[r].reset_status()
                del running[r]
        if log.failed:
            break
    world.settle(0.5)
    log.sim_time = world.time
    return log


def _drop_blocked(graph: TaskGraph, pending: set[str], log: MissionLog) -> None:
    """Tasks that depend on an unassignable task can never start: report them too."""
    changed = True
    while changed:
        changed = False
        for tid in sorted(pending):
            bad = [p for p in graph.predecessors(tid) if p in log.unassignable]
            if bad:
                log.unassignable[tid] = f"depends on {', '.join(bad)}, which no robot can do"
                pending.discard(tid)
                changed = True

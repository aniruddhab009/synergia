"""Run a mission with robot agents. This loop only steps physics and delivers messages:
it makes no allocation decision (a test checks that no other module computes an award)."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

from nacl.signing import SigningKey

from synergia.bus import Bus
from synergia.contracts import TaskGraph

from .agent import RobotAgent, decide_from_bids


@dataclass
class AgentMissionLog:
    rounds: list[dict] = field(default_factory=list)
    events: list[dict] = field(default_factory=list)
    messages: list[dict] = field(default_factory=list)
    trace: list[dict] = field(default_factory=list)
    ledger: list[dict] = field(default_factory=list)
    ledger_check: str = ""
    public_keys: dict[str, str] = field(default_factory=dict)   # robot -> Ed25519 public key (hex)
    ledgers_identical: bool = False
    done: list[str] = field(default_factory=list)
    failed: dict[str, str] = field(default_factory=dict)
    unassignable: dict[str, str] = field(default_factory=dict)
    sim_time: float = 0.0                     # duration of this mission (simulated s)
    t_start: float = 0.0                      # world clock when the mission started


def run_agent_mission(world, graph: TaskGraph, max_sim_s: float = 900.0, shuffle_seed: int | None = None,
                      on_tick: Callable | None = None, on_message: Callable | None = None,
                      on_commit: Callable | None = None, on_event: Callable | None = None) -> AgentMissionLog:
    robots = sorted(world.adapters)
    keys = {r: SigningKey.generate() for r in robots}
    pubkeys = {r: k.verify_key for r, k in keys.items()}
    t_start = world.time                      # missions can follow one another in the same world
    bus = Bus(seed=shuffle_seed, clock=lambda: world.time - t_start)   # times are mission-relative
    trace: list[dict] = []
    agents = {r: RobotAgent(r, world.adapters[r], graph, bus, keys[r], pubkeys, robots, trace) for r in robots}
    log = AgentMissionLog(trace=trace)
    seen_msgs = 0
    committed = 0
    running_prev: dict[str, str] = {}
    ref = agents[robots[0]]
    deadline = t_start + max_sim_s
    timed_out = True
    while world.time < deadline:
        for r in robots:
            agents[r].tick(world)
        bus.deliver_all()
        if on_message:
            for m in bus.log[seen_msgs:]:
                on_message(m)
        seen_msgs = len(bus.log)
        if on_commit:
            while committed < len(ref.ledger.blocks):
                b = ref.ledger.blocks[committed]
                same = sum(1 for a in agents.values() if len(a.ledger.blocks) > committed
                           and a.ledger.blocks[committed].hash == b.hash)
                on_commit(b, same, len(agents))
                committed += 1
        # timeline events from the (identical) shared view
        for tid, r in ref.running.items():
            if running_prev.get(tid) != r:
                log.events.append({"t": round(world.time - t_start, 3), "robot": r, "task": tid, "event": "start"})
                if on_event:
                    on_event(log.events[-1])
        for tid, r in running_prev.items():
            if tid not in ref.running:
                ev = "done" if tid in ref.done else "failed"
                log.events.append({"t": round(world.time - t_start, 3), "robot": r, "task": tid, "event": ev,
                                   "reason": ref.failed.get(tid, "")})
                if on_event:
                    on_event(log.events[-1])
        running_prev = dict(ref.running)
        if ref.finished() or (ref.stuck() and all(a.my_task is None for a in agents.values())):
            timed_out = False
            break
        world.step_control()
        if on_tick:
            on_tick(world)
    if timed_out:
        # The deadline expired with tasks still running: cancel them so they do not keep executing
        # after the result is reported (or block the next mission), and record them as failed.
        reason = f"mission deadline of {max_sim_s:.0f} s expired"
        for tid, r in sorted(ref.running.items()):
            world.adapters[r].stop(world, reason)
            world.adapters[r].reset_status()
            ref.failed[tid] = reason
            log.events.append({"t": round(world.time - t_start, 3), "robot": r, "task": tid,
                               "event": "failed", "reason": reason})
            if on_event:
                on_event(log.events[-1])
        for a in agents.values():
            a.my_task = None
        ref.running.clear()
    world.settle(0.5, on_tick) if on_tick else world.settle(0.5)

    log.messages = bus.log
    log.done, log.failed, log.unassignable = sorted(ref.done), dict(ref.failed), dict(ref.unassignable)
    log.sim_time = world.time - t_start
    log.t_start = t_start
    log.ledger = [b.to_dict() for b in ref.ledger.blocks]           # full length: verifiable from the files
    log.public_keys = {r: k.encode().hex() for r, k in pubkeys.items()}
    ok, msg = ref.ledger.verify(pubkeys, decide=lambda bids: decide_from_bids(bids, graph.hash).assignment,
                                graph_hash=graph.hash)
    log.ledger_check = msg if ok else "INVALID: " + msg
    log.ledgers_identical = len({a.ledger.head for a in agents.values()}) == 1
    # one record per round: every participant's bids and the committed award
    bidsets = {}
    for m in bus.log:
        if m["type"] == "BID_SET":
            bidsets.setdefault(m["round"], {})[m["sender"]] = m["body"]["bids"]
    for b in ref.ledger.blocks:
        bids = [{"robot": r, **x} for r, xs in sorted(bidsets.get(b.round, {}).items()) for x in xs]
        chosen = [x for x in bids if b.award.get(x["task"]) == x["robot"]]
        log.rounds.append({"round": b.round, "participants": list(b.participants), "bids": bids,
                           "assignment": b.award,
                           "objective": {"tasks": len(chosen), "energy_mJ": sum(x["energy_mJ"] for x in chosen),
                                         "time_ms": sum(x["time_ms"] for x in chosen)},
                           "decided_by": sorted(t["agent"] for t in trace
                                                if t.get("event") == "decided" and t["round"] == b.round),
                           "block": b.hash})
    return log

"""A robot agent: the robot's own decision-maker. No central allocator exists.

Round protocol (every message signed, delivered to all robots):
  1. REQUEST  an idle robot proposes round k: who is idle (participants) and which tasks are ready.
              Every robot checks this against its own view; it is a proposal, not a decision.
  2. BID_SET  each participant privately computes, for every ready task, whether it can do it
              (payload, gripper) and its predicted energy/time from its own current position.
  3. ENDORSE  when a robot holds every participant's bid set, it computes the exact
              lexicographic assignment itself and signs the hash of the result.
  4. COMMIT   when all participants endorsed the same hash, each robot appends the certificate to
              its own ledger copy and the winners start their tasks.
  5. STATUS   a robot announces done/failed tasks; this opens the next round.

What a robot accepts (everything else is rejected and traced):
  - only correctly signed messages from known robots, for this task graph, of a known type;
  - a REQUEST only for the next round, from the robot that is due to propose (the lowest-named
    idle robot), with the same idle robots and ready tasks as its own view;
  - one BID_SET and one ENDORSE per participant and round (a second, different one is equivocation);
  - a STATUS only from the robot the task was awarded to, for that exact attempt (the round in
    which it was awarded), while the task is still running.
"""
from __future__ import annotations

from nacl.signing import SigningKey, VerifyKey

from synergia.allocation import lexicographic_assign
from synergia.bus import Bus, Envelope, sign, verify
from synergia.contracts import Bid, SkillState, TaskGraph
from synergia.ledger import Ledger, award_hash, bids_digest

HANDLED = ("REQUEST", "BID_SET", "ENDORSE", "STATUS")


def decide_from_bids(bids_by_robot: dict[str, list[dict]], graph_hash: str = ""):
    """The allocation every robot computes from the signed bids of a round (also used to re-check
    a ledger independently). Returns an Award."""
    bids = []
    for r in sorted(bids_by_robot):
        for b in bids_by_robot[r]:
            bids.append(Bid(r, b["task"], b["feasible"], b.get("energy_mJ", 0), b.get("time_ms", 0),
                            b.get("reason", "")))
    return lexicographic_assign(bids, graph_hash)


class RobotAgent:
    def __init__(self, name: str, adapter, graph: TaskGraph, bus: Bus, key: SigningKey,
                 pubkeys: dict[str, VerifyKey], robots: list[str], trace: list | None = None):
        self.name, self.adapter, self.graph, self.bus = name, adapter, graph, bus
        self._key, self.pubkeys, self.robots = key, pubkeys, sorted(robots)
        self.trace = trace if trace is not None else []
        self.ledger = Ledger()
        # shared view, built only from messages every robot receives
        self.done: set[str] = set()
        self.failed: dict[str, str] = {}
        self.running: dict[str, str] = {}               # task -> robot
        self.attempt: dict[str, int] = {}               # task -> round in which it was awarded
        self.unassignable: dict[str, str] = {}
        self.round = 0
        self.open: dict | None = None                   # current round: participants, ready
        self.bids: dict[str, Envelope] = {}
        self.endorse: dict[str, Envelope] = {}
        self.my_task: str | None = None
        self.last_empty: tuple | None = None            # (idle, ready) of a round that assigned nothing
        self._world = None
        bus.subscribe(name, self.receive)

    # ---------------------------------------------------------------- view
    def busy(self) -> set[str]:
        return set(self.running.values())

    def idle(self) -> list[str]:
        return [r for r in self.robots if r not in self.busy()]

    def ready(self) -> list[str]:
        closed = self.done | set(self.running) | set(self.unassignable) | set(self.failed)
        return sorted(t.id for t in self.graph.tasks
                      if t.id not in closed and set(self.graph.predecessors(t.id)) <= self.done)

    def stuck(self) -> bool:
        """Nothing running and the only possible round was already tried and assigned nothing."""
        return (not self.running and self.open is None
                and (not self.ready() or (tuple(self.idle()), tuple(self.ready())) == self.last_empty))

    def finished(self) -> bool:
        closed = self.done | set(self.unassignable) | set(self.failed)
        return not self.running and (len(closed) == len(self.graph.tasks) or bool(self.failed))

    # ---------------------------------------------------------------- tick (own body)
    def tick(self, world) -> None:
        self._world = world
        if self.my_task is not None:
            st = self.adapter.status()
            if st.state in (SkillState.DONE, SkillState.FAILED):
                ok = st.state == SkillState.DONE
                att = self.attempt.get(self.my_task, self.round)
                self._send("STATUS", att, {"task": self.my_task, "attempt": att,
                                           "state": "done" if ok else "failed", "reason": st.reason})
                self.adapter.reset_status()
                self.my_task = None
        idle = self.idle()
        if (self.open is None and self.my_task is None and idle and idle[0] == self.name
                and self.ready() and not self.failed
                and (tuple(idle), tuple(self.ready())) != self.last_empty):
            # the lowest-named idle robot proposes the round (any idle robot could; this avoids duplicates)
            self._send("REQUEST", self.round + 1, {"participants": idle, "ready": self.ready()})

    # ---------------------------------------------------------------- messages
    def _send(self, typ: str, rnd: int, body: dict) -> None:
        self.bus.broadcast(sign(Envelope(typ, rnd, self.name, self.graph.hash, body), self._key))

    def _reject(self, env: Envelope, why: str) -> None:
        self.trace.append({"agent": self.name, "event": "rejected", "from": env.sender, "type": env.type,
                           "round": env.round, "why": why})

    def receive(self, env: Envelope) -> None:
        key = self.pubkeys.get(env.sender)
        if key is None:
            return self._reject(env, "unknown sender")
        if env.graph_hash != self.graph.hash:
            return self._reject(env, "different task graph")
        if not verify(env, key):
            return self._reject(env, "bad signature")
        if env.type not in HANDLED or not isinstance(env.body, dict):
            return self._reject(env, "unknown message type")
        getattr(self, f"_on_{env.type.lower()}")(env)

    def _on_status(self, env: Envelope) -> None:
        b = env.body
        t = b.get("task")
        if t not in self.running:
            return self._reject(env, "task is not running (stale, duplicate or unknown)")
        if self.running[t] != env.sender:
            return self._reject(env, f"{t} belongs to {self.running[t]}, not {env.sender}")
        att = self.attempt.get(t)
        if env.round != att or b.get("attempt") != att:
            return self._reject(env, f"wrong attempt for {t} (awarded in round {att})")
        if b.get("state") not in ("done", "failed"):
            return self._reject(env, "unknown task state")
        self.running.pop(t)
        self.attempt.pop(t, None)
        if b["state"] == "done":
            self.done.add(t)
        else:
            self.failed[t] = b.get("reason", "")

    def _on_request(self, env: Envelope) -> None:
        if env.round != self.round + 1 or self.open is not None:
            return                                      # duplicate or stale proposal
        idle = self.idle()
        if not idle or env.sender != idle[0]:
            return self._reject(env, "only the lowest-named idle robot may propose a round")
        b = env.body
        if b["participants"] != self.idle() or b["ready"] != self.ready():
            self.trace.append({"agent": self.name, "event": "view_mismatch", "round": env.round})
            return
        self.round, self.open = env.round, {"participants": b["participants"], "ready": b["ready"]}
        self.bids, self.endorse = {}, {}
        if self.name in b["participants"]:
            self._send("BID_SET", self.round, {"bids": self._my_bids(b["ready"])})

    def _my_bids(self, ready: list[str]) -> list[dict]:
        # every bid also says where the robot stands, so anyone can re-derive the cost
        pos = getattr(self.adapter, "position", None)
        at = [round(float(v), 3) for v in pos(self._world)] if pos and self._world is not None else None
        out = []
        for tid in ready:
            task = self.graph.task(tid)
            el = self.adapter.check(task)
            if el.ok:
                est = self.adapter.estimate(task, self._world)
                out.append({"task": tid, "feasible": True, "energy_mJ": est.energy_mJ, "time_ms": est.time_ms})
            else:
                out.append({"task": tid, "feasible": False, "reason": el.reason})
            if at is not None:
                out[-1]["at"] = at
        return out

    def _on_bid_set(self, env: Envelope) -> None:
        if self.open is None or env.round != self.round or env.sender not in self.open["participants"]:
            return
        if env.sender in self.bids:
            if self.bids[env.sender].sig != env.sig:
                self._reject(env, "second, different bid set in the same round (equivocation)")
            return
        if not isinstance(env.body.get("bids"), list) or \
                sorted(b.get("task") for b in env.body["bids"]) != sorted(self.open["ready"]):
            return self._reject(env, "bid set does not cover exactly the ready tasks")
        self.bids[env.sender] = env
        if set(self.bids) == set(self.open["participants"]) and self.name in self.open["participants"]:
            award = self._decide()
            self.trace.append({"agent": self.name, "event": "decided", "round": self.round,
                               "award": award.assignment, "award_hash": self._award_hash(award)[:12]})
            self._send("ENDORSE", self.round, {"award_hash": self._award_hash(award),
                                               "bids_digest": self._bids_digest()})

    def _decide(self):
        return decide_from_bids({r: e.body["bids"] for r, e in self.bids.items()}, self.graph.hash)

    def _award_hash(self, award) -> str:
        return award_hash(self.round, award.assignment)

    def _bids_digest(self) -> str:
        return bids_digest({r: e.sig for r, e in self.bids.items()})

    def _on_endorse(self, env: Envelope) -> None:
        if self.open is None or env.round != self.round or env.sender not in self.open["participants"]:
            return
        if env.sender in self.endorse:
            if self.endorse[env.sender].sig != env.sig:
                self._reject(env, "second, different endorsement in the same round (equivocation)")
            return
        self.endorse[env.sender] = env
        if set(self.endorse) != set(self.open["participants"]):
            return
        hashes = {e.body.get("award_hash") for e in self.endorse.values()}
        digests = {e.body.get("bids_digest") for e in self.endorse.values()}
        if len(hashes) != 1 or digests != {self._bids_digest()}:                            # disagreement: no commit, round is retried
            self.trace.append({"agent": self.name, "event": "abort", "round": self.round})
            self.open = None
            return
        award = self._decide()
        ah = hashes.pop()
        assert ah == self._award_hash(award), "local decision differs from the certificate"
        self.ledger.append(round=self.round, graph_hash=self.graph.hash,
                           participants=tuple(self.open["participants"]), award=award.assignment,
                           award_hash=ah, bids_digest=self._bids_digest(),
                           endorsements={r: e.sig for r, e in sorted(self.endorse.items())},
                           endorse_payloads={r: e.payload().hex() for r, e in sorted(self.endorse.items())},
                           bid_sets={r: {"payload": e.payload().hex(), "sig": e.sig}
                                     for r, e in sorted(self.bids.items())})
        for tid, r in award.assignment.items():
            self.running[tid] = r
            self.attempt[tid] = self.round
        if set(self.open["participants"]) == set(self.robots):
            for tid, why in award.unassigned.items():
                if why.startswith("no eligible robot"):
                    self.unassignable[tid] = why
            self._block_dependents()
        mine = [t for t, r in award.assignment.items() if r == self.name]
        if not award.assignment:
            self.last_empty = (tuple(self.open["participants"]), tuple(self.open["ready"]))
        self.open = None
        if mine:
            self.my_task = mine[0]
            self.adapter.start(self.graph.task(mine[0]), self._world)

    def _block_dependents(self) -> None:
        changed = True
        while changed:
            changed = False
            for t in self.graph.tasks:
                if t.id in self.unassignable or t.id in self.done:
                    continue
                bad = [p for p in self.graph.predecessors(t.id) if p in self.unassignable]
                if bad:
                    self.unassignable[t.id] = f"depends on {', '.join(bad)}, which no robot can do"
                    changed = True

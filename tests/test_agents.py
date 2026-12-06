"""Decentralized allocation: robot agents with signed messages and a hash-chained ledger.

These tests use stand-in robots (no physics), so they check the protocol itself in milliseconds.
"""
from dataclasses import replace

import pytest
from nacl.signing import SigningKey

from synergia.agents import run_agent_mission
from synergia.allocation import lexicographic_assign
from synergia.bus import Envelope, sign
from synergia.contracts import Bid, Eligibility, Estimate, SkillState, SkillStatus, Task, TaskGraph
from synergia.agents.agent import decide_from_bids
from synergia.ledger import Ledger, award_hash, bids_digest


class FakeRobot:
    """Bids from a fixed table and finishes a task after `work` ticks."""

    def __init__(self, table: dict[str, tuple[int, int] | str], work: int = 5):
        self.table, self.work = table, work
        self._state, self._task, self._left = SkillState.IDLE, None, 0

    def check(self, task):
        v = self.table.get(task.id, "cannot")
        return Eligibility(True) if isinstance(v, tuple) else Eligibility(False, v)

    def estimate(self, task, state=None):
        e, t = self.table[task.id]
        return Estimate(e, t)

    def start(self, task, world):
        self._state, self._task, self._left = SkillState.RUNNING, task.id, self.work

    def step(self):
        if self._state == SkillState.RUNNING:
            self._left -= 1
            if self._left <= 0:
                self._state = SkillState.DONE

    def status(self):
        return SkillStatus(self._state, self._task)

    def reset_status(self):
        self._state, self._task = SkillState.IDLE, None


class FakeWorld:
    def __init__(self, robots):
        self.adapters, self.time = robots, 0.0

    def step_control(self):
        self.time += 0.02
        for a in self.adapters.values():
            a.step()

    def settle(self, s):
        pass


def _task(tid, obj="x"):
    return Task(tid, "transfer_to_slot", (obj, "a", "b"), obj, "a", "b", 0.4, ("parallel",), 0.5)


# three robots, three independent tasks; R1 cannot lift t2 or t3
TABLE = {"R1": {"t1": (42_926, 9_500), "t2": "payload too low", "t3": "payload too low"},
         "R2": {"t1": (62_750, 11_707), "t2": (52_363, 10_167), "t3": (62_927, 11_707)},
         "R3": {"t1": (72_199, 13_568), "t2": (54_681, 10_886), "t3": (44_866, 9_500)}}
GRAPH = TaskGraph((_task("t1"), _task("t2"), _task("t3")), ())


def _mission(graph=GRAPH, table=TABLE, seed=None):
    world = FakeWorld({r: FakeRobot(t) for r, t in table.items()})
    return run_agent_mission(world, graph, max_sim_s=60, shuffle_seed=seed)


def test_agents_reach_the_exact_optimum_and_all_hold_the_same_ledger():
    log = _mission()
    assert log.done == ["t1", "t2", "t3"]
    assert log.rounds[0]["assignment"] == {"t1": "R1", "t2": "R2", "t3": "R3"}
    assert log.rounds[0]["decided_by"] == ["R1", "R2", "R3"]      # every robot computed it itself
    assert log.ledgers_identical and "all signatures and fields valid" in log.ledger_check


@pytest.mark.parametrize("seed", [1, 2, 3, 4, 5])
def test_message_order_does_not_change_the_award(seed):
    ref = _mission()
    log = _mission(seed=seed)
    assert [r["assignment"] for r in log.rounds] == [r["assignment"] for r in ref.rounds]


def test_logged_bids_replay_to_the_committed_award():
    """An auditor holding only the message log reaches the same award as the robots did."""
    for rd in _mission().rounds:
        bids = [Bid(x["robot"], x["task"], x["feasible"], x.get("energy_mJ", 0), x.get("time_ms", 0),
                    x.get("reason", "")) for x in rd["bids"]]
        assert lexicographic_assign(bids).assignment == rd["assignment"]


def test_dependencies_open_new_rounds():
    g = TaskGraph((_task("t1"), _task("t2"), _task("t3")), (("t1", "t2"), ("t2", "t3")))
    log = _mission(graph=g)
    assert log.done == ["t1", "t2", "t3"] and len(log.rounds) == 3
    starts = {e["task"]: e["t"] for e in log.events if e["event"] == "start"}
    ends = {e["task"]: e["t"] for e in log.events if e["event"] == "done"}
    assert ends["t1"] <= starts["t2"] and ends["t2"] <= starts["t3"]


def test_task_no_robot_can_do_is_reported_not_attempted():
    table = {r: {**t, "t2": "payload too low"} for r, t in TABLE.items()}
    log = _mission(table=table)
    assert "t2" in log.unassignable and "t2" not in log.done
    assert sorted(log.done) == ["t1", "t3"]


def _signed_ledger():
    """Two committed rounds exactly as the agents write them: signed bids, signed endorsements."""
    keys = {r: SigningKey.generate() for r in ("R1", "R2")}
    led = Ledger()
    for rnd, task in ((1, "t1"), (2, "t2")):
        bid_env = {r: sign(Envelope("BID_SET", rnd, r, "g", {"bids": [
            {"task": task, "feasible": True, "energy_mJ": 1000 if r == "R1" else 2000, "time_ms": 10}]}), k)
            for r, k in keys.items()}
        award = decide_from_bids({r: e.body["bids"] for r, e in bid_env.items()}, "g").assignment
        ah, bd = award_hash(rnd, award), bids_digest({r: e.sig for r, e in bid_env.items()})
        env = {r: sign(Envelope("ENDORSE", rnd, r, "g", {"award_hash": ah, "bids_digest": bd}), k)
               for r, k in keys.items()}
        led.append(round=rnd, graph_hash="g", participants=("R1", "R2"), award=award, award_hash=ah,
                   bids_digest=bd, endorsements={r: e.sig for r, e in env.items()},
                   endorse_payloads={r: e.payload().hex() for r, e in env.items()},
                   bid_sets={r: {"payload": e.payload().hex(), "sig": e.sig} for r, e in bid_env.items()})
    return led, {r: k.verify_key for r, k in keys.items()}


def test_ledger_verifies():
    led, pub = _signed_ledger()
    ok, msg = led.verify(pub, decide=lambda b: decide_from_bids(b, "g").assignment, graph_hash="g")
    assert ok, msg


def test_tampered_award_in_an_old_block_is_detected():
    led, pub = _signed_ledger()
    led.blocks[0] = replace(led.blocks[0], award={"t1": "R2"})           # rewrite history
    ok, msg = led.verify(pub)
    assert not ok and "award was altered" in msg


@pytest.mark.parametrize("change", [
    {"award": {"t2": "R2"}},                                             # the reported attack: R1 -> R2 swap
    {"round": 7},
    {"graph_hash": "other"},
    {"bids_digest": "0" * 64},
])
def test_tampering_with_the_newest_block_is_detected(change):
    """The last block has no successor, so its own fields must be checked against what was signed."""
    led, pub = _signed_ledger()
    led.blocks[-1] = replace(led.blocks[-1], **change)
    ok, msg = led.verify(pub)
    assert not ok, f"{change} went unnoticed: {msg}"


def test_award_rewritten_together_with_its_hash_is_detected():
    led, pub = _signed_ledger()
    new = {"t2": "R2"}
    led.blocks[-1] = replace(led.blocks[-1], award=new, award_hash=award_hash(2, new))
    ok, msg = led.verify(pub)
    assert not ok and "endorsed a different award" in msg


def test_award_that_does_not_follow_from_the_bids_is_detected():
    """Even a fully re-signed block fails if its award is not the allocator's result for its bids."""
    keys = {r: SigningKey.generate() for r in ("R1", "R2")}
    bid_env = {r: sign(Envelope("BID_SET", 1, r, "g", {"bids": [
        {"task": "t1", "feasible": True, "energy_mJ": 1000 if r == "R1" else 2000, "time_ms": 10}]}), k)
        for r, k in keys.items()}
    award = {"t1": "R2"}                                                 # R1 was cheaper
    ah, bd = award_hash(1, award), bids_digest({r: e.sig for r, e in bid_env.items()})
    env = {r: sign(Envelope("ENDORSE", 1, r, "g", {"award_hash": ah, "bids_digest": bd}), k) for r, k in keys.items()}
    led = Ledger()
    led.append(round=1, graph_hash="g", participants=("R1", "R2"), award=award, award_hash=ah, bids_digest=bd,
               endorsements={r: e.sig for r, e in env.items()}, endorse_payloads={r: e.payload().hex() for r, e in env.items()},
               bid_sets={r: {"payload": e.payload().hex(), "sig": e.sig} for r, e in bid_env.items()})
    pub = {r: k.verify_key for r, k in keys.items()}
    assert led.verify(pub)[0]                                            # signatures alone are fine
    ok, msg = led.verify(pub, decide=lambda b: decide_from_bids(b, "g").assignment)
    assert not ok and "not the allocator's result" in msg


def test_altered_bid_is_detected():
    led, pub = _signed_ledger()
    b = led.blocks[0]
    import json
    payload = json.loads(bytes.fromhex(b.bid_sets["R2"]["payload"]))
    payload["body"]["bids"][0]["energy_mJ"] = 1
    forged = dict(b.bid_sets, R2={"payload": json.dumps(payload).encode().hex(), "sig": b.bid_sets["R2"]["sig"]})
    led.blocks[0] = replace(b, bid_sets=forged)
    ok, msg = led.verify(pub)
    assert not ok and "bad bid signature from R2" in msg


def test_forged_endorsement_is_detected():
    led, pub = _signed_ledger()
    last = led.blocks[-1]
    forged = dict(last.endorsements, R2="00" * 64)
    led.blocks[-1] = replace(last, endorsements=forged)
    ok, msg = led.verify(pub)
    assert not ok and "bad endorsement signature from R2" in msg

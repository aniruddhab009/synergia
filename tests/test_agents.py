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
from synergia.ledger import Ledger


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
    assert log.ledgers_identical and log.ledger_check.endswith("all signatures valid")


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
    keys = {r: SigningKey.generate() for r in ("R1", "R2")}
    led = Ledger()
    for rnd, award in ((1, {"t1": "R1"}), (2, {"t2": "R2"})):
        ah = f"hash-of-round-{rnd}"
        env = {r: sign(Envelope("ENDORSE", rnd, r, "g", {"award_hash": ah}), k) for r, k in keys.items()}
        led.append(round=rnd, graph_hash="g", participants=("R1", "R2"), award=award, award_hash=ah,
                   bids_digest="d", endorsements={r: e.sig for r, e in env.items()},
                   endorse_payloads={r: e.payload().hex() for r, e in env.items()})
    return led, {r: k.verify_key for r, k in keys.items()}


def test_ledger_verifies():
    led, pub = _signed_ledger()
    assert led.verify(pub)[0]


def test_tampered_award_breaks_the_chain():
    led, pub = _signed_ledger()
    led.blocks[0] = replace(led.blocks[0], award={"t1": "R2"})           # rewrite history
    ok, msg = led.verify(pub)
    assert not ok and "broken link" in msg


def test_forged_endorsement_is_detected():
    led, pub = _signed_ledger()
    last = led.blocks[-1]
    forged = dict(last.endorsements, R2="00" * 64)
    led.blocks[-1] = replace(last, endorsements=forged)
    ok, msg = led.verify(pub)
    assert not ok and "bad signature from R2" in msg

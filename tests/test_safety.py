"""Safety and integrity: negated / partly understood instructions, message authority, saved-run verification."""
import json
import shutil

import pytest
from nacl.signing import SigningKey

from synergia.agents.agent import RobotAgent
from synergia.bus import Bus, Envelope, sign
from synergia.catalogue import load_catalogue
from synergia.compiler import compile_goal
from synergia.contracts import TaskGraph
from synergia.pipeline import make_scene, run
from synergia.runs import verify_run

from test_agents import FakeRobot, FakeWorld, _task

CAT = load_catalogue()


# ------------------------------------------------------------------------------------ language
@pytest.mark.parametrize("text", ["Do not move the apple to tray 1", "don't put fruit 1 on tray 1",
                                  "never touch the apple", "Please do not put the apple on tray 1"])
def test_a_prohibition_is_never_turned_into_a_goal(text):
    c = compile_goal(text, make_scene("carrier_uc1_ex1", CAT, None), CAT)
    assert not c.ok and "NOT to do" in c.errors[0]


@pytest.mark.parametrize("text, why", [("Put the apple on tray 1 and dance", "not understood"),
                                       ("put the apple on tray 1 but leave the rest", "negative part")])
def test_partly_understood_instruction_needs_confirmation(text, why):
    c = compile_goal(text, make_scene("carrier_uc1_ex1", CAT, None), CAT)
    assert c.ok and c.needs_confirmation and why in c.confirm[0]


def test_clear_instruction_runs_without_asking():
    c = compile_goal("put the apple on tray 1", make_scene("carrier_uc1_ex1", CAT, None), CAT)
    assert c.ok and not c.needs_confirmation


@pytest.mark.sim
def test_pipeline_moves_nothing_until_confirmed():
    s = run("Do not move the apple to tray 1", "carrier_uc1_ex1", write=False)
    assert s.status == "REJECTED" and "assignment" not in s.details
    s = run("Put the apple on tray 1 and dance", "carrier_uc1_ex1", write=False)
    assert s.status == "NEEDS_CONFIRMATION" and "assignment" not in s.details
    s = run("Put the apple on tray 1 and dance", "carrier_uc1_ex1", write=False, confirm=True)
    assert s.status == "SUCCESS"


# ------------------------------------------------------------------------------------ protocol
def _two_agents_with_t1_running():
    """R1 and R2; R1 has been awarded t1 (round 1) and is still working on it."""
    keys = {r: SigningKey.generate() for r in ("R1", "R2")}
    pub = {r: k.verify_key for r, k in keys.items()}
    graph = TaskGraph((_task("t1"), _task("t2")), (("t1", "t2"),))
    world = FakeWorld({"R1": FakeRobot({"t1": (1000, 10), "t2": (1000, 10)}, work=10_000),
                       "R2": FakeRobot({"t1": (5000, 10), "t2": (5000, 10)}, work=10_000)})
    bus = Bus()
    agents = {r: RobotAgent(r, world.adapters[r], graph, bus, keys[r], pub, ["R1", "R2"]) for r in keys}
    for _ in range(20):
        for a in agents.values():
            a.tick(world)
        bus.deliver_all()
        world.step_control()
    assert agents["R2"].running == {"t1": "R1"}
    return agents, keys


@pytest.mark.parametrize("sender, rnd, attempt", [
    ("R2", 9, 9),        # the reported attack: another robot, an unrelated future round
    ("R2", 1, 1),        # another robot, even with the right attempt
    ("R1", 9, 9),        # the right robot, but not this attempt
    ("R1", 1, None),     # no attempt id
])
def test_status_for_someone_elses_task_or_attempt_is_rejected(sender, rnd, attempt):
    agents, keys = _two_agents_with_t1_running()
    body = {"task": "t1", "state": "done", "reason": ""} | ({"attempt": attempt} if attempt is not None else {})
    agents["R2"].receive(sign(Envelope("STATUS", rnd, sender, agents["R2"].graph.hash, body), keys[sender]))
    assert agents["R2"].running == {"t1": "R1"} and "t1" not in agents["R2"].done
    assert agents["R2"].trace[-1]["event"] == "rejected"


def test_owner_status_for_the_current_attempt_is_accepted_once():
    agents, keys = _two_agents_with_t1_running()
    env = sign(Envelope("STATUS", 1, "R1", agents["R2"].graph.hash,
                        {"task": "t1", "attempt": 1, "state": "done", "reason": ""}), keys["R1"])
    agents["R2"].receive(env)
    assert "t1" in agents["R2"].done and not agents["R2"].running
    agents["R2"].receive(env)                                            # replay: ignored
    assert agents["R2"].trace[-1]["why"].startswith("task is not running")


def test_messages_from_unknown_senders_or_types_are_rejected():
    agents, keys = _two_agents_with_t1_running()
    stranger = SigningKey.generate()
    agents["R2"].receive(sign(Envelope("STATUS", 1, "R9", agents["R2"].graph.hash, {"task": "t1"}), stranger))
    assert agents["R2"].trace[-1]["why"] == "unknown sender"
    agents["R2"].receive(sign(Envelope("SHUTDOWN", 1, "R1", agents["R2"].graph.hash, {}), keys["R1"]))
    assert agents["R2"].trace[-1]["why"] == "unknown message type"


# ------------------------------------------------------------------------------------ saved runs
@pytest.mark.sim
def test_saved_run_verifies_from_its_files_and_tampering_is_caught(tmp_path):
    s = run("put the apple on tray 1", "carrier_uc1_ex1", write=True)
    assert s.status == "SUCCESS"
    ok, lines = verify_run(s.run_dir)
    assert ok, lines
    ledger = json.loads(open(f"{s.run_dir}/ledger.json", encoding="utf-8").read())
    assert all(len(b["hash"]) == 64 for b in ledger["blocks"]) and ledger["public_keys"]

    bad = tmp_path / "run"
    shutil.copytree(s.run_dir, bad)
    ledger["blocks"][0]["award"] = {t: "R9" for t in ledger["blocks"][0]["award"]}
    (bad / "ledger.json").write_text(json.dumps(ledger), encoding="utf-8")
    ok, lines = verify_run(bad)
    assert not ok and any("FAIL ledger" in x for x in lines)
    shutil.rmtree(s.run_dir)


@pytest.mark.sim
def test_changed_task_graph_with_its_old_hash_is_caught(tmp_path):
    """The graph hash is recomputed from the tasks and edges, not just compared as stored strings."""
    s = run("put the apple on tray 1", "carrier_uc1_ex1", write=True)
    bad = tmp_path / "run"
    shutil.copytree(s.run_dir, bad)
    shutil.rmtree(s.run_dir)
    tg = json.loads((bad / "taskgraph.json").read_text(encoding="utf-8"))
    tg["tasks"][0]["dst"] = "tray_2"                # change the graph, keep its stored hash
    (bad / "taskgraph.json").write_text(json.dumps(tg), encoding="utf-8")
    ok, lines = verify_run(bad)
    assert not ok and any(x.startswith("FAIL task graph") for x in lines), lines


def test_run_directories_never_collide(tmp_path, monkeypatch):
    import datetime as dt

    from synergia.runs import rundir

    fixed = dt.datetime(2026, 12, 7, 12, 0, 0, 0, tzinfo=dt.timezone.utc)

    class Frozen(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed

    monkeypatch.setattr(rundir._dt, "datetime", Frozen)
    paths = {rundir.RunDir("uc1_ex1", root=tmp_path).path for _ in range(3)}
    assert len(paths) == 3 and all(p.is_dir() for p in paths)


@pytest.mark.sim
def test_mission_deadline_cancels_running_skills():
    """When max_sim_s expires mid-task, the task is failed and the robot is free for the next mission."""
    from synergia.catalogue import load_catalogue
    from synergia.contracts import SkillState
    from synergia.pipeline import build_world, run_mission

    cat = load_catalogue()
    world = build_world(make_scene("carrier_uc1_ex1", cat, None), cat)
    s = run_mission("put the apple on tray 1", world, cat, write=False, max_sim_s=2.0)
    assert s.status != "SUCCESS"
    assert all(a.status().state != SkillState.RUNNING for a in world.adapters.values())
    assert all(a._held is None for a in world.adapters.values())
    s = run_mission("put the apple on tray 1", world, cat, write=False)   # nothing left running blocks it
    assert s.status == "SUCCESS", s.message

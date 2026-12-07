"""Run recording (UI revamp plan §3.1, §3.3, §11.4): ordered events written as they happen, the finalisation
order, recording state, structured causes, exact signed bytes, pose frames, and readers that survive
an interrupted run."""
import gzip
import hashlib
import json
import os
import random
import shutil
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from nacl.signing import VerifyKey

from synergia import pipeline
from synergia.catalogue import load_catalogue
from synergia.compiler import LLMClient
from synergia.compiler.llm import Provider
from synergia.planner import PlanningError
from synergia.runs import RunDir, read_events, read_frames, recording_info, recording_state, verify_run
from synergia.runs.recorder import (EVENTS, FRAMES, FRAMES_GZ, POSE_BYTES, POSE_HEADER, RECORDER_VERSION,
                                    MissionRecorder, decode_frames, encode_frame)

CAT = load_catalogue()
UC2_TEXT = "move block a to station 1, box b to station 2 and cylinder c to station 3"


@pytest.fixture
def runs_in(tmp_path, monkeypatch):
    """Run directories go to tmp_path instead of the repository's runs/."""
    monkeypatch.setattr(pipeline, "RunDir", lambda name: RunDir(name, root=tmp_path))
    return tmp_path


def _world(scene: str, team=None):
    return pipeline.build_world(pipeline.make_scene(scene, CAT, team), CAT)


def _only_run(root: Path) -> Path:
    (d,) = [p for p in root.iterdir() if p.is_dir()]
    return d


# ------------------------------------------------------------------------------------ pose frames
def test_pose_frames_round_trip_and_a_partial_frame_is_ignored():
    rng = np.random.default_rng(0)
    poses = [rng.standard_normal((5, 7)).astype(np.float32) for _ in range(3)]
    buf = b"".join(encode_frame(i, 0.02 * i, 10 + 0.02 * i, 1000 + i, p, flags=int(i == 0), epoch=7)
                   for i, p in enumerate(poses))
    size = POSE_HEADER.size + 5 * POSE_BYTES
    assert len(buf) == 3 * size and POSE_HEADER.size == 42
    frames = decode_frames(buf)
    assert [f.frame_no for f in frames] == [0, 1, 2] and frames[0].reset and not frames[1].reset
    assert all(f.epoch == 7 for f in frames) and frames[2].t_sim == pytest.approx(0.04)
    assert all(np.array_equal(f.poses, p) for f, p in zip(frames, poses))
    for cut in range(len(buf) + 1):                          # every truncation point
        assert len(decode_frames(buf[:cut])) == cut // size
    assert decode_frames(b"garbage" + buf) == []             # not a frame header: stop, do not raise


def test_truncated_gzip_frames_keep_every_whole_frame(tmp_path):
    """A frames.bin.gz cut anywhere (even just its 8-byte trailer) still gives every frame that decompresses."""
    poses = np.arange(7, dtype=np.float32).reshape(1, 7)
    raw = b"".join(encode_frame(i, 0.02 * i, 0.02 * i, i, poses) for i in range(100))
    gz = gzip.compress(raw, mtime=0)
    (tmp_path / FRAMES_GZ).write_bytes(gz[:-8])                    # no trailer
    assert len(read_frames(tmp_path)[1]) == 100
    counts = []
    for cut in range(0, len(gz) + 1, 7):
        (tmp_path / FRAMES_GZ).write_bytes(gz[:cut])
        counts.append(len(read_frames(tmp_path)[1]))
    assert counts == sorted(counts) and counts[-1] == 100            # never fewer frames from more bytes
    (tmp_path / FRAMES_GZ).write_bytes(gz[:len(gz) // 2] + b"\x00" * 64)   # damaged after the middle
    assert 0 < len(read_frames(tmp_path)[1]) < 100


# ------------------------------------------------------------------------------------ readers
def _write_lines(path: Path, lines: list[bytes]) -> None:
    path.mkdir(parents=True, exist_ok=True)
    (path / EVENTS).write_bytes(b"".join(lines))


def _rec(seq: int, kind: str = "stage") -> bytes:
    return json.dumps({"seq": seq, "t": 0.0, "kind": kind, "data": {}}).encode() + b"\n"


def test_event_reader_stops_at_the_first_damaged_line(tmp_path):
    good = [_rec(1), _rec(2), _rec(3)]
    _write_lines(tmp_path / "a", good + [b'{"seq": 4, "t": 0.0, "ki'])                 # truncated mid-line
    ev = read_events(tmp_path / "a")
    assert [r["seq"] for r in ev.records] == [1, 2, 3] and ev.last_seq == 3 and ev.damaged and not ev.ended
    _write_lines(tmp_path / "b", [_rec(1), _rec(3), _rec(4)])                          # a gap
    assert read_events(tmp_path / "b").last_seq == 1
    _write_lines(tmp_path / "c", [_rec(1), b"\xff\xfe not utf-8\n", _rec(3)])
    assert read_events(tmp_path / "c").last_seq == 1
    _write_lines(tmp_path / "d", good + [b'{"kind": "end", "last_seq": 3, "t": 1.0}\n'])
    ev = read_events(tmp_path / "d", since=1)
    assert ev.ended and not ev.damaged and [r["seq"] for r in ev.records] == [2, 3]
    assert read_events(tmp_path / "missing").last_seq == 0


def test_recording_state_is_version_aware(tmp_path):
    def run_dir(name, run=None, result=False, events=False, raw_run=None):
        d = tmp_path / name
        d.mkdir()
        if run is not None:
            (d / "run.json").write_text(json.dumps(run))
        if raw_run is not None:
            (d / "run.json").write_bytes(raw_run)
        if result:
            (d / "result.json").write_text(json.dumps({"status": "SUCCESS"}))
        if events:
            (d / EVENTS).write_bytes(_rec(1))
        return d

    legacy = run_dir("legacy", {"text": "x", "scene": "uc2_ex2"}, result=True)
    legacy_unfinished = run_dir("legacy2", {"text": "x"})                     # a v0.5 run that crashed
    assert recording_info(legacy).state == "legacy" and recording_info(legacy).has_result
    assert recording_info(legacy_unfinished).state == "legacy" and not recording_info(legacy_unfinished).has_result
    assert recording_state(run_dir("done", {"recorder_version": 1, "complete": True}, True, True)) == "complete"
    assert recording_state(run_dir("cut", {"recorder_version": 1, "complete": False}, events=True)) == "incomplete"
    assert recording_state(run_dir("cut_runjson", raw_run=b'{"recorder_ver', events=True)) == "incomplete"
    assert recording_state(run_dir("nothing")) == "legacy"


# ------------------------------------------------------------------------------------ a recorded mission
@pytest.fixture(scope="module")
def recorded(tmp_path_factory):
    """One recorded uc2_ex2 mission, and the world as it was when the mission returned."""
    root = tmp_path_factory.mktemp("runs")
    orig = pipeline.RunDir
    pipeline.RunDir = lambda name: RunDir(name, root=root)
    try:
        world = _world("uc2_ex2")
        stages = []
        s = pipeline.run_mission(UC2_TEXT, world, CAT, stage=lambda n, d: stages.append((n, d)), shuffle_seed=3)
    finally:
        pipeline.RunDir = orig
    final = {"xpos": world.data.xpos.copy(), "xquat": world.data.xquat.copy(), "time": world.time}
    return SimpleNamespace(summary=s, path=Path(s.run_dir), stages=stages, final=final, world=world)


@pytest.mark.sim
def test_recorded_run_is_complete_and_still_verifies(recorded):
    s, p = recorded.summary, recorded.path
    assert s.status == "SUCCESS" and s.cause == "success"
    run = json.loads((p / "run.json").read_text())
    assert run["recorder_version"] == RECORDER_VERSION and run["complete"] is True
    assert run["shuffle_seed"] == 3 and run["max_sim_s"] == 900.0
    assert run["timestep"] == recorded.world.model.opt.timestep and run["control_dt"] == recorded.world.control_dt
    assert run["team"] == {"R1": "vx300s", "R2": "ur5e", "R3": "gen3"}
    assert run["scene_hash"] == hashlib.sha256((p / "scene.json").read_bytes()).hexdigest()
    assert len(run["model_hash"]) == 64 and "git_rev" in run
    ledger = json.loads((p / "ledger.json").read_text())
    assert run["graph_hash"] == ledger["graph_hash"]
    info = recording_info(p)
    assert info.state == "complete" and info.last_seq == run["last_seq"] and info.has_frames
    assert json.loads((p / "result.json").read_text())["cause"] == "success"
    ok, lines = verify_run(p)
    assert ok, lines


@pytest.mark.sim
def test_every_decision_has_a_dense_seq_and_a_mission_time(recorded):
    ev = read_events(recorded.path)
    assert ev.ended and not ev.damaged
    assert [r["seq"] for r in ev.records] == list(range(1, ev.last_seq + 1))
    kinds = [r["kind"] for r in ev.records]
    stages = [k for k in kinds if k not in ("narration", "message", "commit", "event")]
    assert stages == ["start", "team", "understood", "plan", "bidding", "result"] and kinds[-1] == "result"
    assert {"understood", "plan", "bidding", "message", "commit", "event", "narration"} <= set(kinds)
    ts = [r["t"] for r in ev.records]
    assert ts == sorted(ts) and ts[0] == 0.0                     # t never goes back; equal t is normal
    msgs = [r for r in ev.records if r["kind"] == "message"]
    assert all(abs(r["t"] - r["data"]["t"]) < 1e-3 for r in msgs)   # one clock for messages and records
    assert [r["ref"] for r in msgs] == [{"file": "messages.jsonl", "i": i} for i in range(len(msgs))]
    assert not any("run_dir" in r["data"] for r in ev.records)    # no machine-specific paths in the record
    # the live callback still gets what it got before (plus the cause), and the record keeps the full block
    live = {n for n, _ in recorded.stages}
    assert live == {"start", "team", "understood", "plan", "bidding", "message", "commit", "event", "result"}
    commit_live = next(d for n, d in recorded.stages if n == "commit")
    commit_rec = next(r for r in ev.records if r["kind"] == "commit")
    assert "block" not in commit_live and len(commit_live["award_hash"]) == 12
    ledger = json.loads((recorded.path / "ledger.json").read_text())
    assert commit_rec["data"]["block"] == ledger["blocks"][commit_rec["ref"]["i"]]
    assert next(d for n, d in recorded.stages if n == "result")["cause"] == "success"


@pytest.mark.sim
def test_messages_store_the_exact_bytes_that_were_signed(recorded):
    p = recorded.path
    keys = {r: VerifyKey(bytes.fromhex(k))
            for r, k in json.loads((p / "ledger.json").read_text())["public_keys"].items()}
    msgs = [json.loads(x) for x in (p / "messages.jsonl").read_text().splitlines()]
    assert msgs
    for m in msgs:
        raw = bytes.fromhex(m["payload_hex"])
        keys[m["sender"]].verify(raw, bytes.fromhex(m["sig"]))        # raises if not what was signed
        assert json.loads(raw) == {k: m[k] for k in ("type", "round", "sender", "graph_hash", "body")}
    recorded_hex = [r["data"]["payload_hex"] for r in read_events(p).records if r["kind"] == "message"]
    assert recorded_hex == [m["payload_hex"] for m in msgs]


@pytest.mark.sim
def test_canonical_task_graph_bytes_hash_to_the_signed_graph(recorded):
    p = recorded.path
    raw = (p / "taskgraph.canonical.json").read_bytes()
    tg = json.loads((p / "taskgraph.json").read_text())
    assert hashlib.sha256(raw).hexdigest() == tg["hash"] == json.loads((p / "run.json").read_text())["graph_hash"]
    assert json.loads(raw) == {"tasks": tg["tasks"], "edges": tg["edges"]}


@pytest.mark.sim
def test_pose_frames_cover_the_mission_at_the_control_rate(recorded):
    p = recorded.path
    assert (p / FRAMES_GZ).exists() and not (p / FRAMES).exists()
    manifest, frames = read_frames(p)
    world = recorded.world
    assert manifest["rate_hz"] == 50 and manifest["header_bytes"] == 42
    assert manifest["bodies"] == [world.model.body(i).name for i in manifest["body_ids"]]
    assert {"block_a", "box_b", "cyl_c"} <= set(manifest["bodies"])
    assert frames[0].reset and not any(f.reset for f in frames[1:])
    assert [f.frame_no for f in frames] == list(range(len(frames)))
    dts = np.diff([f.t_sim for f in frames])
    assert np.allclose(dts, world.control_dt)
    # the last frame is the world as the mission left it, in x, y, z, qx, qy, qz, qw order (float32)
    ids = manifest["body_ids"]
    last = frames[-1].poses
    assert frames[-1].world_time == recorded.final["time"]
    assert np.array_equal(last[:, :3], recorded.final["xpos"][ids].astype(np.float32))
    q = recorded.final["xquat"][ids].astype(np.float32)
    assert np.array_equal(last[:, 3:6], q[:, 1:4]) and np.array_equal(last[:, 6], q[:, 0])
    # gzip is written with mtime 0: the same frames always give the same bytes
    assert gzip.open(p / FRAMES_GZ).read()[:4] == b"SYNP"


# ------------------------------------------------------------------------------------ interruption
def _interrupted_copy(src: Path, dst: Path) -> tuple[bytes, bytes, bytes]:
    """The files of src as they were mid-mission: complete false, raw frames.bin, no end record."""
    shutil.copytree(src, dst)
    run = json.loads((dst / "run.json").read_text())
    run = {k: v for k, v in run.items() if k != "last_seq"} | {"complete": False, "graph_hash": None}
    run_bytes = json.dumps(run, indent=2, sort_keys=True).encode()
    events = (dst / EVENTS).read_bytes()
    events = events[:events.rindex(b'{"kind":"end"')]
    frames = gzip.decompress((dst / FRAMES_GZ).read_bytes())
    (dst / FRAMES_GZ).unlink()
    for name in ("result.json", "ledger.json", "messages.jsonl", "events.jsonl", "rounds.jsonl"):
        (dst / name).unlink()
    return run_bytes, events, frames


@pytest.mark.sim
def test_an_interrupted_recording_reopens_through_its_last_valid_record(recorded, tmp_path):
    base = tmp_path / "base"
    run_bytes, events, frames = _interrupted_copy(recorded.path, base)
    line_ends = [i for i, b in enumerate(events) if b == ord("\n")]           # record k is intact if cut >= its end
    manifest, _ = read_frames(recorded.path)
    frame_size = POSE_HEADER.size + len(manifest["bodies"]) * POSE_BYTES
    rng = random.Random(1)
    cuts = [(0, 0, 0), (len(run_bytes), len(events), len(frames)), (5, line_ends[3], frame_size - 1),
            (len(run_bytes) - 1, line_ends[3] + 1, frame_size), (1, line_ends[10] - 1, 3 * frame_size + 7)]
    cuts += [(rng.randrange(len(run_bytes) + 1), rng.randrange(len(events) + 1), rng.randrange(len(frames) + 1))
             for _ in range(25)]
    for i, (c_run, c_ev, c_fr) in enumerate(cuts):
        d = tmp_path / f"cut{i}"
        shutil.copytree(base, d)
        (d / "run.json").write_bytes(run_bytes[:c_run])
        (d / EVENTS).write_bytes(events[:c_ev])
        (d / FRAMES).write_bytes(frames[:c_fr])
        intact = sum(1 for end in line_ends if end <= c_ev)    # the whole object is there (its newline may be cut)
        info = recording_info(d)
        ev = read_events(d)
        assert info.state == "incomplete", (i, c_run, c_ev)
        assert ev.last_seq == intact and [r["seq"] for r in ev.records] == list(range(1, intact + 1)), (i, c_ev)
        assert not ev.ended and info.last_seq == intact and not info.has_result
        _, fr = read_frames(d)
        assert len(fr) == c_fr // frame_size and [f.frame_no for f in fr] == list(range(len(fr)))


@pytest.mark.sim
def test_a_crash_mid_mission_leaves_a_readable_incomplete_run(runs_in):
    class Crash(BaseException):                    # like Ctrl+C: nothing is finalised
        pass

    ticks = []

    def on_tick(world):
        ticks.append(1)
        if len(ticks) == 150:
            raise Crash()

    with pytest.raises(Crash):
        pipeline.run_mission(UC2_TEXT, _world("uc2_ex2"), CAT, on_tick=on_tick)
    d = _only_run(runs_in)
    info = recording_info(d)
    assert info.state == "incomplete" and not info.has_result
    graph = json.loads((d / "taskgraph.json").read_text())
    assert info.run["graph_hash"] == graph["hash"] and info.run["complete"] is False
    kinds = [r["kind"] for r in read_events(d).records]
    assert {"bidding", "message", "commit"} <= set(kinds) and "result" not in kinds
    _, frames = read_frames(d)
    assert 100 <= len(frames) <= 151                # buffered frames may be lost, never a broken one


@pytest.mark.sim
@pytest.mark.parametrize("exc, status, cause", [(pipeline.Cancelled, "CANCELLED", "cancelled"),
                                                (RuntimeError, "ERROR", "internal_error")])
def test_a_stopped_or_failing_mission_records_why(runs_in, exc, status, cause):
    def on_tick(world):
        if world.time > 1.0:
            raise exc("boom")

    with pytest.raises(exc):
        pipeline.run_mission(UC2_TEXT, _world("uc2_ex2"), CAT, on_tick=on_tick)
    d = _only_run(runs_in)
    res = json.loads((d / "result.json").read_text())
    assert (res["status"], res["cause"]) == (status, cause)
    assert recording_state(d) == "complete"
    assert read_events(d).records[-1]["data"]["cause"] == cause


def test_finalisation_writes_complete_last(runs_in, monkeypatch):
    """result.json, then frames.bin.gz, then the end record, then run.json with complete: true."""
    seen = []
    real_replace = os.replace

    def spy(src, dst):
        dst = Path(dst)
        if dst.name == "run.json":
            run = json.loads(Path(src).read_text())
            if run.get("complete"):
                d = dst.parent
                seen.append({"result": (d / "result.json").exists(), "gz": (d / FRAMES_GZ).exists(),
                             "raw": (d / FRAMES).exists(), "ended": read_events(d).ended})
        return real_replace(src, dst)

    monkeypatch.setattr(os, "replace", spy)
    s = pipeline.run_mission("Do not move the apple to tray 1", _world("carrier_uc1_ex1"), CAT)
    assert s.cause == "instruction_rejected"
    assert seen == [{"result": True, "gz": True, "raw": False, "ended": True}]


# ------------------------------------------------------------------------------------ causes
def test_rejected_instruction_and_confirmation_have_their_own_causes(runs_in):
    world = _world("carrier_uc1_ex1")
    s = pipeline.run_mission("Do not move the apple to tray 1", world, CAT)
    assert (s.status, s.cause) == ("REJECTED", "instruction_rejected")
    s = pipeline.run_mission("Put the apple on tray 1 and dance", world, CAT)
    assert (s.status, s.cause) == ("NEEDS_CONFIRMATION", "needs_confirmation")
    for d in runs_in.iterdir():
        assert recording_state(d) == "complete" and json.loads((d / "result.json").read_text())["cause"]


class _Unreachable:
    """An OpenAI-compatible client whose every call fails, like a provider that cannot be reached."""

    def __init__(self):
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _create(self, **kw):
        raise ConnectionError("provider unreachable")


def test_provider_failure_is_not_a_rejected_instruction(runs_in, monkeypatch):
    monkeypatch.setattr(pipeline, "load_provider", lambda name, model: Provider("stub", "http://x", "NONE", "m"))
    monkeypatch.setattr(pipeline, "LLMClient", lambda prov: LLMClient(prov, client=_Unreachable()))
    s = pipeline.run_mission("put the apple on tray 1", _world("carrier_uc1_ex1"), CAT, provider="stub")
    assert (s.status, s.cause) == ("REJECTED", "provider_failure")
    assert s.message.startswith("goal not understood:")             # status and message unchanged


class _Replies:
    """An OpenAI-compatible client that returns one scripted reply."""

    def __init__(self, content):
        self.content = content
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _create(self, **kw):
        msg = SimpleNamespace(content=self.content)
        return SimpleNamespace(choices=[SimpleNamespace(message=msg)], model=kw["model"], usage=None)


def test_a_language_model_run_keeps_its_records_and_finalises(runs_in, monkeypatch):
    """The LLM's raw records are saved (llm/00.json) and the recording still completes."""
    reply = '{"goal": [{"pred": "at", "args": ["fruit_1", "tray_1"]}], "unparsed": ["dance"]}'
    monkeypatch.setattr(pipeline, "load_provider", lambda name, model: Provider("stub", "http://x", "NONE", "m"))
    monkeypatch.setattr(pipeline, "LLMClient", lambda prov: LLMClient(prov, client=_Replies(reply)))
    s = pipeline.run_mission("put the apple on tray 1 and dance", _world("carrier_uc1_ex1"), CAT, provider="stub")
    assert (s.status, s.cause) == ("NEEDS_CONFIRMATION", "needs_confirmation")
    d = Path(s.run_dir)
    assert (d / "llm" / "00.json").exists() and recording_state(d) == "complete"


def test_a_keyword_parser_crash_is_an_internal_error(runs_in, monkeypatch):
    def boom(*a, **k):
        raise ValueError("bug")

    monkeypatch.setattr(pipeline, "compile_goal", boom)
    s = pipeline.run_mission("put the apple on tray 1", _world("carrier_uc1_ex1"), CAT)
    assert (s.status, s.cause) == ("REJECTED", "internal_error")


def test_unplannable_goal_has_its_cause(runs_in, monkeypatch):
    def no_plan(*a, **k):
        raise PlanningError("no plan reaches this goal")

    monkeypatch.setattr(pipeline, "solve", no_plan)
    s = pipeline.run_mission("put the apple on tray 1", _world("carrier_uc1_ex1"), CAT)
    assert (s.status, s.cause) == ("UNPLANNABLE", "unplannable")


@pytest.mark.sim
def test_no_eligible_robot_and_partial_have_their_causes(runs_in):
    s = pipeline.run_mission("put box 1 on station 1", _world("uc1_heavy"), CAT)
    assert (s.status, s.cause) == ("REJECTED", "no_eligible_robot") and s.message.startswith("no robot can do it:")
    s = pipeline.run_mission("move block a to station 1 and box b to station 2", _world("uc2_ex2", ["vx300s"]), CAT)
    assert (s.status, s.cause) == ("PARTIAL", "partly_unassignable")


@pytest.mark.sim
def test_mission_timeout_is_goal_not_met(runs_in):
    s = pipeline.run_mission("put the apple on tray 1", _world("carrier_uc1_ex1"), CAT, max_sim_s=2.0)
    assert (s.status, s.cause) == ("FAILED", "goal_not_met")


@pytest.mark.sim
def test_live_session_records_each_mission_and_a_stop_mid_mission(runs_in):
    import time

    from synergia.session import LiveSession

    s = LiveSession("uc2_ex2", viewer=None, write=True, realtime=False)
    try:
        assert s.submit("put box b on station 3") and s.wait(timeout=120)
        assert s.submit("put block a on station 1")
        t_end = time.monotonic() + 60
        def second_mission_committed():
            dirs = sorted(runs_in.iterdir())
            return len(dirs) == 2 and (dirs[1] / EVENTS).exists() and b'"kind":"commit"' in (dirs[1] / EVENTS).read_bytes()

        while not second_mission_committed():
            assert time.monotonic() < t_end
            time.sleep(0.05)
    finally:
        s.close()                                   # stops the mission while the robots are working
    first, second = sorted(runs_in.iterdir())
    assert json.loads((first / "result.json").read_text())["cause"] == "success"
    res = json.loads((second / "result.json").read_text())
    assert (res["status"], res["cause"]) == ("CANCELLED", "cancelled")
    assert recording_state(first) == recording_state(second) == "complete"


# ------------------------------------------------------------------------------------ write=False
def test_without_a_run_directory_nothing_is_recorded(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    rec = MissionRecorder(None, _world("carrier_uc1_ex1"), {"text": "x"})
    stage_calls = []
    stage = rec.wrap_stage(lambda n, d: stage_calls.append((n, d)))
    stage("commit", {"a": 1}, record={"a": 1, "block": {}})
    assert stage_calls == [("commit", {"a": 1})] and rec.record("x") == 0
    assert rec.wrap_tick(None) is None
    rec.finalise()
    assert list(tmp_path.iterdir()) == []

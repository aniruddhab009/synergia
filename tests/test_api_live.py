"""Live missions over the API (UI revamp plan §3.2, Phase 3): the EventHub, /ws (hello, backlog, resync,
ping/echo, overflow), the session and mission routes with an idempotency key, and the exit check: a session
runs consecutive missions live, and what streamed equals what was recorded."""
import asyncio
import gzip
import json
import math
import threading
import time

import numpy as np
import pytest

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from synergia.api import create_app  # noqa: E402
from synergia.api.hub import CLOSE_OVERFLOW, EventHub, keep_reset  # noqa: E402
from synergia.runs.recorder import FLAG_RESET, decode_frames, encode_frame  # noqa: E402

UC2 = "uc2_ex2"


def _frame(no: int, epoch: int, reset: bool = False) -> bytes:
    return encode_frame(no, math.nan, 0.0, 0, np.zeros((2, 7), dtype="<f4"), FLAG_RESET if reset else 0, epoch)


def _line(seq: int, kind: str = "narration") -> str:
    return json.dumps({"data": {"line": f"#{seq}"}, "kind": kind, "seq": seq, "t": 0.0},
                      sort_keys=True, separators=(",", ":"))


def _drain(c) -> list[dict]:
    out = [json.loads(m) for m in c.out]
    c.out.clear()
    return out


# ------------------------------------------------------------------------------------ the hub alone
def test_backlog_then_live_events_without_a_gap_or_a_repeat():
    hub = EventHub()
    hub.begin_session(7)
    hub.put(7, "run", {"run_id": "r1", "t0": 0.0, "epoch": 7})
    for i in range(1, 4):
        hub.put(7, "record", (i, _line(i)))
    c = hub.connect()
    hello = _drain(c)[0]
    assert (hello["kind"], hello["session_epoch"], hello["run_id"], hello["last_seq"]) == ("hello", 7, "r1", 3)
    hub.put(7, "record", (4, _line(4)))                  # before `since`: covered by the backlog, not sent twice
    hub.since(c, "r1", 1)
    hub.put(7, "record", (5, _line(5)))
    msgs = _drain(c)
    assert [m["kind"] for m in msgs] == ["backlog", "event"]
    assert [r["seq"] for r in msgs[0]["records"]] == [2, 3, 4] and msgs[0]["more"] is False
    assert msgs[1]["record"]["seq"] == 5 and msgs[1]["run_id"] == "r1"


def test_a_long_backlog_comes_in_chunks():
    hub = EventHub()
    hub.begin_session(1)
    hub.put(1, "run", {"run_id": "r", "t0": 0.0, "epoch": 1})
    for i in range(1, 1201):
        hub.put(1, "record", (i, _line(i)))
    c = hub.connect()
    _drain(c)
    hub.since(c, None, 0)                                   # another run (or none): everything of the current one
    chunks = _drain(c)
    assert [m["more"] for m in chunks] == [True, True, False]
    assert [r["seq"] for m in chunks for r in m["records"]] == list(range(1, 1201))


def test_since_older_than_the_ring_asks_for_a_resync_from_disk():
    hub = EventHub(ring=5)
    hub.begin_session(1)
    hub.put(1, "run", {"run_id": "r", "t0": 0.0, "epoch": 1})
    for i in range(1, 11):
        hub.put(1, "record", (i, _line(i)))
    c = hub.connect()
    _drain(c)
    hub.since(c, "r", 3)
    (m,) = _drain(c)
    assert m == {"kind": "resync", "run_id": "r", "since": 3, "ring_from": 6}
    hub.put(1, "record", (11, _line(11)))
    assert _drain(c) == []                                   # not live until it rejoins
    hub.since(c, "r", 5)                                     # still older than the ring (7..11): resync again
    assert _drain(c)[0]["ring_from"] == 7
    hub.since(c, "r", 8)                                     # read 4..8 from disk, rejoin
    hub.put(1, "record", (12, _line(12)))
    backlog, live = _drain(c)
    assert [r["seq"] for r in backlog["records"]] == [9, 10, 11] and live["record"]["seq"] == 12


def test_an_overflowing_client_is_cut_off_never_silently_short():
    hub = EventHub(client_queue=3)
    hub.begin_session(1)
    hub.put(1, "run", {"run_id": "r", "t0": 0.0, "epoch": 1})
    c = hub.connect()
    hub.since(c, "r", 0)
    for i in range(1, 6):
        hub.put(1, "record", (i, _line(i)))
    assert c.overflowed and not c.out


def test_poses_are_latest_only_and_keep_a_reset():
    assert keep_reset(None, _frame(2, 1)) == _frame(2, 1)
    merged = decode_frames(keep_reset(_frame(1, 1, reset=True), _frame(2, 1)))[0]
    assert merged.frame_no == 2 and merged.reset

    async def run() -> list:
        hub = EventHub()
        hub.bind(asyncio.get_running_loop())
        hub.begin_session(5)
        c = hub.connect()
        listen = hub.listener_for(5)
        t = threading.Thread(target=lambda: [listen("pose", _frame(i, 5, reset=(i == 0))) for i in range(50)])
        t.start()
        t.join()
        hub.listener_for(4)("pose", _frame(99, 4))          # a replaced session's late frame: never shown
        await asyncio.sleep(0.05)
        return decode_frames(c.pose or b"")

    (f,) = asyncio.run(run())
    assert f.epoch == 5 and f.frame_no == 49 and f.reset   # the reset it replaced is kept


def test_a_replaced_sessions_late_messages_are_ignored_and_echo_jumps_the_queue():
    hub = EventHub()
    hub.begin_session(1)
    c = hub.connect()
    hub.since(c, None, 0)
    _drain(c)
    hub.begin_session(2)
    hub.put(1, "run", {"run_id": "old", "t0": 0.0, "epoch": 1})
    hub.put(1, "status", {"status": "idle", "error": None})
    assert [m["kind"] for m in _drain(c)] == ["session"] and hub.run_id is None
    hub.put(2, "status", {"status": "running", "error": None})
    hub.ping(c, 123.5)
    echo, status = _drain(c)
    assert echo["kind"] == "echo" and echo["client_ms"] == 123.5 and echo["server_mono_ns"] > 0
    assert status == {"kind": "status", "status": "running", "error": None}


def test_what_each_robot_is_doing_reaches_every_client_and_each_new_one_in_words():
    hub = EventHub()
    hub.begin_session(3)
    c = hub.connect()
    _drain(c)
    hub.put(3, "robots", {"R2": {"state": "busy", "task": "t1", "phase": "arm_at_src"},
                          "R1": {"state": "idle", "task": None, "phase": ""}})
    sent = _drain(c)
    assert sent == [{"kind": "robots", "robots": {"R1": {"task": None, "doing": None},
                                                  "R2": {"task": "t1", "doing": "lowering the gripper"}}}]
    late = hub.connect()
    assert [m["kind"] for m in _drain(late)] == ["hello", "robots"]
    hub.end_session()
    assert [m["kind"] for m in _drain(hub.connect())] == ["hello"]


# ------------------------------------------------------------------------------------ /ws, no physics
ROBOTS: list[dict] = []          # every "robots" message _recv passed over, latest last


def _recv(ws) -> dict:
    """The next JSON message, skipping pose frames and "robots" messages (both latest-state side channels;
    the robots ones are kept in ROBOTS)."""
    while True:
        m = ws.receive()
        if m.get("text") is not None:
            msg = json.loads(m["text"])
            if msg.get("kind") == "robots":
                ROBOTS.append(msg["robots"])
                continue
            return msg
        if m["type"] == "websocket.close":
            return {"kind": "_closed", "code": m.get("code")}


def test_ws_protocol_over_the_socket(tmp_path):
    hub = EventHub()
    with TestClient(create_app(api_only=True, runs_dir=tmp_path, hub=hub)) as c:
        assert c.get("/api/ws/schema").json()["close_codes"].keys() == {str(CLOSE_OVERFLOW)}
        with c.websocket_connect("/ws") as ws:
            hello = _recv(ws)
            assert hello["kind"] == "hello" and hello["session_epoch"] is None and hello["protocol"] == 1
            ws.send_text("not json")
            assert _recv(ws)["code"] == "bad_message"
            ws.send_json({"kind": "since", "since": -1})
            assert _recv(ws)["code"] == "bad_message"
            ws.send_json({"kind": "ping", "client_ms": 5})
            assert _recv(ws)["kind"] == "echo"

            hub.loop.call_soon_threadsafe(hub.begin_session, 3)
            assert _recv(ws) == {"kind": "session", "session_epoch": 3, "status": "idle"}
            listen = hub.listener_for(3)
            listen("run", {"run_id": "r", "t0": 0.0, "epoch": 3})
            listen("record", (1, _line(1)))
            ws.send_json({"kind": "since", "run_id": None, "since": 0})
            assert [r["seq"] for r in _recv(ws)["records"]] == [1]
            listen("record", (2, _line(2)))
            listen("end", {"run_id": "r", "last_seq": 2, "complete": True})
            listen("pose", _frame(0, 3, reset=True))
            assert _recv(ws)["record"]["seq"] == 2
            assert _recv(ws) == {"kind": "end", "run_id": "r", "last_seq": 2, "complete": True}
            m = ws.receive()
            assert decode_frames(m["bytes"])[0].epoch == 3


# ------------------------------------------------------------------------------------ the routes, no physics
def test_routes_refuse_in_plain_words(tmp_path):
    with TestClient(create_app(api_only=True, runs_dir=tmp_path)) as c:
        assert c.get("/api/session").json()["code"] == "no_session"
        r = c.post("/api/missions", json={"text": "x"})
        assert r.status_code == 422 and r.json()["field"] == "idempotency-key"
        r = c.post("/api/missions", json={"text": "x"}, headers={"Idempotency-Key": "k"})
        assert r.status_code == 404 and r.json()["code"] == "no_session"
        for body, field in (({"workspace": "../etc"}, "workspace"), ({"workspace": "no_such_place"}, "workspace"),
                            ({"workspace": UC2, "team": ["no_such_robot"]}, "team"),
                            ({"workspace": UC2, "team": ["panda"] * 7}, "team"),
                            ({"workspace": UC2, "speed": 0}, "speed")):
            r = c.post("/api/session", json=body)
            assert r.status_code == 422 and r.json()["field"] == field, (body, r.json())
            assert "/Users" not in r.json()["message"] and "/home" not in r.json()["message"]
        assert c.delete("/api/session").status_code == 204
    with TestClient(create_app(api_only=True, runs_dir=tmp_path, replay_only=True)) as c:
        r = c.post("/api/session", json={"workspace": UC2})
        assert r.status_code == 409 and r.json()["code"] == "replay_only"


@pytest.mark.sim
def test_change_set_up_starts_from_the_sessions_own_workspace_and_team(tmp_path):
    from synergia.library import load_workspace
    with TestClient(create_app(api_only=True, runs_dir=tmp_path, live_realtime=False)) as c:
        assert c.get("/api/session/workspace").status_code == 404
        assert c.post("/api/session", json={"workspace": UC2, "team": ["panda", "ur5e"]}).status_code == 201
        w = c.get("/api/session/workspace").json()
        assert w["library_name"] == UC2 and w["team"] == ["panda", "ur5e"] and "_library_name" not in w["workspace"]
        mine = load_workspace(UC2) | {"title": "My own copy"}
        assert c.post("/api/session", json={"workspace": mine}).status_code == 201
        w = c.get("/api/session/workspace").json()
        assert w["library_name"] is None and w["workspace"]["title"] == "My own copy"
        assert c.get("/api/session").json()["workspace"] is None
        assert c.delete("/api/session").status_code == 204


# ------------------------------------------------------------------------------------ live, with physics
def _until_end(ws, run_id: str, records: list[dict], frames: list[bytes], c=None, resyncs=None) -> dict:
    """Collect run_id's records until it has ended; a resync reads the missing ones from disk (through c)."""
    while True:
        m = ws.receive()
        if m.get("bytes") is not None:
            frames.append(m["bytes"])
            continue
        msg = json.loads(m["text"])
        if msg["kind"] == "robots":
            ROBOTS.append(msg["robots"])
        elif msg["kind"] == "event" and msg["run_id"] == run_id:
            records.append(msg["record"])
        elif msg["kind"] == "backlog" and msg["run_id"] == run_id:
            records.extend(msg["records"])
            if msg["ended"] and not msg["more"]:
                return {"kind": "end", "run_id": run_id, "last_seq": msg["last_seq"], "complete": None}
        elif msg["kind"] == "resync" and msg["run_id"] == run_id:
            resyncs.append(msg)
            records.extend(c.get(f"/api/runs/{run_id}/events", params={"since": msg["since"]}).json()["records"])
            ws.send_json({"kind": "since", "run_id": run_id, "since": records[-1]["seq"]})
        elif msg["kind"] == "end" and msg["run_id"] == run_id:
            return msg


def _until_idle(c, timeout: float = 300) -> dict:
    t_end = time.monotonic() + timeout
    while True:
        s = c.get("/api/session").json()
        if not s["busy"] and s["status"] == "idle":
            return s
        assert time.monotonic() < t_end, s
        time.sleep(0.05)


def _disk(c, root, run_id: str) -> list[dict]:
    """The run's records exactly as recorded in events.ndjson (the REST page agrees, with `ref` filled in)."""
    page = c.get(f"/api/runs/{run_id}/events").json()
    assert page["ended"] and not page["damaged"]
    lines = (root / run_id / "events.ndjson").read_text(encoding="utf-8").splitlines()
    records = [json.loads(line) for line in lines[:-1]]
    assert json.loads(lines[-1]) == {"kind": "end", "last_seq": len(records), "t": json.loads(lines[-1])["t"]}
    assert page["records"] == [{"ref": None} | r for r in records]
    return records


@pytest.mark.sim
def test_a_session_runs_missions_live_exactly_as_they_are_recorded(tmp_path):
    """Phase 3 exit: consecutive missions in one world, streamed live, equal their recordings record for record;
    a confirmation runs exactly what was shown; a retried key starts nothing."""
    with TestClient(create_app(api_only=True, runs_dir=tmp_path, live_realtime=False)) as c:
        r = c.post("/api/session", json={"workspace": UC2})
        assert r.status_code == 201, r.json()
        sess = r.json()
        epoch, bodies = sess["session_epoch"], sess["bodies"]
        assert sess["status"] == "idle" and c.get("/api/health").json()["model_hash"] == sess["model_hash"]
        with c.websocket_connect("/ws") as ws:
            assert _recv(ws)["session_epoch"] == epoch
            ws.send_json({"kind": "since", "since": 0})
            assert _recv(ws)["run_id"] is None
            frames: list[bytes] = []
            runs = []

            def mission(key: str, body: dict) -> dict:
                r = c.post("/api/missions", json=body, headers={"Idempotency-Key": key})
                assert r.status_code == 202, r.json()
                return r.json()

            first = mission("m-1", {"text": "put box b on station 3"})
            assert first["run_id"] and first["mission"] == 1 and first["session_epoch"] == epoch
            again = c.post("/api/missions", json={"text": "put box b on station 3"}, headers={"Idempotency-Key": "m-1"})
            assert again.status_code == 202 and again.json() == first             # a retry starts nothing
            r = c.post("/api/missions", json={"text": "something else"}, headers={"Idempotency-Key": "m-1"})
            assert r.status_code == 422 and r.json()["code"] == "idempotency_key_reused"
            r = c.post("/api/missions", json={"text": "put block a on station 1"}, headers={"Idempotency-Key": "m-x"})
            assert r.status_code == 409 and r.json()["code"] == "mission_busy"
            recs: list[dict] = []
            end = _until_end(ws, first["run_id"], recs, frames)
            runs.append((first["run_id"], recs, end))
            _until_idle(c)

            asked = mission("m-2", {"text": "put block a on station 1 and dance"})
            recs = []
            runs.append((asked["run_id"], recs, _until_end(ws, asked["run_id"], recs, frames)))
            s = _until_idle(c)
            assert s["history"][-1]["status"] == "NEEDS_CONFIRMATION" and s["history"][-1]["run_id"] == asked["run_id"]
            r = c.post("/api/missions", json={"text": "put block a on station 1", "confirm": True,
                                              "confirms": asked["run_id"]}, headers={"Idempotency-Key": "m-3x"})
            assert r.status_code == 422 and r.json()["field"] == "text"
            done = mission("m-3", {"text": "put block a on station 1 and dance", "confirm": True,
                                   "confirms": asked["run_id"]})
            recs = []
            runs.append((done["run_id"], recs, _until_end(ws, done["run_id"], recs, frames)))
            s = _until_idle(c)

        assert [h["status"] for h in s["history"]] == ["SUCCESS", "NEEDS_CONFIRMATION", "SUCCESS"]
        assert [h["run_id"] for h in s["history"]] == [r[0] for r in runs]
        for run_id, live, end in runs:
            disk = _disk(c, tmp_path, run_id)
            assert live == disk and [r["seq"] for r in live] == list(range(1, len(live) + 1))
            assert end["complete"] and end["last_seq"] == len(disk)
        assert runs[2][1][-1]["data"]["cause"] == "success"

        # what each robot was doing came over the socket in words, as it changed: steps of each robot's task
        doing = {(r, v["task"], v["doing"]) for msg in ROBOTS for r, v in msg.items() if v["task"]}
        assert {"lowering the gripper", "grasping", "letting go"} <= {d for _, _, d in doing}, doing
        assert all(d for _, _, d in doing)                 # a robot with a task always says what it is doing

        decoded = [f for b in frames for f in decode_frames(b)]
        assert decoded and all(f.epoch == epoch and len(f.poses) == len(bodies) for f in decoded)
        assert any(math.isnan(f.t_sim) for f in decoded) and any(not math.isnan(f.t_sim) for f in decoded)
        assert c.delete("/api/session").status_code == 204
        assert c.get("/api/health").json()["model_hash"] is None


@pytest.mark.sim
def test_reconnect_after_a_forced_overflow_resyncs_to_the_recording(tmp_path):
    """Phase 3 exit: a client cut off for falling behind reconnects from its last seq; when the server no longer
    keeps those records it reads them from disk, rejoins, and ends with exactly the recorded log."""
    hub = EventHub(ring=10)
    with TestClient(create_app(api_only=True, runs_dir=tmp_path, live_realtime=False, hub=hub)) as c:
        assert c.post("/api/session", json={"workspace": UC2}).status_code == 201
        with c.websocket_connect("/ws") as ws:
            _recv(ws)
            ws.send_json({"kind": "since", "since": 0})
            _recv(ws)
            run_id = c.post("/api/missions", json={"text": "put box b on station 2, cylinder c on station 3 and "
                                                           "block a on pickup b"},
                            headers={"Idempotency-Key": "k"}).json()["run_id"]
            held: list[dict] = []
            while len(held) < 10:
                m = _recv(ws)
                if m["kind"] == "event":
                    held.append(m["record"])
            hub.loop.call_soon_threadsafe(lambda: [setattr(cl, "overflowed", True) or cl.wake.set()
                                                   for cl in list(hub.clients)])
            while (m := _recv(ws))["kind"] != "_closed":
                pass
            assert m["code"] == CLOSE_OVERFLOW
        t_end = time.monotonic() + 120
        while (s := c.get("/api/session").json())["last_seq"] < held[-1]["seq"] + 25 and s["busy"]:  # past the ring
            assert time.monotonic() < t_end
            time.sleep(0.02)
        resyncs: list[dict] = []
        with c.websocket_connect("/ws") as ws:
            assert _recv(ws)["run_id"] == run_id
            ws.send_json({"kind": "since", "run_id": run_id, "since": held[-1]["seq"]})
            end = _until_end(ws, run_id, held, [], c, resyncs)
        _until_idle(c)
        assert resyncs and resyncs[0]["since"] == 10 and resyncs[0]["ring_from"] > 11
        disk = _disk(c, tmp_path, run_id)
        assert [{"ref": None} | r for r in held] == [{"ref": None} | r for r in disk]   # some came through REST
        assert end["last_seq"] == len(disk)


def test_a_failing_listener_never_changes_or_stops_a_recording(tmp_path):
    from synergia import pipeline
    from synergia.catalogue import load_catalogue
    from synergia.runs import recording_state

    cat = load_catalogue()
    seen = []

    def listener(kind, payload):
        seen.append(kind)
        raise RuntimeError("the live view broke")

    world = pipeline.build_world(pipeline.make_scene("carrier_uc1_ex1", cat), cat)
    s = pipeline.run_mission("Put the apple on tray 1 and dance", world, cat, listener=listener, epoch=9,
                             runs_root=tmp_path)
    assert (s.status, s.cause) == ("NEEDS_CONFIRMATION", "needs_confirmation")
    (d,) = list(tmp_path.iterdir())
    assert recording_state(d) == "complete" and s.run_dir == str(d)
    n = len((d / "events.ndjson").read_text().splitlines()) - 1
    assert seen[0] == "run" and seen[-1] == "end" and seen.count("record") == n
    assert decode_frames(gzip.decompress((d / "frames.bin.gz").read_bytes()))[0].epoch == 9


def test_a_robot_with_a_task_always_says_what_it_is_doing():
    """Between skill phases (just given its task, or just done with it) a robot's state gives the words; one
    without a task says nothing."""
    from synergia.api.hub import robots_now
    now = robots_now({"R1": {"state": "running", "task": "t1", "phase": None},
                      "R2": {"state": "done", "task": "t2", "phase": ""},
                      "R3": {"state": "running", "task": "t3", "phase": "close"},
                      "R4": {"state": "idle", "task": None, "phase": None}})
    assert now == {"R1": {"task": "t1", "doing": "starting the task"},
                   "R2": {"task": "t2", "doing": "finished the task"},
                   "R3": {"task": "t3", "doing": "grasping"},
                   "R4": {"task": None, "doing": None}}

"""`synergia serve --replay-only` (UI revamp plan §3.2, Phase 4C): every recorded run is served, browsed and
verified without a simulator. No world is built and physics never steps, whatever is asked; a live session or a
mission is refused in plain words."""
import base64
import json
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
import mujoco  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import synergia.pipeline  # noqa: E402
import synergia.session  # noqa: E402
import synergia.sim.world  # noqa: E402
from synergia.api import create_app  # noqa: E402
from synergia.runs import read_bundle  # noqa: E402

RUNS = Path(__file__).parent / "fixtures" / "runs"
INDEX = json.loads((RUNS / "index.json").read_text())


def _forbidden(what: str):
    def boom(*_a, **_k):
        raise AssertionError(f"replay-only built or stepped a world: {what}")
    return boom


@pytest.fixture
def client(tmp_path, monkeypatch):
    for target, name in ((mujoco, "mj_step"), (synergia.pipeline, "build_world"),
                         (synergia.session.SessionManager, "start"), (synergia.session.LiveSession, "__init__"),
                         (synergia.sim.world.World, "__init__")):
        monkeypatch.setattr(target, name, _forbidden(f"{getattr(target, '__name__', target)}.{name}"))
    with TestClient(create_app(api_only=True, runs_dir=RUNS, replay_only=True,
                               scene_cache=tmp_path / "scene")) as c:
        yield c


def test_health_says_replay_only(client):
    h = client.get("/api/health").json()
    assert h["replay_only"] is True and h["model_hash"] is None


def test_every_run_is_served_without_a_world(client):
    runs = client.get("/api/runs").json()
    assert {r["id"] for r in runs} == set(INDEX)
    for r in runs:
        rid = r["id"]
        assert client.get(f"/api/runs/{rid}").status_code == 200, rid
        assert client.get(f"/api/runs/{rid}/events").status_code == 200, rid
        assert client.get(f"/api/runs/{rid}/verify").json()["verdict"] == INDEX[rid]["verify"], rid
        for path in ("manifest", "frames", "files/ledger.json", "scene"):
            got = client.get(f"/api/runs/{rid}/{path}")
            # a run without that file (a legacy run, one that never started) says so; nothing is ever built
            assert got.status_code in (200, 404, 409), (rid, path, got.status_code)
            if got.status_code != 200:
                # and the reason is the run's, never a forbidden world caught and reworded
                assert got.json()["message"] and "AssertionError" not in got.json()["message"], (rid, path)


def test_the_scene_of_a_run_is_exported_without_stepping(client):
    m = client.get("/api/runs/uc2_ex2_success/scene")
    assert m.status_code == 200, m.json()
    assert client.get(m.json()["glb"]).status_code == 200


def test_a_sent_bundle_is_verified_without_a_world(client):
    files = {n: base64.b64encode(b).decode() for n, b in read_bundle(RUNS / "uc2_ex2_success").items()}
    assert client.post("/api/verify", json={"files": files}).json()["verdict"] == "verified"


def test_the_set_up_reads_without_a_world(client):
    for path in ("/api/workspaces", "/api/robots", "/api/objects", "/api/providers"):
        assert client.get(path).status_code == 200, path
    assert client.post("/api/workspaces/draft", json={"workspace": "energy_2kg"}).status_code == 200


def test_a_live_session_and_a_mission_are_refused_plainly(client):
    for path, body in (("/api/session", {"workspace": "uc2_ex2"}), ("/api/missions", {"text": "move the box"})):
        r = client.post(path, json=body, headers={"Idempotency-Key": "replay-only"})
        assert r.status_code == 409, (path, r.json())
        assert r.json()["code"] == "replay_only" and "only replays recorded runs" in r.json()["message"]
    assert client.get("/api/session").status_code in (200, 404)

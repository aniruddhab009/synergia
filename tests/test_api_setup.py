"""What the live screens start from (UI revamp plan §7.1, §7.2): the workspace library, the robots a team can
include, the providers, and the live session's own world (its view between missions, its 3D scene and the
ready-made instructions for where the objects are now)."""
import json
import time

import pytest

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from synergia.api import create_app  # noqa: E402
from synergia.api.routes.session import where_now  # noqa: E402

UC2 = "uc2_ex2"


def test_the_workspace_library_robots_and_providers(tmp_path, monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-test-not-a-real-key")
    with TestClient(create_app(api_only=True, runs_dir=tmp_path)) as c:
        ws = c.get("/api/workspaces").json()
        names = [w["name"] for w in ws]
        assert UC2 in names and len(names) == len(set(names))
        for w in ws:
            assert w["title"] and w["category"] and w["places"] > 0 and w["objects"] > 0, w
            assert all(t["source"] == "workspace" and t["text"] for t in w["tasks"]), w

        robots = c.get("/api/robots").json()
        profiles = [r["profile"] for r in robots]
        assert "panda" in profiles and len(profiles) == len(set(profiles))
        assert all(r["payload_kg"] > 0 and r["speed_mps"] > 0 and r["label"] for r in robots)

        r = c.get("/api/providers")
        provs = {p["name"]: p for p in r.json()}
        assert provs["deepseek"]["ready"] and provs["deepseek"]["model"]
        assert "sk-test-not-a-real-key" not in r.text                  # a key is never sent
        assert all(set(p) == {"name", "model", "ready"} for p in provs.values())
        assert all(not p["ready"] for p in provs.values() if not p["model"])


def test_where_objects_are_follows_the_planners_rule():
    places = {"shelf": {"pos": [0.0, 0.0], "radius": 0.05, "kind": "slot"},
              "table": {"pos": [1.0, 0.0], "radius": 0.4, "kind": "area"}}
    snap = {"places": places, "objects": {
        "a": {"x": 0.08, "y": 0.0},                     # within the 0.12 floor of a small slot's radius
        "b": {"x": 0.02, "y": 0.0},                     # nearer the slot, but `a` sorts first and takes it
        "c": {"x": 1.3, "y": 0.0},                      # on the table
        "d": {"x": 1.0, "y": 0.0, "held": True},        # held: on no place
        "e": {"x": 5.0, "y": 5.0}}}                     # nowhere near anything
    assert where_now(snap) == {"a": "shelf", "b": None, "c": "table", "d": None, "e": None}


def test_live_set_up_routes_need_a_session(tmp_path):
    with TestClient(create_app(api_only=True, runs_dir=tmp_path)) as c:
        for path in ("/api/session/view", "/api/session/scene"):
            r = c.get(path)
            assert r.status_code == 404 and r.json()["code"] == "no_session"


@pytest.mark.sim
def test_a_sessions_world_view_scene_and_suggestions(tmp_path):
    """The idle stage draws the session's world as it is now; a mission moves an object, and the view and the
    suggestions follow; the run recorded in the session shares the session's 3D scene."""
    with TestClient(create_app(api_only=True, runs_dir=tmp_path, live_realtime=False)) as c:
        r = c.post("/api/session", json={"workspace": UC2, "team": ["panda", "ur5e"]})
        assert r.status_code == 201, r.json()
        s = r.json()
        assert s["workspace"] == UC2 and s["rate_hz"] > 0 and s["suggestions"]
        assert [s["team"][r]["profile"] for r in sorted(s["team"])] == ["panda", "ur5e"]
        assert all(t["text"] for t in s["suggestions"])

        view = c.get("/api/session/view").json()
        assert view["id"] == "session" and view["recording"]["state"] == "incomplete"
        assert view["tasks"] == {} and view["rounds"] == [] and view["outcome"]["kind"] == "unknown"
        objects = view["objects"]
        assert objects and all(o["start"] for o in objects.values()), objects    # all resting on a place
        assert view["robots"] == ["R1", "R2"] and [r["profile"] for r in view["team"]] == ["panda", "ur5e"]

        scene = c.get("/api/session/scene")
        assert scene.status_code == 200, scene.json()
        manifest = scene.json()
        assert manifest["model_hash"] == s["model_hash"] and manifest["bodies"] and manifest["robots"]

        r = c.post("/api/missions", json={"text": "put box b on station 3"}, headers={"Idempotency-Key": "k"})
        assert r.status_code == 202, r.json()
        run_id = r.json()["run_id"]
        for _ in range(6000):
            s = c.get("/api/session").json()
            if not s["busy"] and s["status"] == "idle":
                break
            time.sleep(0.05)
        assert s["history"][-1]["status"] == "SUCCESS", s
        view = c.get("/api/session/view").json()
        assert view["objects"]["box_b"]["start"] == "station_3"
        assert c.get(f"/api/runs/{run_id}/scene").json()["model_hash"] == s["model_hash"]
        assert json.dumps(s["suggestions"])                             # still answers after a mission

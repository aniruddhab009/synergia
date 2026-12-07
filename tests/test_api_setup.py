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


# ------------------------------------------------------------------ set-up editing (§7.1): drafts and import
def _api(tmp_path):
    return TestClient(create_app(api_only=True, runs_dir=tmp_path))


def test_cards_carry_an_outline_and_robots_say_what_they_carry(tmp_path):
    from synergia.catalogue import load_catalogue
    from synergia.library import load_workspace
    cat = load_catalogue()
    with _api(tmp_path) as c:
        for w in c.get("/api/workspaces").json():
            raw = load_workspace(w["name"])
            o = w["outline"]
            assert [p["id"] for p in o["places"]] == list(raw["places"]), w["name"]
            assert sorted(o["objects"]) == sorted(x["at"] for x in raw["objects"].values())
            assert [r["id"] for r in o["robots"]] == sorted(raw.get("robots") or {})
            # a slot holding an object is not free; a bin always is
            held = set(o["objects"])
            assert all(p["free"] == (p["kind"] == "bin" or p["id"] not in held) for p in o["places"])
        for r in c.get("/api/robots").json():
            assert r["carries_kg"] == pytest.approx(r["payload_kg"] / cat.safety_factor, abs=1e-3)
        lib = c.get("/api/objects").json()
        assert lib and len({o["key"] for o in lib}) == len(lib)
        assert all(o["label"] and o["kind_label"] and o["mass_kg"] > 0 for o in lib)


def test_who_can_move_it_is_the_allocators_own_rule():
    """The set-up screen's "who can move it" column must never disagree with the robots' bids."""
    from synergia.allocation.costs import eligibility
    from synergia.catalogue import load_catalogue
    from synergia.contracts import Task
    from synergia.library import can_move, object_library
    cat = load_catalogue()
    for key, o in object_library().items():
        kind = cat.object_kinds[o["kind"]]
        task = Task(id="t1", operator="move", args=(), object=key, src="a", dst="b", mass_kg=float(o["mass"]),
                    grippers=kind.grippers, payload_kg=round(float(o["mass"]) * cat.safety_factor, 3))
        for p in cat.robot_profiles.values():
            ok, why = can_move(p, o, cat)
            assert ok == eligibility(p, task).ok, (key, p.name)
            assert ok or why.startswith(("too heavy", "wrong gripper")), why


def test_a_draft_moves_adds_and_removes_objects_and_says_who_can_carry_them(tmp_path):
    with _api(tmp_path) as c:
        d = c.post("/api/workspaces/draft", json={"workspace": "energy_2kg"}).json()
        assert d["name"] == "energy_2kg" and d["title"] and not d["warnings"]
        crate = next(o for o in d["objects"] if o["id"] == "crate")
        assert crate["movers"] == ["ur10e"] and crate["refusals"]["gen3"].startswith("too heavy")
        assert [r["id"] for r in d["robots"]] == ["H", "L"]                  # the workspace's own team

        # a chosen team docks as R1..Rn and changes who can carry what
        t = c.post("/api/workspaces/draft", json={"workspace": "energy_2kg", "team": ["vx300s"]}).json()
        assert [(r["id"], r["profile"]) for r in t["robots"]] == [("R1", "vx300s")]
        assert sorted(t["nobody"]) == ["crate", "parcel"]

        free = [p["id"] for p in d["places"] if p["free"]]
        m = c.post("/api/workspaces/draft", json={"workspace": d["workspace"],
                                                  "edit": {"op": "move", "object": "crate", "place": free[0]}})
        assert m.status_code == 200, m.json()
        m = m.json()
        assert m["name"] is None                                            # edited: no longer the library's
        assert next(o for o in m["objects"] if o["id"] == "crate")["at"] == free[0]
        assert {p["id"]: p["free"] for p in m["places"]}["pick_2"] is True

        a = c.post("/api/workspaces/draft", json={"workspace": m["workspace"],
                                                  "edit": {"op": "add", "item": "apple", "place": "pick_2"}}).json()
        assert [o["id"] for o in a["objects"]][-1] == "apple"
        r = c.post("/api/workspaces/draft", json={"workspace": a["workspace"],
                                                  "edit": {"op": "remove", "object": "parcel"}}).json()
        assert sorted(o["id"] for o in r["objects"]) == ["apple", "crate"]

        # the edited workspace is what a session starts from
        from synergia.catalogue import load_catalogue
        from synergia.scene import scene_from_dict
        assert set(scene_from_dict(r["workspace"], load_catalogue()).objects) == {"apple", "crate"}


def test_a_draft_refuses_edits_that_do_not_fit_in_plain_words(tmp_path):
    with _api(tmp_path) as c:
        d = c.post("/api/workspaces/draft", json={"workspace": "energy_2kg"}).json()

        def edit(**e):
            return c.post("/api/workspaces/draft", json={"workspace": d["workspace"], "edit": e})

        full = edit(op="move", object="crate", place="pick_1")
        assert full.status_code == 422
        assert full.json() == {"code": "edit_refused", "field": "edit", "run_id": None,
                               "message": "Pickup 1 already holds 2 kg parcel: a slot holds one object."}
        assert edit(op="move", object="crate", place="pick_2").status_code == 200     # staying put is fine
        for e in ({"op": "move", "object": "ghost", "place": "pick_1"}, {"op": "move", "object": "crate"},
                  {"op": "add", "item": "no_such_thing", "place": "station_1"}, {"op": "remove", "object": "ghost"}):
            r = edit(**e)
            assert r.status_code == 422 and r.json()["code"] == "edit_refused", (e, r.json())
        for body, code in (({"workspace": "nope"}, "unknown_workspace"),
                           ({"workspace": "../etc"}, "bad_request"),
                           ({"workspace": "energy_2kg", "team": ["robocop"]}, "unknown_robot"),
                           ({"workspace": {"places": {}}}, "bad_workspace")):
            r = c.post("/api/workspaces/draft", json=body)
            assert r.status_code == 422 and r.json()["code"] == code, (body, r.json())
        assert c.post("/api/workspaces/draft", json={"workspace": "energy_2kg", "team": ["ur5e"] * 7}).status_code == 422


def test_import_answers_a_draft_or_its_problems_field_by_field(tmp_path):
    good = """
name: my bench
places:
  shelf: {pos: [0.0, 1.0]}
  table: {pos: [1.5, 1.0], kind: bin}
objects:
  mug: {kind: cylinder, mass: 0.3, at: shelf}
"""
    with _api(tmp_path) as c:
        r = c.post("/api/workspaces/import", json={"text": good, "team": ["panda", "ur5e"]}).json()
        assert r["problems"] == [] and r["draft"]["category"] == "Imported" and r["draft"]["name"] is None
        assert r["draft"]["workspace"]["name"] == "my_bench"
        assert [x["profile"] for x in r["draft"]["robots"]] == ["panda", "ur5e"]
        assert {p["id"]: p["free"] for p in r["draft"]["places"]} == {"shelf": False, "table": True}

        def problems(text):
            out = c.post("/api/workspaces/import", json={"text": text}).json()
            assert out["draft"] is None
            return {p["field"]: p["message"] for p in out["problems"]}

        assert problems("places: [shelf\n  table")["yaml"].startswith("not valid YAML at line 2, column ")
        assert "places" in problems("objects: {}")
        bad = problems("places:\n  a: {pos: [0, 1]}\n  b: {pos: [0, x]}\nobjects:\n"
                       "  m: {kind: spoon, mass: 1, at: b}\n  n: {kind: box, mass: 40, at: c}\n"
                       "  o: {kind: block, mass: 0.2, at: a}\n  p: {kind: block, mass: 0.2, at: a}\n")
        assert set(bad) == {"places.b.pos", "objects.m.kind", "objects.n.mass", "objects.n.at", "objects.p.at"}
        assert "1 to 4 kg" in bad["objects.n.mass"] and "a slot holds one object" in bad["objects.p.at"]
        assert c.post("/api/workspaces/import", json={"text": "x" * 200_001}).status_code == 422


@pytest.mark.sim
def test_a_session_starts_from_an_edited_draft_as_arranged(tmp_path):
    with TestClient(create_app(api_only=True, runs_dir=tmp_path, live_realtime=False)) as c:
        d = c.post("/api/workspaces/draft", json={"workspace": "energy_2kg", "team": ["gen3", "ur10e"],
                                                  "edit": {"op": "move", "object": "crate", "place": "station_1"}})
        d = c.post("/api/workspaces/draft", json={"workspace": d.json()["workspace"], "team": ["gen3", "ur10e"],
                                                  "edit": {"op": "add", "item": "apple", "place": "pick_2"}}).json()
        r = c.post("/api/session", json={"workspace": d["workspace"], "team": ["gen3", "ur10e"]})
        assert r.status_code == 201, r.json()
        assert r.json()["workspace"] is None                         # not the library's copy
        view = c.get("/api/session/view").json()
        assert {k: o["start"] for k, o in view["objects"].items()} == {
            "parcel": "pick_1", "crate": "station_1", "apple": "pick_2"}
        assert [(t["id"], t["profile"]) for t in view["team"]] == [("R1", "gen3"), ("R2", "ur10e")]
        assert [(r["id"], r["profile"]) for r in d["robots"]] == [("R1", "gen3"), ("R2", "ur10e")]
        for t in view["team"]:                                         # docked where the draft showed them
            dock = next(r for r in d["robots"] if r["id"] == t["id"])
            assert t["start"][:2] == pytest.approx([dock["x"], dock["y"]], abs=1e-3)

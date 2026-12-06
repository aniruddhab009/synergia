"""Workspace and object libraries, and the dashboard's diagrams (DAG, sequence chart, allocation graph)."""
import pytest

from synergia.catalogue import load_catalogue
from synergia.compiler.keyword import parse
from synergia.library import (add_library_object, display_name, free_places, import_workspace, load_workspace,
                              move_object, object_library, remove_object, suggest_tasks, workspace_index)
from synergia.scene import scene_from_dict, scene_to_dict
from synergia.ui.diagrams import (allocation_dot, dag_direction, edge_reason, sequence_svg, task_dag_dot, waves)

CAT = load_catalogue()


# ------------------------------------------------------------------------------------ libraries
def test_every_workspace_loads_and_its_tasks_parse():
    index = workspace_index()
    names = {w["name"] for w in index}
    assert {"lab_samples", "kitchen_counter", "warehouse_picking", "home_tidy", "uc2_ex2"} <= names
    for w in index:
        raw = load_workspace(w["name"])
        scene = scene_from_dict(raw, CAT)
        for t in raw.get("tasks") or []:
            r = parse(t["text"], scene)
            assert r["goal"] and not r["unparsed"], (w["name"], t["text"])


def test_scene_round_trips_through_a_dict():
    scene = scene_from_dict(load_workspace("kitchen_counter"), CAT)
    again = scene_from_dict(scene_to_dict(scene), CAT)
    assert again.objects == scene.objects and again.places == scene.places


def test_every_library_object_fits_a_workspace():
    raw = load_workspace("warehouse_picking")
    for key, item in object_library().items():
        place = next(p for p in free_places(raw) if raw["places"][p].get("kind", "slot") == "bin")
        out, name = add_library_object(raw, key, place, CAT)
        assert out["objects"][name]["kind"] == item["kind"]
        assert display_name(name, out["objects"][name]).startswith(item["label"])   # "Parcel 2" if one exists


def test_adding_twice_gives_unique_names_and_aliases():
    raw = load_workspace("home_tidy")
    bin_ = next(p for p, d in raw["places"].items() if d.get("kind", "slot") == "bin")
    a, n1 = add_library_object(raw, "apple", bin_, CAT)
    b, n2 = add_library_object(a, "apple", bin_, CAT)
    assert n1 != n2
    al1, al2 = set(b["objects"][n1]["aliases"]), set(b["objects"][n2]["aliases"])
    assert al1 and al2 and not al1 & al2
    assert n2 not in remove_object(b, n2)["objects"]
    assert "apple" not in a["objects"]["apple"]["aliases"] or n1 == "apple"


def test_add_refuses_an_occupied_slot_and_unknown_items():
    raw = load_workspace("uc2_ex2")
    taken = next(o["at"] for o in raw["objects"].values())
    with pytest.raises(ValueError):
        add_library_object(raw, "apple", taken, CAT)
    with pytest.raises(ValueError):
        add_library_object(raw, "no_such_thing", free_places(raw)[0], CAT)
    obj = next(iter(raw["objects"]))
    other = next(o for o in raw["objects"] if o != obj)
    with pytest.raises(ValueError):
        move_object(raw, obj, raw["objects"][other]["at"], CAT)


def test_suggested_tasks_parse_and_are_not_already_done():
    for name in ("lab_samples", "kitchen_counter", "warehouse_picking", "home_tidy", "uc1_ex1"):
        raw = load_workspace(name)
        scene = scene_from_dict(raw, CAT)
        tasks = suggest_tasks(raw, CAT)
        assert tasks, name
        for t in tasks:
            r = parse(t["text"], scene)
            assert r["goal"] and not r["unparsed"], (name, t["text"])
    # after the objects have moved, a task that is already true is no longer offered
    raw = load_workspace("home_tidy")
    first = suggest_tasks(raw, CAT)[0]
    goal = parse(first["text"], scene_from_dict(raw, CAT))["goal"]
    where = {n: o["at"] for n, o in raw["objects"].items()}
    where |= {a["args"][0]: a["args"][1] for a in goal if a["pred"] == "at"}
    assert first["text"] not in {t["text"] for t in suggest_tasks(raw, CAT, where)}


def test_import_workspace_adds_a_default_team_and_rejects_nonsense():
    text = """
name: "My lab!"
places:
  shelf: {pos: [0.0, 0.0], kind: slot}
  bench: {pos: [1.5, 0.0], kind: slot}
objects:
  jar: {kind: cylinder, mass: 0.3, at: shelf}
"""
    raw, warnings = import_workspace(text, CAT)
    assert raw["robots"] and raw["category"] == "Imported"
    assert all(c.isalnum() or c == "_" for c in raw["name"])
    assert warnings == []
    with pytest.raises(ValueError):
        import_workspace("places: {a: {pos: [0, 0]}}\nobjects: {x: {kind: block, mass: 1, at: nowhere}}", CAT)


# ------------------------------------------------------------------------------------ diagrams
PLACES = {"shelf": {"aliases": ["shelf"]}, "bench": {"aliases": []}, "bin": {"aliases": ["bin"]}}
OBJECTS = {"jar": {"label": "Jar"}, "box": {"label": "Box"}}


def _task(i, obj, src, dst):
    return {"id": i, "object": obj, "src": src, "dst": dst, "mass_kg": 0.5, "payload_kg": 0.5, "grippers": ["parallel"]}


def test_waves_and_direction():
    chain = {"tasks": [_task("T1", "jar", "shelf", "bin"), _task("T2", "box", "bench", "shelf"),
                       _task("T3", "jar", "bin", "bench")], "edges": [("T1", "T2"), ("T2", "T3")]}
    assert waves(chain) == [["T1"], ["T2"], ["T3"]]
    assert dag_direction(chain) == "TB"
    wide = {"tasks": [_task("T1", "jar", "shelf", "bin"), _task("T2", "box", "bench", "bin")], "edges": []}
    assert waves(wide) == [["T1", "T2"]]
    assert dag_direction(wide) == "LR"


def test_edge_reasons_are_plain_words():
    a, b = _task("T1", "jar", "shelf", "bin"), _task("T2", "box", "bench", "shelf")
    assert edge_reason(a, b, PLACES, OBJECTS) == "frees shelf"
    assert "must reach" in edge_reason(a, _task("T3", "jar", "bin", "bench"), PLACES, OBJECTS)


def test_dag_dot_has_start_goal_and_every_task():
    g = {"tasks": [_task("T1", "jar", "shelf", "bin"), _task("T2", "box", "bench", "shelf")], "edges": [("T1", "T2")]}
    dot = task_dag_dot(g, PLACES, OBJECTS, {"T1": {"state": "done", "robot": "R1"}}, {"R1": "#257de0"})
    assert dot.startswith("digraph") and dot.rstrip().endswith("}")
    for s in ("start ->", "-> goal", '"T1" -> "T2"', "frees shelf", "done by R1"):
        assert s in dot
    assert "start -> goal" in task_dag_dot({"tasks": [], "edges": []}, PLACES, OBJECTS, {}, {})


def test_sequence_chart_and_allocation_graph():
    team = {"R1": {"role": "Light pick-and-place robot", "arm": "ViperX 300 S", "payload_kg": 0.75},
            "R2": {"role": "Heavy-duty handling robot", "arm": "UR10e", "payload_kg": 12.5}}
    colours = {"R1": "#257de0", "R2": "#e07b25"}
    bids = {"R1": [{"task": "T1", "feasible": True, "energy_mJ": 2100.0},
                   {"task": "T2", "feasible": False, "reason": "payload 5 kg > 0.75 kg"}],
            "R2": [{"task": "T1", "feasible": True, "energy_mJ": 4300.0},
                   {"task": "T2", "feasible": True, "energy_mJ": 9100.0}]}
    commit = {"index": 1, "participants": ["R1", "R2"], "award": {"T1": "R1", "T2": "R2"}}
    svg = sequence_svg(["R1", "R2"], team, colours, {"sender": "R1", "participants": ["R1", "R2"], "ready": ["T1", "T2"]},
                       bids, {"R1": "abcdef123456", "R2": "abcdef123456"}, commit)
    assert svg.startswith("<svg") and svg.endswith("</svg>")
    for s in ("REQUEST", "BID", "ENDORSE", "COMMIT", "too heavy", "T1→R1"):
        assert s in svg
    flat = [b | {"robot": r} for r, bs in bids.items() for b in bs]
    tasks = {"T1": _task("T1", "jar", "shelf", "bin"), "T2": _task("T2", "box", "bench", "bin")}
    dot = allocation_dot(flat, commit["award"], tasks, team, colours, PLACES, OBJECTS)
    assert '"r_R1" -> "t_T1"' in dot and '"r_R2" -> "t_T2"' in dot
    assert '"r_R1" -> "t_T2"' not in dot, "infeasible bids are not drawn"
    assert "✓ 2.1 J" in dot

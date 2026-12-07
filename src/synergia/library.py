"""Workspace and object libraries for the dashboard.

A workspace is a scene in its dict form (configs/scenes/*.yaml): places, objects, a default robot
team, and people-only keys (title, category, ready-made tasks). Users can pick one from the library,
import their own YAML file, and add or remove objects from the object library
(configs/library/objects.yaml). Everything here works on plain dicts and is checked by
`scene_from_dict` before a simulation is built from it.
"""
from __future__ import annotations

import copy
import math
import re

import yaml

from synergia import CONFIG_DIR
from synergia.catalogue import Catalogue
from synergia.compiler.keyword import parse
from synergia.scene import read_scene_dict, scene_from_dict

LIBRARY_DIR = CONFIG_DIR / "library"
MIN_PLACE_GAP = 1.2           # robots need room to stand between places (m)


# ------------------------------------------------------------------------------------ workspaces
def workspace_index() -> list[dict]:
    """Every workspace in the library: name, title, category, description (test-only carrier_*
    copies excluded)."""
    out = []
    for p in sorted((CONFIG_DIR / "scenes").glob("*.yaml")):
        if p.stem.startswith("carrier_"):
            continue
        raw = read_scene_dict(p)
        out.append({"name": p.stem, "title": raw.get("title") or p.stem,
                    "category": raw.get("category") or "Other", "description": raw.get("description", "")})
    return out


def load_workspace(name: str) -> dict:
    return read_scene_dict(name)


def import_workspace(text: str, cat: Catalogue) -> tuple[dict, list[str]]:
    """Parse and check an uploaded workspace YAML. Returns (workspace, warnings); raises ValueError
    with a readable message when it cannot be used."""
    try:
        raw = yaml.safe_load(text)
    except yaml.YAMLError as ex:
        raise ValueError(f"not valid YAML: {ex}") from ex
    if not isinstance(raw, dict) or not isinstance(raw.get("places"), dict) or not raw["places"]:
        raise ValueError("a workspace needs at least a 'places' section (see configs/scenes/*.yaml)")
    raw = copy.deepcopy(raw)
    raw.setdefault("name", "imported")
    raw["name"] = re.sub(r"[^A-Za-z0-9_]+", "_", str(raw["name"])).strip("_") or "imported"
    raw.setdefault("objects", {})
    raw.setdefault("title", raw["name"].replace("_", " ").capitalize())
    raw["category"] = "Imported"
    if not raw.get("robots"):                    # the user picks the team anyway
        p0 = next(iter(raw["places"].values()))["pos"]
        raw["robots"] = {"R1": {"profile": "ur5e", "pos": [p0[0], p0[1] - 1.5]}}
    scene_from_dict(raw, cat)                     # raises ValueError with the scene checker's message
    return raw, layout_warnings(raw)


def _number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _xy(v) -> bool:
    return isinstance(v, (list, tuple)) and len(v) == 2 and all(_number(x) for x in v)


def workspace_problems(raw, cat: Catalogue) -> list[dict]:
    """What is wrong with a workspace dict, field by field ({"field": "objects.box_b.mass", "message": ...}),
    in plain words, so an import can point at the line to fix. Empty when `scene_from_dict` will accept it;
    `import_workspace` still has the last word."""
    out: list[dict] = []

    def bad(field: str, message: str) -> None:
        out.append({"field": field, "message": message})

    if not isinstance(raw, dict):
        bad("workspace", "the file must be a mapping with a 'places' section (see configs/scenes/*.yaml)")
        return out
    places = raw.get("places")
    if not isinstance(places, dict) or not places:
        bad("places", "a workspace needs at least one place, e.g. places: {shelf_1: {pos: [0.0, 1.0]}}")
        return out
    for n, p in places.items():
        f = f"places.{n}"
        if not isinstance(p, dict):
            bad(f, "must be a mapping such as {pos: [x, y], kind: slot}")
            continue
        if not _xy(p.get("pos")):
            bad(f"{f}.pos", "must be two numbers in metres, [x, y]")
        if p.get("kind", "slot") not in ("slot", "bin"):
            bad(f"{f}.kind", "must be slot (holds one object) or bin (holds many)")
        if "radius" in p and not (_number(p["radius"]) and p["radius"] > 0):
            bad(f"{f}.radius", "must be a positive number of metres")
        if "aliases" in p and not (isinstance(p["aliases"], list) and all(isinstance(a, str) for a in p["aliases"])):
            bad(f"{f}.aliases", "must be a list of names, e.g. [shelf one, top shelf]")
    objects = raw.get("objects") or {}
    if not isinstance(objects, dict):
        bad("objects", "must be a mapping of object names, e.g. objects: {box_b: {kind: box, mass: 2.5, at: shelf_1}}")
        objects = {}
    held: dict[str, str] = {}
    for n, o in objects.items():
        f = f"objects.{n}"
        if n in places:
            bad(f, f"{n} is also the name of a place: names must differ")
        if not isinstance(o, dict):
            bad(f, "must be a mapping such as {kind: block, mass: 0.4, at: shelf_1}")
            continue
        kind = cat.object_kinds.get(o.get("kind")) if isinstance(o.get("kind"), str) else None
        if kind is None:
            bad(f"{f}.kind", f"unknown kind {o.get('kind')!r}; one of {', '.join(sorted(cat.object_kinds))}")
        m = o.get("mass")
        if not _number(m):
            bad(f"{f}.mass", "must be a number of kilograms")
        elif kind is not None and not kind.mass_range[0] <= m <= kind.mass_range[1]:
            lo, hi = kind.mass_range
            bad(f"{f}.mass", f"{m:g} kg is outside a {o['kind']}'s range, {lo:g} to {hi:g} kg")
        at = o.get("at")
        if not isinstance(at, str) or at not in places:
            bad(f"{f}.at", f"unknown place {at!r}; one of {', '.join(sorted(places))}")
        elif isinstance(places[at], dict) and places[at].get("kind", "slot") == "slot":
            if at in held:
                bad(f"{f}.at", f"{at} already holds {held[at]}: a slot holds one object (a bin holds many)")
            else:
                held[at] = n
        c = o.get("color")
        if c is not None and not (isinstance(c, list) and len(c) in (3, 4) and all(_number(x) and 0 <= x <= 1 for x in c)):
            bad(f"{f}.color", "must be 3 or 4 numbers from 0 to 1, [r, g, b] or [r, g, b, a]")
    robots = raw.get("robots") or {}
    if not isinstance(robots, dict):
        bad("robots", "must be a mapping such as robots: {R1: {profile: ur5e, pos: [0.0, -1.5]}}")
        robots = {}
    for n, r in robots.items():
        f = f"robots.{n}"
        if not isinstance(r, dict):
            bad(f, "must be a mapping such as {profile: ur5e, pos: [x, y]}")
            continue
        if r.get("profile") not in cat.robot_profiles:
            bad(f"{f}.profile", f"unknown robot {r.get('profile')!r}; one of {', '.join(sorted(cat.robot_profiles))}")
        if not _xy(r.get("pos")):
            bad(f"{f}.pos", "must be two numbers in metres, [x, y]")
    tasks = raw.get("tasks")
    if tasks is not None and not (isinstance(tasks, list) and all(
            isinstance(t, dict) and isinstance(t.get("title"), str) and isinstance(t.get("text"), str) for t in tasks)):
        bad("tasks", "must be a list of {title: ..., text: ...}")
    return out


def read_workspace_yaml(text: str, cat: Catalogue) -> tuple[dict | None, list[dict], list[str]]:
    """An uploaded workspace file, checked: (workspace, problems, layout warnings). The workspace is None when
    it cannot be used; each problem names its field (or the YAML line and column)."""
    try:
        raw = yaml.safe_load(text)
    except yaml.YAMLError as ex:
        mark = getattr(ex, "problem_mark", None)
        where = f"line {mark.line + 1}, column {mark.column + 1}: " if mark is not None else ""
        return None, [{"field": "yaml", "message": f"not valid YAML at {where}{getattr(ex, 'problem', None) or ex}"
                       if where else f"not valid YAML: {ex}"}], []
    problems = workspace_problems(raw, cat)
    if problems:
        return None, problems, []
    try:
        ws, warns = import_workspace(text, cat)
    except ValueError as ex:
        return None, [{"field": "workspace", "message": str(ex)}], []
    return ws, [], warns


def can_move(profile, obj: dict, cat: Catalogue) -> tuple[bool, str]:
    """Whether a robot (catalogue profile) can carry an object: its payload against the mass with the safety
    factor, and a gripper that fits the object's kind. The reason is in plain words when it cannot."""
    kind = cat.object_kinds.get(obj.get("kind"))
    if kind is None:
        return False, "unknown kind of object"
    need = round(float(obj["mass"]) * cat.safety_factor, 3)
    if profile.payload_kg + 1e-9 < need:
        return False, f"too heavy: needs {need:g} kg with the safety margin, lifts {profile.payload_kg:g} kg"
    if not set(profile.grippers) & set(kind.grippers):
        return False, f"wrong gripper for a {obj['kind']}"
    return True, ""


def layout_warnings(raw: dict) -> list[str]:
    pl = raw.get("places", {})
    names = sorted(pl)
    out = []
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            d = math.dist(pl[a]["pos"], pl[b]["pos"])
            if d < MIN_PLACE_GAP:
                out.append(f"{a} and {b} are only {d:.2f} m apart; robots may get in each other's way "
                           f"(≥ {MIN_PLACE_GAP} m recommended)")
    return out


# ------------------------------------------------------------------------------------ objects
def object_library() -> dict[str, dict]:
    raw = yaml.safe_load((LIBRARY_DIR / "objects.yaml").read_text(encoding="utf-8-sig"))
    return raw["objects"]


def display_name(name: str, o: dict) -> str:
    return o.get("label") or (o.get("aliases") or [name.replace("_", " ")])[0]


def free_places(raw: dict) -> list[str]:
    """Places that can take one more object: empty slots, and every bin."""
    taken = {o["at"] for o in (raw.get("objects") or {}).values()}
    return [n for n, p in raw["places"].items() if p.get("kind", "slot") == "bin" or n not in taken]


def _aliases_in_use(raw: dict) -> set[str]:
    used = set()
    for n, o in list((raw.get("objects") or {}).items()) + list(raw["places"].items()):
        used.add(n.replace("_", " ").lower())
        used.update(a.lower() for a in o.get("aliases", ()))
    return used


def add_library_object(raw: dict, key: str, place: str, cat: Catalogue, mass: float | None = None) -> tuple[dict, str]:
    """A copy of the workspace with one object from the library added at `place`.
    Returns (workspace, new object name). Raises ValueError if it does not fit."""
    lib = object_library()
    if key not in lib:
        raise ValueError(f"unknown library object {key!r}")
    if place not in raw["places"]:
        raise ValueError(f"unknown place {place!r}")
    if place not in free_places(raw):
        raise ValueError(f"{place} already holds an object (a slot holds one)")
    item = lib[key]
    out = copy.deepcopy(raw)
    objs = out.setdefault("objects", {})
    name, k = key, 1
    while name in objs or name in out["places"]:
        k += 1
        name = f"{key}_{k}"
    label = item["label"] if k == 1 else f"{item['label']} {k}"
    used = _aliases_in_use(out)
    aliases = [a for a in dict.fromkeys([label.lower(), *([] if k > 1 else item.get("aliases", []))])
               if a not in used]
    objs[name] = {"kind": item["kind"], "mass": float(mass if mass is not None else item["mass"]), "at": place,
                  "label": label, "color": list(item["color"]), "aliases": aliases}
    scene_from_dict(out, cat)
    return out, name


def remove_object(raw: dict, name: str) -> dict:
    out = copy.deepcopy(raw)
    out.get("objects", {}).pop(name, None)
    return out


def move_object(raw: dict, name: str, place: str, cat: Catalogue) -> dict:
    out = copy.deepcopy(raw)
    if out["objects"][name]["at"] != place and place not in free_places(out):
        raise ValueError(f"{place} already holds an object")
    out["objects"][name]["at"] = place
    scene_from_dict(out, cat)
    return out


# ------------------------------------------------------------------------------------ tasks
def _call(raw: dict, name: str, kind: str) -> str:
    """The shortest unambiguous way to refer to an entity in an instruction."""
    ent = raw[kind][name]
    al = list(ent.get("aliases", ()))
    return al[0] if al else name.replace("_", " ")


def suggest_tasks(raw: dict, cat: Catalogue, where: dict[str, str] | None = None) -> list[dict]:
    """Ready-made tasks for this workspace as it is now: the workspace's own tasks that still make sense,
    then generated ones for objects without a task. `where` = object -> place now (live world);
    defaults to the workspace's starting positions. Every suggestion parses offline."""
    ws = copy.deepcopy(raw)
    if where:
        ws["objects"] = {n: o | {"at": where[n]} for n, o in ws.get("objects", {}).items() if n in where}
    try:
        scene = scene_from_dict(ws, cat)
    except ValueError:
        return []
    out, covered = [], set()
    for t in raw.get("tasks") or []:
        r = parse(t["text"], scene)
        if r["goal"] and not r["unparsed"] and not _already_true(r["goal"], ws):
            out.append({"title": t["title"], "text": t["text"], "source": "workspace"})
            covered |= {a["args"][0] for a in r["goal"] if a["pred"] == "at"}
    objs = ws.get("objects", {})
    bins = [n for n, p in ws["places"].items() if p.get("kind", "slot") == "bin"]
    empty = [n for n in free_places(ws) if n not in bins]
    for n, o in objs.items():
        if n in covered:
            continue
        cands = [p for p in empty if p != o["at"]] + [b for b in bins if b != o["at"]]
        if not cands:
            continue
        dst = cands[0]
        prep = "in" if dst in bins else "on"
        place = _call(ws, dst, 'places')
        text = f"put the {_call(ws, n, 'objects')} {prep} {place if place[-1].isdigit() else 'the ' + place}"
        text = re.sub(r"\bthe the\b", "the", text)
        r = parse(text, scene)
        if r["goal"] and not r["unparsed"]:
            out.append({"title": f"Move the {display_name(n, o).lower()} to {dst.replace('_', ' ')}",
                        "text": text, "source": "generated"})
            if dst in empty:
                empty.remove(dst)
    if bins and len(objs) >= 2:
        names = [n for n, o in objs.items() if o["at"] != bins[0]]
        if len(names) >= 2:
            parts = [f"the {_call(ws, n, 'objects')}" for n in names]
            text = f"put {', '.join(parts[:-1])} and {parts[-1]} in the {_call(ws, bins[0], 'places')}"
            text = re.sub(r"\bthe the\b", "the", text)
            r = parse(text, scene)
            if r["goal"] and not r["unparsed"] and text not in {t["text"] for t in out}:
                out.append({"title": f"Everything into the {bins[0].replace('_', ' ')}", "text": text,
                            "source": "generated"})
    return out


def _already_true(goal: list[dict], ws: dict) -> bool:
    objs = ws.get("objects", {})
    occupied = {o["at"] for o in objs.values()}
    for a in goal:
        if a["pred"] == "at" and objs.get(a["args"][0], {}).get("at") != a["args"][1]:
            return False
        if a["pred"] == "free" and a["args"][0] in occupied:
            return False
    return True

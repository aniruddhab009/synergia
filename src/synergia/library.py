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

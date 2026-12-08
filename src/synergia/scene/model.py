"""Scene description: places, objects and robots. Loaded from YAML, checked against the catalogue."""
from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path

import yaml

from synergia import CONFIG_DIR
from synergia.catalogue import Catalogue


@dataclass(frozen=True)
class Place:
    name: str
    pos: tuple[float, float]
    kind: str                       # "slot" (holds one object) or "bin" (holds many)
    radius: float = 0.12
    aliases: tuple[str, ...] = ()
    look: str | tuple = ""          # furniture around the pad: "bookshelf" or ("shelf", rgba); visual only


@dataclass(frozen=True)
class SceneObject:
    name: str
    kind: str
    mass_kg: float
    at: str
    aliases: tuple[str, ...] = ()
    color: tuple[float, ...] | None = None      # RGBA; None = the kind's default colour
    label: str = ""                             # display name ("Apple"); empty = the name


@dataclass(frozen=True)
class Robot:
    name: str
    profile: str
    pos: tuple[float, float]


@dataclass(frozen=True)
class Scene:
    name: str
    places: dict[str, Place]
    objects: dict[str, SceneObject]
    robots: dict[str, Robot]
    description: str = ""
    theme: str = ""                             # look of the floor and pads (see scene.builder.THEMES)
    decor: tuple[dict, ...] = ()                # visual-only furniture: {pos, size, rgba}; no collisions

    def entity_names(self) -> set[str]:
        return set(self.places) | set(self.objects)


def scene_path(name: str) -> Path:
    return CONFIG_DIR / "scenes" / f"{name}.yaml"


def read_scene_dict(path_or_name: str | Path) -> dict:
    p = Path(path_or_name)
    if not p.exists():
        p = scene_path(str(path_or_name))
    return yaml.safe_load(p.read_text(encoding="utf-8-sig"))


def scene_from_dict(raw: dict, catalogue: Catalogue) -> Scene:
    """A scene from its YAML/dict form (configs/scenes/*.yaml, an imported file, or a workspace the
    user edited in the dashboard). Extra keys such as title, category and tasks are for people."""
    try:
        places = {n: Place(n, tuple(float(x) for x in v["pos"]), v.get("kind", "slot"),
                           float(v.get("radius", 0.12)), tuple(v.get("aliases", ())), _look_in(v.get("look")))
                  for n, v in raw["places"].items()}
        objects = {n: SceneObject(n, v["kind"], float(v["mass"]), v["at"], tuple(v.get("aliases", ())),
                                  tuple(float(c) for c in v["color"]) if v.get("color") else None,
                                  v.get("label", ""))
                   for n, v in (raw.get("objects") or {}).items()}
        robots = {n: Robot(n, v["profile"], tuple(float(x) for x in v["pos"]))
                  for n, v in (raw.get("robots") or {}).items()}
        scene = Scene(str(raw["name"]), places, objects, robots, raw.get("description", ""),
                      raw.get("theme", ""), tuple(raw.get("decor") or ()))
    except (KeyError, TypeError, ValueError, AttributeError) as ex:
        raise ValueError(f"invalid scene: missing or malformed field ({type(ex).__name__}: {ex})") from ex
    check_scene(scene, catalogue)
    return scene


def scene_to_dict(scene: Scene) -> dict:
    """Inverse of scene_from_dict (people-only keys excluded)."""
    def obj(o: SceneObject) -> dict:
        d = {"kind": o.kind, "mass": o.mass_kg, "at": o.at, "aliases": list(o.aliases)}
        if o.color:
            d["color"] = list(o.color)
        if o.label:
            d["label"] = o.label
        return d
    return {"name": scene.name, "description": scene.description, "theme": scene.theme,
            "decor": [dict(d) for d in scene.decor],
            "places": {p.name: {"pos": list(p.pos), "kind": p.kind, "radius": p.radius, "aliases": list(p.aliases),
                                **_look_out(p.look)}
                       for p in scene.places.values()},
            "objects": {o.name: obj(o) for o in scene.objects.values()},
            "robots": {r.name: {"profile": r.profile, "pos": list(r.pos)} for r in scene.robots.values()}}


def load_scene(path_or_name: str | Path, catalogue: Catalogue) -> Scene:
    return scene_from_dict(read_scene_dict(path_or_name), catalogue)


def check_scene(scene: Scene, cat: Catalogue) -> None:
    errors = []
    clash = set(scene.places) & set(scene.objects)
    if clash:
        errors.append(f"names used for both places and objects: {sorted(clash)}")
    occupied: dict[str, str] = {}
    for o in scene.objects.values():
        if o.kind not in cat.object_kinds:
            errors.append(f"object {o.name}: unknown kind {o.kind!r}")
            continue
        lo, hi = cat.object_kinds[o.kind].mass_range
        if not lo <= o.mass_kg <= hi:
            errors.append(f"object {o.name}: mass {o.mass_kg} kg outside {o.kind} range [{lo}, {hi}]")
        if o.at not in scene.places:
            errors.append(f"object {o.name}: unknown place {o.at!r}")
        elif scene.places[o.at].kind == "slot":
            if o.at in occupied:
                errors.append(f"slot {o.at} holds both {occupied[o.at]} and {o.name}")
            occupied[o.at] = o.name
    for pl in scene.places.values():
        if pl.kind not in ("slot", "bin"):
            errors.append(f"place {pl.name}: kind must be slot or bin")
    for r in scene.robots.values():
        if r.profile not in cat.robot_profiles:
            errors.append(f"robot {r.name}: unknown profile {r.profile!r}")
    if errors:
        raise ValueError("invalid scene:\n  " + "\n  ".join(errors))


TEAM_SPACING = 1.3        # minimum distance between neighbouring robot docks (m)
DOCK_CLEARANCE = 1.5      # docks sit this far in front of the nearest place (m)
MAX_TEAM = 6


def team_layout(scene: Scene, n: int) -> list[tuple[float, float]]:
    """Dock positions for n robots: one row in front of the work area, spread across its width."""
    return dock_row([p.pos for p in scene.places.values()], n)


def dock_row(place_positions: list, n: int) -> list[tuple[float, float]]:
    """team_layout from the places' (x, y) alone, so a recorded workspace file can be checked against it."""
    xs = [p[0] for p in place_positions]
    y = round(min(p[1] for p in place_positions) - DOCK_CLEARANCE, 3)
    lo, hi = min(xs), max(xs)
    if n == 1:
        return [(round((lo + hi) / 2, 3), y)]
    span = max(hi - lo, TEAM_SPACING * (n - 1))
    x0 = (lo + hi) / 2 - span / 2
    return [(round(x0 + i * span / (n - 1), 3), y) for i in range(n)]


def with_team(scene: Scene, profiles: list[str], cat: Catalogue) -> Scene:
    """The same workspace with a team chosen by the user: robots R1..Rn, in the given order,
    docked in a row in front of the work area."""
    if not profiles:
        raise ValueError("choose at least one robot")
    if len(profiles) > MAX_TEAM:
        raise ValueError(f"at most {MAX_TEAM} robots")
    unknown = [p for p in profiles if p not in cat.robot_profiles]
    if unknown:
        raise ValueError(f"unknown robot profile(s): {unknown}")
    docks = team_layout(scene, len(profiles))
    robots = {f"R{i + 1}": Robot(f"R{i + 1}", prof, docks[i]) for i, prof in enumerate(profiles)}
    out = replace(scene, robots=robots)
    check_scene(out, cat)
    return out


def _look_in(raw):
    """YAML look -> hashable value: a name, or (name, rgba) when a colour is given."""
    if isinstance(raw, dict):
        rgba = raw.get("rgba")
        return (str(raw.get("type", "")), tuple(float(c) for c in rgba)) if rgba else str(raw.get("type", ""))
    return str(raw) if raw else ""


def _look_out(look) -> dict:
    if not look:
        return {}
    if isinstance(look, tuple):
        return {"look": {"type": look[0], "rgba": list(look[1])}}
    return {"look": look}

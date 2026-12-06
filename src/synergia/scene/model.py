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


@dataclass(frozen=True)
class SceneObject:
    name: str
    kind: str
    mass_kg: float
    at: str
    aliases: tuple[str, ...] = ()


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

    def entity_names(self) -> set[str]:
        return set(self.places) | set(self.objects)


def load_scene(path_or_name: str | Path, catalogue: Catalogue) -> Scene:
    p = Path(path_or_name)
    if not p.exists():
        p = CONFIG_DIR / "scenes" / f"{path_or_name}.yaml"
    raw = yaml.safe_load(p.read_text(encoding="utf-8"))
    places = {n: Place(n, tuple(v["pos"]), v.get("kind", "slot"), float(v.get("radius", 0.12)),
                       tuple(v.get("aliases", ())))
              for n, v in raw["places"].items()}
    objects = {n: SceneObject(n, v["kind"], float(v["mass"]), v["at"], tuple(v.get("aliases", ())))
               for n, v in raw["objects"].items()}
    robots = {n: Robot(n, v["profile"], tuple(v["pos"])) for n, v in raw["robots"].items()}
    scene = Scene(raw["name"], places, objects, robots, raw.get("description", ""))
    check_scene(scene, catalogue)
    return scene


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
    xs = [p.pos[0] for p in scene.places.values()]
    y = round(min(p.pos[1] for p in scene.places.values()) - DOCK_CLEARANCE, 3)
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

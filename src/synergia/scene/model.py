"""Scene description: places, objects and robots. Loaded from YAML, checked against the catalogue."""
from __future__ import annotations

from dataclasses import dataclass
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

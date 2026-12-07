"""Scene description -> MuJoCo MjSpec (floor, place pads and their furniture, objects). Robots are added
by adapters."""
from __future__ import annotations

import mujoco
import numpy as np

from synergia.catalogue import Catalogue

from . import furniture
from .model import Scene

PAD_TOP = 0.02            # top surface height of every place pad (m)
TIMESTEP = 0.002          # physics step (s)

# Workspace looks: floor checker colours, slot pad, bin pad. Visual only.
THEMES = {
    "":          {"floor": ([0.22, 0.27, 0.33], [0.28, 0.34, 0.4]), "slot": [0.3, 0.3, 0.35, 1], "bin": [0.45, 0.35, 0.2, 1]},
    "lab":       {"floor": ([0.78, 0.8, 0.82], [0.86, 0.88, 0.9]), "slot": [0.2, 0.45, 0.6, 1], "bin": [0.2, 0.55, 0.45, 1]},
    "kitchen":   {"floor": ([0.62, 0.5, 0.38], [0.7, 0.58, 0.45]), "slot": [0.85, 0.85, 0.82, 1], "bin": [0.55, 0.35, 0.2, 1]},
    "warehouse": {"floor": ([0.36, 0.37, 0.38], [0.4, 0.41, 0.42]), "slot": [0.9, 0.75, 0.1, 1], "bin": [0.2, 0.35, 0.6, 1]},
    "home":      {"floor": ([0.55, 0.42, 0.3], [0.6, 0.47, 0.34]), "slot": [0.7, 0.68, 0.62, 1], "bin": [0.35, 0.55, 0.75, 1]},
}

_KIND_RGBA = {"block": [0.85, 0.3, 0.25, 1], "cylinder": [0.25, 0.5, 0.85, 1], "fruit": [0.95, 0.6, 0.1, 1],
              "box": [0.6, 0.45, 0.3, 1], "crate": [0.45, 0.35, 0.25, 1]}


def object_geom(body, kind, mass: float, rgba) -> None:
    # condim 6 adds torsional and rolling friction, so released fruit does not roll away
    common = dict(mass=mass, rgba=rgba, condim=6, friction=[1.0, 0.01, 0.002])
    if kind.shape == "box":
        body.add_geom(type=mujoco.mjtGeom.mjGEOM_BOX, size=list(kind.size), **common)
    elif kind.shape == "cylinder":
        body.add_geom(type=mujoco.mjtGeom.mjGEOM_CYLINDER, size=[kind.size[0], kind.size[1], 0], **common)
    else:
        body.add_geom(type=mujoco.mjtGeom.mjGEOM_SPHERE, size=[kind.size[0], 0, 0], **common)


def build_scene_spec(scene: Scene, cat: Catalogue) -> mujoco.MjSpec:
    spec = mujoco.MjSpec()
    spec.modelname = scene.name
    spec.option.timestep = TIMESTEP
    spec.option.integrator = mujoco.mjtIntegrator.mjINT_IMPLICITFAST
    spec.option.cone = mujoco.mjtCone.mjCONE_ELLIPTIC      # better friction for finger grasps
    spec.option.impratio = 10
    # frame the default camera on the work area
    xs = [p.pos[0] for p in scene.places.values()] + [r.pos[0] for r in scene.robots.values()]
    ys = [p.pos[1] for p in scene.places.values()] + [r.pos[1] for r in scene.robots.values()]
    spec.stat.center = [(min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, 0.3]
    spec.stat.extent = max(max(xs) - min(xs), max(ys) - min(ys), 1.5) * 1.3
    spec.visual.global_.elevation = -45
    spec.visual.global_.azimuth = 90
    theme = THEMES.get(scene.theme, THEMES[""])
    spec.add_texture(name="grid", type=mujoco.mjtTexture.mjTEXTURE_2D, builtin=mujoco.mjtBuiltin.mjBUILTIN_CHECKER,
                     rgb1=theme["floor"][0], rgb2=theme["floor"][1], width=512, height=512)
    spec.add_material(name="grid", textures=["", "grid"], texrepeat=[12, 12], reflectance=0.1)
    wb = spec.worldbody
    # overview camera: behind the robots, looking down at the whole work area (viewer home view)
    cx, cy = spec.stat.center[0], spec.stat.center[1]
    span = max(max(xs) - min(xs), max(ys) - min(ys), 2.0)
    pos = np.array([cx, min(ys) - 0.9 * span, 1.1 * span])
    fwd = np.array([cx, cy, 0.2]) - pos
    fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, [0, 0, 1.0])
    right /= np.linalg.norm(right)
    up = np.cross(right, fwd)
    wb.add_camera(name="overview", pos=pos, xyaxes=[*right, *up], fovy=50)
    spec.visual.global_.cameraid = 0
    wb.add_light(pos=[0, 0, 4], dir=[0, 0, -1], diffuse=[0.8, 0.8, 0.8])
    wb.add_geom(name="floor", type=mujoco.mjtGeom.mjGEOM_PLANE, size=[8, 8, 0.1], material="grid")
    for i, d in enumerate(scene.decor):
        # furniture for the look of a lab / kitchen / room: drawn, never collides with anything
        try:
            size = [float(v) for v in d["size"]]
            pos = [float(v) for v in d["pos"]]
            if len(pos) == 2:
                pos.append(size[2])
            wb.add_geom(name=f"decor_{i}", type=mujoco.mjtGeom.mjGEOM_BOX, size=size, pos=pos,
                        rgba=list(d.get("rgba", [0.6, 0.6, 0.6, 1])), contype=0, conaffinity=0, group=1)
        except (KeyError, TypeError, ValueError):
            continue
    for p in scene.places.values():
        half = p.radius * 0.8
        look, look_rgba = furniture.parse_look(p.look)
        rgba = furniture.pad_rgba(look, look_rgba) or (theme["slot"] if p.kind == "slot" else theme["bin"])
        furniture.draw(wb, p, look, look_rgba, PAD_TOP)
        wb.add_geom(name=f"place_{p.name}", type=mujoco.mjtGeom.mjGEOM_BOX,
                    size=[half, half, PAD_TOP / 2], pos=[p.pos[0], p.pos[1], PAD_TOP / 2], rgba=rgba)
    for o in scene.objects.values():
        kind = cat.object_kinds[o.kind]
        x, y = start_xy(scene, o.name)
        body = wb.add_body(name=o.name, pos=[x, y, PAD_TOP + kind.half_height + 0.001])
        body.add_freejoint(name=f"{o.name}_free")
        object_geom(body, kind, o.mass_kg, list(o.color) if o.color else _KIND_RGBA.get(o.kind, [0.7, 0.7, 0.7, 1]))
    return spec


def start_xy(scene: Scene, obj: str) -> tuple[float, float]:
    """Where an object starts: the centre of a slot; in a bin, its own spot on a ring (several
    objects may start in the same bin without overlapping)."""
    o = scene.objects[obj]
    p = scene.places[o.at]
    together = sorted(n for n, x in scene.objects.items() if x.at == o.at)
    if p.kind == "slot" or len(together) == 1:
        return p.pos
    ang = 2 * np.pi * together.index(obj) / len(together)
    r = 0.5 * p.radius
    return (p.pos[0] + r * float(np.cos(ang)), p.pos[1] + r * float(np.sin(ang)))

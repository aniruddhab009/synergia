"""Scene description -> MuJoCo MjSpec (floor, place pads, objects). Robots are added by adapters."""
from __future__ import annotations

import mujoco

from synergia.catalogue import Catalogue

from .model import Scene

PAD_TOP = 0.02            # top surface height of every place pad (m)
TIMESTEP = 0.002          # physics step (s)

_KIND_RGBA = {"block": [0.85, 0.3, 0.25, 1], "cylinder": [0.25, 0.5, 0.85, 1], "fruit": [0.95, 0.6, 0.1, 1],
              "box": [0.6, 0.45, 0.3, 1], "crate": [0.45, 0.35, 0.25, 1]}


def object_geom(body, kind, mass: float, rgba) -> None:
    if kind.shape == "box":
        body.add_geom(type=mujoco.mjtGeom.mjGEOM_BOX, size=list(kind.size), mass=mass, rgba=rgba)
    elif kind.shape == "cylinder":
        body.add_geom(type=mujoco.mjtGeom.mjGEOM_CYLINDER, size=[kind.size[0], kind.size[1], 0],
                      mass=mass, rgba=rgba)
    else:
        body.add_geom(type=mujoco.mjtGeom.mjGEOM_SPHERE, size=[kind.size[0], 0, 0], mass=mass, rgba=rgba)


def build_scene_spec(scene: Scene, cat: Catalogue) -> mujoco.MjSpec:
    spec = mujoco.MjSpec()
    spec.modelname = scene.name
    spec.option.timestep = TIMESTEP
    spec.option.integrator = mujoco.mjtIntegrator.mjINT_IMPLICITFAST
    # frame the default camera on the work area
    xs = [p.pos[0] for p in scene.places.values()] + [r.pos[0] for r in scene.robots.values()]
    ys = [p.pos[1] for p in scene.places.values()] + [r.pos[1] for r in scene.robots.values()]
    spec.stat.center = [(min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, 0.3]
    spec.stat.extent = max(max(xs) - min(xs), max(ys) - min(ys), 1.5) * 0.9
    spec.visual.global_.elevation = -35
    spec.visual.global_.azimuth = 90
    spec.add_texture(name="grid", type=mujoco.mjtTexture.mjTEXTURE_2D, builtin=mujoco.mjtBuiltin.mjBUILTIN_CHECKER,
                     rgb1=[0.22, 0.27, 0.33], rgb2=[0.28, 0.34, 0.4], width=512, height=512)
    spec.add_material(name="grid", textures=["", "grid"], texrepeat=[12, 12], reflectance=0.1)
    wb = spec.worldbody
    wb.add_light(pos=[0, 0, 4], dir=[0, 0, -1], diffuse=[0.8, 0.8, 0.8])
    wb.add_geom(name="floor", type=mujoco.mjtGeom.mjGEOM_PLANE, size=[6, 6, 0.1], material="grid")
    for p in scene.places.values():
        half = p.radius * 0.8
        rgba = [0.3, 0.3, 0.35, 1] if p.kind == "slot" else [0.45, 0.35, 0.2, 1]
        wb.add_geom(name=f"place_{p.name}", type=mujoco.mjtGeom.mjGEOM_BOX,
                    size=[half, half, PAD_TOP / 2], pos=[p.pos[0], p.pos[1], PAD_TOP / 2], rgba=rgba)
    for o in scene.objects.values():
        kind = cat.object_kinds[o.kind]
        x, y = scene.places[o.at].pos
        body = wb.add_body(name=o.name, pos=[x, y, PAD_TOP + kind.half_height + 0.001])
        body.add_freejoint(name=f"{o.name}_free")
        object_geom(body, kind, o.mass_kg, _KIND_RGBA.get(o.kind, [0.7, 0.7, 0.7, 1]))
    return spec

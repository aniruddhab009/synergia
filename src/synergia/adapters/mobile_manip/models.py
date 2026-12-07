"""Load real robot models (MuJoCo Menagerie) and assemble base + arm + gripper with MjSpec."""
from __future__ import annotations

import os
import warnings
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import mujoco
import yaml

from synergia import CONFIG_DIR, REPO_ROOT

# Menagerie files set solver options that the parent model overrides; the notice is expected.
warnings.filterwarnings("ignore", message=".*Attach conflict.*")


def menagerie_dir() -> Path:
    d = Path(os.environ.get("SYNERGIA_MENAGERIE", REPO_ROOT / "third_party" / "menagerie"))
    if not (d / "stanford_tidybot").exists():
        raise FileNotFoundError(f"robot models not found in {d}; run: python scripts/fetch_menagerie.py")
    return d


@dataclass(frozen=True)
class RobotModel:
    key: str
    label: str
    arm_file: str
    arm_root: str
    gripper_mount: dict | None
    arm_joints: tuple[str, ...]
    arm_actuators: tuple[str, ...]
    gripper: dict
    tcp: dict
    grasp_body: str
    approach_axis: str
    home: tuple[float, ...]
    standoff: float


@lru_cache
def _config() -> dict:
    return yaml.safe_load((CONFIG_DIR / "robots.yaml").read_text(encoding="utf-8"))


def robot_model(key: str) -> RobotModel:
    c = _config()["models"][key]
    return RobotModel(key, c["label"], c["arm"]["file"], c["arm"]["root"], c.get("gripper_mount"),
                      tuple(c["arm_joints"]), tuple(c["arm_actuators"]), dict(c["gripper"]), dict(c["tcp"]),
                      c["grasp_body"], c["approach_axis"], tuple(c["home"]), float(c["standoff"]))


def base_config() -> dict:
    return _config()["base"]


def harmonise(spec: mujoco.MjSpec) -> mujoco.MjSpec:
    """Use the same solver options as every Menagerie file, so attaching raises no conflict."""
    spec.option.integrator = mujoco.mjtIntegrator.mjINT_IMPLICITFAST
    spec.option.cone = mujoco.mjtCone.mjCONE_ELLIPTIC
    spec.option.impratio = 10
    return spec


def _load(rel: str) -> mujoco.MjSpec:
    spec = mujoco.MjSpec.from_file(str(menagerie_dir() / rel))
    for k in list(spec.keys):                    # keyframes clash when several robots are attached
        spec.delete(k)
    return harmonise(spec)


def arm_spec(rm: RobotModel) -> mujoco.MjSpec:
    """Arm (+ gripper) as one spec whose root body is the arm base. Prefix of gripper: 'grip/'."""
    arm = _load(rm.arm_file)
    if rm.gripper_mount:
        grip = _load(rm.gripper_mount["file"])
        arm.site(rm.gripper_mount["site"]).attach_body(grip.worldbody.first_body(), "grip/", "")
    if "add_site" in rm.tcp:
        s = rm.tcp["add_site"]
        arm.body(s["body"]).add_site(name="tcp", pos=s["pos"], size=[0.005, 0, 0], group=5)
    return arm


def tcp_site_name(rm: RobotModel) -> str:
    return "tcp" if "add_site" in rm.tcp else rm.tcp["site"]


def mobile_spec(rm: RobotModel, color=None) -> mujoco.MjSpec:
    """TidyBot base with the arm mounted on its arm plate. Base geoms do not collide."""
    b = base_config()
    base = _load(b["file"])
    for g in base.geoms:
        g.contype, g.conaffinity = 0, 0
    if color is not None:                       # colour stripe so robots are told apart in the viewer
        base.body(b["root"]).add_geom(type=mujoco.mjtGeom.mjGEOM_CYLINDER, size=[0.05, 0.004, 0],
                                      pos=[0, 0, 0.345], rgba=color, contype=0, conaffinity=0)
    frame = base.body(b["root"]).add_frame(pos=b["mount"])
    frame.attach_body(arm_spec(rm).body(rm.arm_root), "arm/", "")
    return base


def ik_spec(rm: RobotModel) -> mujoco.MjSpec:
    """The arm alone, fixed at the mount pose of a base sitting at the origin: used for IK."""
    spec = harmonise(mujoco.MjSpec())
    frame = spec.worldbody.add_frame(pos=base_config()["mount"])
    frame.attach_body(arm_spec(rm).body(rm.arm_root), "arm/", "")
    return spec

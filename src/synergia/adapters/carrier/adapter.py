"""Reference robot 1: the carrier.

A planar base (slide x, slide y) carrying a lift (slide z) with a gripper pad. All three axes
use position actuators whose set-points are rate-limited to the profile's speed. Grasping is a
weld equality switched on at the current relative pose (verified: no jump). Robot geoms do not
collide: the carrier is an abstraction of a mobile manipulator, documented as such.
"""
from __future__ import annotations

import math

import mujoco
import numpy as np

from synergia.allocation.costs import eligibility, estimate
from synergia.catalogue import Catalogue, RobotProfile
from synergia.colors import robot_rgba
from synergia.contracts import Eligibility, Estimate, RobotManifest, SkillState, SkillStatus, Task
from synergia.scene import Scene
from synergia.scene.builder import PAD_TOP

LIFT_HEIGHT = 0.5          # lift body origin above the base (m); gripper z = LIFT_HEIGHT + q_z
TRAVEL_Q = 0.0             # lift joint value while driving
GRIP_HALF = 0.01           # half thickness of the gripper pad
Z_SPEED = 0.25             # m/s
XY_TOL, Z_TOL = 0.01, 0.004
PHASE_TIMEOUT = 60.0       # s



def _rel_pose(d, b1, b2):
    """Pose of body b2 in body b1's frame."""
    q1inv = np.zeros(4)
    mujoco.mju_negQuat(q1inv, d.xquat[b1])
    relpos = np.zeros(3)
    mujoco.mju_rotVecQuat(relpos, d.xpos[b2] - d.xpos[b1], q1inv)
    relquat = np.zeros(4)
    mujoco.mju_mulQuat(relquat, q1inv, d.xquat[b2])
    return relpos, relquat


class CarrierAdapter:

    def __init__(self, name: str, profile: RobotProfile, scene: Scene, cat: Catalogue):
        self.name, self.profile, self.scene, self.cat = name, profile, scene, cat
        self.origin = tuple(scene.robots[name].pos)
        self.color = robot_rgba(name, scene.robots)
        self._task: Task | None = None
        self._phases: list[str] = []
        self._phase_t0 = 0.0
        self._state = SkillState.IDLE
        self._reason = ""
        self._held: str | None = None
        self.energy_J = 0.0

    # ------------------------------------------------------------------ contract: static
    def manifest(self) -> RobotManifest:
        p = self.profile
        return RobotManifest(self.name, p.name, p.payload_kg, p.grippers, True, p.speed_mps, p.mass_kg)

    def build(self, spec: mujoco.MjSpec, name: str | None = None, pose=None) -> None:
        name = name or self.name
        x0, y0 = pose or self.origin
        m_r = self.profile.mass_kg
        base = spec.worldbody.add_body(name=name, pos=[x0, y0, 0.0])
        for axis, nm in (([1, 0, 0], "x"), ([0, 1, 0], "y")):
            base.add_joint(name=f"{name}_{nm}", type=mujoco.mjtJoint.mjJNT_SLIDE, axis=axis,
                           range=[-6, 6], limited=mujoco.mjtLimited.mjLIMITED_TRUE)
        base.add_geom(type=mujoco.mjtGeom.mjGEOM_BOX, size=[0.16, 0.16, 0.03], pos=[0, 0, LIFT_HEIGHT + 0.08],
                      mass=m_r, rgba=self.color, contype=0, conaffinity=0)
        base.add_geom(type=mujoco.mjtGeom.mjGEOM_CYLINDER, size=[0.012, 0.06, 0], pos=[0, 0, LIFT_HEIGHT + 0.02],
                      mass=0.1, rgba=[0.3, 0.3, 0.3, 1], contype=0, conaffinity=0)
        lift = base.add_body(name=f"{name}_lift", pos=[0, 0, LIFT_HEIGHT], gravcomp=1)
        lift.add_joint(name=f"{name}_z", type=mujoco.mjtJoint.mjJNT_SLIDE, axis=[0, 0, 1],
                       range=[-LIFT_HEIGHT + 0.02, 0.05], limited=mujoco.mjtLimited.mjLIMITED_TRUE)
        lift.add_geom(type=mujoco.mjtGeom.mjGEOM_CYLINDER, size=[0.01, 0.03, 0], pos=[0, 0, 0.03],
                      mass=0.5, rgba=[0.3, 0.3, 0.3, 1], contype=0, conaffinity=0)
        grip = lift.add_body(name=f"{name}_grip", pos=[0, 0, 0], gravcomp=1)
        grip.add_geom(type=mujoco.mjtGeom.mjGEOM_BOX, size=[0.04, 0.04, GRIP_HALF], mass=0.2,
                      rgba=[0.15, 0.15, 0.15, 1], contype=0, conaffinity=0)

        m_xy = m_r + 1.0
        kp_xy = 400.0 * m_xy
        kp_z = 10000.0
        m_z = 0.7 + self.profile.payload_kg
        gains = {"x": (kp_xy, 2 * math.sqrt(kp_xy * m_xy), 20 * m_xy),
                 "y": (kp_xy, 2 * math.sqrt(kp_xy * m_xy), 20 * m_xy),
                 "z": (kp_z, 2 * math.sqrt(kp_z * m_z), 30 + 30 * self.profile.payload_kg)}
        for ax, (kp, kv, fmax) in gains.items():
            act = spec.add_actuator(name=f"{name}_{ax}_act", target=f"{name}_{ax}",
                                    trntype=mujoco.mjtTrn.mjTRN_JOINT)
            act.set_to_position(kp=kp, kv=kv)
            act.forcerange = [-fmax, fmax]
            act.forcelimited = mujoco.mjtLimited.mjLIMITED_TRUE
        for obj in sorted(self.scene.objects):
            eq = spec.add_equality(type=mujoco.mjtEq.mjEQ_WELD, name=f"{name}__{obj}",
                                   name1=f"{name}_grip", name2=obj, objtype=mujoco.mjtObj.mjOBJ_BODY)
            eq.active = False
            eq.solref = [0.01, 1.0]

    def bind(self, world) -> None:
        m = world.model
        n = self.name
        self._act = {ax: m.actuator(f"{n}_{ax}_act").id for ax in "xyz"}
        self._qadr = {ax: m.jnt_qposadr[m.joint(f"{n}_{ax}").id] for ax in "xyz"}
        self._vadr = {ax: m.jnt_dofadr[m.joint(f"{n}_{ax}").id] for ax in "xyz"}
        self._grip = m.body(f"{n}_grip").id
        self._eq = {obj: m.eq(f"{n}__{obj}").id for obj in self.scene.objects}
        self._target = {"x": 0.0, "y": 0.0, "z": TRAVEL_Q}
        self._goal = dict(self._target)
        for ax in "xyz":
            world.data.ctrl[self._act[ax]] = self._target[ax]

    # ------------------------------------------------------------------ contract: decisions
    def check(self, task: Task) -> Eligibility:
        return eligibility(self.profile, task)

    def position(self, world=None) -> tuple[float, float]:
        if world is None:
            return self.origin
        q = world.data.qpos
        return (self.origin[0] + float(q[self._qadr["x"]]), self.origin[1] + float(q[self._qadr["y"]]))

    def estimate(self, task: Task, state=None) -> Estimate:
        start = self.position(state)
        return estimate(self.profile, start, task, self.scene, self.cat)

    # ------------------------------------------------------------------ contract: execution
    def start(self, task: Task, world) -> None:
        if self._state == SkillState.RUNNING:
            raise RuntimeError(f"{self.name} is busy with {self._task.id}")
        self._task = task
        self._phases = ["approach", "descend", "grasp", "lift", "carry", "lower", "release", "retract"]
        self._state, self._reason = SkillState.RUNNING, ""
        self._enter(world)

    def step(self, world) -> None:
        d = world.data
        dt = world.control_dt
        # energy: positive mechanical work done by this robot's actuators
        for ax in "xyz":
            self.energy_J += max(0.0, float(d.actuator_force[self._act[ax]] * d.qvel[self._vadr[ax]])) * dt
        if self._state != SkillState.RUNNING:
            self._drive(world)
            return
        phase = self._phases[0]
        if phase in ("grasp", "release"):
            if world.time - self._phase_t0 >= 0.15:
                self._advance(world)
        elif self._arrived(world):
            self._advance(world)
        elif world.time - self._phase_t0 > PHASE_TIMEOUT:
            self._fail(world, f"timeout in phase {phase}")
        self._drive(world)

    def status(self) -> SkillStatus:
        phase = self._phases[0] if self._phases and self._state == SkillState.RUNNING else ""
        return SkillStatus(self._state, self._task.id if self._task else None, phase, self._reason)

    def stop(self, world=None, reason: str = "") -> None:
        """Cancel the current skill. With the world, also drop any held object and report the
        task as failed with `reason`."""
        if world is not None and self._state == SkillState.RUNNING:
            self._fail(world, reason or "stopped")
            return
        self._state = SkillState.IDLE
        self._phases = []

    def reset_status(self) -> None:
        """Acknowledge a DONE/FAILED result so the robot can take the next task."""
        if self._state != SkillState.RUNNING:
            self._state, self._task = SkillState.IDLE, None

    def go_home(self, world) -> None:
        """Drive back to the dock (start pose), lift raised, ready for the next mission."""
        if self._state == SkillState.RUNNING:
            return
        self._set_goal(x=0.0, y=0.0, z=TRAVEL_Q)

    def at_home(self, world) -> bool:
        return self._goal["x"] == 0.0 and self._goal["y"] == 0.0 and self._arrived(world)

    def drop_point(self, place: str, obj: str) -> tuple[float, float]:
        """Slots: the centre. Bins: a fixed spot per object on a ring, so objects (and robots
        delivering at the same time) never aim at the same point."""
        p = self.scene.places[place]
        if p.kind == "slot":
            return p.pos
        names = sorted(self.scene.objects)
        if len(names) == 1:
            return p.pos
        ang = 2 * math.pi * names.index(obj) / len(names)
        r = 0.5 * p.radius
        return (p.pos[0] + r * math.cos(ang), p.pos[1] + r * math.sin(ang))

    # ------------------------------------------------------------------ internals
    def _enter(self, world) -> None:
        self._phase_t0 = world.time
        phase, t, d = self._phases[0], self._task, world.data
        obj_body = world.model.body(t.object).id
        if phase == "approach":
            ox, oy = d.xpos[obj_body][:2]
            self._set_goal(x=ox - self.origin[0], y=oy - self.origin[1], z=TRAVEL_Q)
        elif phase == "descend":
            kind = self.cat.object_kinds[self.scene.objects[t.object].kind]
            top = d.xpos[obj_body][2] + kind.half_height
            self._set_goal(z=top + GRIP_HALF + 0.002 - LIFT_HEIGHT)
        elif phase == "grasp":
            eq = self._eq[t.object]
            relpos, relquat = _rel_pose(d, self._grip, obj_body)
            world.model.eq_data[eq, 0:3] = 0.0
            world.model.eq_data[eq, 3:6] = relpos
            world.model.eq_data[eq, 6:10] = relquat
            d.eq_active[eq] = 1
            self._held = t.object
            self._grip_dz = float(d.xpos[self._grip][2] - d.xpos[obj_body][2])
        elif phase in ("lift", "retract"):
            self._set_goal(z=TRAVEL_Q)
        elif phase == "carry":
            px, py = self.drop_point(t.dst, t.object)
            self._set_goal(x=px - self.origin[0], y=py - self.origin[1])
        elif phase == "lower":
            kind = self.cat.object_kinds[self.scene.objects[t.object].kind]
            obj_z = PAD_TOP + kind.half_height + 0.004
            self._set_goal(z=obj_z + self._grip_dz - LIFT_HEIGHT)
        elif phase == "release":
            d.eq_active[self._eq[t.object]] = 0
            self._held = None

    def _advance(self, world) -> None:
        self._phases.pop(0)
        if not self._phases:
            self._state = SkillState.DONE
            return
        self._enter(world)

    def _fail(self, world, reason: str) -> None:
        if self._held is not None:
            world.data.eq_active[self._eq[self._held]] = 0
            self._held = None
        self._state, self._reason, self._phases = SkillState.FAILED, reason, []

    def _set_goal(self, **kw) -> None:
        self._goal.update(kw)

    def _drive(self, world) -> None:
        """Move set-points toward the goal at the profile speed (xy) and Z_SPEED (z)."""
        dt = world.control_dt
        dx, dy = self._goal["x"] - self._target["x"], self._goal["y"] - self._target["y"]
        dist = math.hypot(dx, dy)
        step = self.profile.speed_mps * dt
        if dist <= step:
            self._target["x"], self._target["y"] = self._goal["x"], self._goal["y"]
        else:
            self._target["x"] += dx / dist * step
            self._target["y"] += dy / dist * step
        dz = self._goal["z"] - self._target["z"]
        self._target["z"] += max(-Z_SPEED * dt, min(Z_SPEED * dt, dz))
        for ax in "xyz":
            world.data.ctrl[self._act[ax]] = self._target[ax]

    def _arrived(self, world) -> bool:
        q, v = world.data.qpos, world.data.qvel
        if any(abs(self._target[a] - self._goal[a]) > 1e-9 for a in "xyz"):
            return False
        xy_err = math.hypot(q[self._qadr["x"]] - self._goal["x"], q[self._qadr["y"]] - self._goal["y"])
        z_err = abs(q[self._qadr["z"]] - self._goal["z"])
        speed = abs(v[self._vadr["x"]]) + abs(v[self._vadr["y"]]) + abs(v[self._vadr["z"]])
        return xy_err < XY_TOL and z_err < Z_TOL and speed < 0.05

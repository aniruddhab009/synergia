"""Reference robot family 2: real mobile manipulators.

A Stanford TidyBot holonomic base (x, y, yaw position actuators) carrying a real arm and gripper
from MuJoCo Menagerie (ViperX 300 S, Franka Panda, Kinova Gen3, UR5e, UR10e). Arm motions are
joint-space moves between IK way-points computed with mink. The fingers close on the object; a
weld then holds it ("grasp assist") so the experiments measure allocation, not grip slip. This
assist is a documented simplification.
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

from .ik import ArmIK
from .models import RobotModel, mobile_spec, robot_model

JOINT_SPEED = 1.2          # rad/s for arm moves
YAW_SPEED = 1.2            # rad/s for the base
HOVER = 0.14               # m above the grasp / place point
PHASE_TIMEOUT = 40.0
BACKOFF = 0.6              # m the base reverses after placing, to free the place
WAIT_MAX = 15.0            # s a drive waits for a clear route before it also tries wider detours


def _wrap(a: float) -> float:
    return (a + math.pi) % (2 * math.pi) - math.pi


def _rel_pose(d, b1, b2):
    q1inv = np.zeros(4)
    mujoco.mju_negQuat(q1inv, d.xquat[b1])
    relpos = np.zeros(3)
    mujoco.mju_rotVecQuat(relpos, d.xpos[b2] - d.xpos[b1], q1inv)
    relquat = np.zeros(4)
    mujoco.mju_mulQuat(relquat, q1inv, d.xquat[b2])
    return relpos, relquat


class MobileManipulatorAdapter:

    def __init__(self, name: str, profile: RobotProfile, scene: Scene, cat: Catalogue):
        self.name, self.profile, self.scene, self.cat = name, profile, scene, cat
        self.rm: RobotModel = robot_model(profile.model)
        self.origin = tuple(scene.robots[name].pos)
        self.color = robot_rgba(name, scene.robots)
        self.ik = ArmIK(self.rm)
        self._task: Task | None = None
        self._phases: list[tuple] = []
        self._state, self._reason = SkillState.IDLE, ""
        self._held: str | None = None
        self.energy_J = 0.0
        self._drive_target = None          # ((x, y) world, yaw) of the drive in progress
        self._route: list | None = None    # remaining waypoints once the traffic check cleared the drive
        self._wait_t0 = 0.0
        self._retreat = False              # the current route only makes room for another robot
        self._homing = False

    # ------------------------------------------------------------------ contract: static
    def manifest(self) -> RobotManifest:
        p = self.profile
        return RobotManifest(self.name, p.name, p.payload_kg, p.grippers, True, p.speed_mps, p.mass_kg)

    @property
    def label(self) -> str:
        return self.rm.label

    def build(self, spec: mujoco.MjSpec, name: str | None = None, pose=None) -> None:
        name = name or self.name
        x0, y0 = pose or self.origin
        frame = spec.worldbody.add_frame(pos=[x0, y0, 0.0])
        frame.attach_body(mobile_spec(self.rm, self.color).body("base_link"), f"{name}/", "")
        for obj in sorted(self.scene.objects):
            eq = spec.add_equality(type=mujoco.mjtEq.mjEQ_WELD, name=f"{name}__{obj}",
                                   name1=f"{name}/arm/{self.rm.grasp_body}", name2=obj,
                                   objtype=mujoco.mjtObj.mjOBJ_BODY)
            eq.active = False
            eq.solref = [0.01, 1.0]

    def bind(self, world) -> None:
        m, n = world.model, self.name
        self._base_act = [m.actuator(f"{n}/joint_{a}").id for a in ("x", "y", "th")]
        self._base_q = [m.jnt_qposadr[m.joint(f"{n}/joint_{a}").id] for a in ("x", "y", "th")]
        self._arm_act = [m.actuator(f"{n}/arm/{a}").id for a in self.rm.arm_actuators]
        self._arm_q = [m.jnt_qposadr[m.joint(f"{n}/arm/{j}").id] for j in self.rm.arm_joints]
        self._grip_act = m.actuator(f"{n}/arm/{self.rm.gripper['actuator']}").id
        self._grasp_body = m.body(f"{n}/arm/{self.rm.grasp_body}").id
        from .models import tcp_site_name
        self._tcp = m.site(f"{n}/arm/{tcp_site_name(self.rm)}").id
        self._eq = {o: m.eq(f"{n}__{o}").id for o in self.scene.objects}
        self._dofs = [m.jnt_dofadr[m.actuator_trnid[a, 0]] for a in self._base_act + self._arm_act
                      if m.actuator_trntype[a] == mujoco.mjtTrn.mjTRN_JOINT]
        self._acts = self._base_act + self._arm_act + [self._grip_act]
        d = world.data
        for i, qa in enumerate(self._arm_q):
            d.qpos[qa] = self.rm.home[i]
        self._base_target = [0.0, 0.0, 0.0]
        self._base_goal = list(self._base_target)
        self._arm_from = np.array(self.rm.home, float)
        self._arm_to = self._arm_from.copy()
        self._arm_t0, self._arm_T = 0.0, 0.0
        self._grip = self.rm.gripper["open"]
        self._apply(world)

    # ------------------------------------------------------------------ contract: decisions
    def check(self, task: Task) -> Eligibility:
        return eligibility(self.profile, task)

    def position(self, world=None) -> tuple[float, float]:
        if world is None:
            return self.origin
        q = world.data.qpos
        return (self.origin[0] + float(q[self._base_q[0]]), self.origin[1] + float(q[self._base_q[1]]))

    def estimate(self, task: Task, state=None) -> Estimate:
        return estimate(self.profile, self.position(state), task, self.scene, self.cat)

    # ------------------------------------------------------------------ contract: execution
    def start(self, task: Task, world) -> None:
        if self._state == SkillState.RUNNING:
            raise RuntimeError(f"{self.name} is busy")
        if self._homing or self._drive_target is not None:      # a new task overrides going home
            self._end_drive(world)
            self._homing = False
            self._base_goal = list(self._base_target)
        self._task, self._state, self._reason = task, SkillState.RUNNING, ""
        self._phases = [("reserve", "src"), ("drive", "src"), ("arm", "above_src"), ("arm", "at_src"),
                        ("close",), ("arm", "above_src"), ("release", "src"),
                        ("reserve", "dst"), ("drive", "dst"), ("arm", "above_dst"), ("arm", "at_dst"),
                        ("open",), ("arm", "above_dst"), ("arm", "home"), ("backoff",), ("release", "dst")]
        self._enter(world)

    def step(self, world) -> None:
        d, dt = world.data, world.control_dt
        # energy: positive mechanical work of this robot's joint actuators (motors do not recover
        # braking work, and the stiff base servos' self-braking is not useful work)
        for a in self._acts:
            if world.model.actuator_trntype[a] == mujoco.mjtTrn.mjTRN_JOINT:
                dof = world.model.jnt_dofadr[world.model.actuator_trnid[a, 0]]
                self.energy_J += max(0.0, float(d.actuator_force[a] * d.qvel[dof])) * dt
        if self._state == SkillState.RUNNING:
            if self._phases[0][0] == "drive":
                self._try_route(world)
            if self._phase_done(world):
                self._advance(world)
            elif world.time - self._t0 > PHASE_TIMEOUT and self._phases[0][0] != "reserve":
                if self._phases[0][0] == "drive" and self._route is None:
                    who = ", ".join(world.blocked.get(self.name, [])) or "another robot"
                    self._fail(world, f"no collision-free route for {PHASE_TIMEOUT:.0f} s (blocked by {who}); "
                                      "it did not drive through")
                else:
                    self._fail(world, f"timeout in phase {self._phases[0]}")
        elif self._homing:
            self._try_route(world)
            if self._route_step(world):
                self._homing = False
        self._drive(world)
        self._apply(world)

    def status(self) -> SkillStatus:
        running = self._state == SkillState.RUNNING and self._phases
        phase = "_".join(map(str, self._phases[0])) if running else ""
        return SkillStatus(self._state, self._task.id if self._task else None, phase, self._reason)

    def stop(self, world=None, reason: str = "") -> None:
        """Cancel the current skill. With the world, also drop any held object and release the
        robot's place reservations and route, and report the task as failed with `reason`."""
        if world is not None and self._state == SkillState.RUNNING:
            self._fail(world, reason or "stopped")
            return
        self._state, self._phases = SkillState.IDLE, []

    def reset_status(self) -> None:
        if self._state != SkillState.RUNNING:
            self._state, self._task = SkillState.IDLE, None

    # ------------------------------------------------------------------ between missions
    def go_home(self, world) -> None:
        """Drive back to the dock (start pose) with the arm at home, ready for the next mission."""
        if self._state == SkillState.RUNNING:
            return
        cur = self._base_target[2]
        self._homing = True
        self._begin_drive(world, self.origin, cur + _wrap(0.0 - cur))
        self._move_arm(world, np.array(self.rm.home, float))
        self._grip = self.rm.gripper["open"]

    def yield_to(self, world) -> None:
        """Another robot needs the space: an idle robot steps back to its dock."""
        if self._state != SkillState.RUNNING and not self._homing and                 math.dist(self.position(world), self.origin) > 0.05:
            self.go_home(world)

    def at_home(self, world) -> bool:
        q = world.data.qpos
        err = math.hypot(q[self._base_q[0]], q[self._base_q[1]])
        yaw = abs(_wrap(q[self._base_q[2]]))
        return (not self._homing and self._base_target == self._base_goal and err < 0.02 and yaw < 0.03
                and world.time - self._arm_t0 >= self._arm_T)

    # ------------------------------------------------------------------ geometry helpers
    def drop_point(self, place: str, obj: str) -> tuple[float, float]:
        p = self.scene.places[place]
        names = sorted(self.scene.objects)
        if p.kind == "slot" or len(names) == 1:
            return p.pos
        ang = 2 * math.pi * names.index(obj) / len(names)
        return (p.pos[0] + 0.5 * p.radius * math.cos(ang), p.pos[1] + 0.5 * p.radius * math.sin(ang))

    def _base_pose(self, world):
        q = world.data.qpos
        return (self.origin[0] + q[self._base_q[0]], self.origin[1] + q[self._base_q[1]], q[self._base_q[2]])

    def _target_xy(self, world, which: str):
        t = self._task
        if which == "src":
            return tuple(world.data.xpos[world.model.body(t.object).id][:2])
        return self.drop_point(t.dst, t.object)

    def _half(self) -> float:
        return self.cat.object_kinds[self.scene.objects[self._task.object].kind].half_height

    # ------------------------------------------------------------------ phase machine
    def _enter(self, world) -> None:
        self._t0 = world.time
        ph = self._phases[0]
        d = world.data
        if ph[0] == "backoff":                  # clear the place before releasing it
            bx, by, th = self._base_pose(world)
            self._base_goal = [bx - BACKOFF * math.cos(th) - self.origin[0],
                               by - BACKOFF * math.sin(th) - self.origin[1], self._base_target[2]]
        elif ph[0] == "drive":
            tx, ty = self._target_xy(world, ph[1])
            bx, by, _ = self._base_pose(world)
            ang = math.atan2(ty - by, tx - bx)
            sx, sy = tx - self.rm.standoff * math.cos(ang), ty - self.rm.standoff * math.sin(ang)
            cur = self._base_target[2]
            self._begin_drive(world, (sx, sy), cur + _wrap(ang - cur))
        elif ph[0] == "arm":
            if ph[1] == "home":
                self._move_arm(world, np.array(self.rm.home, float))
                return
            src = ph[1].endswith("src")
            tx, ty = self._target_xy(world, "src" if src else "dst")
            if not src and self._held is not None:
                # aim the object, not the fingertips: remove the object's offset in the hand
                ob = world.model.body(self._held).id
                tx -= float(d.xpos[ob][0] - d.site_xpos[self._tcp][0])
                ty -= float(d.xpos[ob][1] - d.site_xpos[self._tcp][1])
            if src:
                z = float(d.xpos[world.model.body(self._task.object).id][2])
            else:
                z = PAD_TOP + self._half() + 0.006
            z += 0.004 if not src else 0.0
            if ph[1].startswith("above"):
                z += HOVER
            bx, by, th = self._base_pose(world)
            dx, dy = tx - bx, ty - by
            xb = math.cos(th) * dx + math.sin(th) * dy           # target in the base frame
            yb = -math.sin(th) * dx + math.cos(th) * dy
            q, err = self.ik.solve([xb, yb, z], math.atan2(yb, xb), seed=self._arm_to)
            if err > 0.02:
                self._fail(world, f"cannot reach {ph[1]} (IK error {err * 100:.1f} cm)")
                return
            self._move_arm(world, q)
        elif ph[0] == "close":
            self._grip = self.rm.gripper["closed"]
        elif ph[0] == "open":
            if self._held is not None:
                d.eq_active[self._eq[self._held]] = 0
                self._held = None
            self._grip = self.rm.gripper["open"]

    def _phase_done(self, world) -> bool:
        ph, el = self._phases[0], world.time - self._t0
        if ph[0] == "drive":
            return self._route_step(world)
        if ph[0] == "backoff":
            q = world.data.qpos
            err = math.hypot(q[self._base_q[0]] - self._base_goal[0], q[self._base_q[1]] - self._base_goal[1])
            yaw = abs(_wrap(q[self._base_q[2]] - self._base_goal[2]))
            return self._base_target == self._base_goal and err < 0.01 and yaw < 0.02
        if ph[0] == "arm":
            if el < self._arm_T:
                return False
            q = world.data.qpos[self._arm_q]
            return float(np.max(np.abs(q - self._arm_to))) < 0.03 or el > self._arm_T + 1.5
        if ph[0] == "close":
            if el >= 0.8 and self._held is None:
                self._attach(world)
            return el >= 0.9
        if ph[0] == "open":
            return el >= 1.0
        if ph[0] == "reserve":
            return world.reserve(self._place(ph[1]), self.name)
        if ph[0] == "release":
            world.release(self._place(ph[1]), self.name)
            return True
        return True

    def _place(self, which: str) -> str:
        return self._task.src if which == "src" else self._task.dst

    def _attach(self, world) -> None:
        d, m, obj = world.data, world.model, self._task.object
        ob = m.body(obj).id
        relpos, relquat = _rel_pose(d, self._grasp_body, ob)
        eq = self._eq[obj]
        m.eq_data[eq, 0:3] = 0.0
        m.eq_data[eq, 3:6] = relpos
        m.eq_data[eq, 6:10] = relquat
        d.eq_active[eq] = 1
        self._held = obj

    def _advance(self, world) -> None:
        self._phases.pop(0)
        if not self._phases:
            self._state = SkillState.DONE
            return
        self._enter(world)

    def _fail(self, world, reason: str) -> None:
        self._end_drive(world)
        self._base_goal = list(self._base_target)
        if self._held is not None:
            world.data.eq_active[self._eq[self._held]] = 0
            self._held = None
        if self._task is not None:
            for pl in (self._task.src, self._task.dst):
                world.release(pl, self.name)
        self._state, self._reason, self._phases = SkillState.FAILED, reason, []

    # ------------------------------------------------------------------ drives with traffic rules
    def _begin_drive(self, world, xy, yaw: float) -> None:
        """Hold position until the world clears a route (see World.route), then follow it."""
        world.drive_done(self.name)
        self._drive_target = ((float(xy[0]), float(xy[1])), yaw)
        self._route = None
        self._wait_t0 = world.time
        self._base_goal = list(self._base_target)

    def _try_route(self, world) -> None:
        if self._drive_target is None or self._route is not None:
            return
        xy, _ = self._drive_target
        r = world.route(self.name, xy, patient=world.time - self._wait_t0 > WAIT_MAX)
        if r:
            self._route = list(r)
            self._retreat = self.name in world.retreats  # only making room: plan again once there
            self._t0 = world.time                       # the phase timeout counts driving, not waiting
            self._aim(self._route[0])

    def _aim(self, wp) -> None:
        self._base_goal = [wp[0] - self.origin[0], wp[1] - self.origin[1], self._drive_target[1]]

    def _route_step(self, world) -> bool:
        """True once the final waypoint is reached (position and heading)."""
        if self._route is None:
            return False
        q = world.data.qpos
        err = math.hypot(q[self._base_q[0]] - self._base_goal[0], q[self._base_q[1]] - self._base_goal[1])
        if self._base_target[:2] != self._base_goal[:2]:
            return False
        if len(self._route) > 1:
            if err < 0.05:                              # intermediate waypoint: no need to stop exactly
                self._route.pop(0)
                world.paths[self.name] = list(self._route)
                self._aim(self._route[0])
            return False
        if self._retreat and err < 0.05:
            self._retreat, self._route = False, None    # made room: keep the drive target, ask for a route again
            world.drive_done(self.name)
            self._wait_t0 = world.time
            return False
        yaw = abs(_wrap(q[self._base_q[2]] - self._base_goal[2]))
        if self._base_target == self._base_goal and err < 0.01 and yaw < 0.02:
            self._end_drive(world)
            return True
        return False

    def _end_drive(self, world) -> None:
        world.drive_done(self.name)
        self._drive_target, self._route = None, None

    # ------------------------------------------------------------------ actuation
    def _move_arm(self, world, q_goal) -> None:
        self._arm_from = self._current_arm_cmd(world)
        self._arm_to = np.asarray(q_goal, float)
        self._arm_t0 = world.time
        self._arm_T = max(0.5, float(np.max(np.abs(self._arm_to - self._arm_from))) / JOINT_SPEED)

    def _current_arm_cmd(self, world):
        if self._arm_T <= 0:
            return self._arm_to.copy()
        s = min(1.0, (world.time - self._arm_t0) / self._arm_T)
        s = 0.5 - 0.5 * math.cos(math.pi * s)
        return self._arm_from + (self._arm_to - self._arm_from) * s

    def _drive(self, world) -> None:
        dt = world.control_dt
        g, t = self._base_goal, self._base_target
        dx, dy = g[0] - t[0], g[1] - t[1]
        dist, step = math.hypot(dx, dy), self.profile.speed_mps * dt
        if dist <= step:
            t[0], t[1] = g[0], g[1]
        else:
            t[0] += dx / dist * step
            t[1] += dy / dist * step
        dth, ystep = g[2] - t[2], YAW_SPEED * dt
        t[2] = g[2] if abs(dth) <= ystep else t[2] + math.copysign(ystep, dth)

    def _apply(self, world) -> None:
        d = world.data
        for i, a in enumerate(self._base_act):
            d.ctrl[a] = self._base_target[i]
        s = 1.0 if self._arm_T <= 0 else min(1.0, (world.time - self._arm_t0) / self._arm_T)
        s = 0.5 - 0.5 * math.cos(math.pi * s)                    # smooth start and stop
        q = self._arm_from + (self._arm_to - self._arm_from) * s
        for i, a in enumerate(self._arm_act):
            d.ctrl[a] = q[i]
        d.ctrl[self._grip_act] = self._grip

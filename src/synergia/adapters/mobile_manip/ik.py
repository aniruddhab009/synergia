"""Inverse kinematics for one arm with mink, in the robot's base frame."""
from __future__ import annotations

import math

import mink
import mujoco
import numpy as np

from .models import RobotModel, ik_spec, tcp_site_name

DT = 0.05
MAX_STEP = 0.15          # rad per IK iteration
_AXES = {"x": np.array([1.0, 0, 0]), "y": np.array([0, 1.0, 0]), "z": np.array([0, 0, 1.0])}


def grasp_rotation(approach_axis: str, heading: float) -> np.ndarray:
    """Rotation (base frame) that points the fingers straight down and closes them across the
    heading direction, so the gripper straddles the object as seen from the robot."""
    a = _AXES[approach_axis]
    y = _AXES["y"] if approach_axis != "y" else _AXES["z"]
    local = np.column_stack([a, y, np.cross(a, y)])
    down = np.array([0, 0, -1.0])
    h = np.array([-math.sin(heading), math.cos(heading), 0.0])
    world = np.column_stack([down, h, np.cross(down, h)])
    return world @ local.T


class ArmIK:
    def __init__(self, rm: RobotModel):
        self.rm = rm
        self.model = ik_spec(rm).compile()
        self.cfg = mink.Configuration(self.model)
        self.qadr = [self.model.jnt_qposadr[self.model.joint(f"arm/{j}").id] for j in rm.arm_joints]
        q0 = self.cfg.q.copy()
        q0[self.qadr] = rm.home
        self.cfg.update(q0)
        self.q0 = q0.copy()
        self.tcp_site = self.model.site(f"arm/{tcp_site_name(rm)}").id
        self.arm_bodies = [b for b in range(1, self.model.nbody)]
        self.task = mink.FrameTask(f"arm/{tcp_site_name(rm)}", "site", position_cost=1.0, orientation_cost=0.5)
        self.posture = mink.PostureTask(self.model, cost=1e-3)
        self.posture.set_target(q0)
        self.limits = [mink.ConfigurationLimit(self.model)]

    def solve(self, pos_base, heading: float, seed=None, iters: int = 400, tol: float = 0.01):
        """Joint angles that put the tcp at pos_base (base frame), fingers down. Returns (q, error_m).

        Every attempt starts from the same full configuration (only the arm seed changes), so the
        answer depends on the inputs alone, not on earlier calls. If the first seed ends in a poor
        local minimum (e.g. a joint stuck at its limit), it retries from home and from a few fixed
        perturbations of it, and returns the best result."""
        home = np.asarray(self.rm.home, float)
        rng = np.random.default_rng(0)
        groups = []
        if seed is not None:                    # first the seed and its neighbourhood (same branch)
            sd = np.asarray(seed, float)
            groups.append([sd] + [sd + rng.uniform(-0.3, 0.3, size=sd.shape) for _ in range(3)])
        turned = [home.copy(), home.copy()]     # base joint turned half a turn (arms mounted backwards)
        turned[0][0] += math.pi
        turned[1][0] -= math.pi
        groups.append([home, *turned] + [home + rng.uniform(-0.6, 0.6, size=home.shape) for _ in range(4)])
        ref = groups[0][0]
        best = None                             # fallback: lowest error, whatever the posture
        for group in groups:
            for sd in group:
                q, err = self._solve_from(sd, pos_base, heading, iters)
                upright = self._upright()
                q = self._near(q, ref)
                if best is None or err < best[1]:
                    best = (q, err)
                if err < tol and upright:
                    return q, err
        return best

    def _upright(self) -> bool:
        """Posture check for a top-down grasp: every arm link that is not part of the hand (more than
        15 cm from the tool point) stays above the tool point. This rejects solutions that reach the
        target with the elbow folded down beside or into the robot's own base."""
        d = self.cfg.data
        mujoco.mj_kinematics(self.model, d)
        tcp = d.site_xpos[self.tcp_site]
        for b in self.arm_bodies:
            pos = d.xpos[b]
            if np.linalg.norm(pos - tcp) > 0.15 and pos[2] < tcp[2] + 0.02:
                return False
        return True

    def _near(self, q, ref):
        """Same pose, but each continuous-range joint shifted by whole turns to lie nearest the
        reference, so a joint-space move never makes an unnecessary full revolution."""
        q = np.array(q, float)
        for i, j in enumerate(self.rm.arm_joints):
            lo, hi = self.model.jnt_range[self.model.joint(f"arm/{j}").id]
            limited = self.model.jnt_limited[self.model.joint(f"arm/{j}").id]
            best = q[i]
            for k in (-2, -1, 1, 2):
                c = q[i] + 2 * math.pi * k
                if (not limited or lo <= c <= hi) and abs(c - ref[i]) < abs(best - ref[i]):
                    best = c
            q[i] = best
        return q

    def _solve_from(self, seed, pos_base, heading: float, iters: int):
        q = self.q0.copy()
        q[self.qadr] = seed
        self.cfg.update(q)
        rot = mink.SO3.from_matrix(grasp_rotation(self.rm.approach_axis, heading))
        self.task.set_target(mink.SE3.from_rotation_and_translation(rot, np.asarray(pos_base, float)))
        err = 1.0
        for _ in range(iters):
            v = mink.solve_ik(self.cfg, [self.task, self.posture], DT, solver="daqp", damping=1e-3,
                              limits=self.limits)
            big = float(np.max(np.abs(v))) * DT
            if big > MAX_STEP:                  # small steps: stay on the branch the seed starts on
                v = v * (MAX_STEP / big)
            self.cfg.integrate_inplace(v, DT)
            e = self.task.compute_error(self.cfg)
            err = float(np.linalg.norm(e[:3]))
            if err < 1e-3 and np.linalg.norm(e[3:]) < 2e-2:
                break
        return self.cfg.q[self.qadr].copy(), err

    def tcp_offset(self) -> float:
        """Horizontal reach used for planning: distance base centre -> tcp at the grasp pose."""
        return self.rm.standoff

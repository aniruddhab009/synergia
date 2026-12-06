"""Eligibility and predicted cost of a robot doing a task.

E = c_r * [m_r * d_approach + (m_r + m_obj) * d_carry] + E_manip      (joules)
T = (d_approach + d_carry) / v_r + T_manip                            (seconds)
Returned as integers (mJ, ms) so that every robot computes identical numbers.
c_r and manip_J may be fitted per robot profile (catalogue energy.profiles, see runs.calibrate); without
that, the energy figures are uncalibrated model estimates.
"""
from __future__ import annotations

import math

from synergia.catalogue import Catalogue, RobotProfile
from synergia.contracts import Eligibility, Estimate, Task
from synergia.scene import Scene


def eligibility(profile: RobotProfile, task: Task) -> Eligibility:
    if profile.payload_kg + 1e-9 < task.payload_kg:
        return Eligibility(False, f"payload {profile.payload_kg} kg < required {task.payload_kg} kg "
                                  f"({task.mass_kg} kg x safety factor)")
    if not set(profile.grippers) & set(task.grippers):
        return Eligibility(False, f"gripper {list(profile.grippers)} cannot hold {task.object} "
                                  f"(needs one of {list(task.grippers)})")
    return Eligibility(True)


def _dist(a, b) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def estimate(profile: RobotProfile, start_xy, task: Task, scene: Scene, cat: Catalogue) -> Estimate:
    src = scene.places[task.src].pos
    dst = scene.places[task.dst].pos
    d_app, d_carry = _dist(start_xy, src), _dist(src, dst)
    e = cat.energy
    ce = e.get("profiles", {}).get(profile.name) or e           # fitted per profile (calibrate-energy), if any
    joules = ce["c_r"] * (profile.mass_kg * d_app + (profile.mass_kg + task.mass_kg) * d_carry) + ce["manip_J"]
    seconds = (d_app + d_carry) / profile.speed_mps + e["manip_s"]
    return Estimate(int(round(joules * 1000)), int(round(seconds * 1000)))

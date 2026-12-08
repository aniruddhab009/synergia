"""Independent evaluator: decides goal success from MuJoCo state only (never from agent reports)."""
from __future__ import annotations

import math
from dataclasses import dataclass

import mujoco

from synergia.contracts import Goal
from synergia.scene import Scene
from synergia.scene.builder import PAD_TOP

# Raised whenever a change could turn a verdict: a run comparison admits two runs only when it matches (§10).
EVALUATOR_VERSION = 1
REST_TOL = 0.03           # an object counts as resting if its centre is within 3 cm of rest height


@dataclass(frozen=True)
class Verdict:
    success: bool
    atoms: dict[str, bool]
    details: dict[str, str]

    def to_dict(self) -> dict:
        return {"success": self.success, "atoms": self.atoms, "details": self.details}


def _held(model, data, body_id: int) -> bool:
    for e in range(model.neq):
        if (data.eq_active[e] and model.eq_type[e] == mujoco.mjtEq.mjEQ_WELD
                and body_id in (model.eq_obj1id[e], model.eq_obj2id[e])):
            return True
    return False


def evaluate(goal: Goal, model, data, scene: Scene, half_heights: dict[str, float]) -> Verdict:
    atoms, details = {}, {}
    for a in goal.atoms:
        key = str(a)
        if a.pred == "at":
            o, p = a.args
            bid = model.body(o).id
            x, y, z = data.xpos[bid]
            place = scene.places[p]
            dxy = math.hypot(x - place.pos[0], y - place.pos[1])
            resting = abs(z - (PAD_TOP + half_heights[o])) < REST_TOL
            held = _held(model, data, bid)
            ok = dxy <= place.radius and resting and not held
            atoms[key] = ok
            details[key] = f"{dxy * 100:.1f} cm from {p} centre, z={z:.3f}, held={held}"
        elif a.pred == "free":
            p = scene.places[a.args[0]]
            near = [o for o in scene.objects
                    if math.hypot(*(data.xpos[model.body(o).id][:2] - p.pos)) <= p.radius]
            atoms[key] = not near
            details[key] = "empty" if not near else f"occupied by {near}"
        else:
            atoms[key] = False
            details[key] = f"no evaluator for predicate {a.pred}"
    return Verdict(all(atoms.values()) and bool(atoms), atoms, details)

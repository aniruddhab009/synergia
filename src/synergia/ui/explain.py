"""Plain-language explanations of a bidding round, computed only from what the robots broadcast.

Nothing here decides anything: it re-derives, from the logged bids, why each robot could or could
not take each task, where its cost figure comes from, and how the chosen assignment compares with
every other possible one. The dashboard shows this next to the robots' own certificate.
"""
from __future__ import annotations

import itertools
import math

MAX_ENUMERATE = 200_000          # skip the full ranking when a round has too many combinations


def capability_text(task: dict, robot: dict) -> tuple[bool, str]:
    """Payload and gripper check, as the robot does it (robot = team.json entry)."""
    pay_ok = robot["payload_kg"] + 1e-9 >= task["payload_kg"]
    grip = sorted(set(robot["grippers"]) & set(task["grippers"]))
    pay = f"payload {robot['payload_kg']:g} kg {'≥' if pay_ok else '<'} needed {task['payload_kg']:g} kg"
    gr = (f"gripper {', '.join(grip)} fits" if grip
          else f"gripper {', '.join(robot['grippers'])} cannot hold a {task['object']} "
               f"(needs {' or '.join(task['grippers'])})")
    return pay_ok and bool(grip), f"{pay}; {gr}"


def cost_breakdown(task: dict, robot: dict, at, places: dict, energy: dict) -> dict:
    """Where a feasible bid's numbers come from: E = c_r*[m_r*d_app + (m_r+m_obj)*d_carry] + E_manip."""
    src, dst = places[task["src"]]["pos"], places[task["dst"]]["pos"]
    d_app = math.hypot(at[0] - src[0], at[1] - src[1])
    d_carry = math.hypot(src[0] - dst[0], src[1] - dst[1])
    energy = {**energy, **(energy.get("profiles", {}).get(robot.get("profile")) or {})}
    e = energy["c_r"] * (robot["mass_kg"] * d_app + (robot["mass_kg"] + task["mass_kg"]) * d_carry) + energy["manip_J"]
    t = (d_app + d_carry) / robot["speed_mps"] + energy["manip_s"]
    return {"d_app": d_app, "d_carry": d_carry, "E": e, "T": t,
            "formula": f"{energy['c_r']} × ({robot['mass_kg']:g} kg × {d_app:.2f} m + "
                       f"{robot['mass_kg'] + task['mass_kg']:g} kg × {d_carry:.2f} m) + {energy['manip_J']:g} J "
                       f"= {e:.1f} J"}


def rank_assignments(bids: list[dict], robots: list[str], limit: int = 6,
                     prefer: dict | None = None) -> list[dict] | None:
    """Every possible assignment of ready tasks to idle robots (one task per robot, feasible bids
    only), ranked the way the robots rank them: most tasks, then least total energy, then least total
    time, then robot order (sum of robot indices). Assignments equal on all four are true ties; the
    one in `prefer` (the committed award) is listed first among its ties. Returns the best `limit`,
    or None if there are too many to list."""
    feas = {(b["robot"], b["task"]): b for b in bids if b.get("feasible")}
    tasks = sorted({b["task"] for b in bids})
    robots = sorted(robots)
    idx = {r: i for i, r in enumerate(robots)}
    options = {t: [None] + [r for r in robots if (r, t) in feas] for t in tasks}
    total = 1
    for t in tasks:
        total *= len(options[t])
    if total > MAX_ENUMERATE:
        return None
    out = []
    for combo in itertools.product(*(options[t] for t in tasks)):
        used = [r for r in combo if r is not None]
        if len(used) != len(set(used)):
            continue
        pairs = {t: r for t, r in zip(tasks, combo) if r is not None}
        e = sum(feas[(r, t)]["energy_mJ"] for t, r in pairs.items())
        tm = sum(feas[(r, t)]["time_ms"] for t, r in pairs.items())
        out.append({"assignment": pairs, "tasks": len(pairs), "energy_J": e / 1000, "time_s": tm / 1000,
                    "key": (-len(pairs), e, tm, sum(idx[r] for r in pairs.values()))})
    out.sort(key=lambda x: (x["key"], x["assignment"] != prefer))
    return out[:limit]


def why_winner(rank: list[dict]) -> str:
    if not rank:
        return "No robot could take any of the ready tasks."
    best = rank[0]
    if len(rank) == 1:
        return "Only one assignment was possible."
    ties = [a for a in rank[1:] if a["key"] == best["key"]]
    if ties:
        return (f"It is tied with {len(ties)} other assignment(s) on every criterion (same subtasks, energy, "
                "time and robot order). The robots' shared, deterministic solver picks this one, and every "
                "robot computes the same pick, so they still agree.")
    nxt = rank[1]
    if nxt["tasks"] < best["tasks"]:
        return (f"It starts {best['tasks']} task(s) at once; the next option starts only {nxt['tasks']}, "
                "and starting more tasks always comes first.")
    if nxt["energy_J"] > best["energy_J"]:
        return (f"Same number of tasks, but it needs {nxt['energy_J'] - best['energy_J']:.1f} J less "
                f"predicted energy than the runner-up ({best['energy_J']:.1f} J vs {nxt['energy_J']:.1f} J).")
    if nxt["time_s"] > best["time_s"]:
        return "Same tasks and energy; it is faster in total."
    return "Tied on tasks, energy and time; the fixed robot-name order breaks the tie."


# a robot's skill phases in plain words (the Streamlit dashboard and the web app's live robots)
PHASES = {"reserve_src": "waiting for the pick-up spot", "drive_src": "driving to the object",
          "arm_above_src": "reaching over the object", "arm_at_src": "lowering the gripper", "close": "grasping",
          "release_src": "leaving the pick-up spot", "reserve_dst": "waiting for the drop-off spot",
          "drive_dst": "carrying it to the destination", "arm_above_dst": "reaching over the destination",
          "arm_at_dst": "lowering the object", "open": "letting go", "arm_home": "folding the arm",
          "backoff": "backing away", "release_dst": "finishing up",
          "approach": "driving to the object", "descend": "lowering", "lift": "lifting", "carry": "carrying",
          "place": "placing", "retreat": "backing away"}


def phase_text(phase: str | None) -> str:
    """A robot's internal skill phase in plain words."""
    if not phase:
        return ""
    key = phase.replace(" ", "_")
    return PHASES.get(key, phase.replace("_", " "))

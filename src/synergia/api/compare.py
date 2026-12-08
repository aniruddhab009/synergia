"""Two recorded runs side by side (UI revamp plan v2.1 §10; Workbench §3.1, §3.5–3.6).

A comparison is **controlled** only when every admission field matches except the one intervention the reader
declared, and that one differs. Two runs with nothing changed are a **repeat**. Anything else (a second field
differs, a field was not recorded, the declared change did not happen) is an **exploratory comparison**, and
the fields that stop it from being controlled are listed. Either way two runs illustrate; they are not
evidence, and the view says so.

Completion time is compared only when both runs succeeded. Predicted energy (the allocator's uncalibrated model)
is kept apart from the measured motor work. The first differing award is looked for in the same round of both
runs, over the tasks both runs awarded in it.
"""
from __future__ import annotations

import hashlib
import json
import re
from collections import Counter
from pathlib import Path
from typing import Any

from synergia.scene.model import dock_row

from .views import _jsonl, run_view

# (field in run.json, how the reader knows it), in the order the admission check lists them
ADMISSION: list[tuple[str, str]] = [
    ("scene_hash", "Workspace"),
    ("model_hash", "Compiled model"),
    ("graph_hash", "Task graph"),
    ("goal_hash", "Goal"),
    ("team", "Team"),
    ("shuffle_seed", "Message shuffle seed"),
    ("max_sim_s", "Mission deadline"),
    ("timestep", "Physics timestep"),
    ("control_dt", "Control period"),
    ("catalogue_version", "Catalogue version"),
    ("energy_model", "Energy model"),
    ("evaluator_version", "Evaluator version"),
    ("git_rev", "Code version"),
]
FIELDS = [f for f, _ in ADMISSION]
NOTE = "2 runs: illustration, not evidence"


def _json(p: Path) -> Any:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def show(field: str, v: Any) -> str | None:
    """A recorded value as the admission table prints it (None: not recorded)."""
    if v is None:
        return None
    if field == "team" and isinstance(v, dict):
        return " · ".join(f"{r} {p}" for r, p in sorted(v.items()))
    if field == "energy_model" and isinstance(v, dict):
        return ", ".join(f"{k} {v[k]:g}" if isinstance(v[k], (int, float)) else f"{k} {v[k]}" for k in sorted(v))
    if field in ("max_sim_s", "timestep", "control_dt") and isinstance(v, (int, float)):
        return f"{v:g} s"
    return str(v)


# a team change rewrites the workspace file and the compiled model, which both include the robots
FOLLOW_TEAM = ("scene_hash", "model_hash")
# a new task graph comes from a new instruction, which may also set a new goal
FOLLOW_GRAPH = ("goal_hash",)


def goal_hash(view: dict) -> str | None:
    """The goal the run was judged by, as a hash of its atoms in a canonical order (None: not recorded). The task
    graph alone does not fix it: two instructions can give the same tasks and still differ in what counts as done
    (one also asking for a place to be left empty, say), and the comparison shows goals met and success."""
    goal = (view.get("understanding") or {}).get("goal")
    if not goal:
        return None
    atoms = sorted(json.dumps([a.get("pred"), a.get("args") or []], separators=(",", ":")) for a in goal)
    return hashlib.sha256("\n".join(atoms).encode()).hexdigest()


def _docked(scene: dict) -> bool:
    """The robots are a chosen team, R1..Rn docked in the row the set-up places them in (team_layout)."""
    robots, places = scene.get("robots") or {}, scene.get("places") or {}
    try:
        docks = dock_row([p["pos"] for p in places.values()], len(robots))
    except (KeyError, IndexError, TypeError, ValueError):
        return False
    return (list(robots) == [f"R{i + 1}" for i in range(len(robots))]
            and all(set(r) == {"profile", "pos"} and len(r["pos"]) == 2
                    and all(abs(float(a) - b) < 1e-6 for a, b in zip(r["pos"], d))
                    for r, d in zip(robots.values(), docks)))


def follows_team(scene_a: dict | None, scene_b: dict | None) -> bool:
    """Whether two workspace files differ only as a team change makes them: everything but the robots is the
    same, and the robots either differ in their profiles alone or are each run's team docked in the set-up's
    row. A robot moved anywhere else is a change of its own, which the team does not account for."""
    if not isinstance(scene_a, dict) or not isinstance(scene_b, dict):
        return False
    if {k: v for k, v in scene_a.items() if k != "robots"} != {k: v for k, v in scene_b.items() if k != "robots"}:
        return False
    def unprofiled(scene: dict) -> dict:
        return {r: {k: v for k, v in (spec or {}).items() if k != "profile"}
                for r, spec in (scene.get("robots") or {}).items()}
    return unprofiled(scene_a) == unprofiled(scene_b) or (_docked(scene_a) and _docked(scene_b))


def admission(a: dict, b: dict, intervention: str | None, scene_a: dict | None = None,
              scene_b: dict | None = None) -> tuple[list[dict], str, list[str], str]:
    """The admission table, the kind of comparison, the fields that make it exploratory, and why in words.
    With a declared team change, the workspace and model hashes may differ only when the two workspace files
    differ as the team change makes them (follows_team): then those differences follow from the team alone. With
    a declared change of task graph, the goal may differ with it (both come from the instruction)."""
    rows, blocking = [], []
    same_but_team = intervention == "team" and follows_team(scene_a, scene_b)
    new_graph = intervention == "graph_hash" and None not in (a.get("graph_hash"), b.get("graph_hash")) \
        and a.get("graph_hash") != b.get("graph_hash")
    for field, label in ADMISSION:
        va, vb = a.get(field), b.get(field)
        if va is None or vb is None:
            status = "absent"
        elif va == vb:
            status = "same"
        elif field == intervention:
            status = "intervention"
        elif (same_but_team and field in FOLLOW_TEAM) or (new_graph and field in FOLLOW_GRAPH):
            status = "follows"
        else:
            status = "differs"
        rows.append({"field": field, "label": label, "a": show(field, va), "b": show(field, vb), "status": status})
        if status in ("absent", "differs") or (field == intervention and status == "same"):
            blocking.append(field)
    label = dict(ADMISSION)
    if not blocking:
        if intervention:
            row = next(r for r in rows if r["field"] == intervention)
            follows = [r["field"] for r in rows if r["status"] == "follows"]
            team = [label[f].lower() for f in follows if f in FOLLOW_TEAM]
            after = (f" The {' and the '.join(team)} differ only because they include the team." if team else "")
            if any(f in FOLLOW_GRAPH for f in follows):
                after += " The goal differs with it: both come from the instruction."
            return rows, "controlled", [], (f"One declared change, {label[intervention].lower()}: "
                                             f"{row['a']} → {row['b']}. Everything else the check reads matches."
                                             + after)
        return rows, "repeat", [], "Nothing differs: the same mission, recorded twice under the same conditions."
    words = []
    for f in blocking:
        r = next(x for x in rows if x["field"] == f)
        if r["status"] == "absent":
            which = "either run" if r["a"] is None and r["b"] is None else ("run A" if r["a"] is None else "run B")
            words.append(f"{label[f].lower()} not recorded in {which}")
        elif f == intervention:
            words.append(f"the declared change, {label[f].lower()}, is the same in both")
        else:
            words.append(f"{label[f].lower()} differs")
    text = "; ".join(words)
    text = text[0].upper() + text[1:] + "."
    return rows, "exploratory", blocking, text if intervention else f"No intervention declared. {text}"


def _natural(task: str) -> tuple:
    return tuple(int(p) if p.isdigit() else p for p in re.split(r"(\d+)", task))


def first_award_difference(ra: list[dict], rb: list[dict]) -> tuple[dict | None, int]:
    """The first (round, task) both runs awarded, to different robots; and how many pairs were compared."""
    compared = 0
    for x, y in zip(ra, rb):
        if x.get("round") != y.get("round"):
            break
        aa, ab = x.get("assignment") or {}, y.get("assignment") or {}
        for task in sorted(set(aa) & set(ab), key=_natural):
            compared += 1
            if aa[task] != ab[task]:
                return {"round": x["round"], "task": task, "a_robot": aa[task], "b_robot": ab[task],
                        "a_seq": (x.get("commit") or {}).get("seq"), "b_seq": (y.get("commit") or {}).get("seq")}, \
                    compared
    return None, compared


def facts(run_dir: Path, view: dict) -> dict:
    """What the comparison table shows for one run."""
    result = _json(run_dir / "result.json") or {}
    metrics = view.get("metrics") or {}
    atoms = (view.get("verdict") or {}).get("atoms")
    msgs_path = run_dir / "messages.jsonl"
    messages = signed = None
    if msgs_path.exists():
        lines = _jsonl(msgs_path)                   # an interrupted recording may end in a torn line
        messages = dict(sorted(Counter(m.get("type", "?") for m in lines).items()))
        if lines and all("payload_hex" in m for m in lines):
            by: Counter = Counter()
            for m in lines:
                by[m.get("type", "?")] += len(m["payload_hex"]) // 2
            signed = dict(sorted(by.items()))
    work = metrics.get("measured_energy_J")
    return {
        "id": view["id"], "text": view["text"], "outcome": view["outcome"], "recording": view["recording"]["state"],
        "goal_atoms": len(atoms) if atoms is not None else None,
        "goal_atoms_met": sum(1 for ok in atoms.values() if ok) if atoms is not None else None,
        "rounds": len(view["rounds"]) if view["rounds"] or result else None,
        "messages": messages,
        "message_bytes": signed,
        "sim_time_s": metrics.get("sim_time_s"),
        "predicted_energy_J": metrics.get("predicted_energy_J"),
        "measured_work_J": round(sum(work.values()), 2) if isinstance(work, dict) and work else None,
        "measured_work_by_robot": work if isinstance(work, dict) and work else None,
    }


def compare(dir_a: Path, dir_b: Path, intervention: str | None = None) -> dict:
    run_a, run_b = _json(dir_a / "run.json") or {}, _json(dir_b / "run.json") or {}
    view_a, view_b = run_view(dir_a), run_view(dir_b)
    # the goal is not in run.json: it is read from the recording, as the goal view shows it
    run_a, run_b = {**run_a, "goal_hash": goal_hash(view_a)}, {**run_b, "goal_hash": goal_hash(view_b)}
    rows, kind, blocking, reason = admission(run_a, run_b, intervention, _json(dir_a / "scene.json"),
                                             _json(dir_b / "scene.json"))
    fa, fb = facts(dir_a, view_a), facts(dir_b, view_b)
    both_succeeded = fa["outcome"]["kind"] == "success" and fb["outcome"]["kind"] == "success"
    diff, compared = first_award_difference(view_a["rounds"], view_b["rounds"])
    return {
        "a": fa, "b": fb, "intervention": intervention, "kind": kind, "admission": rows, "mismatched": blocking,
        "reason": reason, "both_succeeded": both_succeeded, "first_award_difference": diff,
        "awards_compared": compared, "note": NOTE,
    }

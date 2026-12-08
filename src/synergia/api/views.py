"""View models of a recorded run, built from its files alone (UI revamp plan v2.1, §3.2 and §6.4).

Everything here reads a run directory and returns plain dicts shaped like the models in `schemas.py`. It
never decides anything: rankings, reasons and titles are re-derived with the dashboard's own helpers
(`synergia.ui.explain`, `synergia.ui.diagrams`), which stay where they are, so Streamlit keeps working without
the `web` extra. What depends on time (which tasks run at a given moment) is left to the browser, which derives
it from the event log at the cursor `seq` (§6.2).

A run may be missing any file: a legacy v0.5 run has no `events.ndjson` (so no `seq`s), a rejected
instruction has no task graph, an interrupted recording has no `result.json`. Each part degrades on its own.
"""
from __future__ import annotations

import functools
import html
import json
import math
import re
from pathlib import Path
from typing import Any

from synergia import REPO_ROOT
from synergia.runs import read_events, recording_info
from synergia.ui.diagrams import edge_reason, obj_name, place_name, plain_reason, waves
from synergia.ui.explain import rank_assignments, why_winner

CRITERIA = ("tasks", "energy", "time", "robot order")
LEGACY_NO_ROBOT = "no robot can do it:"          # only pipeline.py's no-eligible-robot branch writes this prefix

# §6.4: cause -> (outcome kind, title). The reason always comes from the run's own record.
OUTCOMES: dict[str, tuple[str, str]] = {
    "success": ("success", "Goal reached"),
    "goal_not_met": ("failed", "Execution failed"),
    "no_eligible_robot": ("infeasible", "No robot in this team can do it"),
    "unplannable": ("infeasible", "No plan reaches this goal"),
    "partly_unassignable": ("partial", "Partly done"),
    "instruction_rejected": ("not_started", "Instruction not accepted"),
    "provider_failure": ("infra", "The language model could not be reached"),
    "internal_error": ("infra", "System error"),
    "cancelled": ("cancelled", "Cancelled"),
    "needs_confirmation": ("needs_confirmation", "Needs your confirmation"),
}
LEGACY_STATUS = {"SUCCESS": "success", "FAILED": "goal_not_met", "UNPLANNABLE": "unplannable",
                 "PARTIAL": "partly_unassignable", "ERROR": "internal_error", "CANCELLED": "cancelled",
                 "NEEDS_CONFIRMATION": "needs_confirmation"}
NOTHING_MOVED = {"instruction_rejected", "provider_failure", "needs_confirmation"}


def _json(p: Path) -> Any:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _jsonl(p: Path) -> list[dict]:
    try:
        lines = p.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    out = []
    for line in lines:
        try:
            out.append(json.loads(line))
        except ValueError:
            break                                   # a torn last line, as after a hard kill
    return out


# ---------------------------------------------------------------------------------- outcome (§6.4)
def effective_cause(status: str | None, cause: str | None, message: str) -> str | None:
    """The recorded cause, or for a legacy run the one its status and message imply without guessing."""
    if cause:
        return cause
    if status == "REJECTED":
        return "no_eligible_robot" if message.startswith(LEGACY_NO_ROBOT) else None
    return LEGACY_STATUS.get(status or "")


def outcome(result: dict | None, recording: str) -> dict:
    """The mission outcome, one axis; the recording state is the other and is never merged into it."""
    if not result:
        why = ("The recording stopped before the mission ended." if recording == "incomplete"
               else "This run has no result file.")
        return {"kind": "unknown", "cause": None, "title": "Outcome unknown", "reason": why, "nothing_moved": False}
    status, message = result.get("status"), (result.get("message") or "").strip()
    cause = effective_cause(status, result.get("cause"), message)
    if cause is None:
        return {"kind": "rejected", "cause": None, "title": "Rejected: cause not recorded", "reason": message,
                "nothing_moved": False}
    kind, title = OUTCOMES.get(cause, ("unknown", f"Unknown cause: {cause}"))
    reason = message
    if cause == "no_eligible_robot" and message.startswith(LEGACY_NO_ROBOT):
        reason = message[len(LEGACY_NO_ROBOT):].strip()
    elif cause == "goal_not_met":
        v = result.get("verdict") or {}
        failed = [a for a, ok in (v.get("atoms") or {}).items() if not ok]
        if failed:
            reason = f"{failed[0]}: {(v.get('details') or {}).get(failed[0], 'not met')}"
    elif cause == "partly_unassignable" and result.get("unassignable"):
        reason = "; ".join(f"{t}: {why}" for t, why in sorted(result["unassignable"].items()))
    return {"kind": kind, "cause": cause, "title": title, "reason": reason,
            "nothing_moved": cause in NOTHING_MOVED}


# ---------------------------------------------------------------------------------- run summary
def workspace_title(scene_name: str) -> str:
    """The workspace's display title from its config (configs/scenes/<name>.yaml), else the scene name."""
    import yaml
    try:
        cfg = yaml.safe_load((REPO_ROOT / "configs" / "scenes" / f"{scene_name}.yaml").read_text(encoding="utf-8"))
    except (OSError, ValueError, yaml.YAMLError):
        return scene_name
    return (cfg or {}).get("title") or scene_name


def summary(run_dir: Path) -> dict:
    """One row of the run list: cheap, from run.json, result.json and the recording state."""
    info = recording_info(run_dir)
    run = info.run or {}
    result = _json(run_dir / "result.json")
    team = _json(run_dir / "team.json") or run.get("team") or {}
    scene = _json(run_dir / "scene.json") or {}
    metrics = (result or {}).get("metrics") or {}
    return {
        "id": run_dir.name,
        "scene": run.get("scene") or scene.get("name") or "",
        "workspace_title": workspace_title(run.get("scene") or scene.get("name") or ""),
        "text": run.get("text") or "",
        "status": (result or {}).get("status"),
        "outcome": outcome(result, info.state),
        "recording": {"state": info.state, "last_seq": info.last_seq, "has_events": info.has_events,
                      "has_frames": info.has_frames, "has_result": info.has_result},
        "duration_s": metrics.get("sim_time_s"),
        "robots": sorted(team) if isinstance(team, dict) else [],
        "messages": metrics.get("messages"),
    }


# ---------------------------------------------------------------------------------- the full view
def _label(aliases: list | None, name: str) -> str:
    return (aliases or [name.replace("_", " ")])[0]


def goal_sentence(atom: dict, places: dict, objects: dict) -> str:
    a = atom.get("args") or []
    if atom.get("pred") == "at" and len(a) == 2:
        return f"{objects.get(a[0], {}).get('label', a[0])} on {places.get(a[1], {}).get('label', a[1])}"
    if atom.get("pred") == "free" and len(a) == 1:
        return f"{places.get(a[0], {}).get('label', a[0])} empty"
    return f"{atom.get('pred')}({', '.join(a)})"


def atom_text(atom: dict) -> str:
    return f"{atom.get('pred')}({', '.join(atom.get('args') or [])})"


def task_dag_dot(graph: dict, places: dict, objects: dict) -> str:
    """The decomposition as Graphviz DOT in a theme-neutral, class-based form (§8.2): no colours, every node
    and edge carries classes (`task t1`, `start`, `goal`, `dep`), so the browser styles state by class and the
    layout runs once per graph. Rendered with @viz-js/viz."""
    e = html.escape
    rank = "TB" if len(waves(graph)) >= 3 else "LR"
    lines = ["digraph G {", f'rankdir={rank}; bgcolor="transparent"; nodesep=0.35; ranksep=0.5; pad=0.15;',
             # Graphviz sizes boxes with metrics for its base fonts only (an unknown name falls back to Times,
             # narrower than Plex): lay out as Helvetica, the closest it knows; the browser draws Plex (§8.2)
             'node [fontname="Helvetica", fontsize=11, shape=box, style=rounded, margin="0.18,0.07"];',
             'edge [fontname="Helvetica", fontsize=9, arrowsize=0.7];',
             'start [id="start", class="start", shape=circle, width=0.7, fixedsize=true, label="Start"];',
             'goal [id="goal", class="goal", shape=doublecircle, width=0.6, fixedsize=true, label="Goal"];']
    has_pred = {b for _, b in graph["edges"]}
    has_succ = {a for a, _ in graph["edges"]}
    tasks = {t["id"]: t for t in graph["tasks"]}
    for t in graph["tasks"]:
        title = f"{t['id']}  {obj_name(objects, t['object'])}"
        route = f"{place_name(places, t['src'])} → {place_name(places, t['dst'])}"
        lines.append(f'"{t["id"]}" [id="task-{t["id"]}", class="task {t["id"]}", '
                     f'label=<<b>{e(title)}</b><br/>{e(route)}>];')
        if t["id"] not in has_pred:
            lines.append(f'start -> "{t["id"]}" [class="entry"];')
        if t["id"] not in has_succ:
            lines.append(f'"{t["id"]}" -> goal [class="exit"];')
    for a, b in graph["edges"]:
        why = edge_reason(tasks[a], tasks[b], places, objects)
        lines.append(f'"{a}" -> "{b}" [id="dep-{a}-{b}", class="dep {a} {b}", label="{e(why)}"];')
    if not graph["tasks"]:
        lines.append('start -> goal [class="exit"];')
    lines.append("}")
    return "\n".join(lines)


def allocation_dot(rd: dict, tasks: dict, robots: list[dict], places: dict, objects: dict) -> str:
    """One round's bids and award as Graphviz DOT, class-based like `task_dag_dot` (§8.2): robots on the left,
    the round's tasks on the right, an edge per feasible bid labelled with its predicted energy, the awarded
    ones marked `won`. No colours: the browser styles by class (robot colour on the awarded edges, markers for
    greyscale), on screen and in an exported figure alike."""
    e = html.escape
    bids = [b for b in rd.get("bids") or [] if b.get("feasible")]
    award = rd.get("assignment") or {}
    who = {r["id"]: r for r in robots}
    rids = [r for r in rd.get("participants") or [] if r in who] or sorted({b["robot"] for b in rd.get("bids") or []})
    tids = sorted({b["task"] for b in rd.get("bids") or []} | set(award), key=lambda t: (len(t), t))
    lines = ["digraph A {", 'rankdir=LR; bgcolor="transparent"; nodesep=0.22; ranksep=0.95; pad=0.15; newrank=true;',
             # laid out as Helvetica (metrics Graphviz knows), drawn in Plex: see task_dag_dot
             'node [fontname="Helvetica", fontsize=11, shape=box, style=rounded, margin="0.18,0.07"];',
             'edge [fontname="Helvetica", fontsize=10.5, arrowhead=none];',
             "{ rank=same;"]
    for r in rids:
        info = who.get(r, {})
        lift = f"lifts {info['payload_kg']:g} kg" if info.get("payload_kg") is not None else ""
        sub = "".join(f"<br/>{e(x)}" for x in ((info.get("arm") or "").split(" + ")[0], lift) if x)
        lines.append(f'"r_{r}" [id="robot-{r}", class="robot {r}", label=<<b>{e(r)}</b>{sub}>];')
    lines += [f'"r_{a}" -> "r_{b}" [style=invis];' for a, b in zip(rids, rids[1:])]
    lines += ["}", "{ rank=same;"]
    for t in tids:
        td = tasks.get(t) or {}
        name = obj_name(objects, td["object"]) if td.get("object") else ""
        route = f"{place_name(places, td['src'])} → {place_name(places, td['dst'])}" if td.get("src") else ""
        cls = f"task {t}" + (f" awarded {award[t]}" if t in award else " untaken")
        lines.append(f'"t_{t}" [id="alloc-{t}", class="{cls}", label=<<b>{e(t)}</b>  {e(name)}<br/>{e(route)}>];')
    lines += [f'"t_{a}" -> "t_{b}" [style=invis];' for a, b in zip(tids, tids[1:])]
    lines.append("}")
    for b in sorted(bids, key=lambda x: (x["robot"], x["task"])):
        r, t = b["robot"], b["task"]
        won = award.get(t) == r
        j = b.get("energy_J")
        if j is None and b.get("energy_mJ") is not None:
            j = b["energy_mJ"] / 1000
        label = f"{'✓ ' if won else ''}{j:.1f} J" if j is not None else ("✓" if won else "")
        lines.append(f'"r_{r}" -> "t_{t}" [id="bid-{r}-{t}", class="bid {r} {t}{" won" if won else ""}", '
                     f'label="{e(label)}"{", penwidth=2.4" if won else ""}];')
    lines.append("}")
    return "\n".join(lines)


def deciding(committed: dict, runner_up: dict | None) -> dict:
    """The first criterion, in the robots' own order, on which the committed assignment beats the runner-up."""
    if runner_up is None:
        return {"criterion": "only", "committed": None, "runner_up": None}
    for name, a, b in zip(CRITERIA, committed["key"], runner_up["key"]):
        if a != b:
            # keys are (-tasks, energy mJ, time ms, robot order); give tasks, J and s back
            conv = {"tasks": lambda v: -v, "energy": lambda v: v / 1000, "time": lambda v: v / 1000}.get(
                name, lambda v: v)
            return {"criterion": name, "committed": conv(a), "runner_up": conv(b)}
    return {"criterion": "tie", "committed": None, "runner_up": None}


@functools.cache
def _object_kinds() -> dict[str, tuple[str, list[float]]]:
    """Shape and half-extents per object kind, from the catalogue (sizes are not stored in a run)."""
    try:
        from synergia.catalogue import load_catalogue
        return {k: (v.shape, list(v.size)) for k, v in load_catalogue().object_kinds.items()}
    except Exception:          # a damaged or missing catalogue must not stop a replay; the plan view draws markers
        return {}


def entities(scene: dict, team: dict) -> tuple[dict, dict, list]:
    """Places, objects and robots as the views show them, from a scene dict (scene.json) and a team
    (team.json, `pipeline.team_info`)."""
    raw_places, raw_objects = scene.get("places") or {}, scene.get("objects") or {}
    places = {n: {"id": n, "label": _label(p.get("aliases"), n), "kind": p.get("kind") or "",
                  "x": p["pos"][0], "y": p["pos"][1], "radius": p.get("radius", 0.12)} for n, p in raw_places.items()}
    kinds = _object_kinds()
    objects = {n: {"id": n, "label": o.get("label") or _label(o.get("aliases"), n), "kind": o.get("kind") or "",
                   "mass_kg": o.get("mass"), "start": o.get("at"),
                   "shape": kinds.get(o.get("kind") or "", ("", []))[0],
                   "size": kinds.get(o.get("kind") or "", ("", []))[1]} for n, o in raw_objects.items()}
    robots = [{"id": r, "n": int(r[1:]) if r[1:].isdigit() else i + 1, "profile": t.get("profile") or "",
               "arm": t.get("arm") or "", "role": t.get("role") or "", "payload_kg": t.get("payload_kg"),
               "grippers": t.get("grippers") or [], "speed_mps": t.get("speed_mps"), "mass_kg": t.get("mass_kg"),
               "start": list(t.get("start") or [0.0, 0.0])} for i, (r, t) in enumerate(sorted(team.items()))]
    return places, objects, robots


def session_view(scene: dict, team: dict, title: str) -> dict:
    """The live session's world between missions, shaped as a run view with no mission in it, so the stage
    draws it like any run (§7.1): the places, the objects where they rest now (`scene`'s `at`), the team."""
    places, objects, robots = entities(scene, team)
    return {
        "id": "session", "scene": scene.get("name") or "", "workspace_title": title, "text": "", "status": None,
        "outcome": {"kind": "unknown", "cause": None, "title": "No mission yet", "reason": "",
                    "nothing_moved": True},
        "recording": {"state": "incomplete", "last_seq": 0, "has_events": False, "has_frames": True,
                      "has_result": False},
        "duration_s": None, "robots": sorted(team), "messages": None, "message": "",
        "places": places, "objects": objects, "team": robots, "understanding": None, "tasks": {}, "edges": [],
        "waves": [], "dag_dot": None, "rounds": [], "task_events": [], "failed": {}, "unassignable": {},
        "message_ticks": {}, "verdict": None, "metrics": None, "ledger": None,
    }


def run_view(run_dir: Path) -> dict:
    """Everything the replay shows that does not depend on the cursor, from the run's files."""
    head = summary(run_dir)
    run = _json(run_dir / "run.json") or {}
    result = _json(run_dir / "result.json") or {}
    scene = _json(run_dir / "scene.json") or {}
    team = _json(run_dir / "team.json") or {}
    graph = _json(run_dir / "taskgraph.json")
    ledger = _json(run_dir / "ledger.json")
    rounds = _jsonl(run_dir / "rounds.jsonl")
    log = read_events(run_dir)
    records = log.records

    raw_places, raw_objects = scene.get("places") or {}, scene.get("objects") or {}
    places, objects, robots = entities(scene, team)

    # seq of each record the view links to (none for a legacy run)
    msg_seq: dict[tuple, int] = {}
    commit_rec: dict[int, dict] = {}
    event_rec: dict[tuple, dict] = {}
    understood = None
    ticks: dict[str, dict[str, int]] = {}
    bid_sets: dict[int, list[dict]] = {}
    for r in records:
        d = r.get("data") or {}
        if r["kind"] == "message":
            msg_seq.setdefault((d.get("type"), d.get("round"), d.get("sender")), r["seq"])
            if d.get("type") == "BID_SET":
                bid_sets.setdefault(d.get("round"), []).extend(
                    {**b, "robot": d.get("sender")} for b in (d.get("body") or {}).get("bids") or [])
            slot = ticks.setdefault(f"{r['t']:.2f}", {})
            slot[d.get("type", "?")] = slot.get(d.get("type", "?"), 0) + 1
        elif r["kind"] == "commit":
            commit_rec[d.get("round")] = r
        elif r["kind"] == "event":
            event_rec[(d.get("task"), d.get("event"))] = r
        elif r["kind"] == "understood":
            understood = d
    result_seq = next((r["seq"] for r in records if r["kind"] == "result"), None)

    # understanding: the recorded record, else the result's goal (legacy)
    goal = (understood or {}).get("goal") or result.get("goal") or _json(run_dir / "goal.json")
    understanding = None
    if goal or understood or result.get("errors") or result.get("negated"):
        g = goal or {}
        understanding = {
            "compiler": (understood or {}).get("compiler") or run.get("compiler"),
            "goal": [{"pred": a.get("pred"), "args": a.get("args") or [], "text": atom_text(a),
                      "sentence": goal_sentence(a, places, objects)} for a in g.get("goal") or []],
            "unparsed": g.get("unparsed") or [],
            "negated": (understood or {}).get("negated") or result.get("negated") or [],
            "confirm": (understood or {}).get("confirm") or result.get("confirm") or [],
            "errors": (understood or {}).get("errors") or result.get("errors") or [],
        }

    tasks: dict[str, dict] = {}
    edges: list[dict] = []
    dag = None
    graph_tasks = {t["id"]: t for t in graph["tasks"]} if graph and graph.get("tasks") else None
    if graph and graph.get("tasks") is not None:
        for t in graph["tasks"]:
            o, s, d = objects.get(t["object"], {}), places.get(t["src"], {}), places.get(t["dst"], {})
            tasks[t["id"]] = {"id": t["id"], "object": t["object"], "src": t["src"], "dst": t["dst"],
                              "mass_kg": t.get("mass_kg"), "required_payload_kg": t.get("payload_kg"),
                              "grippers": t.get("grippers") or [],
                              "title": f"Move {o.get('label', t['object'])} from {s.get('label', t['src'])} "
                                       f"to {d.get('label', t['dst'])}"}
        by_id = {t["id"]: t for t in graph["tasks"]}
        edges = [{"a": a, "b": b, "reason": edge_reason(by_id[a], by_id[b], raw_places, raw_objects)}
                 for a, b in graph.get("edges") or []]
        dag = task_dag_dot(graph, raw_places, raw_objects)

    blocks = {b.get("round"): b for b in (ledger or {}).get("blocks") or []}
    # an interrupted run has no rounds.jsonl or ledger.json yet: each committed round is rebuilt from its
    # commit record (which holds the whole signed block) and the BID_SET messages of that round
    known = {rd.get("round") for rd in rounds}
    for n, rec in sorted(commit_rec.items(), key=lambda kv: kv[1]["seq"]):
        block = (rec.get("data") or {}).get("block") or {}
        blocks.setdefault(n, block)
        if n not in known:
            rounds.append({"round": n, "participants": block.get("participants") or rec["data"].get("participants") or [],
                           "assignment": block.get("award") or rec["data"].get("award") or {},
                           "bids": bid_sets.get(n, [])})
    energy = run.get("energy_model") if isinstance(run.get("energy_model"), dict) else None
    out_rounds = []
    for rd in rounds:
        n = rd.get("round")
        bids = rd.get("bids") or []
        ranking = rank_assignments(bids, rd.get("participants") or [], prefer=rd.get("assignment"))
        committed = runner = None
        if ranking:
            committed = next((a for a in ranking if a["assignment"] == rd.get("assignment")), ranking[0])
            runner = next((a for a in ranking if a is not committed), None)
        block = blocks.get(n)
        rec = commit_rec.get(n)
        commit = None
        if block:
            commit = {"seq": rec["seq"] if rec else None, "t": rec["t"] if rec else None,
                      "index": block.get("index"), "hash": block.get("hash"), "prev": block.get("prev"),
                      "award_hash": block.get("award_hash"), "bids_digest": block.get("bids_digest"),
                      "endorsements": block.get("endorsements") or {},
                      "endorse_seqs": {r: s for r in rd.get("participants") or []
                                       if (s := msg_seq.get(("ENDORSE", n, r))) is not None},
                      "same": (rec or {}).get("data", {}).get("same", len(block.get("endorsements") or {})),
                      "of": (rec or {}).get("data", {}).get("of", len(rd.get("participants") or []))}
        strip = (lambda a: {k: v for k, v in a.items() if k != "key"})
        out_rounds.append({
            "round": n, "t": rec["t"] if rec else None, "participants": rd.get("participants") or [],
            "ready": sorted({b["task"] for b in bids}), "assignment": rd.get("assignment") or {},
            "bids": [{"robot": b["robot"], "task": b["task"], "feasible": bool(b.get("feasible")),
                      "energy_J": b["energy_mJ"] / 1000 if b.get("feasible") else None,
                      "time_s": b["time_ms"] / 1000 if b.get("feasible") else None,
                      "reason": b.get("reason"), "plain_reason": plain_reason(b["reason"]) if b.get("reason") else None,
                      "seq": msg_seq.get(("BID_SET", n, b["robot"])),
                      "cost": bid_cost(b, (graph_tasks or {}).get(b["task"]), team.get(b["robot"]), raw_places,
                                       energy)} for b in bids],
            "ranking": [strip(a) for a in ranking] if ranking is not None else None,
            "ranking_unavailable": ranking is None,
            "runner_up": strip(runner) if runner else None,
            "deciding": deciding(committed, runner) if committed else {"criterion": "none", "committed": None,
                                                                        "runner_up": None},
            "why": why_winner(ranking) if ranking is not None else
                   "Ranking unavailable: this round has more than 200,000 possible assignments.",
            "award_matches_top": bool(ranking) and ranking[0]["assignment"] == rd.get("assignment"),
            "commit": commit,
        })

    for r in out_rounds:
        r["allocation_dot"] = allocation_dot(r, tasks, robots, raw_places, raw_objects) if r["bids"] else None

    # task events: seq-keyed from the event log, else the legacy events.jsonl
    task_events = [{"t": r["t"], "seq": r["seq"], "robot": r["data"].get("robot"), "task": r["data"].get("task"),
                    "event": r["data"].get("event"), "reason": r["data"].get("reason") or ""}
                   for r in records if r["kind"] == "event"]
    if not task_events:
        task_events = [{"t": e.get("t"), "seq": None, "robot": e.get("robot"), "task": e.get("task"),
                        "event": e.get("event"), "reason": e.get("reason") or ""}
                       for e in _jsonl(run_dir / "events.jsonl")]

    verdict = None
    if result.get("verdict"):
        v = result["verdict"]
        goal_of, distance = {}, {}
        for atom, detail in (v.get("details") or {}).items():
            m = re.match(r"(\w+)\((.*)\)", atom)
            if m and m.group(1) == "at":
                goal_of[m.group(2).split(", ")[0]] = atom
            found = re.match(r"([\d.]+) cm from", detail or "")
            distance[atom] = float(found.group(1)) if found else None
        verdict = {"success": bool(v.get("success")), "atoms": v.get("atoms") or {}, "details": v.get("details") or {},
                   "goal_of": goal_of, "distance_cm": distance, "seq": result_seq}

    return {
        **head,
        "message": result.get("message") or "",
        "places": places, "objects": objects, "team": robots,
        "understanding": understanding,
        "tasks": tasks, "edges": edges, "waves": waves(graph) if graph and graph.get("tasks") else [],
        "dag_dot": dag,
        "rounds": out_rounds,
        "task_events": task_events,
        "failed": result.get("failed") or {},
        "unassignable": result.get("unassignable") or {},
        "message_ticks": ticks,
        "verdict": verdict,
        "metrics": result.get("metrics"),
        "ledger": None if not ledger else {"check": ledger.get("check") or result.get("ledger_check") or "",
                                            "blocks": len(ledger.get("blocks") or []),
                                            "identical_on_all_robots": ledger.get("identical_on_all_robots")},
        "unavailable_objects": [{"object": o, "label": objects.get(o, {}).get("label", o), "why": str(why)}
                                for o, why in sorted((run.get("unavailable_objects") or {}).items())],
    }


def bid_cost(bid: dict, task: dict | None, robot: dict | None, places: dict, energy: dict | None) -> dict | None:
    """A feasible bid's energy, rebuilt from the recorded task, robot, places and energy model as the robot's
    model computes it (agents.bidder): shown only when it gives the recorded number, so the arithmetic on
    screen is never a guess at what the robot did."""
    try:
        if not (bid.get("feasible") and bid.get("at") and task and robot and energy):
            return None
        model = {**energy, **((energy.get("profiles") or {}).get(robot.get("profile")) or {})}
        (ax, ay), (sx, sy), (dx, dy) = bid["at"], places[task["src"]]["pos"], places[task["dst"]]["pos"]
        drive, carry = math.hypot(ax - sx, ay - sy), math.hypot(sx - dx, sy - dy)
        m_r, m_o = float(robot["mass_kg"]), float(task["mass_kg"])
        e = model["c_r"] * (m_r * drive + (m_r + m_o) * carry) + model["manip_J"]
        if abs(e - bid["energy_mJ"] / 1000) > 0.002:
            return None
        return {"drive_m": round(drive, 3), "carry_m": round(carry, 3), "robot_kg": m_r, "object_kg": m_o,
                "c_r": model["c_r"], "manip_J": model["manip_J"], "energy_J": bid["energy_mJ"] / 1000}
    except (KeyError, TypeError, ValueError):
        return None


# ---------------------------------------------------------------------------------- verification (plan §9.3)
def verification(report) -> dict:
    """Python's `Report` (`runs.verify.check_bundle`) as the API's `Verification`: `synergia verify`'s verdict and
    lines, plus the signed-records and award verdicts the Check view shows apart."""
    if report.no_ledger:
        return {"verdict": "no_ledger", "lines": ["The mission ended before any bidding: there is no ledger."],
                "records": "no_ledger", "award": "no_ledger", "parts": [], "awards": []}
    parts = [p["status"] for p in report.parts]
    awards = [a["status"] for a in report.awards]
    records = "not_verified" if "fail" in parts else "incomplete" if "unavailable" in parts else "verified"
    if "fail" in awards:
        award = "differs"
    elif not awards or "pass" not in awards:
        award = "not_checked"
    else:
        award = "incomplete" if "unavailable" in awards else "recomputed"
    return {"verdict": "verified" if report.ok else "not_verified", "lines": report.lines, "records": records,
            "award": award, "parts": report.parts, "awards": report.awards}

"""Human-readable narration of every stage, printed live while a mission runs."""
from __future__ import annotations

from typing import Callable

Say = Callable[[str], None]


def _fmt_task(t) -> str:
    return f"move {t.object} from {t.src} to {t.dst} ({t.mass_kg} kg, needs payload >= {t.payload_kg} kg, " \
           f"gripper: {'/'.join(t.grippers)})"


def header(say: Say, n: int, title: str) -> None:
    say("")
    say(f"[{n}] {title}")
    say("-" * (len(title) + 4))


def team(say: Say, scene, cat, adapters) -> None:
    header(say, 1, "THE ROBOT TEAM")
    say(f"  {'robot':6} {'model':34} {'payload':>8} {'gripper':12} {'speed':>8}  start")
    for r in sorted(scene.robots):
        p = cat.robot_profiles[scene.robots[r].profile]
        label = (p.label or p.name) + (" on TidyBot base" if p.adapter == "mobile_manipulator" else "")
        x, y = scene.robots[r].pos
        say(f"  {r:6} {label:34} {p.payload_kg:>6.2f}kg {'/'.join(p.grippers):12} {p.speed_mps:>5.2f}m/s  ({x:+.1f}, {y:+.1f})")


def understood(say: Say, text: str, comp) -> None:
    header(say, 2, "UNDERSTANDING THE INSTRUCTION")
    say(f'  input     : "{text}"')
    say(f"  compiler  : {comp.source}")
    if comp.ok:
        say("  goal state (where things must end up):")
        for a in comp.goal.atoms:
            say(f"     - {a}")
        if comp.goal.unparsed:
            say(f"  not understood (reported, not guessed): {list(comp.goal.unparsed)}")
    else:
        for e in comp.errors:
            say(f"  REJECTED: {e}")


def decomposed(say: Say, steps, graph) -> None:
    header(say, 3, "TASK DECOMPOSITION (planner)")
    say(f"  the planner found {len(steps)} step(s); dependencies decide what can run in parallel:")
    for t in graph.tasks:
        pre = graph.predecessors(t.id)
        say(f"     {t.id}: {_fmt_task(t)}")
        say(f"         {'after ' + ', '.join(pre) if pre else 'can start immediately'}")
    say(f"  task-graph fingerprint: {graph.hash[:16]}  (every robot bids on exactly this graph)")


def bidding_intro(say: Say) -> None:
    header(say, 4, "DECENTRALIZED BIDDING, ALLOCATION AND EXECUTION (live)")
    say("  every message below is signed by its sender and delivered to all robots;")
    say("  each robot computes the assignment itself; nothing central decides.")


def message(say: Say, m: dict) -> None:
    t, s, typ, b = m["t"], m["sender"], m["type"], m["body"]
    if typ == "REQUEST":
        say(f"  {t:7.2f}s {s} -> all  REQUEST round {m['round']}: idle robots {b['participants']}, "
            f"ready tasks {b['ready']}")
    elif typ == "BID_SET":
        parts = []
        for x in b["bids"]:
            if x["feasible"]:
                parts.append(f"{x['task']}: {x['energy_mJ'] / 1000:.1f} J, {x['time_ms'] / 1000:.1f} s")
            else:
                parts.append(f"{x['task']}: cannot ({x['reason'].split('(')[0].strip()})")
        say(f"  {t:7.2f}s {s} -> all  BID_SET   " + " | ".join(parts))
    elif typ == "ENDORSE":
        say(f"  {t:7.2f}s {s} -> all  ENDORSE   I computed the assignment; its hash is {b['award_hash'][:10]}")
    elif typ == "STATUS":
        say(f"  {t:7.2f}s {s} -> all  STATUS    {b['task']} {b['state']}" + (f" ({b['reason']})" if b.get("reason") else ""))


def commit(say: Say, block, same: int, total: int) -> None:
    award = ", ".join(f"{t} -> {r}" for t, r in block.award.items()) or "nothing (no eligible idle robot)"
    say(f"           COMMIT round {block.round}: {same}/{total} robots hold the same certificate "
        f"(all {len(block.endorsements)} participants endorsed hash {block.award_hash[:10]})")
    say(f"           ASSIGNED: {award}   [ledger block #{block.index}, links to {block.prev[:10]}]")


def event(say: Say, e: dict, graph) -> None:
    t = graph.task(e["task"])
    verb = {"start": "starts", "done": "finished", "failed": "FAILED"}[e["event"]]
    say(f"  {e['t']:7.2f}s {e['robot']} {verb} {e['task']} ({t.object}: {t.src} -> {t.dst})"
        + (f": {e['reason']}" if e.get("reason") else ""))


def verdict(say: Say, v, log) -> None:
    header(say, 5, "INDEPENDENT CHECK (reads MuJoCo state, not robot reports)")
    for k, ok in v.atoms.items():
        say(f"  {'OK  ' if ok else 'FAIL'} {k}: {v.details[k]}")
    say(f"  ledger: {log.ledger_check}; identical on every robot: {log.ledgers_identical}")
    for t, why in log.unassignable.items():
        say(f"  not done: {t}: {why}")

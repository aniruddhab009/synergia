"""SYNERGIA dashboard: a live robot session you can talk to, and an audit view of every mission.

Run with `synergia ui` (or `streamlit run src/synergia/ui/app.py`).

1. Pick a workspace (places and objects) and the robots that make up the team, then start the
   simulation. It stays running: the 3D view never goes dead between instructions.
2. Type an instruction in plain language. Each stage appears as it happens: understanding, task
   decomposition, the robots' bidding conversation and the allocation, execution, the independent check.
3. Type the next instruction. It is planned against where the objects are now.

Every mission is also written to runs/<id>/; the report below the live view is read from there, so the
dashboard doubles as an audit tool (it re-checks the allocation from the logged bids).
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import altair as alt
import pandas as pd
import streamlit as st
import streamlit.components.v1 as components
import yaml

from synergia import CONFIG_DIR, REPO_ROOT
from synergia.catalogue import load_catalogue
from synergia.colors import robot_hex
from synergia.pipeline import VIEWER_URL
from synergia.session import SessionManager
from synergia.ui.explain import capability_text, cost_breakdown, rank_assignments, why_winner

RUNS = REPO_ROOT / "runs"
INK, INK2, GRID = "#191919", "#666666", "#e7e7e7"
EXAMPLES = {
    "uc1_ex1": ["put fruit 1 on tray 1", "put fruit 1 back on pickup 1"],
    "uc1_heavy": ["put box 1 on station 1", "put box 1 back on pickup 1"],
    "energy_2kg": ["put the parcel on station 1 and the crate on station 2"],
    "uc2_ex2": ["move block a to station 1, box b to station 2 and cylinder c to station 3",
                "put block a on pickup a, box b on pickup b and cylinder c on pickup c"],
    "uc2_fruits": ["put the apple, the orange, the mango and the plum in the basket",
                   "put the apple and the mango in the basket"],
    "swap_trays": ["swap tray 1 and tray 2, and put block c on station 3", "clear tray 1"],
}
STAGES = [("team", "Robot team"), ("understood", "Understanding"), ("plan", "Task decomposition"),
          ("bidding", "Bidding & allocation"), ("executing", "Execution"), ("result", "Independent check")]

st.set_page_config(page_title="SYNERGIA", layout="wide")


# ---------------------------------------------------------------------------------------- shared
@st.cache_resource
def manager() -> SessionManager:
    """One live session per dashboard process (the 3D viewer owns one port)."""
    return SessionManager()


@st.cache_resource
def catalogue():
    return load_catalogue()


def _json(p: Path, default=None):
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def _jsonl(p: Path) -> list[dict]:
    if not p.exists():
        return []
    return [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()]


def load_run(path: Path) -> dict:
    r = {k: _json(path / f"{k}.json") for k in ("run", "team", "goal", "plan", "taskgraph", "ledger", "result")}
    r |= {k: _jsonl(path / f"{k}.jsonl") for k in ("rounds", "messages", "events")}
    r["llm"] = [_json(p) for p in sorted((path / "llm").glob("*.json"))] if (path / "llm").exists() else []
    r["id"] = path.name
    return r


def scene_yaml(name: str) -> dict:
    p = CONFIG_DIR / "scenes" / f"{name}.yaml"
    return yaml.safe_load(p.read_text(encoding="utf-8")) if p.exists() else {}


def workspaces() -> list[str]:
    return sorted(p.stem for p in (CONFIG_DIR / "scenes").glob("*.yaml") if not p.stem.startswith("carrier_"))


def real_robots() -> dict[str, str]:
    """profile -> label, for every real robot (mobile manipulator) in the catalogue."""
    cat = catalogue()
    return {n: p.label or n for n, p in cat.robot_profiles.items() if p.adapter == "mobile_manipulator"}


def providers() -> list[str]:
    cfg = yaml.safe_load((CONFIG_DIR / "llm.yaml").read_text(encoding="utf-8"))
    from synergia.compiler.llm import load_dotenv
    load_dotenv()
    out = ["keyword parser (no LLM)"]
    for name, p in sorted(cfg.get("providers", {}).items()):
        ok = bool(os.environ.get(p["key_env"])) and bool(p.get("model"))
        out.append(name if ok else f"{name} (not set up)")
    return out


def colour_scale(robots: list[str]) -> alt.Scale:
    robots = sorted(robots)
    return alt.Scale(domain=robots, range=[robot_hex(r, robots) for r in robots])


def chip(robot: str, robots) -> str:
    return f"<span style='display:inline-block;width:10px;height:10px;border-radius:2px;" \
           f"background:{robot_hex(robot, robots)};margin-right:6px'></span>"


def task_text(t: dict) -> str:
    return f"{t['object']}: {t['src']} → {t['dst']}"


def axis(ch):
    return ch.configure_axis(gridColor=GRID, labelColor=INK2, titleColor=INK2).configure_view(strokeWidth=0)


# ---------------------------------------------------------------------------------------- stage views
def team_table(team: dict) -> None:
    robots = sorted(team)
    st.markdown(" ".join(f"{chip(x, robots)}**{x}**" for x in robots), unsafe_allow_html=True)
    st.dataframe(pd.DataFrame([{"robot": r, "model": t["model"], "max payload (kg)": t["payload_kg"],
                                "gripper": ", ".join(t["grippers"]), "speed (m/s)": t["speed_mps"],
                                "mass (kg)": t.get("mass_kg", ""),
                                "dock (x, y)": f"({t['start'][0]:+.1f}, {t['start'][1]:+.1f})"}
                               for r, t in sorted(team.items())]), hide_index=True, width="stretch")


def goal_table(goal: dict) -> None:
    st.dataframe(pd.DataFrame([{"condition": f"{a['pred']}({', '.join(a['args'])})", "meaning": _meaning(a)}
                               for a in goal["goal"]]), hide_index=True, width="stretch")
    if goal.get("unparsed"):
        st.warning(f"Not understood (reported, not guessed): {goal['unparsed']}")


def _meaning(a: dict) -> str:
    p, x = a["pred"], a["args"]
    return {"at": f"{x[0]} ends up at {x[-1]}", "in": f"{x[0]} ends up in {x[-1]}",
            "free": f"{x[0]} ends up empty"}.get(p, "")


def task_graph(g: dict, n_steps: int, status: dict | None = None) -> None:
    """Subtasks as a dependency graph. status: task -> (robot, state) colours the boxes live."""
    st.markdown(f"The planner (Unified Planning + pyperplan) turned the goal into **{n_steps} subtask(s)**. "
                "An arrow means *must finish before*; subtasks without an arrow between them may run in "
                "parallel on different robots. Each subtask states what a robot needs to be allowed to bid.")
    status = status or {}
    lines = ['digraph G {', f'rankdir={"LR" if g["edges"] else "TB"}; bgcolor="transparent";',
             'node [shape=box, style="rounded,filled", fillcolor="#ffffff", color="#a6a6a6", '
             'fontname="Helvetica", fontsize=11];']
    for t in g["tasks"]:
        who, state = status.get(t["id"], (None, None))
        extra = f"\\n→ {who}: {state}" if who else ""
        fill = {"running": "#e8f1fc", "done": "#e6f4ea", "failed": "#fde8e8"}.get(state, "#ffffff")
        label = f"{t['id']}\\n{t['object']} ({t['mass_kg']} kg)\\n{t['src']} → {t['dst']}\\n" \
                f"needs ≥ {t['payload_kg']} kg, {'/'.join(t['grippers'])}{extra}"
        lines.append(f'"{t["id"]}" [label="{label}", fillcolor="{fill}"];')
    for a, b in g["edges"]:
        lines.append(f'"{a}" -> "{b}";')
    lines.append("}")
    st.graphviz_chart("\n".join(lines))
    st.dataframe(pd.DataFrame([{"subtask": t["id"], "operator": t["operator"], "object": t["object"],
                                "from": t["src"], "to": t["dst"], "mass (kg)": t["mass_kg"],
                                "required payload (kg)": t["payload_kg"], "grippers that fit": ", ".join(t["grippers"]),
                                "after": ", ".join(a for a, b in g["edges"] if b == t["id"]) or "-"}
                               for t in g["tasks"]]), hide_index=True, width="stretch")
    st.caption(f"Required payload = mass × safety factor {catalogue().safety_factor}. Task-graph fingerprint "
               f"`{g['hash'][:16]}`: every robot checks it on every message, so all bid on the same subtasks.")


HOW_THEY_TALK = """
**How the robots talk to each other.** Each robot is its own software agent with its own signing key,
its own copy of the task graph and its own ledger. They communicate **only** by broadcasting signed
messages on a shared message bus; every robot receives every message (including its own). Here the bus
is simulated inside the program and delivered every control tick (50 Hz); on real hardware the same
messages would travel over a network (for example a ROS 2 / DDS topic or Wi-Fi multicast). No computer
in the middle assigns work. A round is four messages:

1. **REQUEST**: the idle robot with the lowest name proposes a round: *these robots are idle, these
   subtasks are ready*. Every robot checks the proposal against its own view and ignores it if it differs.
2. **BID_SET**: each idle robot checks every ready subtask against its **own capabilities** (payload,
   gripper) and, if it can do it, predicts the energy and time from **where it stands now**. If it
   cannot, it says why. It also states its position, so anyone can recompute its numbers.
3. **ENDORSE**: once a robot holds every bid, it computes the best assignment **by itself** and signs
   its fingerprint (hash).
4. **COMMIT**: when every participant signed the same hash, each robot writes the certificate into its own
   ledger and the winners start. If the hashes differed, nothing would start and the round would be retried.

**Best assignment** = most subtasks started, then least total predicted energy, then least total time,
then robot-name order (an exact search over all combinations, not a greedy first-come choice).
"""


def bidding_round(no, request, bids: list[dict], endorse: dict, commit: dict | None, tasks: dict,
                  team: dict, places: dict, key: str) -> None:
    """One round: the conversation, the bid matrix, and why the winners won."""
    robots = sorted(team)
    energy = catalogue().energy
    st.markdown(f"#### Round {no}")
    if request:
        st.markdown(f"{chip(request['sender'], robots)}**{request['sender']} → all · REQUEST**: idle robots "
                    f"{', '.join(request['participants'])}; ready subtasks {', '.join(request['ready'])}",
                    unsafe_allow_html=True)
    by_robot: dict[str, list[dict]] = {}
    for b in bids:
        by_robot.setdefault(b["robot"], []).append(b)
    for r in sorted(by_robot):
        parts = []
        for x in by_robot[r]:
            if x["feasible"]:
                parts.append(f"{x['task']}: I can, {x['energy_mJ'] / 1000:.1f} J, {x['time_ms'] / 1000:.1f} s")
            else:
                parts.append(f"{x['task']}: I cannot ({x['reason'].split('(')[0].strip()})")
        where = by_robot[r][0].get("at")
        loc = f" *(I am at ({where[0]:+.2f}, {where[1]:+.2f}))*" if where else ""
        st.markdown(f"{chip(r, robots)}**{r} → all · BID_SET**: " + " · ".join(parts) + loc,
                    unsafe_allow_html=True)
    for r, h in sorted(endorse.items()):
        st.markdown(f"{chip(r, robots)}**{r} → all · ENDORSE**: I computed the assignment; fingerprint `{h[:10]}`",
                    unsafe_allow_html=True)
    if commit is None:
        if bids and len(endorse) < len(by_robot):
            st.info("Waiting for every participant to endorse…")
        return
    award = commit["award"]
    st.markdown(f"**COMMIT**: all {len(commit['participants'])} participants signed the same fingerprint "
                f"`{commit['award_hash']}` → ledger block #{commit['index']} (`{commit['hash']}`). "
                f"**Assigned: {', '.join(f'{t} → {r}' for t, r in award.items()) or 'nothing'}**")

    # bid matrix
    table = {}
    for x in bids:
        won = award.get(x["task"]) == x["robot"]
        cell = (f"{'✅ ' if won else ''}{x['energy_mJ'] / 1000:.1f} J · {x['time_ms'] / 1000:.1f} s"
                if x["feasible"] else f"✗ {x['reason'].split('(')[0].strip()}")
        name = f"{x['task']} ({tasks[x['task']]['object']})" if x["task"] in tasks else x["task"]
        table.setdefault(x["robot"], {})[name] = cell
    if table:
        df = pd.DataFrame(table).T
        df.index.name = "robot"
        st.markdown("**Bid matrix** (✅ won · ✗ cannot, with the robot's own reason)")
        st.dataframe(df.style.map(lambda v: "font-weight:600;background-color:#e8f1fc" if str(v).startswith("✅")
                                  else ("color:#666666" if str(v).startswith("✗") else "")), width="stretch")

    with st.expander(f"Why this allocation? (round {no}: capability checks, cost arithmetic, all alternatives)",
                     expanded=True):
        rows = []
        for x in bids:
            t, rb = tasks.get(x["task"]), team.get(x["robot"])
            if t is None or rb is None:
                continue
            ok, why = capability_text(t, rb)
            row = {"robot": x["robot"], "subtask": f"{x['task']} ({t['object']})", "capable": "yes" if ok else "no",
                   "capability check": why, "drive to object (m)": "—", "carry (m)": "—",
                   "predicted energy": "— (cannot bid)", "bid (J)": "—"}
            if x["feasible"] and x.get("at"):
                c = cost_breakdown(t, rb, x["at"], places, energy)
                row |= {"drive to object (m)": round(c["d_app"], 2), "carry (m)": round(c["d_carry"], 2),
                        "predicted energy": c["formula"], "bid (J)": round(x["energy_mJ"] / 1000, 1)}
            rows.append(row)
        if rows:
            st.markdown("**1 · Who is capable.** A robot may bid only if its payload covers the subtask's required "
                        "payload and one of its grippers fits the object. **2 · What it would cost.** Energy = "
                        f"c_r × (robot mass × drive distance + (robot + object mass) × carry distance) + "
                        f"{energy['manip_J']:g} J for grasp and place (c_r = {energy['c_r']} J/(kg·m), rolling "
                        "resistance), from where the robot stands now.")
            st.dataframe(pd.DataFrame(rows), hide_index=True, width="stretch")
        rank = rank_assignments(bids, list(by_robot), prefer=award)
        if rank:
            st.markdown("**3 · Every possible assignment, ranked** the way each robot ranks them "
                        "(one subtask per robot per round):")
            st.dataframe(pd.DataFrame([{"rank": i + 1, "assignment": ", ".join(f"{t} → {r}" for t, r in
                                                                          a["assignment"].items()) or "(none)",
                                        "subtasks started": a["tasks"], "total energy (J)": round(a["energy_J"], 1),
                                        "total time (s)": round(a["time_s"], 1),
                                        "chosen": "✅" if a["assignment"] == award else ""}
                                       for i, a in enumerate(rank)]), hide_index=True, width="stretch")
            if rank[0]["assignment"] == award:
                st.success("Chosen: " + why_winner(rank))
            else:
                st.error("The committed award is not the top-ranked assignment.")
        deferred = sorted({x["task"] for x in bids} - set(award))
        if deferred:
            st.caption(f"Not assigned this round: {', '.join(deferred)} (no capable idle robot left, or it "
                       "waits for a robot to finish; it is offered again in the next round).")


def live_map(snap: dict, mission: dict | None) -> alt.LayerChart:
    """Top-down view: places, where every object is now, where every robot is now."""
    team, robots = snap["team"], sorted(snap["team"])
    places = pd.DataFrame([{"name": n, "x": p["pos"][0], "y": p["pos"][1], "kind": p["kind"]}
                           for n, p in snap["places"].items()])
    objs = pd.DataFrame([{"name": n, "x": o["x"], "y": o["y"], "held": "carried" if o["held"] else "resting"}
                         for n, o in snap["objects"].items()])
    bots = pd.DataFrame([{"robot": r, "x": v["x"], "y": v["y"], "model": team[r]["model"],
                          "doing": (f"{v['task']} · {v['phase'].replace('_', ' ')}" if v["task"] and v["phase"]
                                    else "idle")} for r, v in snap["robots"].items()])
    xs = [*places["x"], *bots["x"], *[t["start"][0] for t in team.values()]]
    ys = [*places["y"], *bots["y"], *[t["start"][1] for t in team.values()]]
    X = alt.X("x:Q", scale=alt.Scale(domain=[min(xs) - 0.6, max(xs) + 0.6]), title="x (m)")
    Y = alt.Y("y:Q", scale=alt.Scale(domain=[min(ys) - 0.5, max(ys) + 0.5]), title="y (m)")
    cs = colour_scale(robots)
    layers = [alt.Chart(places).mark_square(size=480, color="#d9d9d9", stroke="#a6a6a6").encode(
                  X, Y, tooltip=["name", "kind"]),
              alt.Chart(places).mark_text(align="left", dx=15, dy=-8, color=INK2, fontSize=10).encode(X, Y, text="name")]
    if mission and mission.get("plan") and mission["plan"].get("ok"):
        running = {e["task"]: e["robot"] for e in mission["events"] if e["event"] == "start"}
        finished = {e["task"] for e in mission["events"] if e["event"] != "start"}
        arrows = []
        for t in mission["plan"]["graph"]["tasks"]:
            if t["id"] in running and t["id"] not in finished:
                s, d = snap["places"][t["src"]]["pos"], snap["places"][t["dst"]]["pos"]
                arrows.append({"task": t["id"], "robot": running[t["id"]], "x": s[0], "y": s[1], "x2": d[0],
                               "y2": d[1], "what": task_text(t)})
        if arrows:
            a = pd.DataFrame(arrows)
            layers.append(alt.Chart(a).mark_rule(strokeWidth=2, strokeDash=[6, 3]).encode(
                X, Y, x2="x2:Q", y2="y2:Q", color=alt.Color("robot:N", scale=cs, legend=None),
                tooltip=["task", "robot", "what"]))
    if not objs.empty:
        layers.append(alt.Chart(objs).mark_point(shape="diamond", size=150, filled=True, color="#444444").encode(
            X, Y, tooltip=["name", "held"]))
        layers.append(alt.Chart(objs).mark_text(align="left", dx=8, dy=10, color=INK, fontSize=10).encode(
            X, Y, text="name"))
    layers += [alt.Chart(bots).mark_circle(size=420, stroke="#ffffff", strokeWidth=2, opacity=1).encode(
                   X, Y, color=alt.Color("robot:N", scale=cs, title="robot"), tooltip=["robot", "model", "doing"]),
               alt.Chart(bots).mark_text(dy=-19, color=INK, fontWeight="bold").encode(X, Y, text="robot")]
    return axis(alt.layer(*layers).properties(height=360))


# ---------------------------------------------------------------------------------------- live mission
def stage_strip(current: str, status: str | None = None) -> None:
    order = [k for k, _ in STAGES]
    cur = order.index(current) if current in order else (1 if current == "start" else -1)
    out = []
    for i, (k, name) in enumerate(STAGES):
        icon = "✅" if i < cur or (status and i == cur) else ("⏳" if i == cur else "⬜")
        out.append(f"{icon} {name}")
    st.markdown("  →  ".join(out))


def live_mission(m: dict, snap: dict) -> None:
    team = m.get("team") or snap["team"]
    res = m.get("result") or {}
    stage = "result" if res else ("bidding" if m["stage"] == "bidding" else m["stage"])
    st.markdown(f"### Mission {m['no']}: “{m['text']}”")
    stage_strip(stage, res.get("status"))
    if res:
        icon = {"SUCCESS": "✅", "REJECTED": "⛔", "PARTIAL": "⚠️", "FAILED": "❌", "UNPLANNABLE": "⛔"}.get(res["status"], "❗")
        st.markdown(f"{icon} **{res['status']}**: {res.get('message', '')}")

    with st.container(border=True):
        st.markdown("**① Robot team and capabilities**")
        team_table(team)
        if m.get("lost"):
            st.warning("Not available for this instruction: " + "; ".join(f"{o} ({w})" for o, w in m["lost"].items()))
    with st.container(border=True):
        st.markdown(f"**② Understanding** (by `{m.get('compiler', m['provider'])}`)")
        u = m.get("understood")
        if u is None:
            st.caption("…")
        elif u["ok"]:
            st.markdown("Goal state: where things must end up (checked against the workspace before planning).")
            goal_table(u["goal"])
        else:
            st.error("Not understood: " + "; ".join(u["errors"]))
            hint_box(snap)
    p = m.get("plan")
    tasks = {t["id"]: t for t in (p or {}).get("graph", {}).get("tasks", [])} if p and p.get("ok") else {}
    if u and u.get("ok"):
        with st.container(border=True):
            st.markdown("**③ Task decomposition into subtasks**")
            if p is None:
                st.caption("…")
            elif not p["ok"]:
                st.error(f"No plan: {p['error']}")
            else:
                status = {}
                for e in m["events"]:
                    status[e["task"]] = (e["robot"], "running" if e["event"] == "start" else e["event"])
                if not p["graph"]["tasks"]:
                    st.success("Nothing to do: the goal already holds.")
                else:
                    task_graph(p["graph"], len(p["steps"]), status)
    if tasks:
        with st.container(border=True):
            st.markdown("**④ Bidding and allocation among the robots**")
            with st.expander("How do the robots communicate and decide?", expanded=m["no"] == 1):
                st.markdown(HOW_THEY_TALK)
            for no in sorted(m["rounds"], key=int):
                rd = m["rounds"][no]
                bids = [{"robot": r, **x} for r, xs in sorted(rd["bids"].items()) for x in xs]
                bidding_round(no, rd["request"], bids, rd["endorse"], rd["commit"], tasks, team, snap["places"],
                              key=f"live{m['no']}_{no}")
            if not m["rounds"]:
                st.caption("…")
        with st.container(border=True):
            st.markdown("**⑤ Execution** (simulated seconds since the mission started)")
            if m["events"]:
                verb = {"start": "starts", "done": "finished", "failed": "FAILED"}
                for e in m["events"]:
                    t = tasks.get(e["task"], {})
                    st.markdown(f"{chip(e['robot'], sorted(team))}`{e['t']:6.1f} s` **{e['robot']}** {verb[e['event']]} "
                                f"{e['task']} ({task_text(t) if t else ''})" + (f": {e['reason']}" if e.get('reason') else ""),
                                unsafe_allow_html=True)
            else:
                st.caption("…")
    if res.get("verdict"):
        with st.container(border=True):
            st.markdown("**⑥ Independent check** (object positions read from the physics state, not from robot reports)")
            v = res["verdict"]
            st.dataframe(pd.DataFrame([{"goal condition": k, "met": "✅ yes" if ok else "❌ no",
                                        "measured": v["details"][k]} for k, ok in v["atoms"].items()]),
                         hide_index=True, width="stretch")
    with st.expander("Narration log (the same text the command line prints)"):
        st.code("\n".join(m["lines"][-400:]), language=None)


def hint_box(snap: dict) -> None:
    objs = []
    for n, info in snap["object_info"].items():
        where = next((p for p, pl in snap["places"].items()
                      if abs(snap["objects"][n]["x"] - pl["pos"][0]) <= max(pl["radius"], 0.12)
                      and abs(snap["objects"][n]["y"] - pl["pos"][1]) <= max(pl["radius"], 0.12)), "—")
        objs.append({"object": n, "you can call it": ", ".join(info["aliases"]) or n, "kind": info["kind"],
                     "mass (kg)": info["mass_kg"], "is now at": where})
    places = [{"place": n, "you can call it": ", ".join(p["aliases"]) or n,
               "holds": "one object" if p["kind"] == "slot" else "many objects"} for n, p in snap["places"].items()]
    c1, c2 = st.columns(2)
    c1.dataframe(pd.DataFrame(objs), hide_index=True, width="stretch")
    c2.dataframe(pd.DataFrame(places), hide_index=True, width="stretch")


@st.fragment(run_every=1.0)
def live_panel() -> None:
    sess = manager().session
    if sess is None:
        return
    snap = sess.snapshot()
    robots = sorted(snap["team"])
    status = snap["status"]
    st.markdown(f"**Simulation running** · workspace `{snap['scene']}` · simulated clock {snap['sim_time']:.1f} s · "
                f"speed ×{snap['speed']:g} · robots: **{status}**")
    c1, c2 = st.columns([3, 2])
    with c1:
        st.altair_chart(live_map(snap, snap["mission"] if status != "idle" else None), width="stretch")
    with c2:
        st.dataframe(pd.DataFrame([{"robot": r, "now doing": (f"{v['task']} · {v['phase'].replace('_', ' ')}"
                                                              if v["task"] and v["phase"] else v["state"]),
                                    "x": v["x"], "y": v["y"]} for r, v in sorted(snap["robots"].items())]),
                     hide_index=True, width="stretch")
        st.caption("Top-down live map (updates every second): grey squares are places, dark diamonds are "
                   "objects, coloured circles are robots; a dashed line is a subtask in progress.")
    if snap["error"]:
        st.error("The last mission stopped with an error (the simulation keeps running):\n\n" + snap["error"])
    m = snap["mission"]
    if m is not None and (status != "idle" or not m.get("result")):
        live_mission(m, snap)
    seen = st.session_state.get("seen_missions", 0)
    if status == "idle" and len(snap["history"]) > seen:
        st.session_state["seen_missions"] = len(snap["history"])
        last = snap["history"][-1]
        if last["run_dir"]:
            st.session_state["show"] = Path(last["run_dir"]).name
        st.rerun(scope="app")


# ---------------------------------------------------------------------------------------- past-run report
def report_strip(r: dict) -> None:
    res = r["result"] or {}
    status = res.get("status", "?")
    steps = [("1 Team", bool(r["team"])), ("2 Understanding", bool(r["goal"])),
             ("3 Decomposition", bool(r["taskgraph"])), ("4 Bidding & allocation", bool(r["rounds"])),
             ("5 Execution", bool(r["events"])), ("6 Independent check", status == "SUCCESS")]
    st.markdown("  →  ".join(f"{'✅' if ok else '⬜'} {name}" for name, ok in steps))
    icon = {"SUCCESS": "✅", "REJECTED": "⛔", "PARTIAL": "⚠️", "FAILED": "❌", "UNPLANNABLE": "⛔"}.get(status, "")
    st.markdown(f"{icon} **{status}**: {res.get('message', '')}")


def tab_team(r: dict, sc: dict) -> None:
    team = r["team"] or {}
    st.markdown("Each robot is a **Stanford TidyBot** mobile base carrying a **real arm model** from MuJoCo "
                "Menagerie. Capabilities come from the robot catalogue (`configs/catalogue/v1.yaml`).")
    team_table(team)
    if sc:
        st.markdown("**Workspace, seen from above.** Squares are places, diamonds are objects where they were "
                    "when the mission started, circles are the robots' docks. Arrows show which robot moved what.")
        st.altair_chart(scene_map(r, sc), width="stretch")


def scene_map(r: dict, sc: dict) -> alt.LayerChart:
    team, robots = r["team"] or {}, sorted(r["team"] or {})
    before = (r["run"] or {}).get("objects") or {n: o["at"] for n, o in sc.get("objects", {}).items()}
    places = pd.DataFrame([{"name": n, "x": p["pos"][0], "y": p["pos"][1], "kind": p.get("kind", "slot")}
                           for n, p in sc.get("places", {}).items()])
    objs = pd.DataFrame([{"name": n, "x": sc["places"][at]["pos"][0], "y": sc["places"][at]["pos"][1],
                          "mass": sc["objects"][n]["mass"], "kind": sc["objects"][n]["kind"]}
                         for n, at in before.items() if at in sc["places"] and n in sc["objects"]])
    bots = pd.DataFrame([{"robot": n, "x": t["start"][0], "y": t["start"][1], "model": t["model"]}
                         for n, t in team.items()])
    assign = (r["result"] or {}).get("assignment", {})
    tasks = {t["id"]: t for t in (r["taskgraph"] or {}).get("tasks", [])}
    moves = pd.DataFrame([{"task": tid, "robot": rob, "x": sc["places"][tasks[tid]["src"]]["pos"][0],
                           "y": sc["places"][tasks[tid]["src"]]["pos"][1],
                           "x2": sc["places"][tasks[tid]["dst"]]["pos"][0],
                           "y2": sc["places"][tasks[tid]["dst"]]["pos"][1], "what": task_text(tasks[tid])}
                          for tid, rob in assign.items() if tid in tasks])
    xs = [*places["x"], *bots["x"]]
    ys = [*places["y"], *bots["y"]]
    X = alt.X("x:Q", scale=alt.Scale(domain=[min(xs) - 0.6, max(xs) + 0.6]), title="x (m)")
    Y = alt.Y("y:Q", scale=alt.Scale(domain=[min(ys) - 0.5, max(ys) + 0.5]), title="y (m)")
    cs = colour_scale(robots)
    layers = [alt.Chart(places).mark_square(size=500, color="#d9d9d9", stroke="#a6a6a6").encode(
                  X, Y, tooltip=["name", "kind"]),
              alt.Chart(places).mark_text(align="left", dx=16, color=INK2, fontSize=11).encode(X, Y, text="name")]
    if not moves.empty:
        layers.append(alt.Chart(moves).mark_rule(strokeWidth=2, strokeDash=[6, 3]).encode(
            X, Y, x2="x2:Q", y2="y2:Q", color=alt.Color("robot:N", scale=cs, legend=None),
            tooltip=["task", "robot", "what"]))
        layers.append(alt.Chart(moves).mark_point(shape="triangle-up", size=120, filled=True).encode(
            x="x2:Q", y="y2:Q", color=alt.Color("robot:N", scale=cs, legend=None), tooltip=["task", "robot", "what"]))
    if not objs.empty:
        layers.append(alt.Chart(objs).mark_point(shape="diamond", size=160, filled=True, color="#666666").encode(
            X, Y, tooltip=["name", "kind", alt.Tooltip("mass", title="mass (kg)")]))
    layers += [alt.Chart(bots).mark_circle(size=420, stroke="#ffffff", strokeWidth=2, opacity=1).encode(
                   X, Y, color=alt.Color("robot:N", scale=cs, title="robot"), tooltip=["robot", "model"]),
               alt.Chart(bots).mark_text(dy=-20, color=INK, fontWeight="bold").encode(X, Y, text="robot")]
    return axis(alt.layer(*layers).properties(height=380))


def tab_understanding(r: dict) -> None:
    run = r["run"] or {}
    st.markdown(f"**Instruction:** “{run.get('text', '')}”")
    st.markdown(f"**Understood by:** `{run.get('compiler', '?')}` "
                "(an LLM, or the built-in keyword parser when no provider is chosen)")
    if run.get("objects"):
        st.markdown("**Where the objects were when this instruction arrived** (read from the physics state): " +
                    ", ".join(f"{o} at {p}" for o, p in run["objects"].items()))
    if r["goal"]:
        st.markdown("**Goal state** (where things must end up; checked against the workspace before planning):")
        goal_table(r["goal"])
    else:
        st.error("; ".join((r["result"] or {}).get("errors", ["goal not understood"])))
    if r["llm"]:
        with st.expander(f"LLM calls ({len(r['llm'])}): prompts and raw replies"):
            for i, rec in enumerate(r["llm"]):
                st.markdown(f"**Call {i + 1}**")
                st.json(rec, expanded=False)


def tab_decomposition(r: dict) -> None:
    g = r["taskgraph"]
    if not g:
        st.info("No plan: the run stopped before planning.")
        return
    if not g["tasks"]:
        st.success("Nothing to do: the goal already held.")
        return
    status = {}
    for e in r["events"]:
        status[e["task"]] = (e["robot"], "running" if e["event"] == "start" else e["event"])
    task_graph(g, len(r["plan"] or []), status)


def tab_bidding(r: dict, sc: dict) -> None:
    if not r["rounds"]:
        st.info("No bidding round was committed.")
        return
    with st.expander("How do the robots communicate and decide?"):
        st.markdown(HOW_THEY_TALK)
    tasks = {t["id"]: t for t in (r["taskgraph"] or {}).get("tasks", [])}
    blocks = {b["round"]: b for b in (r["ledger"] or {}).get("blocks", [])}
    requests = {m["round"]: {"sender": m["sender"]} | m["body"] for m in r["messages"] if m["type"] == "REQUEST"}
    endorse: dict[int, dict] = {}
    for m in r["messages"]:
        if m["type"] == "ENDORSE":
            endorse.setdefault(m["round"], {})[m["sender"]] = m["body"]["award_hash"]
    for rd in r["rounds"]:
        b = blocks.get(rd["round"], {})
        commit = {"award": rd["assignment"], "participants": rd["participants"],
                  "award_hash": b.get("award_hash", ""), "index": b.get("index", "?"), "hash": b.get("hash", "")}
        bidding_round(rd["round"], requests.get(rd["round"]), rd["bids"], endorse.get(rd["round"], {}), commit,
                      tasks, r["team"] or {}, sc.get("places", {}), key=f"{r['id']}_{rd['round']}")
        obj = rd["objective"]
        c1, c2, c3, c4 = st.columns(4)
        c1.metric("subtasks assigned", obj["tasks"])
        c2.metric("total predicted energy", f"{obj['energy_mJ'] / 1000:.1f} J")
        c3.metric("total predicted time", f"{obj['time_ms'] / 1000:.1f} s")
        c4.metric("robots that computed it", f"{len(rd['decided_by'])}/{len(rd['participants'])}")
        _replay(rd)


def _replay(rd: dict) -> None:
    """Independent re-check: recompute the award from the logged bids and compare with the ledger."""
    try:
        from synergia.allocation import lexicographic_assign
        from synergia.contracts import Bid
    except Exception:                                   # pragma: no cover
        return
    bids = [Bid(x["robot"], x["task"], x["feasible"], x.get("energy_mJ", 0), x.get("time_ms", 0),
                x.get("reason", "")) for x in rd["bids"]]
    again = lexicographic_assign(bids).assignment
    if again == rd["assignment"]:
        st.success("Re-checked here from the logged bids with the robots' own allocation code: the same "
                   "assignment comes out.")
    else:
        st.error(f"Re-check differs: recomputed {again}, ledger has {rd['assignment']}")


def tab_messages(r: dict) -> None:
    msgs = r["messages"]
    if not msgs:
        st.info("No messages.")
        return
    st.markdown("Every message the robots exchanged, in order. Each is signed with the sender's Ed25519 key "
                "and carries the task-graph fingerprint; a robot ignores anything with a bad signature or a "
                "different graph.")
    kinds = ["REQUEST", "BID_SET", "ENDORSE", "STATUS"]
    pick = st.multiselect("message types", kinds, default=kinds, key=f"mt_{r['id']}")
    rows = []
    for m in msgs:
        if m["type"] not in pick:
            continue
        b = m["body"]
        if m["type"] == "REQUEST":
            what = f"idle: {', '.join(b['participants'])}; ready: {', '.join(b['ready'])}"
        elif m["type"] == "BID_SET":
            what = " | ".join(f"{x['task']}: {x['energy_mJ'] / 1000:.1f} J" if x["feasible"]
                              else f"{x['task']}: cannot" for x in b["bids"])
        elif m["type"] == "ENDORSE":
            what = f"award hash {b['award_hash'][:12]}"
        else:
            what = f"{b['task']} {b['state']}" + (f" ({b['reason']})" if b.get("reason") else "")
        rows.append({"time (s)": m["t"], "round": m["round"], "from": m["sender"], "to": "all",
                     "type": m["type"], "content": what, "signature": m["sig"]})
    st.dataframe(pd.DataFrame(rows), hide_index=True, width="stretch")


def tab_execution(r: dict) -> None:
    robots = sorted(r["team"] or {})
    ev = r["events"]
    if not ev:
        st.info("Nothing was executed.")
        return
    tasks = {t["id"]: t for t in (r["taskgraph"] or {}).get("tasks", [])}
    open_, bars = {}, []
    for e in ev:
        if e["event"] == "start":
            open_[e["task"]] = e
        elif e["task"] in open_:
            s = open_.pop(e["task"])
            bars.append({"robot": e["robot"], "task": e["task"], "start (s)": s["t"], "end (s)": e["t"],
                         "duration (s)": round(e["t"] - s["t"], 1), "outcome": e["event"],
                         "what": task_text(tasks[e["task"]]) if e["task"] in tasks else e["task"]})
    st.markdown("**Who did what, when** (simulated seconds since the mission started). Each bar is one subtask, "
                "from the moment its robot won it to the moment the robot reported it done.")
    df = pd.DataFrame(bars)
    if not df.empty:
        base = alt.Chart(df).encode(y=alt.Y("robot:N", sort=robots, title=None))
        gantt = base.mark_bar(cornerRadius=4, height=22).encode(
            x=alt.X("start (s):Q", title="simulated time (s)"), x2="end (s):Q",
            color=alt.Color("robot:N", scale=colour_scale(robots), title="robot"),
            tooltip=["robot", "task", "what", "start (s)", "end (s)", "duration (s)", "outcome"])
        labels = base.mark_text(align="left", dx=6, color="#ffffff", fontWeight="bold").encode(
            x="start (s):Q", text="task")
        st.altair_chart(axis((gantt + labels).properties(height=60 * len(robots) + 40)), width="stretch")
        st.dataframe(df, hide_index=True, width="stretch")
    m = (r["result"] or {}).get("metrics", {})
    if m.get("measured_energy_J"):
        st.markdown("**Energy.** Two different quantities, so two charts:")
        c1, c2 = st.columns(2)
        meas = pd.DataFrame([{"robot": k, "J": v} for k, v in m["measured_energy_J"].items()])
        c1.markdown("Measured in simulation: positive mechanical work of each robot's motors during this "
                    "mission (read from MuJoCo).")
        c1.altair_chart(axis(alt.Chart(meas).mark_bar(cornerRadius=4, size=28).encode(
            x=alt.X("robot:N", sort=robots, title=None), y=alt.Y("J:Q", title="measured motor work (J)"),
            color=alt.Color("robot:N", scale=colour_scale(robots), legend=None),
            tooltip=["robot", alt.Tooltip("J:Q", format=".0f")]).properties(height=240)), width="stretch")
        won = [{"task": x["task"], "robot": x["robot"], "J": x["energy_mJ"] / 1000}
               for rd in r["rounds"] for x in rd["bids"] if rd["assignment"].get(x["task"]) == x["robot"]]
        if won:
            c2.markdown("Predicted when bidding: the winning bid for each subtask (the cost model the robots "
                        "compare; only its ranking matters for allocation).")
            c2.altair_chart(axis(alt.Chart(pd.DataFrame(won)).mark_bar(cornerRadius=4, size=28).encode(
                x=alt.X("task:N", title=None), y=alt.Y("J:Q", title="predicted energy of winning bid (J)"),
                color=alt.Color("robot:N", scale=colour_scale(robots), title="robot"),
                tooltip=["task", "robot", alt.Tooltip("J:Q", format=".1f")]).properties(height=240)), width="stretch")


def tab_result(r: dict) -> None:
    res = r["result"] or {}
    st.markdown("The evaluator reads object positions **directly from the MuJoCo physics state**; it never "
                "trusts what the robots report.")
    v = res.get("verdict")
    if v:
        st.dataframe(pd.DataFrame([{"goal condition": k, "met": "✅ yes" if ok else "❌ no",
                                    "measured": v["details"][k]} for k, ok in v["atoms"].items()]),
                     hide_index=True, width="stretch")
    for t, why in (res.get("unassignable") or {}).items():
        st.warning(f"{t} was not done: {why}")
    for t, why in (res.get("failed") or {}).items():
        st.error(f"{t} failed: {why}")
    lg = r["ledger"]
    if lg:
        st.markdown(f"**Ledger:** {lg['check']} · identical copy on every robot: "
                    f"{'✅ yes' if lg['identical_on_all_robots'] else '❌ no'}")
        if lg["blocks"]:
            st.dataframe(pd.DataFrame([{"block": b["index"], "round": b["round"],
                                        "award": ", ".join(f"{t}→{x}" for t, x in b["award"].items()) or "-",
                                        "participants": ", ".join(b["participants"]),
                                        "endorsements": b["endorsements"], "hash": b["hash"], "prev": b["prev"]}
                                       for b in lg["blocks"]]), hide_index=True, width="stretch")
    m = res.get("metrics")
    if m:
        c = st.columns(4)
        c[0].metric("simulated time", f"{m['sim_time_s']} s")
        c[1].metric("understand + plan", f"{m['compile_plan_s']} s")
        c[2].metric("bidding rounds", m["rounds"])
        c[3].metric("signed messages", m["messages"])


def show_run(run_id: str) -> None:
    r = load_run(RUNS / run_id)
    sc = scene_yaml((r["run"] or {}).get("scene", ""))
    mission = (r["run"] or {}).get("mission")
    st.subheader(f"Report: {'mission ' + str(mission) + ' · ' if mission else ''}run {run_id}")
    st.caption(f"“{(r['run'] or {}).get('text', '')}”" + (f" · {sc['description']}" if sc.get("description") else ""))
    report_strip(r)
    tabs = st.tabs(["1 · Team", "2 · Understanding", "3 · Task decomposition", "4 · Bidding & allocation",
                    "5 · Robot messages", "6 · Execution", "7 · Result & ledger"])
    for tab, fn in zip(tabs, [lambda: tab_team(r, sc), lambda: tab_understanding(r),
                              lambda: tab_decomposition(r), lambda: tab_bidding(r, sc), lambda: tab_messages(r),
                              lambda: tab_execution(r), lambda: tab_result(r)]):
        with tab:
            fn()


# ---------------------------------------------------------------------------------------- page
st.title("SYNERGIA")
st.caption("Your instruction → understanding → subtasks → robots bid among themselves → allocation → "
           "MuJoCo execution → independent check")

mgr = manager()
sess = mgr.session if mgr.session is not None and mgr.session.alive else None
robot_labels = real_robots()

with st.sidebar:
    st.header("1 · Workspace and robots")
    names = workspaces()
    default_ws = mgr.config[0] if mgr.config else ("uc2_ex2" if "uc2_ex2" in names else names[0])
    ws = st.selectbox("workspace (places and objects)", names, index=names.index(default_ws))
    ysc = scene_yaml(ws)
    st.caption(ysc.get("description", ""))
    default_team = (list(mgr.config[1]) if mgr.config and mgr.config[0] == ws
                    else [ysc["robots"][r]["profile"] for r in sorted(ysc.get("robots", {}))])
    picked = st.multiselect("robots in the team", list(robot_labels), format_func=lambda p: robot_labels[p],
                            default=[p for p in dict.fromkeys(default_team) if p in robot_labels],
                            help="Every robot is a TidyBot mobile base with a real arm from MuJoCo Menagerie.")
    team: list[str] = []
    if picked:
        cols = st.columns(len(picked)) if len(picked) <= 3 else st.columns(3)
        for i, p in enumerate(picked):
            n = cols[i % len(cols)].number_input(f"{p}", 1, 3, value=max(1, default_team.count(p)), key=f"n_{ws}_{p}",
                                                 help=f"how many {robot_labels[p]}")
            team += [p] * int(n)
    cat = catalogue()
    if team:
        st.dataframe(pd.DataFrame([{"robot": f"R{i + 1}", "model": robot_labels[p],
                                    "payload (kg)": cat.robot_profiles[p].payload_kg,
                                    "gripper": ", ".join(cat.robot_profiles[p].grippers)}
                                   for i, p in enumerate(team)]), hide_index=True, width="stretch")
    speed = st.select_slider("simulation speed", [0.5, 1.0, 2.0, 4.0], value=1.0, format_func=lambda v: f"×{v:g}")
    pause = st.select_slider("pause after each decision (for presenting)", [0.0, 1.0, 2.0, 3.0, 5.0], value=2.0,
                             format_func=lambda v: "none" if v == 0 else f"{v:g} s")
    view = st.checkbox("3D view", value=True)
    wanted = (ws, tuple(team))
    label = "Start simulation" if sess is None else ("Restart with this team" if wanted != mgr.config
                                                     else "Reset the world")
    busy = sess is not None and sess.busy
    if st.button(label, type="primary", disabled=not team or len(team) > 6 or busy, width="stretch"):
        with st.spinner("Building the world (robots, arms, objects)…"):
            try:
                sess = mgr.start(ws, team, speed=speed, view=view, stage_pause_s=pause)
                st.session_state["seen_missions"] = 0
                st.session_state.pop("show", None)
            except Exception as ex:
                st.error(f"Could not start: {ex}")
                sess = None
    if len(team) > 6:
        st.error("At most 6 robots.")
    if sess is not None:
        sess.set_speed(speed)
        sess.set_stage_pause(pause)
        if wanted != mgr.config:
            st.info("The running simulation uses a different workspace or team; press the button to switch.")
        if st.button("Stop simulation", disabled=busy, width="stretch"):
            mgr.stop()
            sess = None
            st.rerun()
    st.divider()
    st.header("Past runs")
    runs = sorted((p.name for p in RUNS.glob("*") if (p / "run.json").exists()), reverse=True) if RUNS.exists() else []
    chosen = st.selectbox("open a report", runs, index=None, placeholder="pick a run")

if sess is None:
    st.info("**Step 1.** Choose a workspace and the robots in the sidebar, then press **Start simulation**. "
            "The simulation then keeps running: you can give one instruction after another.")
    if ysc:
        st.markdown(f"**Workspace `{ws}`:** objects you can refer to")
        st.dataframe(pd.DataFrame([{"object": n, "you can call it": ", ".join(o.get("aliases", [])) or n,
                                    "kind": o["kind"], "mass (kg)": o["mass"], "starts at": o["at"]}
                                   for n, o in ysc.get("objects", {}).items()]), hide_index=True, width="stretch")
        st.dataframe(pd.DataFrame([{"place": n, "you can call it": ", ".join(p.get("aliases", [])) or n,
                                    "holds": "one object" if p.get("kind", "slot") == "slot" else "many objects"}
                                   for n, p in ysc.get("places", {}).items()]), hide_index=True, width="stretch")
else:
    snap0 = sess.snapshot()
    st.markdown("### 2 · Give the robots an instruction")
    left, right = st.columns([3, 2])
    with left:
        ex = EXAMPLES.get(snap0["scene"], [""])
        with st.form("instruction", clear_on_submit=False, border=True):
            text = st.text_area("instruction in plain language", ex[0] if not snap0["history"] else "", height=80,
                                placeholder="e.g. " + ex[0])
            provs = providers()
            c1, c2 = st.columns([2, 1])
            prov = c1.selectbox("understood by", provs,
                                help="An LLM needs its key in .env and a model name in configs/llm.yaml; "
                                     "the keyword parser works offline for simple 'put X on Y' instructions.")
            send = c2.form_submit_button("Send to robots", type="primary", disabled=sess.busy, width="stretch")
        if send:
            if "(not set up)" in prov:
                st.error(f"{prov.split()[0]} is not set up: add its key to .env and a model to configs/llm.yaml.")
            elif not text.strip():
                st.error("Type an instruction first.")
            elif not sess.submit(text, None if prov.startswith("keyword") else prov):
                st.warning("The robots are still busy with the previous instruction.")
            else:
                st.session_state.pop("show", None)
        st.caption("Examples: " + " · ".join(f"“{e}”" for e in ex))
        with st.expander("What can I refer to? (objects, where they are now, places)"):
            hint_box(snap0)
    with right:
        if snap0["history"]:
            st.markdown("**Missions in this session**")
            st.dataframe(pd.DataFrame([{"#": h["no"], "instruction": h["text"], "result": h["status"]}
                                       for h in reversed(snap0["history"])]), hide_index=True, width="stretch",
                         height=min(240, 38 + 35 * len(snap0["history"])))
        else:
            st.markdown("**Team in this session**")
            team_table(snap0["team"])

    if mgr.viewer is not None:
        st.markdown("### 3 · Live 3D view")
        components.iframe(VIEWER_URL, height=520)
        st.caption(f"MuJoCo web viewer, live for the whole session (drag to rotate, scroll to zoom out). "
                   f"If it stays blank, open {VIEWER_URL} in a new tab.")
    elif mgr.viewer_error:
        st.warning(f"3D view unavailable ({mgr.viewer_error}); the live map below still shows every robot.")
    st.markdown("### 4 · What the robots are doing")
    live_panel()

target = chosen or st.session_state.get("show")
if target and (RUNS / target / "run.json").exists():
    st.divider()
    show_run(target)

"""SYNERGIA dashboard: set up a workspace and a robot team, give one instruction after another, and
watch every layer of the system work, in the order it happens:

  ① Set-up          workspace (from the library or an imported file), objects (from the object
                    library), robots (by what they are for, with the arm model alongside)
  ② Instruction     one input: write a task, or start from a ready-made one
  ③ Understanding   the goal state the language layer extracted
  ④ Decomposition   the planner's subtasks as a dependency graph (DAG)
  ⑤ Bidding         the robots' signed conversation, as a message sequence chart, and the bid matrix
  ⑥ Allocation      who got which subtask, and why (capabilities, cost arithmetic, every alternative)
  ⑦ Execution       the live MuJoCo 3D view, a top-down map and a timeline
  ⑧ Check           an independent verdict from the physics state, and the robots' ledger

The simulation keeps running between instructions (the 3D view never disconnects). Every mission
is also written to runs/<id>/, and any saved run can be re-opened in the same layered view.

Run with `synergia ui` (or `streamlit run src/synergia/ui/app.py`).
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

import altair as alt
import pandas as pd
import streamlit as st
import yaml

from synergia import CONFIG_DIR, REPO_ROOT
from synergia.catalogue import load_catalogue
from synergia.colors import robot_hex
from synergia.library import (add_library_object, display_name, free_places, import_workspace, layout_warnings,
                              load_workspace, object_library, remove_object, suggest_tasks, workspace_index)
from synergia.pipeline import VIEWER_URL
from synergia.scene import scene_from_dict, team_layout
from synergia.session import SessionManager
from synergia.ui import diagrams as dg
from synergia.ui.explain import capability_text, cost_breakdown, rank_assignments, why_winner

RUNS = REPO_ROOT / "runs"
INK, INK2, GRID = "#1f2328", "#5b6068", "#e7e7e7"
OWN = "✏️  Write my own task"
STEPS = [("setup", "Set-up"), ("instruction", "Instruction"), ("understood", "Understanding"),
         ("plan", "Decomposition"), ("bidding", "Bidding"), ("allocation", "Allocation"),
         ("executing", "Execution"), ("result", "Check")]
ENERGY_NOTE = ("⚠️ Predicted energy is an **uncalibrated** model estimate (rolling resistance plus a fixed cost per "
               "grasp). It ranks bids consistently, but its joules differ from the motor work measured in the "
               "simulation; do not read energy savings from it. `synergia calibrate-energy` compares the two over "
               "saved runs and suggests fitted coefficients per robot type.")
STATUS_ICON = {"SUCCESS": "✅", "REJECTED": "⛔", "PARTIAL": "⚠️", "FAILED": "❌", "UNPLANNABLE": "⛔", "ERROR": "❗",
               "NEEDS_CONFIRMATION": "❓"}

st.set_page_config(page_title="SYNERGIA", page_icon="🤖", layout="wide")
st.markdown("""
<style>
.block-container {padding-top: 2.2rem; max-width: 1500px;}
.syn-steps {display:flex; flex-wrap:wrap; gap:6px; margin:4px 0 10px 0;}
.syn-step {padding:4px 11px; border-radius:999px; font-size:0.83rem; border:1px solid #d5d8dd; color:#5b6068;
           background:#f6f7f9; white-space:nowrap;}
.syn-step.done {background:#e3f4e8; border-color:#9fd5b2; color:#17643a;}
.syn-step.active {background:#e3eefc; border-color:#8db8ef; color:#1a4f91; font-weight:600;}
.syn-step.fail {background:#fde4e4; border-color:#efb0b0; color:#9b2121;}
.syn-arrow {color:#b0b4ba; align-self:center; font-size:0.8rem;}
.syn-h {display:flex; align-items:center; gap:10px; margin:0 0 2px 0;}
.syn-n {width:30px; height:30px; border-radius:50%; background:#1f2328; color:#fff; display:flex;
        align-items:center; justify-content:center; font-weight:700; font-size:0.95rem; flex:none;}
.syn-n.wait {background:#c9ccd1;}
.syn-n.done {background:#1e9e55;}
.syn-t {font-size:1.22rem; font-weight:700; color:#1f2328;}
.syn-badge {font-size:0.75rem; padding:2px 8px; border-radius:999px; background:#eef0f3; color:#5b6068;}
.syn-badge.live {background:#e3eefc; color:#1a4f91;}
.syn-badge.ok {background:#e3f4e8; color:#17643a;}
.syn-badge.bad {background:#fde4e4; color:#9b2121;}
.syn-sub {color:#5b6068; font-size:0.9rem; margin:0 0 8px 40px;}
.syn-card {border:1px solid #e1e4e8; border-radius:10px; padding:10px 12px; background:#fff; height:100%;}
.syn-chip {display:inline-block; padding:2px 9px; margin:2px 4px 2px 0; border-radius:999px; background:#f1f3f5;
           border:1px solid #e1e4e8; font-size:0.82rem;}
.syn-goal {display:inline-block; padding:6px 12px; margin:3px 6px 3px 0; border-radius:8px; background:#f6f8fa;
           border:1px solid #dfe3e8; font-size:0.92rem;}
.syn-dot {display:inline-block; width:10px; height:10px; border-radius:3px; margin-right:6px; vertical-align:middle;}
</style>
""", unsafe_allow_html=True)


# ============================================================================== shared resources
@st.cache_resource
def manager() -> SessionManager:
    """One live session per dashboard process (the 3D viewer owns one port)."""
    m = SessionManager()
    m.ui = {}                    # the set-up behind the running session, so a new browser tab sees it
    return m


@st.cache_resource
def catalogue():
    return load_catalogue()


@st.cache_data
def library_objects() -> dict:
    return object_library()


@st.cache_data
def library_workspaces() -> list[dict]:
    return workspace_index()


def _json(p: Path, default=None):
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def _jsonl(p: Path) -> list[dict]:
    if not p.exists():
        return []
    return [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()]


@st.cache_data(max_entries=2000)
def run_label(run_id: str) -> str:
    """'6 Dec 14:18 · ✅ Laboratory: sample handling · “put the sample vial…”' for a saved run."""
    import datetime as dt
    path = RUNS / run_id
    run, res = _json(path / "run.json", {}), _json(path / "result.json", {})
    try:
        when = dt.datetime.strptime(run_id[:16], "%Y%m%dT%H%M%SZ").replace(tzinfo=dt.timezone.utc).astimezone()
        stamp = f"{when.day} {when:%b %H:%M}"
    except ValueError:
        stamp = run_id[:16]
    titles = {w["name"]: w["title"] for w in library_workspaces()}
    text = run.get("text", "")
    text = text if len(text) <= 48 else text[:46] + "…"
    return (f"{stamp} · {STATUS_ICON.get(res.get('status'), '⏳')} {titles.get(run.get('scene'), run.get('scene', ''))} · "
            f"“{text}”")


def real_robots() -> dict:
    cat = catalogue()
    return {n: p for n, p in cat.robot_profiles.items() if p.adapter == "mobile_manipulator"}


def robot_label(profile: str) -> str:
    p = catalogue().robot_profiles[profile]
    return f"{p.role or p.label} ({p.label})"


def kind_label(kind: str) -> str:
    k = catalogue().object_kinds.get(kind)
    return (k.label if k and k.label else kind)


def providers() -> list[str]:
    cfg = yaml.safe_load((CONFIG_DIR / "llm.yaml").read_text(encoding="utf-8"))
    from synergia.compiler.llm import load_dotenv
    load_dotenv()
    out = ["Built-in parser (offline, no LLM)"]
    for name, p in sorted(cfg.get("providers", {}).items()):
        ok = bool(os.environ.get(p["key_env"])) and bool(p.get("model"))
        out.append(f"LLM: {name}" if ok else f"LLM: {name} (not set up)")
    return out


def colours_for(team: dict) -> dict:
    robots = sorted(team)
    return {r: robot_hex(r, robots) for r in robots}


def dot(colour: str) -> str:
    return f"<span class='syn-dot' style='background:{colour};border:1px solid rgba(0,0,0,0.25)'></span>"


def axis(ch):
    return ch.configure_axis(gridColor=GRID, labelColor=INK2, titleColor=INK2).configure_view(strokeWidth=0)


def rgba_hex(c, kind: str | None = None) -> str:
    """An object's colour as hex: its own colour, else its kind's colour in the 3D scene."""
    if not c:
        from synergia.scene.builder import _KIND_RGBA
        c = _KIND_RGBA.get(kind or "", [0.33, 0.33, 0.33, 1])
    return "#" + "".join(f"{round(float(v) * 255):02x}" for v in c[:3])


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


def svg_image(svg: str) -> None:
    """Show an SVG drawing at its natural size (scaled down to fit), as an image."""
    import base64
    import re
    m = re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', svg)
    w = float(m.group(1)) if m else 900
    b64 = base64.b64encode(svg.encode("utf-8")).decode("ascii")
    st.markdown(f"<img src='data:image/svg+xml;base64,{b64}' style='width:100%;max-width:{w:.0f}px;height:auto'/>",
                unsafe_allow_html=True)


def section(no: int, title: str, sub: str = "", state: str = "wait", badge: str = "") -> None:
    cls = {"done": "done", "live": "", "wait": "wait", "bad": ""}.get(state, "")
    bcls = {"done": "ok", "live": "live", "bad": "bad"}.get(state, "")
    b = f"<span class='syn-badge {bcls}'>{badge}</span>" if badge else ""
    st.markdown(f"<div class='syn-h'><div class='syn-n {cls}'>{no}</div><div class='syn-t'>{title}</div>{b}</div>"
                + (f"<div class='syn-sub'>{sub}</div>" if sub else ""), unsafe_allow_html=True)


def stepper(active: str, done: set, failed: str | None = None) -> None:
    out = []
    for i, (k, name) in enumerate(STEPS):
        cls = "fail" if k == failed else ("done" if k in done else ("active" if k == active else ""))
        out.append(f"<span class='syn-step {cls}'>{i + 1} · {name}</span>")
    st.markdown("<div class='syn-steps'>" + "<span class='syn-arrow'>›</span>".join(out) + "</div>",
                unsafe_allow_html=True)


# ============================================================================== mission data (live or saved)
def _places(raw_places: dict) -> dict:
    return {n: {"pos": list(p["pos"]), "kind": p.get("kind", "slot"), "radius": p.get("radius", 0.12),
                "aliases": list(p.get("aliases", []))} for n, p in raw_places.items()}


def _objects(raw_objects: dict) -> dict:
    return {n: {"label": o.get("label") or (o.get("aliases") or [n.replace("_", " ")])[0], "kind": o["kind"],
                "mass_kg": o.get("mass", o.get("mass_kg")), "color": o.get("color"),
                "aliases": list(o.get("aliases", []))} for n, o in raw_objects.items()}


def mission_from_run(run_id: str) -> dict | None:
    """A saved run (runs/<id>/) in the same shape as a live mission, so one view shows both."""
    path = RUNS / run_id
    run = _json(path / "run.json")
    if run is None:
        return None
    res = _json(path / "result.json") or {}
    sc = _json(path / "scene.json")
    if sc is None:
        try:
            sc = load_workspace(run.get("scene", ""))
        except Exception:
            sc = {"places": {}, "objects": {}}
    goal, graph = _json(path / "goal.json"), _json(path / "taskgraph.json")
    if goal:
        understood = {"ok": True, "goal": goal}
    elif res:
        understood = {"ok": False, "errors": res.get("errors") or [res.get("message", "")]}
    else:
        understood = None
    if graph:
        plan = {"ok": True, "steps": _json(path / "plan.json") or [], "graph": graph}
    elif res.get("status") == "UNPLANNABLE":
        plan = {"ok": False, "error": res.get("message", "")}
    else:
        plan = None
    rounds: dict[str, dict] = {}

    def rd(n) -> dict:
        return rounds.setdefault(str(n), {"request": None, "bids": {}, "endorse": {}, "commit": None})

    messages = _jsonl(path / "messages.jsonl")
    for m in messages:
        if m["type"] == "REQUEST":
            rd(m["round"])["request"] = {"sender": m["sender"], "t": m["t"]} | m["body"]
        elif m["type"] == "BID_SET":
            rd(m["round"])["bids"][m["sender"]] = m["body"]["bids"]
        elif m["type"] == "ENDORSE":
            rd(m["round"])["endorse"][m["sender"]] = m["body"]["award_hash"][:12]
    ledger = _json(path / "ledger.json") or {}
    blocks = {b["round"]: b for b in ledger.get("blocks", [])}
    for r in _jsonl(path / "rounds.jsonl"):
        b = blocks.get(r["round"], {})
        rd(r["round"])["commit"] = {"award": r["assignment"], "participants": r["participants"],
                                    "award_hash": b.get("award_hash", "")[:12], "index": b.get("index", "?"),
                                    "hash": b.get("hash", "")[:12]}
    narration = path / "narration.txt"
    return {"no": run.get("mission"), "text": run.get("text", ""), "compiler": run.get("compiler", ""),
            "stage": "result" if res else "start", "team": _json(path / "team.json") or {},
            "places": _places(sc.get("places", {})), "objects": _objects(sc.get("objects", {})),
            "objects_before": run.get("objects", {}), "lost": run.get("unavailable_objects", {}),
            "understood": understood, "plan": plan, "rounds": rounds, "messages": messages,
            "events": _jsonl(path / "events.jsonl"), "result": res or None, "ledger": ledger,
            "lines": narration.read_text(encoding="utf-8").splitlines() if narration.exists() else [],
            "run_id": run_id, "scene": run.get("scene", ""), "live": False}


def mission_from_live(snap: dict) -> dict | None:
    m = snap.get("mission")
    if m is None:
        return None
    out = dict(m)
    out["team"] = m.get("team") or snap["team"]
    out["places"] = snap["places"]
    out["objects"] = {n: {"label": o.get("label") or n, "kind": o["kind"], "mass_kg": o["mass_kg"],
                          "color": o.get("color"), "aliases": o.get("aliases", [])}
                      for n, o in snap["object_info"].items()}
    out["live"] = True
    out["run_id"] = Path(m["run_dir"]).name if m.get("run_dir") else None
    return out


def tasks_of(m: dict) -> dict:
    p = m.get("plan") or {}
    return {t["id"]: t for t in p.get("graph", {}).get("tasks", [])} if p.get("ok") else {}


def task_status(m: dict, snap: dict | None) -> dict:
    """subtask -> {state, robot, phase}: waiting / ready / running / done / failed / unassignable."""
    g = (m.get("plan") or {}).get("graph") or {"tasks": [], "edges": []}
    out: dict[str, dict] = {}
    for e in m.get("events", []):
        if e["event"] == "start":
            out[e["task"]] = {"state": "running", "robot": e["robot"]}
        else:
            out[e["task"]] = {"state": "done" if e["event"] == "done" else "failed", "robot": e["robot"]}
    unassignable = ((m.get("result") or {}).get("unassignable") or {})
    preds: dict[str, set] = {t["id"]: set() for t in g["tasks"]}
    for a, b in g["edges"]:
        preds[b].add(a)
    for t in g["tasks"]:
        tid = t["id"]
        if tid in out:
            if out[tid]["state"] == "running" and snap:
                r = snap["robots"].get(out[tid]["robot"], {})
                if r.get("task") == tid and r.get("phase"):
                    out[tid]["phase"] = phase_text(r["phase"])
            continue
        if tid in unassignable:
            out[tid] = {"state": "unassignable"}
        elif all(out.get(p, {}).get("state") == "done" for p in preds[tid]):
            out[tid] = {"state": "ready"}
        else:
            out[tid] = {"state": "waiting"}
    return out


def progress(m: dict) -> tuple[str, set, str | None]:
    """(active step, finished steps, failed step) for the stepper."""
    done = {"setup", "instruction"}
    res = m.get("result") or {}
    u, p = m.get("understood"), m.get("plan")
    failed = None
    if u is None:
        return "understood", done, None
    if not u.get("ok"):
        return "understood", done, "understood"
    if res.get("status") == "NEEDS_CONFIRMATION":
        return "understood", done, "understood"          # stopped here: waiting for the user's confirmation
    done.add("understood")
    if p is None:
        return "plan", done, None
    if not p.get("ok"):
        return "plan", done, "plan"
    done.add("plan")
    if not p["graph"]["tasks"]:
        return "result", done | {"bidding", "allocation", "executing", "result"}, None
    if any(r.get("commit") for r in m["rounds"].values()):
        done |= {"bidding", "allocation"}
    if m["rounds"] and not done >= {"bidding"}:
        return "bidding", done, None
    if res:
        done.add("executing")
        if res.get("status") == "SUCCESS":
            done.add("result")
        else:
            failed = "result"
        return "result", done, failed
    if m.get("events"):
        return "executing", done, None
    return ("bidding" if "bidding" not in done else "executing"), done, None


# ============================================================================== ① set-up
def ws_key_of(name: str, ws: dict) -> str:
    return f"{name}:{hashlib.sha1(json.dumps(ws, sort_keys=True, default=str).encode()).hexdigest()[:10]}"


def init_state(mgr: SessionManager) -> None:
    ss = st.session_state
    if "ws_name" in ss:
        return
    ui = getattr(mgr, "ui", {}) or {}
    ss["imported"] = dict(ui.get("imported", {}))
    if ui.get("ws_name") and mgr.session is not None:
        ss["ws_name"], ss["ws"] = ui["ws_name"], json.loads(json.dumps(ui["ws"]))
        ss["team_counts"] = dict(ui.get("team_counts", {}))
    else:
        ss["ws_name"] = "uc2_ex2"
        ss["ws"] = load_workspace("uc2_ex2")
        ss["team_counts"] = default_counts(ss["ws"])
    ss["ws_pick"] = ss["ws_name"]


def default_counts(ws: dict) -> dict:
    counts: dict[str, int] = {}
    for r in sorted(ws.get("robots", {})):
        p = ws["robots"][r]["profile"]
        if p in real_robots():
            counts[p] = counts.get(p, 0) + 1
    return counts or {"ur5e": 1}


def all_workspaces() -> dict[str, dict]:
    out = {w["name"]: w for w in library_workspaces()}
    for n, raw in st.session_state.get("imported", {}).items():
        out[f"import:{n}"] = {"name": f"import:{n}", "title": raw.get("title", n), "category": "Imported",
                              "description": raw.get("description", "")}
    return out


def _on_ws_pick() -> None:
    ss = st.session_state
    name = ss["ws_pick"]
    ss["ws_name"] = name
    ss["ws"] = (json.loads(json.dumps(ss["imported"][name[7:]])) if name.startswith("import:")
                else load_workspace(name))
    ss["team_counts"] = default_counts(ss["ws"])
    ss.pop("instr", None)


def team_list() -> list[str]:
    out = []
    for p in real_robots():
        out += [p] * int(st.session_state["team_counts"].get(p, 0))
    return out


def workspace_map(ws: dict, n_robots: int, team: list[str]) -> alt.LayerChart | None:
    try:
        scene = scene_from_dict(ws, catalogue())
    except ValueError:
        return None
    places = pd.DataFrame([{"place": dg.place_name(_places(ws["places"]), n), "x": p.pos[0], "y": p.pos[1],
                            "holds": "many objects (bin)" if p.kind == "bin" else "one object",
                            "kind": p.kind} for n, p in scene.places.items()])
    from synergia.scene.builder import start_xy
    objs = pd.DataFrame([{"object": o.label or n.replace("_", " "), "x": start_xy(scene, n)[0],
                          "y": start_xy(scene, n)[1], "kind": kind_label(o.kind), "mass (kg)": o.mass_kg,
                          "colour": rgba_hex(o.color, o.kind)}
                         for n, o in scene.objects.items()])
    docks = team_layout(scene, max(1, n_robots)) if n_robots else []
    robots = sorted(f"R{i + 1}" for i in range(len(docks)))
    bots = pd.DataFrame([{"robot": f"R{i + 1}", "x": x, "y": y,
                          "what": robot_label(team[i]) if i < len(team) else ""} for i, (x, y) in enumerate(docks)])
    xs = [*places["x"], *(bots["x"] if not bots.empty else [])]
    ys = [*places["y"], *(bots["y"] if not bots.empty else [])]
    X = alt.X("x:Q", scale=alt.Scale(domain=[min(xs) - 0.7, max(xs) + 0.7]), title=None, axis=None)
    Y = alt.Y("y:Q", scale=alt.Scale(domain=[min(ys) - 0.5, max(ys) + 0.5]), title=None, axis=None)
    layers = [alt.Chart(places).mark_square(size=900, opacity=0.9).encode(
                  X, Y, color=alt.Color("kind:N", scale=alt.Scale(domain=["slot", "bin"], range=["#d9dde3", "#e9dcc6"]),
                                        legend=None), tooltip=["place", "holds"]),
              alt.Chart(places).mark_text(dy=24, color=INK2, fontSize=11).encode(X, Y, text="place")]
    if not objs.empty:
        layers += [alt.Chart(objs).mark_point(shape="diamond", size=220, filled=True, opacity=1).encode(
                       X, Y, color=alt.Color("colour:N", scale=None), tooltip=["object", "kind", "mass (kg)"]),
                   alt.Chart(objs).mark_text(dy=-14, color=INK, fontSize=11, fontWeight="bold").encode(X, Y, text="object")]
    if not bots.empty:
        cs = alt.Scale(domain=robots, range=[robot_hex(r, robots) for r in robots])
        layers += [alt.Chart(bots).mark_circle(size=520, opacity=1, stroke="#fff", strokeWidth=2).encode(
                       X, Y, color=alt.Color("robot:N", scale=cs, legend=None), tooltip=["robot", "what"]),
                   alt.Chart(bots).mark_text(color="#ffffff", fontWeight="bold", fontSize=10).encode(X, Y, text="robot")]
    return axis(alt.layer(*layers).resolve_scale(color="independent").properties(height=300))


def can_handle(profile, obj: dict) -> tuple[bool, str]:
    cat = catalogue()
    need = round(float(obj["mass"]) * cat.safety_factor, 3)
    kind = cat.object_kinds[obj["kind"]]
    if profile.payload_kg + 1e-9 < need:
        return False, "too heavy"
    if not set(profile.grippers) & set(kind.grippers):
        return False, "wrong gripper"
    return True, ""


def setup_panel(mgr: SessionManager, running_same: bool) -> None:
    ss = st.session_state
    cat = catalogue()
    tab_ws, tab_obj, tab_rob = st.tabs(["🏠  Workspace", "📦  Objects", "🤖  Robots"])
    with tab_ws:
        wss = all_workspaces()
        cats = list(dict.fromkeys(["Laboratory", "Kitchen and home", "Warehouse", "Demo scenarios", "Imported"]
                                  + [w["category"] for w in wss.values()]))
        cats = [c for c in cats if any(w["category"] == c for w in wss.values())]
        cur_cat = wss.get(ss["ws_name"], {}).get("category", cats[0])
        c1, c2 = st.columns([1, 2])
        cat_pick = c1.selectbox("Type of place", cats, index=cats.index(cur_cat) if cur_cat in cats else 0,
                                key="ws_cat")
        names = [n for n, w in wss.items() if w["category"] == cat_pick]
        if ss["ws_pick"] not in names:
            ss["ws_pick"] = names[0]
            _on_ws_pick()
        c2.selectbox("Workspace", names, key="ws_pick", format_func=lambda n: wss[n]["title"], on_change=_on_ws_pick)
        ws = ss["ws"]
        st.caption(ws.get("description", ""))
        left, right = st.columns([3, 2])
        with left:
            ch = workspace_map(ws, len(team_list()), team_list())
            if ch is not None:
                st.altair_chart(ch, width="stretch")
            st.caption("Seen from above: grey squares hold one object, beige squares are bins (hold many), "
                       "diamonds are objects, coloured circles are where your robots wait.")
        with right:
            pl = _places(ws["places"])
            st.markdown("**Places you can name in a task**")
            st.markdown(" ".join(f"<span class='syn-chip'>{dg.place_name(pl, n)}"
                                 f"{' 🧺' if p['kind'] == 'bin' else ''}</span>" for n, p in pl.items()),
                        unsafe_allow_html=True)
            for w in layout_warnings(ws):
                st.warning(w)
            with st.expander("Import a workspace from a file (.yaml)"):
                st.caption("Same format as the files in configs/scenes: places (pos, kind slot/bin, aliases), "
                           "objects (kind, mass, at), optional title, description and tasks.")
                up = st.file_uploader("workspace file", type=["yaml", "yml"], label_visibility="collapsed")
                if up is not None and st.button("Add to my workspaces", key="imp_btn"):
                    try:
                        raw, warns = import_workspace(up.getvalue().decode("utf-8-sig"), cat)
                        ss["imported"][raw["name"]] = raw
                        mgr.ui["imported"] = dict(ss["imported"])
                        ss["pending_ws"] = f"import:{raw['name']}"
                        st.toast(f"Imported “{raw['title']}”." + (" " + " ".join(warns) if warns else ""))
                        st.rerun()
                    except ValueError as ex:
                        st.error(f"Could not import: {ex}")
    with tab_obj:
        ws = ss["ws"]
        objs = ws.get("objects", {})
        team = team_list()
        profiles = real_robots()
        rows = []
        for n, o in objs.items():
            who = sorted({robot_label(p) for p in set(team) if can_handle(profiles[p], o)[0]})
            rows.append({"object": display_name(n, o), "type": kind_label(o["kind"]), "weight (kg)": o["mass"],
                         "is at": dg.place_name(_places(ws["places"]), o["at"]),
                         "call it": ", ".join(o.get("aliases", [])[:3]) or n.replace("_", " "),
                         "who in your team can move it": ", ".join(who) or "⚠️ nobody"})
        if rows:
            st.dataframe(pd.DataFrame(rows), hide_index=True, width="stretch")
        else:
            st.info("This workspace has no objects yet: add some from the library below.")
        st.markdown("**Add an object from the library**")
        lib = library_objects()
        lcats = list(dict.fromkeys(o["category"] for o in lib.values()))
        a1, a2, a3, a4 = st.columns([1.1, 1.6, 1.3, 0.8])
        lc = a1.selectbox("Category", lcats, key="lib_cat")
        items = [k for k, o in lib.items() if o["category"] == lc]
        item = a2.selectbox("Object", items, key="lib_item",
                            format_func=lambda k: f"{lib[k]['label']} · {kind_label(lib[k]['kind'])}, {lib[k]['mass']:g} kg")
        free = free_places(ws)
        pl = _places(ws["places"])
        place = a3.selectbox("Put it on", free, key="lib_place", format_func=lambda n: dg.place_name(pl, n),
                             disabled=not free)
        a4.markdown("<div style='height:28px'></div>", unsafe_allow_html=True)
        if a4.button("➕ Add", disabled=not free, width="stretch"):
            try:
                ss["ws"], new = add_library_object(ws, item, place, cat)
                st.toast(f"Added {ss['ws']['objects'][new]['label']} on {dg.place_name(pl, place)}")
                st.rerun()
            except ValueError as ex:
                st.error(str(ex))
        if not free:
            st.caption("Every place already holds an object; remove one first.")
        if objs:
            r1, r2, r3 = st.columns([2.7, 0.8, 1.3])
            gone = r1.selectbox("Remove an object", list(objs), key="rm_obj",
                                format_func=lambda n: display_name(n, objs[n]))
            r2.markdown("<div style='height:28px'></div>", unsafe_allow_html=True)
            if r2.button("🗑 Remove", width="stretch"):
                ss["ws"] = remove_object(ws, gone)
                st.rerun()
            r3.markdown("<div style='height:28px'></div>", unsafe_allow_html=True)
            if r3.button("↺ Original objects", width="stretch"):
                name = ss["ws_name"]
                base = ss["imported"][name[7:]] if name.startswith("import:") else load_workspace(name)
                ss["ws"] = json.loads(json.dumps(base))
                st.rerun()
    with tab_rob:
        st.markdown("Every robot is a **mobile manipulator**: a wheeled base (Stanford TidyBot) carrying a real "
                    "robot arm (models from MuJoCo Menagerie). Choose how many of each you want (up to 6 in total).")
        profiles = real_robots()
        cols = st.columns(len(profiles))
        for col, (pname, p) in zip(cols, profiles.items()):
            with col.container(border=True):
                st.markdown(f"**{p.role or p.label}**")
                st.caption(f"Arm: {p.label}")
                st.markdown(f"<div style='font-size:0.85rem'>Carries up to <b>{p.payload_kg / cat.safety_factor:.2g} kg</b> "
                            f"<span style='color:#5b6068'>(rated {p.payload_kg:g} kg)</span><br/>{p.summary}</div>",
                            unsafe_allow_html=True)
                v = st.number_input("how many", 0, 3, value=int(ss["team_counts"].get(pname, 0)), key=f"cnt_{pname}_{ss['ws_name']}")
                ss["team_counts"][pname] = int(v)
        team = team_list()
        if team:
            names = sorted(f"R{i + 1}" for i in range(len(team)))
            st.markdown("**Your team:** " + " ".join(
                f"{dot(robot_hex(f'R{i + 1}', names))}<b>R{i + 1}</b> {robot_label(p)} &nbsp;"
                for i, p in enumerate(team)), unsafe_allow_html=True)
        objs = ss["ws"].get("objects", {})
        nobody = [display_name(n, o) for n, o in objs.items()
                  if not any(can_handle(profiles[p], o)[0] for p in set(team))]
        if nobody:
            st.warning("Nobody in this team can move: " + ", ".join(nobody) +
                       ". You can still try; the robots will refuse with a reason.")
        if len(team) > 6:
            st.error("At most 6 robots.")


# ============================================================================== ③–⑧ mission layers
def layer_understanding(m: dict) -> None:
    u = m.get("understood")
    state = "wait" if u is None else ("done" if u.get("ok") else "bad")
    section(3, "Understanding", "The language layer turns your sentence into a goal state: where things must "
            "end up. It is checked against the workspace before anything is planned.", state,
            {"wait": "working…", "done": "understood", "bad": "not understood"}[state])
    with st.container(border=True):
        st.markdown(f"**You said:** “{m['text']}”  ·  understood by `{m.get('compiler') or m.get('provider', '')}`")
        if m.get("lost"):
            st.warning("Not available for this instruction: " + "; ".join(f"{o} ({w})" for o, w in m["lost"].items()))
        if u is None:
            st.caption("…")
            return
        if not u.get("ok"):
            st.error("Not understood: " + "; ".join(u.get("errors") or []))
            st.caption("Tip: name the objects and places as listed under ① Set-up, e.g. “put the apple in the "
                       "fruit bowl”. Several moves can be joined with commas and “and”.")
            return
        objs, pl = m["objects"], m["places"]
        chips = []
        for a in u["goal"]["goal"]:
            if a["pred"] in ("at", "in"):
                chips.append(f"<span class='syn-goal'>{dot(rgba_hex(objs.get(a['args'][0], {}).get('color'), objs.get(a['args'][0], {}).get('kind')))}"
                             f"<b>{dg.obj_name(objs, a['args'][0])}</b> ends up at "
                             f"<b>{dg.place_name(pl, a['args'][-1])}</b></span>")
            elif a["pred"] == "free":
                chips.append(f"<span class='syn-goal'><b>{dg.place_name(pl, a['args'][0])}</b> ends up empty</span>")
        st.markdown("**Goal state:** " + "".join(chips), unsafe_allow_html=True)
        if u["goal"].get("unparsed"):
            st.warning(f"Not understood (reported, not guessed): {u['goal']['unparsed']}")
        with st.expander("Formal goal (what the planner receives)"):
            st.code("\n".join(f"{a['pred']}({', '.join(a['args'])})" for a in u["goal"]["goal"]), language=None)


def layer_decomposition(m: dict, snap: dict | None) -> None:
    p = m.get("plan")
    state = "wait" if p is None else ("done" if p.get("ok") else "bad")
    n = len(p["graph"]["tasks"]) if p and p.get("ok") else 0
    section(4, "Task decomposition", "A deterministic A* planner over the catalogue's move operators works out the fewest moves "
            "(shortest carrying as tie-break, the same plan on every run), "
            "then turns them into a dependency graph (DAG). An arrow means “must finish before”; subtasks with "
            "no path between them can run at the same time on different robots.", state,
            {"wait": "planning…", "done": f"{n} subtask(s)", "bad": "no plan"}[state])
    with st.container(border=True):
        if p is None:
            st.caption("…")
            return
        if not p.get("ok"):
            st.error(f"No plan: {p.get('error')}")
            return
        g = p["graph"]
        if not g["tasks"]:
            st.success("Nothing to do: the goal already holds.")
            return
        status = task_status(m, snap)
        st.graphviz_chart(dg.task_dag_dot(g, m["places"], m["objects"], status, colours_for(m["team"])),
                          width="stretch" if dg.dag_direction(g) == "LR" else "content")
        wv = dg.waves(g)
        tasks = tasks_of(m)
        st.markdown("**Order of work:** " + "  →  ".join(
            f"wave {i + 1}: " + ", ".join(f"<b>{t}</b> ({dg.obj_name(m['objects'], tasks[t]['object'])})" for t in w)
            + (" <i>(in parallel)</i>" if len(w) > 1 else "") for i, w in enumerate(wv)), unsafe_allow_html=True)
        legend = " ".join(f"<span class='syn-chip' style='background:{dg.STATE_FILL[s]};border-color:{dg.STATE_EDGE[s]}'>"
                          f"{t}</span>" for s, t in [("waiting", "waiting"), ("ready", "ready to bid"),
                                                     ("running", "in progress"), ("done", "done"), ("failed", "failed")])
        st.markdown(f"<span style='color:#5b6068;font-size:0.85rem'>Box colours:</span> {legend}", unsafe_allow_html=True)
        with st.expander("Subtask details (what a robot needs to be allowed to bid)"):
            st.dataframe(pd.DataFrame([{"subtask": t["id"], "object": dg.obj_name(m["objects"], t["object"]),
                                        "from": dg.place_name(m["places"], t["src"]),
                                        "to": dg.place_name(m["places"], t["dst"]), "weight (kg)": t["mass_kg"],
                                        "robot must lift ≥ (kg)": t["payload_kg"],
                                        "grippers that fit": ", ".join(t["grippers"]),
                                        "after": ", ".join(a for a, b in g["edges"] if b == t["id"]) or "—"}
                                       for t in g["tasks"]]), hide_index=True, width="stretch")
            st.caption(f"Required lift = weight × safety factor {catalogue().safety_factor}. Plan steps: "
                       + " → ".join(p.get("steps", [])) + f". Graph fingerprint `{g.get('hash', '')[:16]}`: every robot "
                       "checks it on every message, so all of them bid on exactly these subtasks.")


HOW_THEY_TALK = """
Each robot is its own software agent with **its own signing key, its own copy of the task graph and its own
ledger**. There is no central computer handing out work: robots only **broadcast signed messages** on a shared
bus that every robot hears (simulated here, delivered 50 times a second; on real robots this would be a
network topic such as ROS 2 / DDS or Wi-Fi multicast). A round has four steps:

1. **Propose (REQUEST)** · the idle robot with the lowest name says: *these robots are free, these subtasks are ready.*
2. **Bid (BID)** · every free robot checks each ready subtask against **its own** lift capacity and gripper. If it
   can do it, it predicts the energy and time **from where it stands now**; if not, it says why.
3. **Agree (ENDORSE)** · with all bids in hand, each robot computes the best assignment **by itself** and signs
   its fingerprint.
4. **Commit (COMMIT)** · when every robot signed the same fingerprint, each writes it into its own ledger and the
   winners start. Different fingerprints would mean disagreement: nothing starts and the round is retried.

**Best assignment** = most subtasks started now, then least total predicted energy, then least total time, then
robot-name order. It is an exact search over every combination, not first-come-first-served.
"""


def round_list(m: dict) -> list[tuple[str, dict, list[dict]]]:
    out = []
    for no in sorted(m["rounds"], key=int):
        rd = m["rounds"][no]
        bids = [{"robot": r, **x} for r, xs in sorted(rd["bids"].items()) for x in xs]
        out.append((no, rd, bids))
    return out


def layer_bidding(m: dict) -> None:
    rounds = round_list(m)
    committed = sum(1 for _, rd, _ in rounds if rd.get("commit"))
    state = "wait" if not rounds else ("done" if (m.get("result") or committed and not m.get("live")) else "live")
    section(5, "Bidding: how the robots talk", "The robots negotiate among themselves with signed broadcast "
            "messages. Read each chart top to bottom: a dot is the sender, arrows reach every other robot.", state,
            f"{len(rounds)} round(s)" if rounds else "waiting…")
    with st.container(border=True):
        with st.expander("How do the robots communicate and decide? (read me first)", expanded=m.get("no") == 1 and not rounds):
            st.markdown(HOW_THEY_TALK)
        if not rounds:
            st.caption("…")
            return
        team, colours, tasks = m["team"], colours_for(m["team"]), tasks_of(m)
        for i, (no, rd, bids) in enumerate(rounds):
            req = rd.get("request") or {}
            label = (f"Round {no} · ready: {', '.join(req.get('ready', [])) or '…'} · free robots: "
                     f"{', '.join(req.get('participants', [])) or '…'}" +
                     (" · ✅ committed" if rd.get("commit") else " · in progress"))
            with st.expander(label, expanded=(i == len(rounds) - 1) or len(rounds) <= 2):
                svg_image(dg.sequence_svg(req.get("participants") or sorted(rd["bids"]), team, colours,
                                          rd.get("request"), rd["bids"], rd["endorse"], rd.get("commit")))
                award = (rd.get("commit") or {}).get("award", {})
                table: dict = {}
                for x in bids:
                    won = award.get(x["task"]) == x["robot"]
                    cell = (f"{'✅ ' if won else ''}{x['energy_mJ'] / 1000:.1f} J · {x['time_ms'] / 1000:.1f} s"
                            if x["feasible"] else f"✗ {dg.plain_reason(x.get('reason', ''))}")
                    name = (f"{x['task']} · {dg.obj_name(m['objects'], tasks[x['task']]['object'])}"
                            if x["task"] in tasks else x["task"])
                    rlabel = f"{x['robot']} · {team.get(x['robot'], {}).get('role', '')}"
                    table.setdefault(rlabel, {})[name] = cell
                if table:
                    st.markdown("**Bid matrix** · predicted energy and time if that robot did that subtask "
                                "(✅ won · ✗ cannot, in the robot's own words)")
                    df = pd.DataFrame(table).T
                    st.dataframe(df.style.map(lambda v: "font-weight:600;background-color:#e3eefc" if str(v).startswith("✅")
                                              else ("color:#a33a3a" if str(v).startswith("✗") else "")),
                                 width="stretch")


def layer_allocation(m: dict) -> None:
    rounds = [(no, rd, bids) for no, rd, bids in round_list(m) if rd.get("commit")]
    tasks, team, colours = tasks_of(m), m["team"], colours_for(m["team"])
    unassignable = (m.get("result") or {}).get("unassignable") or {}
    state = "wait" if not rounds and not unassignable else ("done" if not unassignable else "bad")
    n_assigned = sum(len(rd["commit"]["award"]) for _, rd, _ in rounds)
    section(6, "Allocation: who does what, and why", "The outcome of the bidding. Each robot is matched to "
            "subtasks it is able to do, choosing the combination with the least predicted energy.", state,
            f"{n_assigned}/{len(tasks)} assigned" if tasks else "waiting…")
    with st.container(border=True):
        if not rounds and not unassignable:
            st.caption("…")
            return
        cards = []
        for no, rd, bids in rounds:
            for t, r in rd["commit"]["award"].items():
                td = tasks.get(t, {})
                cand = [b for b in bids if b["task"] == t]
                feas = sorted((b for b in cand if b["feasible"]), key=lambda b: b["energy_mJ"])
                win = next((b for b in cand if b["robot"] == r), None)
                if len(feas) == 1:
                    why = "the only free robot able to do it"
                elif feas and feas[0]["robot"] == r:
                    nxt = feas[1]
                    why = f"cheapest capable robot ({win['energy_mJ'] / 1000:.1f} J vs {nxt['robot']} {nxt['energy_mJ'] / 1000:.1f} J)"
                else:
                    why = "best for the team as a whole (see the ranking below)"
                cards.append((t, r, td, win, why, no))
        if cards:
            cols = st.columns(min(3, len(cards)))
            for i, (t, r, td, win, why, no) in enumerate(cards):
                info, col = team.get(r, {}), colours.get(r, "#666")
                with cols[i % len(cols)]:
                    st.markdown(
                        f"<div class='syn-card' style='border-left:5px solid {col}'>"
                        f"<div style='font-size:0.8rem;color:#5b6068'>round {no} · subtask {t}</div>"
                        f"<div style='font-weight:700;margin:2px 0'>{dg.task_title(td, m['objects']) if td else t}</div>"
                        f"<div style='font-size:0.88rem'>{dg.task_route(td, m['places']) if td else ''}</div>"
                        f"<div style='margin-top:6px'>{dot(col)}<b>{r}</b> · {info.get('role', '')} "
                        f"<span style='color:#5b6068'>({info.get('arm') or info.get('model', '')})</span></div>"
                        f"<div style='font-size:0.83rem;color:#3d434b;margin-top:4px'>Why: {why}"
                        + (f" · predicted {win['energy_mJ'] / 1000:.1f} J, {win['time_ms'] / 1000:.1f} s" if win else "")
                        + "</div></div>", unsafe_allow_html=True)
                    st.write("")
        for t, why in unassignable.items():
            st.error(f"{t} ({dg.obj_name(m['objects'], tasks.get(t, {}).get('object', t))}): no robot in the team "
                     f"can do it: {why}")
        for no, rd, bids in rounds:
            award = rd["commit"]["award"]
            with st.expander(f"Round {no}: all bids as a graph, capability checks, cost arithmetic and every alternative",
                             expanded=len(rounds) == 1):
                st.graphviz_chart(dg.allocation_dot(bids, award, tasks, team, colours, m["places"], m["objects"]),
                                  width="stretch")
                st.caption("Thick coloured line = the winning bid, with its predicted energy · thin grey line = a "
                           "valid bid that lost · no line = that robot cannot do that subtask (its reason is in the "
                           "bid matrix under ⑤).")
                why_table(bids, award, tasks, team, m["places"])
                replay(bids, award)


def why_table(bids: list[dict], award: dict, tasks: dict, team: dict, places: dict) -> None:
    energy = catalogue().energy
    rows = []
    for x in bids:
        t, rb = tasks.get(x["task"]), team.get(x["robot"])
        if t is None or rb is None:
            continue
        ok, why = capability_text(t, rb)
        row = {"robot": x["robot"], "subtask": x["task"], "able?": "yes" if ok else "no", "capability check": why,
               "drive to object (m)": None, "carry (m)": None, "predicted energy": "— (cannot bid)"}
        if x["feasible"] and x.get("at"):
            c = cost_breakdown(t, rb, x["at"], places, energy)
            row |= {"drive to object (m)": round(c["d_app"], 2), "carry (m)": round(c["d_carry"], 2),
                    "predicted energy": c["formula"]}
        rows.append(row)
    if rows:
        st.caption(ENERGY_NOTE)
        st.markdown("**1 · Who is able.** A robot may bid only if it can lift the subtask's required weight and one "
                    "of its grippers fits the object. **2 · What it would cost.** Energy = c_r × (robot mass × drive "
                    f"distance + (robot + object mass) × carry distance) + {energy['manip_J']:g} J for grasp and place "
                    f"(c_r = {energy['c_r']} J/(kg·m), rolling resistance), from where the robot stands now.")
        st.dataframe(pd.DataFrame(rows), hide_index=True, width="stretch")
    rank = rank_assignments(bids, sorted({b["robot"] for b in bids}), prefer=award)
    if rank:
        st.markdown("**3 · Every possible assignment, ranked** the way each robot ranks them (one subtask per "
                    "robot per round):")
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
        st.caption(f"Not assigned this round: {', '.join(deferred)} (no capable free robot left, or it waits for "
                   "a robot to finish; it is offered again in the next round).")


def replay(bids: list[dict], award: dict) -> None:
    """Independent re-check: recompute the award from the logged bids with the robots' own code."""
    try:
        from synergia.allocation import lexicographic_assign
        from synergia.contracts import Bid
    except Exception:                                   # pragma: no cover
        return
    again = lexicographic_assign([Bid(x["robot"], x["task"], x["feasible"], x.get("energy_mJ", 0),
                                      x.get("time_ms", 0), x.get("reason", "")) for x in bids]).assignment
    if again == award:
        st.caption("✔ Re-checked here from the logged bids with the robots' own allocation code: same result.")
    else:
        st.error(f"Re-check differs: recomputed {again}, the robots committed {award}")


def timeline(m: dict, now: float | None) -> None:
    tasks, team = tasks_of(m), m["team"]
    robots = sorted(team)
    open_, bars = {}, []
    for e in m.get("events", []):
        if e["event"] == "start":
            open_[e["task"]] = e
        elif e["task"] in open_:
            s = open_.pop(e["task"])
            bars.append({"robot": e["robot"], "task": e["task"], "start": s["t"], "end": e["t"], "outcome": e["event"]})
    for t, s in open_.items():
        end = max(now if now is not None else s["t"], s["t"] + 0.5)
        bars.append({"robot": s["robot"], "task": t, "start": s["t"], "end": end, "outcome": "in progress"})
    if not bars:
        return
    df = pd.DataFrame(bars)
    df["what"] = [f"{dg.task_title(tasks[t], m['objects'])}: {dg.task_route(tasks[t], m['places'])}" if t in tasks else t
                  for t in df["task"]]
    df["duration (s)"] = (df["end"] - df["start"]).round(1)
    cs = alt.Scale(domain=robots, range=[robot_hex(r, robots) for r in robots])
    base = alt.Chart(df).encode(y=alt.Y("robot:N", sort=robots, title=None))
    gantt = base.mark_bar(cornerRadius=4, height=22).encode(
        x=alt.X("start:Q", title="seconds since the robots started (simulated)"), x2="end:Q",
        color=alt.Color("robot:N", scale=cs, legend=None),
        opacity=alt.condition(alt.datum.outcome == "in progress", alt.value(0.55), alt.value(1.0)),
        tooltip=["robot", "task", "what", "duration (s)", "outcome"])
    labels = base.mark_text(align="left", dx=6, color="#ffffff", fontWeight="bold").encode(x="start:Q", text="task")
    st.altair_chart(axis((gantt + labels).properties(height=46 * len(robots) + 40)), width="stretch")


def live_map(snap: dict, m: dict | None) -> alt.LayerChart:
    team, robots = snap["team"], sorted(snap["team"])
    places = pd.DataFrame([{"name": dg.place_name(snap["places"], n), "x": p["pos"][0], "y": p["pos"][1],
                            "kind": p["kind"]} for n, p in snap["places"].items()])
    objs = pd.DataFrame([{"name": snap["object_info"][n].get("label") or n, "x": o["x"], "y": o["y"],
                          "state": "being carried" if o["held"] else "resting",
                          "colour": rgba_hex(snap["object_info"][n].get("color"), snap["object_info"][n].get("kind"))}
                         for n, o in snap["objects"].items()])
    bots = pd.DataFrame([{"robot": r, "x": v["x"], "y": v["y"], "what": team[r].get("role", ""),
                          "doing": (f"{v['task']} · {phase_text(v['phase'])}" if v["task"] and v["phase"] else "idle")}
                         for r, v in snap["robots"].items()])
    xs = [*places["x"], *bots["x"], *[t["start"][0] for t in team.values()]]
    ys = [*places["y"], *bots["y"], *[t["start"][1] for t in team.values()]]
    X = alt.X("x:Q", scale=alt.Scale(domain=[min(xs) - 0.7, max(xs) + 0.7]), title=None, axis=None)
    Y = alt.Y("y:Q", scale=alt.Scale(domain=[min(ys) - 0.5, max(ys) + 0.5]), title=None, axis=None)
    cs = alt.Scale(domain=robots, range=[robot_hex(r, robots) for r in robots])
    layers = [alt.Chart(places).mark_square(size=800, opacity=0.9).encode(
                  X, Y, color=alt.Color("kind:N", scale=alt.Scale(domain=["slot", "bin"], range=["#d9dde3", "#e9dcc6"]),
                                        legend=None), tooltip=["name", "kind"]),
              alt.Chart(places).mark_text(dy=22, color=INK2, fontSize=10).encode(X, Y, text="name")]
    if m and (m.get("plan") or {}).get("ok"):
        running = {e["task"]: e["robot"] for e in m["events"] if e["event"] == "start"}
        finished = {e["task"] for e in m["events"] if e["event"] != "start"}
        arrows = []
        for t in m["plan"]["graph"]["tasks"]:
            if t["id"] in running and t["id"] not in finished:
                s, d = snap["places"][t["src"]]["pos"], snap["places"][t["dst"]]["pos"]
                arrows.append({"task": t["id"], "robot": running[t["id"]], "x": s[0], "y": s[1], "x2": d[0], "y2": d[1]})
        if arrows:
            layers.append(alt.Chart(pd.DataFrame(arrows)).mark_rule(strokeWidth=2.5, strokeDash=[6, 3]).encode(
                X, Y, x2="x2:Q", y2="y2:Q", color=alt.Color("robot:N", scale=cs, legend=None), tooltip=["task", "robot"]))
    if not objs.empty:
        layers += [alt.Chart(objs).mark_point(shape="diamond", size=200, filled=True, opacity=1).encode(
                       X, Y, color=alt.Color("colour:N", scale=None), tooltip=["name", "state"]),
                   alt.Chart(objs).mark_text(dy=-13, color=INK, fontSize=10).encode(X, Y, text="name")]
    layers += [alt.Chart(bots).mark_circle(size=480, stroke="#ffffff", strokeWidth=2, opacity=1).encode(
                   X, Y, color=alt.Color("robot:N", scale=cs, legend=None), tooltip=["robot", "what", "doing"]),
               alt.Chart(bots).mark_text(color="#ffffff", fontWeight="bold", fontSize=10).encode(X, Y, text="robot")]
    return axis(alt.layer(*layers).resolve_scale(color="independent").properties(height=330))


def layer_execution_header(m: dict | None, snap: dict | None) -> None:
    res = (m or {}).get("result") or {}
    running = bool(m and m.get("events") and not res)
    state = "done" if res.get("verdict") else ("live" if running else "wait")
    section(7, "Execution in the MuJoCo simulation", "The winning robots drive, grasp and place the objects in a "
            "physics simulation. The 3D view stays live for the whole session.", state,
            "running" if running else ("finished" if res.get("verdict") else "waiting for allocation"))


def layer_execution_body(m: dict | None, snap: dict | None) -> None:
    if snap is not None:
        c1, c2 = st.columns([3, 2])
        with c1:
            st.markdown("**Top-down live map**")
            st.altair_chart(live_map(snap, m if m and not (m.get("result")) else None), width="stretch")
        with c2:
            st.markdown("**What each robot is doing now**")
            team = snap["team"]
            colours = colours_for(team)
            for r, v in sorted(snap["robots"].items()):
                doing = (f"{v['task']} · {phase_text(v['phase'])}" if v["task"] and v["phase"]
                         else ("waiting at its dock" if v["state"] == "idle" else v["state"]))
                st.markdown(f"{dot(colours[r])}<b>{r}</b> {team[r].get('role', '')}: <i>{doing}</i>",
                            unsafe_allow_html=True)
            st.caption(f"Simulated clock {snap['sim_time']:.1f} s · speed ×{snap['speed']:g} · status: {snap['status']}")
    if m is None or not m.get("events"):
        return
    now = None
    if snap is not None and m.get("live") and m.get("t0_world") is not None:
        now = snap["sim_time"] - m["t0_world"]
    st.markdown("**Timeline** (each bar is one subtask, from winning it to reporting it done)")
    timeline(m, now)
    tasks = tasks_of(m)
    with st.expander("Event log"):
        verb = {"start": "starts", "done": "finished", "failed": "FAILED"}
        colours = colours_for(m["team"])
        for e in m["events"]:
            t = tasks.get(e["task"])
            st.markdown(f"{dot(colours.get(e['robot'], '#666'))}`{e['t']:6.1f} s` **{e['robot']}** {verb[e['event']]} "
                        f"{e['task']}" + (f" ({dg.task_title(t, m['objects'])}: {dg.task_route(t, m['places'])})" if t else "")
                        + (f": {e['reason']}" if e.get("reason") else ""), unsafe_allow_html=True)


def layer_check(m: dict) -> None:
    res = m.get("result") or {}
    status = res.get("status")
    state = "wait" if not res else ("done" if status == "SUCCESS" else "bad")
    section(8, "Independent check", "A separate evaluator reads every object's position straight from the physics "
            "state; it never trusts what the robots report.", state, status or "waiting…")
    with st.container(border=True):
        if not res:
            st.caption("…")
            return
        msg = res.get("message", "")
        (st.success if status == "SUCCESS" else st.error)(f"{STATUS_ICON.get(status, '')} **{status}** · {msg}")
        v = res.get("verdict")
        if v:
            st.dataframe(pd.DataFrame([{"goal condition": k, "met": "✅ yes" if ok else "❌ no",
                                        "measured in the simulation": v["details"][k]} for k, ok in v["atoms"].items()]),
                         hide_index=True, width="stretch")
        for t, why in (res.get("failed") or {}).items():
            st.error(f"{t} failed: {why}")
        met = res.get("metrics")
        if met:
            c = st.columns(5)
            c[0].metric("simulated time", f"{met['sim_time_s']} s")
            c[1].metric("understand + plan", f"{met['compile_plan_s']} s")
            c[2].metric("bidding rounds", met["rounds"])
            c[3].metric("signed messages", met["messages"])
            c[4].metric("motor work (all robots)", f"{sum((met.get('measured_energy_J') or {}).values()):.0f} J",
                        help="Measured in the simulation. The energy the robots predict when bidding is a model "
                             "estimate; see the note under the energy charts.")
            if met.get("measured_energy_J"):
                with st.expander("Energy per robot: measured in the simulation vs predicted when bidding"):
                    energy_charts(m, met)
        ledger_view(m, res)
        if m.get("messages"):
            with st.expander(f"All {len(m['messages'])} signed messages"):
                messages_table(m["messages"])
        if m.get("lines"):
            with st.expander("Narration (the same text the command line prints)"):
                st.code("\n".join(m["lines"][-400:]), language=None)
        if m.get("run_id"):
            st.caption(f"Saved as runs/{m['run_id']}/")


def energy_charts(m: dict, met: dict) -> None:
    robots = sorted(m["team"])
    cs = alt.Scale(domain=robots, range=[robot_hex(r, robots) for r in robots])
    c1, c2 = st.columns(2)
    meas = pd.DataFrame([{"robot": k, "J": v} for k, v in met["measured_energy_J"].items()])
    c1.markdown("Measured: positive mechanical work of each robot's motors (from MuJoCo).")
    c1.altair_chart(axis(alt.Chart(meas).mark_bar(cornerRadius=4, size=28).encode(
        x=alt.X("robot:N", sort=robots, title=None), y=alt.Y("J:Q", title="measured motor work (J)"),
        color=alt.Color("robot:N", scale=cs, legend=None), tooltip=["robot", alt.Tooltip("J:Q", format=".0f")])
        .properties(height=220)), width="stretch")
    won = [{"task": x["task"], "robot": x["robot"], "J": x["energy_mJ"] / 1000}
           for _, rd, bids in round_list(m) if rd.get("commit") for x in bids
           if rd["commit"]["award"].get(x["task"]) == x["robot"]]
    if won:
        c2.markdown("Predicted when bidding: the winning bid of each subtask (only its ranking matters).")
        c2.altair_chart(axis(alt.Chart(pd.DataFrame(won)).mark_bar(cornerRadius=4, size=28).encode(
            x=alt.X("task:N", title=None), y=alt.Y("J:Q", title="predicted energy (J)"),
            color=alt.Color("robot:N", scale=cs, legend=None), tooltip=["task", "robot", alt.Tooltip("J:Q", format=".1f")])
            .properties(height=220)), width="stretch")
    st.caption(ENERGY_NOTE)


def short(h: str | None, n: int = 12) -> str:
    h = h or ""
    return h if len(h) <= n else h[:n] + "…"


def ledger_view(m: dict, res: dict) -> None:
    lg = m.get("ledger") or {}
    blocks = lg.get("blocks") or [rd["commit"] | {"round": int(no)} for no, rd, _ in round_list(m) if rd.get("commit")]
    check = lg.get("check") or res.get("ledger_check")
    same = lg.get("identical_on_all_robots", res.get("ledgers_identical"))
    if not check and not blocks:
        return
    with st.expander(f"Ledger: {check or ''} · identical copy on every robot: {'✅ yes' if same else '❌ no'}"):
        st.dataframe(pd.DataFrame([{"block": b.get("index"), "round": b.get("round"),
                                    "award": ", ".join(f"{t}→{x}" for t, x in (b.get("award") or {}).items()) or "—",
                                    "participants": ", ".join(b.get("participants", [])),
                                    "hash": short(b.get("hash")), "previous": short(b.get("prev"))} for b in blocks]),
                     hide_index=True, width="stretch")
        st.caption("Fingerprints are shortened here; the full hashes, signatures and public keys are in the run's "
                   "ledger.json, and `synergia verify runs/<run>` re-checks them from the files alone.")


def messages_table(msgs: list[dict]) -> None:
    rows = []
    for m in msgs:
        b = m["body"]
        if m["type"] == "REQUEST":
            what = f"free: {', '.join(b['participants'])}; ready: {', '.join(b['ready'])}"
        elif m["type"] == "BID_SET":
            what = " | ".join(f"{x['task']}: {x['energy_mJ'] / 1000:.1f} J" if x["feasible"]
                              else f"{x['task']}: cannot ({dg.short_reason(x.get('reason', ''))})" for x in b["bids"])
        elif m["type"] == "ENDORSE":
            what = f"award fingerprint {b['award_hash'][:12]}"
        else:
            what = f"{b.get('task')} {b.get('state')}" + (f" ({b['reason']})" if b.get("reason") else "")
        rows.append({"time (s)": m["t"], "round": m["round"], "from": m["sender"], "to": "all", "type": m["type"],
                     "content": what, "signature": short(m.get("sig"), 16)})
    st.dataframe(pd.DataFrame(rows), hide_index=True, width="stretch", height=300)


def layers_top(m: dict, snap: dict | None) -> None:
    active, done, failed = progress(m)
    icon = STATUS_ICON.get((m.get("result") or {}).get("status"), "⏳")
    st.markdown(f"#### {icon} Mission {m.get('no') or ''}: “{m['text']}”")
    stepper(active, done, failed)
    layer_understanding(m)
    if (m.get("understood") or {}).get("ok"):
        layer_decomposition(m, snap)
    if tasks_of(m):
        layer_bidding(m)
        layer_allocation(m)


# ============================================================================== page
mgr = manager()
init_state(mgr)
sess = mgr.session if mgr.session is not None and mgr.session.alive else None
ss = st.session_state
cat = catalogue()
if ss.pop("clear_saved", False):                  # widget values can only change before they are drawn
    ss["saved_run"] = None
if "pending_ws" in ss:
    ss["ws_cat"], ss["ws_pick"] = "Imported", ss.pop("pending_ws")
    _on_ws_pick()

with st.sidebar:
    st.markdown("### ⚙️ Simulation")
    speed = st.select_slider("Speed", [0.5, 1.0, 2.0, 4.0], value=1.0, format_func=lambda v: f"×{v:g}")
    pause = st.select_slider("Pause after each decision", [0.0, 1.0, 2.0, 3.0, 5.0], value=2.0,
                             format_func=lambda v: "none" if v == 0 else f"{v:g} s",
                             help="Gives the audience time to read each layer before the next one happens.")
    view = st.checkbox("Live 3D view", value=True)
    if sess is not None:
        sess.set_speed(speed)
        sess.set_stage_pause(pause)
        if st.button("⏹ Stop simulation", disabled=sess.busy, width="stretch"):
            mgr.stop()
            st.rerun()
    st.markdown("### 🗣️ Language understanding")
    provs = providers()
    prov = st.selectbox("Understood by", provs, key="prov",
                        help="An LLM needs its key in .env and a model name in configs/llm.yaml. The built-in "
                             "parser works offline for instructions like “put X on Y, A in B”.")
    st.markdown("### 📁 Saved reports")
    runs = sorted((p.name for p in RUNS.glob("*") if (p / "run.json").exists()), reverse=True) if RUNS.exists() else []
    chosen = st.selectbox("Open a saved mission", runs, index=None, placeholder="pick a run", key="saved_run",
                          format_func=run_label)

st.title("🤖 SYNERGIA")
st.caption("Tell a team of robots what you want in plain language. Watch them understand it, split it into subtasks, "
           "negotiate who does what, and do it in a physics simulation.")

team = team_list()
key_now = (ws_key_of(ss["ws_name"], ss["ws"]), tuple(team))
running_same = sess is not None and mgr.config == key_now
busy = sess is not None and sess.busy

# ---------------------------------------------------------------- ① set-up
section(1, "Set-up: workspace, objects and robots",
        "Pick where the robots work, what is lying around, and which robots are in the team.",
        "done" if running_same else "live",
        "simulation running" if running_same else ("not started" if sess is None else "changed: restart to apply"))
with st.expander("Workspace · objects · robots", expanded=not running_same):
    setup_panel(mgr, running_same)
    team = team_list()
    key_now = (ws_key_of(ss["ws_name"], ss["ws"]), tuple(team))
    running_same = sess is not None and mgr.config == key_now
    b1, b2 = st.columns([1, 3])
    label = "▶ Start simulation" if sess is None else ("↻ Restart with these changes" if not running_same
                                                       else "↺ Reset the world")
    if b1.button(label, type="primary", disabled=not team or len(team) > 6 or busy, width="stretch", key="start_btn"):
        with st.spinner("Building the world: robots, arms, objects…"):
            try:
                title = all_workspaces().get(ss["ws_name"], {}).get("title", ss["ws_name"])
                sess = mgr.start(ss["ws"], team, speed=speed, view=view, stage_pause_s=pause, key=key_now[0], title=title)
                mgr.ui.update({"ws_name": ss["ws_name"], "ws": json.loads(json.dumps(ss["ws"])),
                               "team_counts": dict(ss["team_counts"]), "imported": dict(ss["imported"])})
                ss["seen_missions"] = 0
                ss.pop("mission_pick", None)
                st.rerun()
            except Exception as ex:
                st.error(f"Could not start: {ex}")
    b2.caption("The simulation keeps running between instructions; changing the workspace, objects or team "
               "needs a restart.")

# ---------------------------------------------------------------- ② instruction
snap0 = sess.snapshot() if sess is not None else None
section(2, "What should the robots do?", "Pick a ready-made task or write your own in plain language. "
        "You can combine several moves: “put the apple in the bowl and the mug on the shelf”.",
        "live" if not busy else "done", "robots busy" if busy else "ready")
with st.container(border=True):
    where = None
    if running_same and snap0 is not None:
        where = {}
        for n, o in snap0["objects"].items():
            near = [(abs(o["x"] - p["pos"][0]) + abs(o["y"] - p["pos"][1]), pn) for pn, p in snap0["places"].items()
                    if abs(o["x"] - p["pos"][0]) <= max(p["radius"], 0.12) and abs(o["y"] - p["pos"][1]) <= max(p["radius"], 0.12)]
            if near:
                where[n] = min(near)[1]
    tasks_ready = suggest_tasks(ss["ws"], cat, where)
    if ss.pop("reset_instr", False):              # a mission just finished: offer the next ready-made task
        ss.pop("instr", None)
    opts = [OWN] + [f"{'⭐' if t['source'] == 'workspace' else '✨'}  {t['title']}" for t in tasks_ready]
    text_of = {o: t["text"] for o, t in zip(opts[1:], tasks_ready)}
    pick_key = "pick_" + hashlib.sha1("|".join(opts).encode()).hexdigest()[:8]
    if "instr" not in ss:
        ss["instr"] = tasks_ready[0]["text"] if tasks_ready else ""
    if pick_key not in ss:                       # task list changed: keep showing the task being edited
        ss[pick_key] = next((o for o, t in text_of.items() if t == ss["instr"].strip()), OWN)

    def _on_pick():
        sel = ss[pick_key]
        ss["instr"] = text_of.get(sel, "") if sel != OWN else ""

    c1, c2 = st.columns([3, 2])
    with c1:
        st.selectbox("Ready-made tasks for this workspace (⭐ designed for it · ✨ suggested from its objects)",
                     opts, key=pick_key, on_change=_on_pick)
        st.text_area("Task in plain language (edit it freely)", key="instr", height=90,
                     placeholder="e.g. put the apple and the orange in the fruit bowl")
        s1, s2 = st.columns([1, 2])
        send = s1.button("🚀 Send to robots", type="primary", disabled=busy or not team or len(team) > 6,
                         width="stretch")
        if busy:
            s2.info("The robots are working on the current mission; you can send the next one when they are back.")
        elif not running_same:
            s2.caption("The simulation starts automatically with the set-up above when you send.")
    with c2:
        objs, pl = ss["ws"].get("objects", {}), _places(ss["ws"]["places"])
        st.markdown("**Objects you can name**")
        st.markdown(" ".join(f"<span class='syn-chip'>{dot(rgba_hex(o.get('color'), o.get('kind')))}"
                             f"{(o.get('aliases') or [n.replace('_', ' ')])[0]}</span>" for n, o in objs.items())
                    or "<i>none: add some under ① Objects</i>", unsafe_allow_html=True)
        st.markdown("**Places you can name**")
        st.markdown(" ".join(f"<span class='syn-chip'>{dg.place_name(pl, n)}</span>" for n in pl),
                    unsafe_allow_html=True)
        st.caption(f"Understood by: {prov}")
    last = (snap0 or {}).get("history") or []
    last = last[-1] if last else None
    if (not busy and last and last["status"] == "NEEDS_CONFIRMATION"
            and ss.get("confirmed_no") != (key_now[0], last["no"])):
        with st.container(border=True):
            reasons = last.get("confirm") or [last["message"]]
            st.warning("❓ **Nothing was moved yet.** " + " ".join(f"{r[0].upper()}{r[1:]}." if r else ""
                                                                  for r in reasons))
            b1, b2 = st.columns(2)
            if b1.button("✅ Do only the understood part", type="primary", width="stretch"):
                ss["confirmed_no"] = (key_now[0], last["no"])
                if sess.submit(last["text"], last.get("provider"), last.get("model"), confirm=True):
                    st.rerun()
            if b2.button("✏️ I will rephrase it", width="stretch"):
                ss["confirmed_no"] = (key_now[0], last["no"])
                st.rerun()
    if send:
        text = ss.get("instr", "").strip()
        if "(not set up)" in prov:
            st.error(f"{prov[5:].split()[0]} is not set up: add its key to .env and a model to configs/llm.yaml.")
        elif not text:
            st.error("Type a task first, or pick a ready-made one.")
        else:
            provider = None if prov.startswith("Built-in") else prov[5:].strip()
            if not running_same:
                with st.spinner("Starting the simulation with your set-up…"):
                    title = all_workspaces().get(ss["ws_name"], {}).get("title", ss["ws_name"])
                    sess = mgr.start(ss["ws"], team, speed=speed, view=view, stage_pause_s=pause, key=key_now[0],
                                     title=title)
                    mgr.ui.update({"ws_name": ss["ws_name"], "ws": json.loads(json.dumps(ss["ws"])),
                                   "team_counts": dict(ss["team_counts"]), "imported": dict(ss["imported"])})
                    ss["seen_missions"] = 0
            if sess.submit(text, provider):
                ss.pop("mission_pick", None)
                ss["clear_saved"] = True
                st.rerun()
            else:
                st.warning("The robots are still busy with the previous instruction.")


# ---------------------------------------------------------------- ③–⑧ mission layers
def mission_choice(snap: dict | None) -> tuple[dict | None, bool]:
    """(mission to show, is it the live one)."""
    if chosen:
        return mission_from_run(chosen), False
    if snap is None or snap.get("mission") is None:
        return None, False
    hist = snap["history"]
    cur = snap["mission"]["no"]
    older = [h for h in hist if h["no"] != cur]
    if older:
        labels = [f"Mission {cur} (latest)"] + [f"Mission {h['no']} · {h['status']}" for h in reversed(older)]
        pick = st.radio("Show", labels, horizontal=True, key="mission_pick", label_visibility="collapsed")
        if pick != labels[0]:
            h = next(h for h in older if pick.startswith(f"Mission {h['no']} "))
            return (mission_from_run(Path(h["run_dir"]).name) if h.get("run_dir") else None), False
    return mission_from_live(snap), True


@st.fragment(run_every=1.0)
def live_top() -> None:
    s = manager().session
    if s is None:
        return
    snap = s.snapshot()
    m, is_live = mission_choice(snap)
    if m is None:
        return
    layers_top(m, snap if is_live else None)
    seen = ss.get("seen_missions", 0)
    was_busy = ss.get("was_busy", False)
    ss["was_busy"] = s.busy
    if (was_busy and not s.busy) or (snap["status"] == "idle" and len(snap["history"]) > seen):
        ss["seen_missions"] = len(snap["history"])
        if snap["history"] and ss.get("instr", "").strip() == snap["history"][-1]["text"]:
            ss["reset_instr"] = True
        st.rerun(scope="app")


@st.fragment(run_every=1.0)
def live_bottom() -> None:
    s = manager().session
    if s is None:
        return
    snap = s.snapshot()
    m, is_live = mission_choice_quiet(snap)
    layer_execution_body(m, snap)
    if m is not None:
        layer_check(m)


def mission_choice_quiet(snap: dict) -> tuple[dict | None, bool]:
    """Same choice as mission_choice, without drawing the selector again."""
    pick = ss.get("mission_pick")
    if snap.get("mission") is None:
        return None, False
    cur = snap["mission"]["no"]
    if pick and not pick.startswith(f"Mission {cur} "):
        h = next((h for h in snap["history"] if pick.startswith(f"Mission {h['no']} ")), None)
        if h and h.get("run_dir"):
            return mission_from_run(Path(h["run_dir"]).name), False
    return mission_from_live(snap), True


st.divider()
if chosen:
    m = mission_from_run(chosen)
    c1, c2 = st.columns([4, 1])
    c1.info(f"Showing the saved mission **runs/{chosen}/** (not the live session).")
    if c2.button("← Back to live", width="stretch"):
        ss["clear_saved"] = True
        st.rerun()
    if m is not None:
        layers_top(m, None)
        layer_execution_header(m, None)
        with st.container(border=True):
            layer_execution_body(m, None)
        layer_check(m)
elif sess is None:
    st.info("Set up the workspace and robots in **①**, then pick or write a task in **②** and press "
            "**Send to robots**. Each layer below fills in as it happens: understanding → decomposition → "
            "bidding → allocation → execution → check.")
else:
    live_top()
    snap1 = sess.snapshot()
    m1 = mission_from_live(snap1)
    layer_execution_header(m1, snap1)
    with st.container(border=True):
        if mgr.viewer is not None and view:
            st.iframe(f"{VIEWER_URL}?v={mgr.viewer_generation}", height=540)
            st.caption(f"MuJoCo 3D view, live for the whole session: drag to rotate, scroll inside it to zoom, "
                       f"double-click to focus. Scrolling the page over the view zooms it too: scroll beside it. "
                       f"For a full-screen view open {VIEWER_URL} in a new tab.")
        elif mgr.viewer_error:
            st.warning(f"3D view unavailable ({mgr.viewer_error}); the map below still shows every robot.")
        live_bottom()

"""End-to-end pipeline: NL goal -> validated goal -> plan -> task graph -> bidding -> MuJoCo -> verdict.

`run()` is one mission in a fresh world (command line, tests). `run_mission()` is one mission in an
existing world: the live session (`synergia.session`) calls it again and again on the same world,
so every instruction starts from where the previous one left things.
"""
from __future__ import annotations

import platform
import time
from dataclasses import dataclass
from typing import Callable

import mujoco

import synergia
from synergia.adapters import make_adapter
from synergia.catalogue import Catalogue, load_catalogue
from synergia.compiler import LLMClient, compile_goal, load_provider
from synergia.planner import PlanningError, build_task_graph, solve
from synergia.runs import RunDir
from synergia.scene import Scene, load_scene, scene_from_dict, scene_to_dict, with_team
from synergia import narrate
from synergia.agents import run_agent_mission
from synergia.sim import World
from synergia.evaluator import evaluate

VIEWER_PORT = 8765
VIEWER_URL = f"http://localhost:{VIEWER_PORT}/"

Stage = Callable[[str, dict], None]          # live structured hook: (stage name, data)


@dataclass
class RunSummary:
    status: str                  # SUCCESS / FAILED / REJECTED / UNPLANNABLE / PARTIAL
    message: str
    run_dir: str
    details: dict


def make_scene(workspace: "str | dict | Scene", cat: Catalogue, team: list[str] | None = None) -> Scene:
    """A workspace (a name in configs/scenes, a workspace dict the user edited or imported, or a
    Scene), optionally with a robot team chosen by the user."""
    if isinstance(workspace, Scene):
        scene = workspace
    elif isinstance(workspace, dict):
        scene = scene_from_dict(workspace, cat)
    else:
        scene = load_scene(workspace, cat)
    return with_team(scene, list(team), cat) if team else scene


def build_world(scene: Scene, cat: Catalogue) -> World:
    adapters = {r: make_adapter(r, scene, cat) for r in sorted(scene.robots)}
    return World(scene, cat, adapters)


def team_info(world: World, cat: Catalogue) -> dict:
    out = {}
    for r in sorted(world.scene.robots):
        p = cat.robot_profiles[world.scene.robots[r].profile]
        ad = world.adapters[r]
        now = ad.position(world) if hasattr(ad, "position") else world.scene.robots[r].pos
        out[r] = {"profile": p.name, "model": getattr(ad, "label", p.label), "role": p.role or p.label, "arm": p.label,
                  "summary": p.summary, "payload_kg": p.payload_kg,
                  "grippers": list(p.grippers), "speed_mps": p.speed_mps, "mass_kg": p.mass_kg,
                  "start": list(world.scene.robots[r].pos), "now": [round(float(v), 3) for v in now]}
    return out


def run(text: str, scene_name: str, provider: str | None = None, model: str | None = None,
        view: bool = False, write: bool = True, max_sim_s: float = 900.0, say=None,
        shuffle_seed: int | None = None, team: list[str] | None = None,
        keep_open: bool = False, confirm: bool = False) -> RunSummary:
    """One mission in a fresh world. With `view`, the MuJoCo web viewer shows it in real time; with
    `keep_open` the viewer stays up after the mission (until Ctrl+C) instead of closing."""
    cat = load_catalogue()
    world = build_world(make_scene(scene_name, cat, team), cat)
    if not view:
        return run_mission(text, world, cat, provider=provider, model=model, say=say, write=write,
                           max_sim_s=max_sim_s, shuffle_seed=shuffle_seed, confirm=confirm)
    h = open_viewer(world)
    try:
        print(f"viewer: {VIEWER_URL}  (open it now; the run starts in 5 s)", flush=True)
        time.sleep(5)
        s = run_mission(text, world, cat, provider=provider, model=model, say=say, write=write,
                        max_sim_s=max_sim_s, shuffle_seed=shuffle_seed, on_tick=RealTime(h), confirm=confirm)
        if keep_open:
            print(f"\n{s.status}: {s.message}", flush=True)
            print(f"viewer still open at {VIEWER_URL} (final state); press Ctrl+C to close", flush=True)
            try:
                while h.is_running():
                    h.sync(world.model, world.data)
                    time.sleep(1 / 30)
            except KeyboardInterrupt:
                pass
        else:
            time.sleep(3)                       # leave the final state on screen briefly
        return s
    finally:
        h.close()


def run_mission(text: str, world: World, cat: Catalogue, provider: str | None = None, model: str | None = None,
                say=None, stage: Stage | None = None, on_tick=None, write: bool = True,
                max_sim_s: float = 900.0, shuffle_seed: int | None = None,
                mission_no: int | None = None, confirm: bool = False) -> RunSummary:
    """One mission in an existing world, planned against where objects are now (read from physics).
    confirm: the user has confirmed a partly understood or negated instruction; without it such an
    instruction stops with status NEEDS_CONFIRMATION before anything is planned or moved."""
    say = say or (lambda _s: None)
    stage = stage or (lambda _n, _d: None)
    scene, lost = world.observed_scene()
    rd = RunDir(scene.name) if write else None
    w = rd.write if rd else (lambda *a, **k: None)
    llm = LLMClient(load_provider(provider, model)) if provider else None
    compiler = "keyword" if llm is None else f"{llm.provider.name}:{llm.provider.model}"
    w("run.json", {"text": text, "scene": scene.name, "catalogue_version": cat.version, "compiler": compiler,
                   "energy_model": cat.energy,
                   "mission": mission_no, "world_time_s": round(world.time, 3),
                   "objects": {o.name: o.at for o in scene.objects.values()}, "unavailable_objects": lost,
                   "versions": {"synergia": synergia.__version__, "mujoco": mujoco.__version__,
                                "python": platform.python_version()}})
    w("scene.json", scene_to_dict(scene))         # the workspace as planned against (also for custom ones)
    stage("start", {"text": text, "compiler": compiler, "run_dir": str(rd.path) if rd else "",
                    "objects": {o.name: o.at for o in scene.objects.values()}, "lost": lost})

    t0 = time.perf_counter()
    team = team_info(world, cat)
    narrate.team(say, scene, cat, world.adapters)
    w("team.json", team)
    stage("team", team)
    if lost:
        say(f"  not available for this instruction: " + "; ".join(f"{o} ({why})" for o, why in lost.items()))

    try:
        comp = compile_goal(text, scene, cat, llm)
    except Exception as ex:                         # network / provider errors must not kill a session
        comp = None
        err = f"{type(ex).__name__}: {ex}"
    if comp is None:
        say(f"  REJECTED: the language model call failed: {err}")
        stage("understood", {"ok": False, "errors": [err], "compiler": compiler})
        return _finish(rd, w, stage, "REJECTED", "goal not understood: " + err, {"errors": [err]})
    narrate.understood(say, text, comp)
    for i, rec in enumerate(comp.records):
        w(f"llm/{i:02d}.json", rec)
    stage("understood", {"ok": comp.ok, "errors": comp.errors, "compiler": comp.source,
                         "goal": comp.goal.to_dict() if comp.ok else None,
                         "negated": comp.negated, "confirm": comp.confirm, "confirmed": bool(confirm)})
    if not comp.ok:
        return _finish(rd, w, stage, "REJECTED", "goal not understood: " + "; ".join(comp.errors),
                       {"errors": comp.errors, "negated": comp.negated})
    w("goal.json", comp.goal.to_dict())
    if comp.needs_confirmation and not confirm:
        say("  WAITING FOR CONFIRMATION: " + " | ".join(comp.confirm))
        return _finish(rd, w, stage, "NEEDS_CONFIRMATION", "; ".join(comp.confirm),
                       {"goal": comp.goal.to_dict(), "confirm": comp.confirm, "negated": comp.negated})

    try:
        steps = solve(scene, cat, comp.goal)
    except PlanningError as ex:
        say(f"  UNPLANNABLE: {ex}")
        stage("plan", {"ok": False, "error": str(ex)})
        return _finish(rd, w, stage, "UNPLANNABLE", str(ex), {"goal": comp.goal.to_dict()})
    graph = build_task_graph(steps, scene, cat)
    narrate.decomposed(say, steps, graph)
    w("plan.json", [str(s) for s in steps])
    w("taskgraph.json", graph.to_dict() | {"hash": graph.hash})
    stage("plan", {"ok": True, "steps": [str(s) for s in steps], "graph": graph.to_dict() | {"hash": graph.hash}})
    t_compile = time.perf_counter() - t0

    half = {o.name: cat.object_kinds[o.kind].half_height for o in world.scene.objects.values()}
    energy0 = {r: getattr(a, "energy_J", 0.0) for r, a in world.adapters.items()}
    narrate.bidding_intro(say)
    stage("bidding", {})

    def on_message(m):
        narrate.message(say, m)
        stage("message", m)

    def on_commit(b, same, n):
        narrate.commit(say, b, same, n)
        stage("commit", {"round": b.round, "award": dict(b.award), "participants": list(b.participants),
                         "award_hash": b.award_hash[:12], "index": b.index, "hash": b.hash[:12],
                         "prev": b.prev[:12], "same": same, "of": n})

    def on_event(e):
        narrate.event(say, e, graph)
        stage("event", e)

    log = run_agent_mission(world, graph, max_sim_s=max_sim_s, on_tick=on_tick, shuffle_seed=shuffle_seed,
                            on_message=on_message, on_commit=on_commit, on_event=on_event)

    verdict = evaluate(comp.goal, world.model, world.data, world.scene, half)
    narrate.verdict(say, verdict, log)
    metrics = {"sim_time_s": round(log.sim_time, 2), "compile_plan_s": round(t_compile, 3),
               "rounds": len(log.rounds), "messages": len(log.messages),
               "measured_energy_J": {r: round(getattr(a, "energy_J", 0.0) - energy0[r], 2)
                                     for r, a in world.adapters.items()},
               "predicted_energy_J": round(sum(rd_["objective"]["energy_mJ"] for rd_ in log.rounds) / 1000, 2)}
    if rd:
        for r in log.rounds:
            rd.append("rounds.jsonl", r)
        for e in log.events:
            rd.append("events.jsonl", e)
        for m in log.messages:
            rd.append("messages.jsonl", m)
    w("ledger.json", {"check": log.ledger_check, "identical_on_all_robots": log.ledgers_identical,
                      "graph_hash": graph.hash, "public_keys": log.public_keys, "blocks": log.ledger})
    if log.unassignable and not log.done:
        status = "REJECTED"
        msg = "no robot can do it: " + "; ".join(f"{t}: {why}" for t, why in log.unassignable.items())
    elif verdict.success:
        status, msg = "SUCCESS", f"goal reached in {log.sim_time:.1f} s simulated"
    elif log.unassignable:
        status, msg = "PARTIAL", "some tasks had no eligible robot"
    else:
        status, msg = "FAILED", "; ".join(f"{k}: {v}" for k, v in verdict.details.items() if not verdict.atoms[k])
    details = {"goal": comp.goal.to_dict(), "plan": [str(s) for s in steps], "edges": graph.edges,
               "tasks": {t.id: f"{t.operator}({', '.join(t.args)})" for t in graph.tasks},
               "assignment": {t: r for rd_ in log.rounds for t, r in rd_["assignment"].items()},
               "unassignable": log.unassignable, "failed": log.failed, "verdict": verdict.to_dict(),
               "metrics": metrics, "ledger_check": log.ledger_check, "ledgers_identical": log.ledgers_identical,
               "messages": len(log.messages)}
    return _finish(rd, w, stage, status, msg, details)


def _finish(rd, w, stage, status, msg, details) -> RunSummary:
    w("result.json", {"status": status, "message": msg} | details)
    s = RunSummary(status, msg, str(rd.path) if rd else "", details)
    stage("result", {"status": status, "message": msg, "run_dir": s.run_dir} | details)
    return s


class RealTime:
    """on_tick hook: send every control tick to the viewer and pace the simulation to wall time
    (`speed` times faster than real time)."""

    def __init__(self, handle, speed: float = 1.0):
        self.h, self.speed = handle, speed
        self.wall0 = self.sim0 = None

    def reset(self) -> None:
        self.wall0 = self.sim0 = None

    def __call__(self, world) -> None:
        if self.h is not None:
            self.h.sync(world.model, world.data)
        if self.wall0 is None:
            self.wall0, self.sim0 = time.perf_counter(), world.time
            return
        lag = (world.time - self.sim0) / self.speed - (time.perf_counter() - self.wall0)
        if lag > 0:
            time.sleep(lag)
        elif lag < -0.5:                            # fell behind (slow machine): do not try to catch up
            self.reset()


def _overview_camera_plugin():
    """Viewer-side plugin: on every model load, frame the whole work area from behind the robots.
    (launch_web runs without the Studio app plugin that would otherwise align the camera, so the
    browser would start with a default camera low on the floor.)"""
    from mujoco.studio import messages, plugin

    class OverviewCamera(plugin.ViewerPlugin):
        @messages.handler(priority=messages.Priority.USER)
        def _frame_work_area(self, event: messages.PostModelEvent) -> None:
            cam = self.viewer.camera
            mujoco.mjv_defaultFreeCamera(event.model, cam)
            cam.lookat[:] = event.model.stat.center
            cam.distance = 1.35 * event.model.stat.extent
            cam.azimuth, cam.elevation = 90.0, -38.0

    return OverviewCamera()


def open_viewer(world: World | None = None, port: int = VIEWER_PORT):
    from mujoco.studio import launch_web, viewer_protocol
    cfg = viewer_protocol.ViewerConfig(gfx="web", http_port=port, private=True, open_browser=False,
                                       title="SYNERGIA")
    try:
        handle = launch_web.launch(cfg, plugins=[_overview_camera_plugin()])
    except Exception:                               # older/newer studio API: fall back to its default camera
        handle = launch_web.launch(cfg)
    if world is not None:
        handle.set_model(world.model, data=world.data)
    return handle

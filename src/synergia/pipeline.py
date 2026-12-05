"""End-to-end pipeline: NL goal -> validated goal -> plan -> task graph -> bidding -> MuJoCo -> verdict."""
from __future__ import annotations

import platform
import time
from contextlib import nullcontext
from dataclasses import dataclass

import mujoco

import synergia
from synergia.adapters import make_adapter
from synergia.catalogue import load_catalogue
from synergia.compiler import LLMClient, compile_goal, load_provider
from synergia.planner import PlanningError, build_task_graph, solve
from synergia.runs import RunDir
from synergia.scene import load_scene
from synergia.sim import World, run_mission
from synergia.evaluator import evaluate


@dataclass
class RunSummary:
    status: str                  # SUCCESS / FAILED / REJECTED / UNPLANNABLE / PARTIAL
    message: str
    run_dir: str
    details: dict


def run(text: str, scene_name: str, provider: str | None = None, model: str | None = None,
        view: bool = False, write: bool = True, max_sim_s: float = 600.0) -> RunSummary:
    cat = load_catalogue()
    scene = load_scene(scene_name, cat)
    rd = RunDir(scene.name) if write else None
    w = rd.write if rd else (lambda *a, **k: None)
    llm = LLMClient(load_provider(provider, model)) if provider else None
    w("run.json", {"text": text, "scene": scene.name, "catalogue_version": cat.version,
                   "compiler": "keyword" if llm is None else f"{llm.provider.name}:{llm.provider.model}",
                   "versions": {"synergia": synergia.__version__, "mujoco": mujoco.__version__,
                                "python": platform.python_version()}})

    t0 = time.perf_counter()
    comp = compile_goal(text, scene, cat, llm)
    for i, rec in enumerate(comp.records):
        w(f"llm/{i:02d}.json", rec)
    if not comp.ok:
        return _finish(rd, w, "REJECTED", "goal not understood: " + "; ".join(comp.errors),
                       {"errors": comp.errors})
    w("goal.json", comp.goal.to_dict())

    try:
        steps = solve(scene, cat, comp.goal)
    except PlanningError as ex:
        return _finish(rd, w, "UNPLANNABLE", str(ex), {"goal": comp.goal.to_dict()})
    graph = build_task_graph(steps, scene, cat)
    w("plan.json", [str(s) for s in steps])
    w("taskgraph.json", graph.to_dict() | {"hash": graph.hash})
    t_compile = time.perf_counter() - t0

    adapters = {r: make_adapter(r, scene, cat) for r in sorted(scene.robots)}
    world = World(scene, cat, adapters)
    half = {o.name: cat.object_kinds[o.kind].half_height for o in scene.objects.values()}

    viewer = _viewer(world) if view else nullcontext()
    with viewer as h:
        tick = None
        if h is not None:
            print("viewer: http://localhost:8765/  (open it now; the run starts in 5 s)", flush=True)
            time.sleep(5)
            wall0, sim0 = time.perf_counter(), world.time

            def tick(wd):                       # sync the viewer and pace to real time
                h.sync(wd.model, wd.data)
                lag = (wd.time - sim0) - (time.perf_counter() - wall0)
                if lag > 0:
                    time.sleep(lag)
        log = run_mission(world, graph, max_sim_s=max_sim_s, on_tick=tick)
        if h is not None:
            time.sleep(3)                       # leave the final state on screen briefly

    verdict = evaluate(comp.goal, world.model, world.data, scene, half)
    metrics = {"sim_time_s": round(log.sim_time, 2), "compile_plan_s": round(t_compile, 3),
               "rounds": len(log.rounds),
               "measured_energy_J": {r: round(a.energy_J, 2) for r, a in adapters.items()},
               "predicted_energy_J": round(sum(rd_["objective"]["energy_mJ"] for rd_ in log.rounds) / 1000, 2)}
    for r in log.rounds:
        if rd:
            rd.append("rounds.jsonl", r)
    for e in log.events:
        if rd:
            rd.append("events.jsonl", e)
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
               "metrics": metrics}
    return _finish(rd, w, status, msg, details)


def _finish(rd, w, status, msg, details) -> RunSummary:
    w("result.json", {"status": status, "message": msg} | details)
    return RunSummary(status, msg, str(rd.path) if rd else "", details)


def _viewer(world):
    from mujoco.studio import launch_web, viewer_protocol
    cfg = viewer_protocol.ViewerConfig(gfx="web", http_port=8765, private=True, open_browser=False,
                                       title="SYNERGIA")
    handle = launch_web.launch(cfg)
    handle.set_model(world.model, data=world.data)
    return handle

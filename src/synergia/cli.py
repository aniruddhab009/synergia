"""Command line: `synergia run`, `synergia plan`, `synergia llm-models`, `synergia check-env`."""
from __future__ import annotations

import argparse
import json
import sys


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="synergia")
    sub = ap.add_subparsers(dest="cmd", required=True)

    r = sub.add_parser("run", help="natural-language goal -> execution in MuJoCo")
    r.add_argument("text")
    r.add_argument("--scene", default="uc1_ex1")
    r.add_argument("--provider", help="LLM preset from configs/llm.yaml (default: keyword parser, no LLM)")
    r.add_argument("--model")
    r.add_argument("--view", action="store_true", help="show the MuJoCo web viewer (localhost:8765)")

    p = sub.add_parser("plan", help="compile and plan only; print the task graph")
    p.add_argument("text")
    p.add_argument("--scene", default="uc1_ex1")
    p.add_argument("--provider")
    p.add_argument("--model")

    m = sub.add_parser("llm-models", help="list the models a provider serves to your key")
    m.add_argument("--provider", required=True)

    sub.add_parser("check-env", help="verify the installation")
    a = ap.parse_args(argv)

    if a.cmd == "run":
        from synergia.pipeline import run
        s = run(a.text, a.scene, a.provider, a.model, view=a.view)
        print(f"{s.status}: {s.message}")
        if s.details.get("assignment"):
            print("assignment:", s.details["assignment"])
        print("run directory:", s.run_dir)
        return 0 if s.status == "SUCCESS" else 1

    if a.cmd == "plan":
        from synergia.catalogue import load_catalogue
        from synergia.compiler import LLMClient, compile_goal, load_provider
        from synergia.planner import build_task_graph, solve
        from synergia.scene import load_scene
        cat = load_catalogue()
        scene = load_scene(a.scene, cat)
        llm = LLMClient(load_provider(a.provider, a.model)) if a.provider else None
        c = compile_goal(a.text, scene, cat, llm)
        if not c.ok:
            print("REJECTED:", "; ".join(c.errors))
            return 1
        print("goal:", ", ".join(map(str, c.goal.atoms)), "| unparsed:", list(c.goal.unparsed))
        steps = solve(scene, cat, c.goal)
        g = build_task_graph(steps, scene, cat)
        for t in g.tasks:
            print(f"  {t.id}: {t.operator}({', '.join(t.args)})  after {g.predecessors(t.id) or '-'}")
        print("graph hash:", g.hash[:16])
        return 0

    if a.cmd == "llm-models":
        from synergia.compiler import LLMClient, load_provider
        for mid in LLMClient(load_provider(a.provider, "-")).list_models():
            print(mid)
        return 0

    if a.cmd == "check-env":
        import mujoco
        import unified_planning
        out = {"python": sys.version.split()[0], "mujoco": mujoco.__version__,
               "unified_planning": unified_planning.__version__}
        from synergia.pipeline import run
        s = run("put fruit 1 on tray 1", "uc1_ex1", write=False)
        out["g0_smoke"] = s.status
        print(json.dumps(out, indent=2))
        return 0 if s.status == "SUCCESS" else 1
    return 2


if __name__ == "__main__":
    sys.exit(main())

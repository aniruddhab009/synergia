"""Command line: `synergia run`, `session`, `plan`, `verify`, `calibrate-energy`, `ui`, `llm-models`,
`check-env`."""
from __future__ import annotations

import argparse
import json
import sys
import time


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="synergia")
    sub = ap.add_subparsers(dest="cmd", required=True)

    r = sub.add_parser("run", help="natural-language goal -> execution in MuJoCo")
    r.add_argument("text")
    r.add_argument("--scene", default="uc1_ex1")
    r.add_argument("--provider", help="LLM preset from configs/llm.yaml (default: keyword parser, no LLM)")
    r.add_argument("--model")
    r.add_argument("--robots", help="robot team, comma-separated catalogue profiles in order R1, R2, ... "
                                    "(e.g. panda,ur5e,gen3); default: the scene's own team")
    r.add_argument("--view", action="store_true",
                   help="show the MuJoCo web viewer (localhost:8765); it stays open after the run until Ctrl+C")
    r.add_argument("--close", action="store_true", help="with --view: close the viewer when the run ends")
    r.add_argument("--quiet", action="store_true", help="print only the result, not every stage")
    r.add_argument("--yes", action="store_true",
                   help="carry out a partly understood or negated instruction without asking (only the understood part)")

    s = sub.add_parser("session", help="interactive: one live world, type one instruction after another")
    s.add_argument("--scene", default="uc2_ex2")
    s.add_argument("--robots", help="robot team, comma-separated catalogue profiles (default: the scene's team)")
    s.add_argument("--provider")
    s.add_argument("--model")
    s.add_argument("--no-view", action="store_true", help="no 3D viewer")
    s.add_argument("--speed", type=float, default=1.0, help="simulation speed vs real time")

    p = sub.add_parser("plan", help="compile and plan only; print the task graph")
    p.add_argument("text")
    p.add_argument("--scene", default="uc1_ex1")
    p.add_argument("--robots")
    p.add_argument("--provider")
    p.add_argument("--model")

    m = sub.add_parser("llm-models", help="list the models a provider serves to your key")
    m.add_argument("--provider", required=True)

    v = sub.add_parser("verify", help="independently re-check a saved run's ledger and signed messages")
    v.add_argument("run_dir")

    ce = sub.add_parser("calibrate-energy", help="compare predicted and measured energy over saved runs and "
                                                 "suggest fitted coefficients per robot profile")
    ce.add_argument("--runs", default="runs", help="directory of saved runs (default: runs)")

    sub.add_parser("check-env", help="verify the installation")
    u = sub.add_parser("ui", help="open the interface in your browser: set up a live session, send instructions, "
                                  "replay and check recorded runs (needs the `web` extra)")
    u.add_argument("--port", type=int, default=None, help="default 8600 (8501 with --legacy)")
    u.add_argument("--legacy", action="store_true",
                   help="the Streamlit dashboard of 0.5 instead (kept for this release)")
    u.add_argument("--replay-only", action="store_true",
                   help="recorded runs only: no session, no MuJoCo world built")
    u.add_argument("--runs", default=None, help="folder of recorded runs (default: runs/)")
    u.add_argument("--no-browser", action="store_true", help="start the server without opening a browser")
    sv = sub.add_parser("serve", help="the web interface's server alone, no browser (127.0.0.1 only; needs the "
                                      "`web` extra)")
    sv.add_argument("--port", type=int, default=8600)
    sv.add_argument("--replay-only", action="store_true",
                    help="serve recorded runs only: no session, no MuJoCo world built; a live mission is refused")
    sv.add_argument("--runs", default=None, help="folder of recorded runs to serve (default: runs/)")
    a = ap.parse_args(argv)

    if a.cmd == "run":
        from synergia.pipeline import run
        say = None if a.quiet else (lambda line: print(line, flush=True))
        s = run(a.text, a.scene, a.provider, a.model, view=a.view, say=say, team=_team(a.robots),
                keep_open=a.view and not a.close, confirm=a.yes)
        if s.status == "NEEDS_CONFIRMATION":
            print(f"\nNEEDS CONFIRMATION: {s.message}\nNothing was moved. Rephrase the instruction, "
                  "or add --yes to carry out only the understood part.")
            return 1
        print()
        print(f"{s.status}: {s.message}")
        if s.details.get("assignment"):
            print("assignment:", s.details["assignment"])
        print("run directory:", s.run_dir)
        return 0 if s.status == "SUCCESS" else 1

    if a.cmd == "plan":
        from synergia.catalogue import load_catalogue
        from synergia.compiler import LLMClient, compile_goal, load_provider
        from synergia.planner import build_task_graph, solve
        from synergia.pipeline import make_scene
        cat = load_catalogue()
        scene = make_scene(a.scene, cat, _team(a.robots))
        llm = LLMClient(load_provider(a.provider, a.model)) if a.provider else None
        c = compile_goal(a.text, scene, cat, llm)
        if not c.ok:
            print("REJECTED:", "; ".join(c.errors))
            return 1
        print("goal:", ", ".join(map(str, c.goal.atoms)), "| unparsed:", list(c.goal.unparsed))
        for why in c.confirm:
            print("  needs confirmation:", why)
        steps = solve(scene, cat, c.goal)
        g = build_task_graph(steps, scene, cat)
        for t in g.tasks:
            print(f"  {t.id}: {t.operator}({', '.join(t.args)})  after {g.predecessors(t.id) or '-'}")
        print("graph hash:", g.hash[:16])
        return 0

    if a.cmd == "session":
        return _session(a)

    if a.cmd == "llm-models":
        from synergia.compiler import LLMClient, load_provider
        for mid in LLMClient(load_provider(a.provider, "-")).list_models():
            print(mid)
        return 0

    if a.cmd == "ui" and a.legacy:
        import subprocess
        from pathlib import Path
        app = Path(__file__).resolve().parent / "ui" / "app.py"
        return subprocess.call([sys.executable, "-m", "streamlit", "run", str(app), "--server.port",
                                str(a.port or 8501), "--browser.gatherUsageStats", "false", "--theme.base", "light"])

    if a.cmd in ("ui", "serve"):
        return _serve(a.port or 8600, replay_only=a.replay_only, runs=a.runs,
                      browser=a.cmd == "ui" and not a.no_browser, need_web=a.cmd == "ui")

    if a.cmd == "verify":
        from synergia.runs import verify_run
        ok, lines = verify_run(a.run_dir)
        for line in lines:
            print(line)
        return 0 if ok else 1

    if a.cmd == "calibrate-energy":
        from synergia.catalogue import load_catalogue
        from synergia.runs import energy_report
        _, lines = energy_report(a.runs, load_catalogue().energy)
        for line in lines:
            print(line)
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


def _serve(port: int, *, replay_only: bool, runs: str | None, browser: bool, need_web: bool) -> int:
    """`synergia serve` and `synergia ui`: the web app's server on 127.0.0.1, and for `ui` the browser, opened
    once the server answers."""
    try:
        import uvicorn

        from synergia.api import create_app
        from synergia.api.app import HOST, default_static
    except ImportError as ex:
        print(f"the web interface needs the `web` extra: pip install -e \".[web]\" ({ex})")
        return 1
    from pathlib import Path
    if need_web and default_static() is None:
        print("the web app is not built in this checkout: run `pnpm --dir web install` and `pnpm --dir web build` "
              "(Node 26), or use the offline release zip, which has it built; `synergia ui --legacy` opens the "
              "Streamlit dashboard meanwhile")
        return 1
    url = f"http://{HOST}:{port}/"
    if browser:
        import threading
        threading.Thread(target=_open_when_up, args=(url,), daemon=True).start()
    print(f"Synergia at {url} (Ctrl+C stops it)", flush=True)
    uvicorn.run(create_app(replay_only=replay_only, runs_dir=Path(runs) if runs else None), host=HOST, port=port)
    return 0


def _open_when_up(url: str, wait_s: float = 30.0) -> None:
    """Open the browser at `url` once `/api/health` answers (or give up quietly after `wait_s`)."""
    import urllib.request
    import webbrowser
    deadline = time.monotonic() + wait_s
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url + "api/health", timeout=1):
                webbrowser.open(url)
                return
        except OSError:
            time.sleep(0.25)


def _team(spec: str | None) -> list[str] | None:
    return [x.strip() for x in spec.split(",") if x.strip()] if spec else None


def _session(a) -> int:
    """A live world in the terminal: the viewer stays up, instructions follow one another."""
    from synergia.pipeline import VIEWER_URL
    from synergia.session import SessionManager
    mgr = SessionManager()
    sess = mgr.start(a.scene, _team(a.robots), speed=a.speed, view=not a.no_view)
    snap = sess.snapshot()
    print(f"SYNERGIA live session: workspace {snap['scene']}, team " +
          ", ".join(f"{r}={t['model']}" for r, t in sorted(snap["team"].items())))
    if mgr.viewer is not None:
        print(f"3D viewer: {VIEWER_URL} (stays open for the whole session)")
    elif mgr.viewer_error:
        print(f"3D viewer unavailable: {mgr.viewer_error}")
    print("objects: " + ", ".join(f"{o} ({', '.join(i['aliases'])})" for o, i in snap["object_info"].items()))
    print("places : " + ", ".join(snap["places"]))
    print("Type an instruction and press Enter; an empty line or 'quit' ends the session.")
    try:
        while True:
            try:
                text = input("\ninstruction> ").strip()
            except EOFError:
                break
            if not text or text.lower() in ("quit", "exit", "q"):
                break
            confirm = False
            while True:
                sess.submit(text, a.provider, a.model, confirm=confirm)
                shown = 0
                while True:
                    done = not sess.busy
                    m = sess.snapshot()["mission"] or {"lines": []}
                    for line in m["lines"][shown:]:
                        print(line, flush=True)
                    shown = len(m["lines"])
                    if done:
                        break
                    time.sleep(0.2)
                h = sess.snapshot()["history"]
                if h and h[-1]["status"] == "NEEDS_CONFIRMATION" and not confirm:
                    ans = input("carry out only the understood part? [y/N] ").strip().lower()
                    if ans in ("y", "yes"):
                        confirm = True
                        continue
                break
            h = sess.snapshot()["history"]
            if h:
                print(f"\n{h[-1]['status']}: {h[-1]['message']}\nrun directory: {h[-1]['run_dir']}")
    except KeyboardInterrupt:
        pass
    mgr.stop()
    if mgr.viewer is not None:
        mgr.viewer.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())

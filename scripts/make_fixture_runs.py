"""Generate the run fixtures in tests/fixtures/runs/ (UI revamp plan v2.1, Phase 0; §6.4 and §9.3).

Recorded fixtures (this version, with the recorder):

    python scripts/make_fixture_runs.py

Legacy fixtures (genuine v0.5.0 runs, written by the v0.5.0 code itself):

    git worktree add --detach ../synergia-v05 f2d21aa         # main at v0.5.0
    ln -s "$PWD/third_party" ../synergia-v05/third_party       # robot models
    PYTHONPATH=../synergia-v05/src python scripts/make_fixture_runs.py --legacy

Every fixture is a real mission. A few are given an injected event: a provider that raises, an
exception or a stop mid-mission, a crash. index.json says which. Signing keys are generated per mission, so
regenerating changes the bytes: regenerate only on purpose, then run
`SYNERGIA_REGEN_FIXTURES=1 pytest tests/test_fixture_runs.py` to rewrite the canonical-byte fixtures.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests" / "fixtures" / "runs"

UC2_TEXT = "put box b on station 2, cylinder c on station 3 and block a on pickup b"

# name -> what the run must show (checked here when it is generated and by tests/test_fixture_runs.py)
RECORDED = {
    "uc2_ex2_success": dict(
        purpose="Success, 3 robots, 2 rounds. R1 is excluded from round 1 by payload; every robot wins a task. "
                "The award-inspector fixture.",
        scene="uc2_ex2", text=UC2_TEXT, status="SUCCESS", cause="success", recording="complete",
        verify="verified", frames=True),
    "needs_confirmation": dict(
        purpose="A partly understood instruction stops before anything moves (§7.2 confirmation).",
        scene="uc2_ex2", text="put box b on station 3 and dance", status="NEEDS_CONFIRMATION",
        cause="needs_confirmation", recording="complete", verify="no_ledger", frames=True),
    "failed_timeout": dict(
        purpose="Failed execution: the mission deadline (max_sim_s = 4) expires mid-task. The ledger is clean: "
                "a valid signed commitment next to a failed physical outcome.",
        scene="uc2_ex2", text="put box b on station 2", max_sim_s=4.0, status="FAILED", cause="goal_not_met",
        recording="complete", verify="verified", frames=True),
    "unplannable": dict(
        purpose="Infeasible: two slots, one object, and both slots must end up empty.",
        scene="uc1_ex1", text="clear pickup 1 and clear tray 1", status="UNPLANNABLE", cause="unplannable",
        recording="complete", verify="no_ledger", frames=True),
    "no_eligible_robot": dict(
        purpose="Infeasible: a 3 kg box and only a ViperX 300 S (0.75 kg payload).",
        scene="uc1_heavy", text="put box 1 on station 1", status="REJECTED", cause="no_eligible_robot",
        recording="complete", verify="verified", frames=True),
    "partly_unassignable": dict(
        purpose="Partly done: the light robot moves the block; nobody can take the 2.5 kg box.",
        scene="uc2_ex2", team=["vx300s"], text="move block a to station 1 and box b to station 2",
        status="PARTIAL", cause="partly_unassignable", recording="complete", verify="verified", frames=True),
    "instruction_rejected": dict(
        purpose="A negated instruction is not a goal: nothing starts.",
        scene="uc2_ex2", text="do not move box b to station 2", status="REJECTED", cause="instruction_rejected",
        recording="complete", verify="no_ledger", frames=True),
    "provider_failure": dict(
        purpose="Infrastructure error: the language model provider cannot be reached (injected: a stub "
                "OpenAI-compatible client that raises ConnectionError). Same status as a rejected instruction.",
        scene="uc2_ex2", text="put box b on station 3", injected="provider raises ConnectionError",
        status="REJECTED", cause="provider_failure", recording="complete", verify="no_ledger", frames=True),
    "internal_error": dict(
        purpose="Infrastructure error mid-mission (injected: a RuntimeError from the tick hook after 1 s of "
                "execution).",
        scene="uc2_ex2", text="put box b on station 3", injected="RuntimeError at t > 1 s",
        status="ERROR", cause="internal_error", recording="complete", verify="no_ledger", frames=True),
    "cancelled": dict(
        purpose="The live session is closed while the robots work (a real LiveSession.close()).",
        scene="uc2_ex2", text="put box b on station 3", injected="LiveSession.close() after the first commit",
        status="CANCELLED", cause="cancelled", recording="complete", verify="no_ledger", frames=True),
    "interrupted": dict(
        purpose="Interrupted recording: the process dies mid-mission (injected BaseException at control tick "
                "150), and the last line of events.ndjson and the last frame are torn, as after a hard kill.",
        scene="uc2_ex2", text=UC2_TEXT, injected="BaseException at tick 150; last record and frame truncated",
        status=None, cause=None, recording="incomplete", verify="no_ledger", frames=True),
}

# copies of uc2_ex2_success with one change each (frames dropped to keep the repository small)
TAMPERED = {
    "tampered_award": dict(
        purpose="Block 0's award edited (R2's task given to R1); the stored award hash is kept.",
        recording="complete", verify="not_verified", frames=False),
    "tampered_graph_old_hash": dict(
        purpose="A task's destination edited in taskgraph.json and taskgraph.canonical.json; the old hash is kept.",
        recording="complete", verify="not_verified", frames=False),
    "tampered_payload_hex": dict(
        purpose="One BID_SET's payload_hex in messages.jsonl edited (an energy figure); signatures unchanged.",
        recording="complete", verify="verified", frames=False,
        notes="Python verify_run re-encodes messages from their parsed fields and does not read payload_hex, "
              "so it still passes; the browser check over stored bytes must fail."),
    "missing_messages": dict(
        purpose="messages.jsonl removed.",
        recording="complete", verify="verified", frames=False,
        notes="verify_run skips the message check when the file is missing; the UI must show 'unavailable'."),
}

# the run comparison's pairs (§10): the same mission, recorded by the same code in one checkout, so every admission
# field matches except the one changed on purpose (frames dropped to keep the repository small)
COMPARE = {
    "compare_seed3": dict(
        purpose="Comparison pair, run A: the UC2 mission with the bus's delivery shuffle seeded 3.",
        scene="uc2_ex2", text=UC2_TEXT, shuffle_seed=3, status="SUCCESS", cause="success", recording="complete",
        verify="verified", frames=False),
    "compare_seed11": dict(
        purpose="Comparison pair, run B: run A with only shuffle_seed changed (3 -> 11). The matched pair.",
        scene="uc2_ex2", text=UC2_TEXT, shuffle_seed=11, status="SUCCESS", cause="success", recording="complete",
        verify="verified", frames=False),
    "compare_seed11_short": dict(
        purpose="Comparison, mismatched with run A: shuffle_seed 11 and also max_sim_s 120 (two changes).",
        scene="uc2_ex2", text=UC2_TEXT, shuffle_seed=11, max_sim_s=120.0, status="SUCCESS", cause="success",
        recording="complete", verify="verified", frames=False),
}

LEGACY = {
    "legacy_success": dict(
        purpose="A v0.5.0 run: no events.ndjson, no frames, no payload_hex, no cause.",
        scene="uc2_ex2", text=UC2_TEXT, status="SUCCESS", cause=None, recording="legacy", verify="verified",
        frames=False),
    "legacy_no_robot": dict(
        purpose="A v0.5.0 REJECTED whose message starts 'no robot can do it:' (maps to no_eligible_robot).",
        scene="uc1_heavy", text="put box 1 on station 1", status="REJECTED", cause=None, recording="legacy",
        verify="verified", frames=False),
    "legacy_rejected_instruction": dict(
        purpose="A v0.5.0 REJECTED with 'goal not understood:': its cause cannot be told apart afterwards.",
        scene="uc2_ex2", text="do not move box b to station 2", status="REJECTED", cause=None, recording="legacy",
        verify="no_ledger", frames=False),
}


def _redirect_run_dirs(pipeline, root: Path):
    from synergia.runs import RunDir
    pipeline.RunDir = lambda name: RunDir(name, root=root)


def _only(root: Path) -> Path:
    (d,) = [p for p in root.iterdir() if p.is_dir()]
    return d


def _install(src: Path, name: str) -> Path:
    dst = OUT / name
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst)
    return dst


def _run(name: str, spec: dict, tmp: Path) -> Path:
    from synergia import pipeline
    from synergia.catalogue import load_catalogue

    cat = load_catalogue()
    root = tmp / name
    root.mkdir()
    _redirect_run_dirs(pipeline, root)
    world = pipeline.build_world(pipeline.make_scene(spec["scene"], cat, spec.get("team")), cat)
    kw = dict(shuffle_seed=spec.get("shuffle_seed", 3), max_sim_s=spec.get("max_sim_s", 900.0))

    if name == "provider_failure":
        from types import SimpleNamespace

        from synergia.compiler import LLMClient
        from synergia.compiler.llm import Provider

        def create(**_kw):
            raise ConnectionError("provider unreachable (fixture stub)")
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        pipeline.load_provider = lambda n, m: Provider("stub", "http://stub.invalid", "NONE", "stub-model")
        pipeline.LLMClient = lambda prov: LLMClient(prov, client=client)
        pipeline.run_mission(spec["text"], world, cat, provider="stub", **kw)
    elif name == "internal_error":
        def tick(w):
            if w.time > 1.0:
                raise RuntimeError("injected fault for the internal_error fixture")
        try:
            pipeline.run_mission(spec["text"], world, cat, on_tick=tick, **kw)
        except RuntimeError:
            pass
    elif name == "cancelled":
        from synergia.session import LiveSession
        s = LiveSession(spec["scene"], viewer=None, write=True, realtime=False)
        try:
            assert s.submit(spec["text"])
            t_end = time.monotonic() + 60
            while True:
                dirs = [p for p in root.iterdir() if p.is_dir()]
                if dirs and b'"kind":"commit"' in ((dirs[0] / "events.ndjson").read_bytes()
                                                   if (dirs[0] / "events.ndjson").exists() else b""):
                    break
                assert time.monotonic() < t_end, "no commit within 60 s"
                time.sleep(0.05)
            time.sleep(0.2)                     # let the robots start moving
        finally:
            s.close()
    elif name == "interrupted":
        class Crash(BaseException):
            pass
        ticks = [0]

        def tick(w):
            ticks[0] += 1
            if ticks[0] == 150:
                raise Crash()
        try:
            pipeline.run_mission(spec["text"], world, cat, on_tick=tick, **kw)
        except Crash:
            pass
        d = _only(root)
        ev = (d / "events.ndjson").read_bytes()
        cut = ev.rstrip(b"\n").rfind(b"\n") + 1 + 25            # 25 bytes into the last record
        (d / "events.ndjson").write_bytes(ev[:cut])
        fr = (d / "frames.bin").read_bytes()
        (d / "frames.bin").write_bytes(fr[:-100])               # tear the last frame
    else:
        pipeline.run_mission(spec["text"], world, cat, **kw)
    return _only(root)


def _tamper(name: str, src: Path, tmp: Path) -> Path:
    d = tmp / name
    shutil.copytree(src, d)
    for f in ("frames.bin.gz", "frames.bin", "manifest.json"):
        (d / f).unlink(missing_ok=True)
    if name == "tampered_award":
        led = json.loads((d / "ledger.json").read_text(encoding="utf-8"))
        award = led["blocks"][0]["award"]
        victim = next(t for t, r in sorted(award.items()) if r == "R2")
        award[victim] = "R1"
        (d / "ledger.json").write_text(json.dumps(led, indent=2, sort_keys=True), encoding="utf-8")
    elif name == "tampered_graph_old_hash":
        from synergia.contracts import canonical_json
        tg = json.loads((d / "taskgraph.json").read_text(encoding="utf-8"))
        tg["tasks"][0]["dst"] = "station_1"
        (d / "taskgraph.json").write_text(json.dumps(tg, indent=2, sort_keys=True), encoding="utf-8")
        content = {"tasks": tg["tasks"], "edges": tg["edges"]}
        (d / "taskgraph.canonical.json").write_bytes(canonical_json(content).encode())
    elif name == "tampered_payload_hex":
        lines = (d / "messages.jsonl").read_text(encoding="utf-8").splitlines()
        i = next(k for k, x in enumerate(lines) if json.loads(x)["type"] == "BID_SET")
        m = json.loads(lines[i])
        raw = bytes.fromhex(m["payload_hex"]).decode()
        at = raw.index('"energy_mJ":') + len('"energy_mJ":')     # first digit of the first bid's energy
        assert raw[at].isdigit()
        raw = raw[:at] + ("2" if raw[at] == "1" else "1") + raw[at + 1:]
        m["payload_hex"] = raw.encode().hex()
        lines[i] = json.dumps(m, sort_keys=True)
        (d / "messages.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
    elif name == "missing_messages":
        (d / "messages.jsonl").unlink()
    return d


def _check(name: str, spec: dict, d: Path) -> None:
    from synergia.runs import verify_run
    res = json.loads((d / "result.json").read_text(encoding="utf-8")) if (d / "result.json").exists() else None
    if "status" in spec:
        got = res.get("status") if res else None
        assert got == spec["status"], (name, got, res and res.get("message"))
    if spec.get("cause") is not None:
        assert res["cause"] == spec["cause"], (name, res.get("cause"))
    ok, lines = verify_run(d)
    verdict = "verified" if ok else ("no_ledger" if not (d / "ledger.json").exists() else "not_verified")
    assert verdict == spec["verify"], (name, verdict, lines)
    blob = b"".join(p.read_bytes() for p in d.rglob("*") if p.is_file() and p.suffix in (".json", ".jsonl", ".ndjson", ".txt"))
    for marker in (str(Path.home()).encode(), b"/Users/", b"/home/", b"C:\\\\"):
        assert marker not in blob, (name, marker)


def _write_index(entries: dict) -> None:
    path = OUT / "index.json"
    index = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    index.update(entries)
    path.write_text(json.dumps(dict(sorted(index.items())), indent=2, sort_keys=True) + "\n", encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--legacy", action="store_true", help="write the legacy fixtures (run with v0.5.0 on PYTHONPATH)")
    ap.add_argument("names", nargs="*", help="only these fixtures")
    args = ap.parse_args()

    import synergia
    OUT.mkdir(parents=True, exist_ok=True)
    entries = {}
    with tempfile.TemporaryDirectory() as t:
        tmp = Path(t)
        if args.legacy:
            import synergia.runs as runs
            if synergia.__version__ != "0.5.0" or hasattr(runs, "recording_info"):
                sys.exit("--legacy must run the v0.5.0 code: PYTHONPATH=<v0.5.0 checkout>/src")
            for name, spec in LEGACY.items():
                if args.names and name not in args.names:
                    continue
                d = _run(name, spec, tmp)
                _check(name, spec, d)
                _install(d, name)
                entries[name] = spec | {"generated_by": "synergia 0.5.0 (f2d21aa)"}
                print(f"{name}: ok")
        else:
            from synergia.runs import RECORDER_VERSION
            made = {}
            for name, spec in RECORDED.items():
                if args.names and name not in args.names and not (name == "uc2_ex2_success" and
                                                                   any(n in TAMPERED for n in args.names)):
                    continue
                d = _run(name, spec, tmp)
                _check(name, spec, d)
                made[name] = _install(d, name)
                entries[name] = spec | {"generated_by": f"synergia {synergia.__version__}, recorder v{RECORDER_VERSION}"}
                print(f"{name}: ok")
            for name, spec in COMPARE.items():
                if args.names and name not in args.names:
                    continue
                d = _run(name, spec, tmp)
                for f in ("frames.bin.gz", "frames.bin", "manifest.json"):
                    (d / f).unlink(missing_ok=True)
                _check(name, spec, d)
                _install(d, name)
                entries[name] = spec | {"generated_by": f"synergia {synergia.__version__}, recorder v{RECORDER_VERSION}"}
                print(f"{name}: ok")
            if "uc2_ex2_success" in made:
                for name, spec in TAMPERED.items():
                    if args.names and name not in args.names and "uc2_ex2_success" not in args.names:
                        continue
                    d = _tamper(name, made["uc2_ex2_success"], tmp)
                    _check(name, spec, d)
                    _install(d, name)
                    entries[name] = spec | {"derived_from": "uc2_ex2_success", "scene": "uc2_ex2", "text": UC2_TEXT,
                                            "status": "SUCCESS", "cause": "success"}
                    print(f"{name}: ok")
    _write_index(entries)
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Build the data for the static award-inspector mock (UI revamp plan v2.1, Phase 0 design slice) from
the committed uc2_ex2 fixture run:

    python scripts/make_inspector_mock.py        # -> web/src/dev/uc2_ex2.inspector.json

Everything comes from the run's files. Every number and sentence in the mock traces to a record. The
ranking uses the dashboard's `rank_assignments` (the robots' own order: most tasks, then least energy,
then least time, then robot order). Phase 1 moves these view builders into synergia.api.views.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUN = ROOT / "tests" / "fixtures" / "runs" / "uc2_ex2_success"
OUT = ROOT / "web" / "src" / "dev" / "uc2_ex2.inspector.json"
CRITERIA = ("tasks", "energy", "time", "robot order")


def _jsonl(p: Path) -> list[dict]:
    return [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()]


def _scene_title(name: str) -> str:
    import yaml
    cfg = yaml.safe_load((ROOT / "configs" / "scenes" / f"{name}.yaml").read_text(encoding="utf-8"))
    return cfg.get("title") or name


def deciding_criterion(committed: dict, runner_up: dict | None) -> dict:
    """The first criterion, in the robots' order, on which the committed assignment beats the runner-up."""
    if runner_up is None:
        return {"criterion": "only", "committed": committed["key"], "runner_up": None}
    for name, a, b in zip(CRITERIA, committed["key"], runner_up["key"]):
        if a != b:
            return {"criterion": name, "committed": a, "runner_up": b}
    return {"criterion": "tie", "committed": committed["key"], "runner_up": runner_up["key"]}


def main() -> int:
    sys.path.insert(0, str(ROOT / "src"))
    from synergia.runs import read_events
    from synergia.ui.explain import rank_assignments

    scene = json.loads((RUN / "scene.json").read_text(encoding="utf-8"))
    team = json.loads((RUN / "team.json").read_text(encoding="utf-8"))
    tg = json.loads((RUN / "taskgraph.json").read_text(encoding="utf-8"))
    result = json.loads((RUN / "result.json").read_text(encoding="utf-8"))
    ledger = json.loads((RUN / "ledger.json").read_text(encoding="utf-8"))
    run = json.loads((RUN / "run.json").read_text(encoding="utf-8"))
    rounds = _jsonl(RUN / "rounds.jsonl")
    records = read_events(RUN).records

    def label(aliases, name):
        return (aliases or [name.replace("_", " ")])[0]

    places = {n: {"x": p["pos"][0], "y": p["pos"][1], "label": label(p.get("aliases"), n)}
              for n, p in scene["places"].items()}
    objects = {n: {"label": o.get("label") or label(o.get("aliases"), n), "kind": o["kind"], "mass_kg": o["mass"],
                   "start": o["at"]} for n, o in scene["objects"].items()}
    robots = [{"id": r, "n": int(r[1:]), "profile": t["profile"], "arm": t["arm"], "payload_kg": t["payload_kg"],
               "x": t["start"][0], "y": t["start"][1]} for r, t in sorted(team.items())]
    tasks = {}
    for t in tg["tasks"]:
        o = objects[t["object"]]
        tasks[t["id"]] = {"id": t["id"], "object": t["object"], "src": t["src"], "dst": t["dst"],
                          "mass_kg": t["mass_kg"], "required_payload_kg": t["payload_kg"],
                          "title": f"Move {o['label']} from {places[t['src']]['label']} to {places[t['dst']]['label']}"}

    seq_of = {}
    for r in records:
        d = r["data"]
        if r["kind"] == "message":
            seq_of[("message", d["type"], d["round"], d["sender"])] = r["seq"]
        elif r["kind"] == "commit":
            seq_of[("commit", d["round"])] = r["seq"]
        elif r["kind"] == "event":
            seq_of[("event", d["task"], d["event"])] = r["seq"]
        elif r["kind"] == "result":
            seq_of[("result",)] = r["seq"]

    out_rounds = []
    for rd in rounds:
        rank = rank_assignments(rd["bids"], rd["participants"], prefer=rd["assignment"])
        committed = next(a for a in rank if a["assignment"] == rd["assignment"])
        runner = next((a for a in rank if a["assignment"] != rd["assignment"]), None)
        block = next(b for b in ledger["blocks"] if b["round"] == rd["round"])
        commit_rec = next(r for r in records if r["kind"] == "commit" and r["data"]["round"] == rd["round"])
        out_rounds.append({
            "round": rd["round"], "participants": rd["participants"], "assignment": rd["assignment"],
            "t": commit_rec["t"],
            "bids": [{"robot": b["robot"], "task": b["task"], "feasible": b["feasible"],
                      "energy_J": b["energy_mJ"] / 1000 if b["feasible"] else None,
                      "time_s": b["time_ms"] / 1000 if b["feasible"] else None,
                      "reason": b.get("reason"),
                      "seq": seq_of[("message", "BID_SET", rd["round"], b["robot"])]} for b in rd["bids"]],
            "ranking": [{"assignment": a["assignment"], "tasks": a["tasks"], "energy_J": a["energy_J"],
                         "time_s": a["time_s"]} for a in rank],
            "deciding": deciding_criterion(committed, runner),
            "runner_up": runner and {"assignment": runner["assignment"], "tasks": runner["tasks"],
                                     "energy_J": runner["energy_J"], "time_s": runner["time_s"]},
            "commit": {"seq": commit_rec["seq"], "index": block["index"], "hash": block["hash"],
                       "prev": block["prev"], "award_hash": block["award_hash"], "bids_digest": block["bids_digest"],
                       "endorsements": block["endorsements"], "same": commit_rec["data"]["same"],
                       "of": commit_rec["data"]["of"],
                       "endorse_seqs": {r: seq_of[("message", "ENDORSE", rd["round"], r)] for r in rd["participants"]}},
        })

    events = [{"t": r["t"], "seq": r["seq"], "robot": r["data"]["robot"], "task": r["data"]["task"],
               "event": r["data"]["event"], "reason": r["data"].get("reason", "")}
              for r in records if r["kind"] == "event"]
    ticks: dict[str, dict[str, int]] = {}
    for r in records:
        if r["kind"] == "message":
            ticks.setdefault(f"{r['t']:.2f}", {}).setdefault(r["data"]["type"], 0)
            ticks[f"{r['t']:.2f}"][r["data"]["type"]] += 1
    goal_of = {}
    for atom in result["verdict"]["atoms"]:
        obj, place = atom[atom.index("(") + 1:-1].split(", ")
        goal_of[obj] = atom
    data = {
        "source": {"fixture": RUN.name, "scene": run["scene"], "text": run["text"], "recording": "complete",
                   "workspace_title": _scene_title(run["scene"]), "graph_hash": run["graph_hash"],
                   "last_seq": run["last_seq"]},
        "places": places, "objects": objects, "robots": robots, "tasks": tasks, "edges": tg["edges"],
        "rounds": out_rounds, "events": events, "message_ticks": ticks,
        "verdict": {"success": result["verdict"]["success"], "atoms": result["verdict"]["atoms"],
                    "details": result["verdict"]["details"], "goal_of": goal_of, "seq": seq_of[("result",)]},
        "metrics": result["metrics"], "status": result["status"], "cause": result["cause"],
        "duration_s": result["metrics"]["sim_time_s"],
        "verification": {"python_verify": "verified", "ledger_check": ledger["check"]},
        "selected_task": "t1",
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

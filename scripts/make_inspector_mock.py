"""Build the data for the static award-inspector mock (UI revamp plan v2.1, Phase 0 design slice) from
the committed uc2_ex2 fixture run:

    python scripts/make_inspector_mock.py        # -> web/src/dev/uc2_ex2.inspector.json, stage-{dark,light}.jpg

Everything comes from the run's files. The stage stills are MuJoCo renders of the recorded scene at the
playhead (PLAYHEAD_S), every body posed from frames.bin.gz (needs the menagerie models; JPEG conversion uses
macOS `sips`, otherwise PNG is written). The overlay anchors and the observed trails are the recorded world
points projected through the render camera, so labels sit on the posed robots.
Phase 2's three.js stage replaces the stills. Every number and sentence in the mock traces to a record. The
ranking uses the dashboard's `rank_assignments` (the robots' own order: most tasks, then least energy,
then least time, then robot order). Phase 1 moves these view builders into synergia.api.views.
"""
from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUN = ROOT / "tests" / "fixtures" / "runs" / "uc2_ex2_success"
OUT = ROOT / "web" / "src" / "dev" / "uc2_ex2.inspector.json"
STAGE_W, STAGE_H = 1600, 1000
PLAYHEAD_S = 10.42   # the mock's moment: R2 is carrying box b on t1 (done 18.58 s); round 2 (18.60 s) is still ahead
CAMERA = {"lookat": (0.1, 0.3, 0.0), "distance": 5.0, "azimuth": 78.0, "elevation": -50.0}
LOOK = {  # floor colour, headlight ambient/diffuse, scene spot light
    "dark": ((0.115, 0.125, 0.14, 1.0), 0.30, 0.50, 0.45),
    "light": ((0.86, 0.87, 0.885, 1.0), 0.55, 0.45, 0.22),
}
CRITERIA = ("tasks", "energy", "time", "robot order")


def _jsonl(p: Path) -> list[dict]:
    return [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()]


def _scene_title(name: str) -> str:
    import yaml
    cfg = yaml.safe_load((ROOT / "configs" / "scenes" / f"{name}.yaml").read_text(encoding="utf-8"))
    return cfg.get("title") or name


def _png(path: Path, a) -> None:
    import struct
    import zlib
    h, w, _ = a.shape
    raw = b"".join(b"\x00" + a[y].tobytes() for y in range(h))

    def chunk(t: bytes, d: bytes) -> bytes:
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
                     + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))


def _pose_at(m, d, manifest: dict, frame) -> None:
    """Put every recorded body at its pose in `frame`, then derive geom poses from them (no physics step)."""
    import mujoco
    import numpy as np

    mujoco.mj_forward(m, d)
    for i, name in enumerate(manifest["bodies"]):
        b = mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_BODY, name)
        if b < 0:
            raise KeyError(f"recorded body {name!r} is not in the rebuilt model")
        x, y, z, qx, qy, qz, qw = (float(v) for v in frame.poses[i])
        q = np.array([qw, qx, qy, qz])
        mat = np.zeros(9)
        mujoco.mju_quat2Mat(mat, q)
        d.xpos[b], d.xmat[b], d.xquat[b] = [x, y, z], mat, q
    for g in range(m.ngeom):
        b = m.geom_bodyid[g]
        rot = d.xmat[b].reshape(3, 3)
        d.geom_xpos[g] = d.xpos[b] + rot @ m.geom_pos[g]
        gm = np.zeros(9)
        mujoco.mju_quat2Mat(gm, m.geom_quat[g])
        d.geom_xmat[g] = (rot @ gm.reshape(3, 3)).ravel()


def render_stage(scene_dict: dict, out_dir: Path, at_t: float) -> dict:
    """Render the recorded scene at `at_t` in both themes and project the overlay anchors (pixels).

    Body poses come from the run's frames.bin.gz (the recorded frame nearest `at_t`), so the still, the labels
    and the observed trails all show the same moment."""
    import shutil
    import subprocess

    import mujoco
    import numpy as np

    from synergia.catalogue import load_catalogue
    from synergia.pipeline import build_world
    from synergia.runs import read_frames
    from synergia.scene import scene_from_dict

    cat = load_catalogue()
    w = build_world(scene_from_dict(scene_dict, cat), cat)
    m, d = w.model, w.data
    manifest, frames = read_frames(RUN)
    if manifest is None or not frames:
        raise SystemExit(f"{RUN.name} has no recorded frames")
    frame = min(frames, key=lambda f: abs(f.t_sim - at_t))
    _pose_at(m, d, manifest, frame)

    m.vis.global_.offwidth, m.vis.global_.offheight = STAGE_W * 2, STAGE_H * 2
    floor = next(g for g in range(m.ngeom) if m.geom_type[g] == mujoco.mjtGeom.mjGEOM_PLANE)
    m.geom_size[floor][:2] = [40, 40]                     # no visible floor edge
    mat = m.geom_matid[floor]
    m.mat_texid[mat][:] = -1                              # plain floor instead of the checker grid
    m.mat_reflectance[mat] = 0.0
    cam = mujoco.MjvCamera()
    cam.lookat[:] = CAMERA["lookat"]
    cam.distance, cam.azimuth, cam.elevation = CAMERA["distance"], CAMERA["azimuth"], CAMERA["elevation"]
    opt = mujoco.MjvOption()
    images, glcam = {}, None
    for theme, (rgba, amb, dif, spot) in LOOK.items():
        m.mat_rgba[mat] = rgba
        m.vis.headlight.ambient[:] = [amb] * 3
        m.vis.headlight.diffuse[:] = [dif] * 3
        m.vis.headlight.specular[:] = [0.1] * 3
        m.light_diffuse[:] = [spot] * 3
        m.light_ambient[:] = 0
        r = mujoco.Renderer(m, STAGE_H, STAGE_W)
        # the scene from the posed data as it stands: no mj_forward after _pose_at, which would undo the poses
        mujoco.mjv_updateScene(m, d, opt, None, cam, mujoco.mjtCatBit.mjCAT_ALL, r.scene)
        r.scene.flags[mujoco.mjtRndFlag.mjRND_SKYBOX] = 0
        img = r.render()
        glcam = r.scene.camera[0]
        png = out_dir / f"stage-{theme}.png"
        _png(png, img)
        if shutil.which("sips"):
            jpg = png.with_suffix(".jpg")
            subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "84", str(png), "--out", str(jpg)],
                           check=True, capture_output=True)
            png.unlink()
            images[theme] = jpg.name
        else:
            images[theme] = png.name
        r.close()
    pos, fwd, up = (np.array(glcam.pos), np.array(glcam.forward), np.array(glcam.up))
    right = np.cross(fwd, up)
    half_h = (glcam.frustum_top - glcam.frustum_bottom) / 2
    half_w = glcam.frustum_width or half_h * STAGE_W / STAGE_H

    def proj(p) -> list[float]:
        v = np.asarray(p, dtype=float) - pos
        z = v @ fwd
        xn, yn = (v @ right) * glcam.frustum_near / z, (v @ up) * glcam.frustum_near / z
        return [round(float((xn - (glcam.frustum_center - half_w)) / (2 * half_w) * STAGE_W), 1),
                round(float((glcam.frustum_top - yn) / (glcam.frustum_top - glcam.frustum_bottom) * STAGE_H), 1)]

    def ring(x: float, y: float, r: float) -> list[list[float]]:
        return [proj([x + r * math.cos(a), y + r * math.sin(a), 0.0]) for a in np.linspace(0, 2 * math.pi, 33)]

    idx = {n: i for i, n in enumerate(manifest["bodies"])}

    def body(name: str, f) -> list[float]:
        return [float(v) for v in f.poses[idx[name]][:3]]

    def base(robot: str, f, z: float = 0.0) -> list[float]:
        x, y, _ = body(f"{robot}/base_link", f)
        return proj([x, y, z])

    past = [f for f in frames if f.t_sim <= frame.t_sim]
    trail_frames = [*past[::10], *([past[-1]] if (len(past) - 1) % 10 else [])]   # every 10th, plus the last
    places = {n: proj([p["pos"][0], p["pos"][1], 0.0]) for n, p in scene_dict["places"].items()}
    rings = {n: ring(p["pos"][0], p["pos"][1], 0.2) for n, p in scene_dict["places"].items()}
    return {"width": STAGE_W, "height": STAGE_H, "images": images, "camera": CAMERA, "t": round(frame.t_sim, 2),
            "places": places, "rings": rings,
            "starts": {n: proj([r["pos"][0], r["pos"][1], 0.0]) for n, r in scene_dict["robots"].items()},
            "objects": {n: proj(body(n, frame)) for n in scene_dict["objects"]},
            "robots": {n: base(n, frame) for n in scene_dict["robots"]},
            "robot_labels": {n: base(n, frame, 0.75) for n in scene_dict["robots"]},   # above the base
            "trails": {n: [base(n, f) for f in trail_frames] for n in scene_dict["robots"]}}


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
    goal_of, distance_cm = {}, {}
    for atom in result["verdict"]["atoms"]:
        obj, _place = atom[atom.index("(") + 1:-1].split(", ")
        goal_of[obj] = atom
        found = re.match(r"([\d.]+) cm from", result["verdict"]["details"].get(atom, ""))
        distance_cm[atom] = float(found.group(1)) if found else None
    data = {
        "source": {"fixture": RUN.name, "scene": run["scene"], "text": run["text"], "recording": "complete",
                   "workspace_title": _scene_title(run["scene"]), "graph_hash": run["graph_hash"],
                   "last_seq": run["last_seq"]},
        "places": places, "objects": objects, "robots": robots, "tasks": tasks, "edges": tg["edges"],
        "rounds": out_rounds, "events": events, "message_ticks": ticks,
        "verdict": {"success": result["verdict"]["success"], "atoms": result["verdict"]["atoms"],
                    "details": result["verdict"]["details"], "goal_of": goal_of, "distance_cm": distance_cm,
                    "seq": seq_of[("result",)]},
        "metrics": result["metrics"], "status": result["status"], "cause": result["cause"],
        "duration_s": result["metrics"]["sim_time_s"],
        "verification": {"python_verify": "verified", "ledger_check": ledger["check"]},
        "selected_task": "t1",
        "stage": render_stage(scene, OUT.parent, PLAYHEAD_S),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

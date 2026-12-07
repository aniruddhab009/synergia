"""Render the uc2_ex2 scene at a recorded time (body poses from frames.bin.gz), C's look and camera."""
import json, math, subprocess, sys, struct, zlib
from pathlib import Path
import numpy as np
ROOT = Path.cwd(); sys.path.insert(0, str(ROOT / "src")); sys.path.insert(0, str(ROOT / "scripts"))
import mujoco
from synergia.catalogue import load_catalogue
from synergia.pipeline import build_world
from synergia.scene import scene_from_dict
from synergia.runs import read_frames
import make_inspector_mock as mk

RUN = ROOT / "tests/fixtures/runs/uc2_ex2_success"
OUT = Path(sys.argv[1]); T = float(sys.argv[2])
W, H = mk.STAGE_W, mk.STAGE_H
scene = json.loads((RUN / "scene.json").read_text())
cat = load_catalogue(); w = build_world(scene_from_dict(scene, cat), cat); m, d = w.model, w.data
manifest, frames = read_frames(RUN)
fr = min(frames, key=lambda f: abs(f.t_sim - T))
print("frame t", fr.t_sim, "bodies", len(manifest["bodies"]))
mujoco.mj_forward(m, d)
for i, name in enumerate(manifest["bodies"]):
    b = mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_BODY, name)
    if b < 0: print("missing", name); continue
    x, y, z, qx, qy, qz, qw = fr.poses[i].astype(float)
    d.xpos[b] = [x, y, z]; mat = np.zeros(9); mujoco.mju_quat2Mat(mat, np.array([qw, qx, qy, qz])); d.xmat[b] = mat; d.xquat[b] = [qw, qx, qy, qz]
for g in range(m.ngeom):
    b = m.geom_bodyid[g]; R = d.xmat[b].reshape(3, 3)
    d.geom_xpos[g] = d.xpos[b] + R @ m.geom_pos[g]
    gm = np.zeros(9); mujoco.mju_quat2Mat(gm, m.geom_quat[g]); d.geom_xmat[g] = (R @ gm.reshape(3, 3)).ravel()
m.vis.global_.offwidth, m.vis.global_.offheight = W * 2, H * 2
floor = next(g for g in range(m.ngeom) if m.geom_type[g] == mujoco.mjtGeom.mjGEOM_PLANE)
m.geom_size[floor][:2] = [40, 40]; mat = m.geom_matid[floor]; m.mat_texid[mat][:] = -1; m.mat_reflectance[mat] = 0.0
rgba, amb, dif, spot = mk.LOOK["dark"]
m.mat_rgba[mat] = rgba; m.vis.headlight.ambient[:] = [amb] * 3; m.vis.headlight.diffuse[:] = [dif] * 3; m.vis.headlight.specular[:] = [0.1] * 3
m.light_diffuse[:] = [spot] * 3; m.light_ambient[:] = 0
cam = mujoco.MjvCamera(); cam.lookat[:] = mk.CAMERA["lookat"]; cam.distance, cam.azimuth, cam.elevation = mk.CAMERA["distance"], mk.CAMERA["azimuth"], mk.CAMERA["elevation"]
r = mujoco.Renderer(m, H, W)
opt = mujoco.MjvOption()
mujoco.mjv_updateScene(m, d, opt, None, cam, mujoco.mjtCatBit.mjCAT_ALL, r.scene)
r.scene.flags[mujoco.mjtRndFlag.mjRND_SKYBOX] = 0
img = r.render(); glc = r.scene.camera[0]
png = OUT.with_suffix(".png"); mk._png(png, img)
subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "84", str(png), "--out", str(OUT.with_suffix(".jpg"))], check=True, capture_output=True); png.unlink()
pos, fwd, up = np.array(glc.pos), np.array(glc.forward), np.array(glc.up); right = np.cross(fwd, up)
hh = (glc.frustum_top - glc.frustum_bottom) / 2; hw = glc.frustum_width or hh * W / H
def proj(q):
    q = np.asarray(q, float) - pos; z = q @ fwd
    xn, yn = (q @ right) * glc.frustum_near / z, (q @ up) * glc.frustum_near / z
    return [round(float((xn - (glc.frustum_center - hw)) / (2 * hw) * W), 1), round(float((glc.frustum_top - yn) / (glc.frustum_top - glc.frustum_bottom) * H), 1)]
idx = {n: i for i, n in enumerate(manifest["bodies"])}
def at(name, f): return f.poses[idx[name]][:3].astype(float)
objs = {n: proj(at(n, fr)) for n in scene["objects"]}
robots = {n: proj([*at(f"{n}/base_link", fr)[:2], 0.0]) for n in scene["robots"]}
labels = {n: proj([*at(f"{n}/base_link", fr)[:2], 0.75]) for n in scene["robots"]}
trail = [proj([*at("R2/base_link", f)[:2], 0.0]) for f in frames if f.t_sim <= fr.t_sim][::10]
carried = [proj(at("box_b", f)) for f in frames if f.t_sim <= fr.t_sim][::10]
out = {"t": round(fr.t_sim, 2), "width": W, "height": H, "objects": objs, "robots": robots, "robot_labels": labels, "trail_R2": trail, "trail_box_b": carried}
OUT.with_suffix(".json").write_text(json.dumps(out)); print("ok", out["t"], objs["box_b"], robots["R2"])

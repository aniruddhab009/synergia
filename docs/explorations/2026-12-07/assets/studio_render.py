"""Studio-look stills for design exploration A. Writes JPEGs + projected overlay points (JSON)."""
import json, math, subprocess, sys, struct, zlib
from pathlib import Path
import numpy as np
ROOT = Path.cwd(); sys.path.insert(0, str(ROOT / "src"))
import mujoco
from synergia.catalogue import load_catalogue
from synergia.pipeline import build_world
from synergia.scene import scene_from_dict

OUT = Path(sys.argv[1]); W, H = int(sys.argv[2]), int(sys.argv[3])
CAM = dict(lookat=(0.0, 0.75, 0.1), distance=float(sys.argv[4]), azimuth=90.0, elevation=float(sys.argv[5]))
FOVY = float(sys.argv[6])

def oklch(L, C, h):
    a, b = C * math.cos(math.radians(h)), C * math.sin(math.radians(h))
    l_, m_, s_ = L + 0.3963377774*a + 0.2158037573*b, L - 0.1055613458*a - 0.0638541728*b, L - 0.0894841775*a - 1.2914855480*b
    l, m, s = l_**3, m_**3, s_**3
    lin = [4.0767416621*l - 3.3077115913*m + 0.2309699292*s, -1.2684380046*l + 2.6097574011*m - 0.3413193965*s,
           -0.0041960863*l - 0.7034186147*m + 1.7076147010*s]
    return [max(0.0, min(1.0, v)) for v in lin]  # linear-light; MuJoCo colours are treated as linear-ish

def srgb_to_lin(c): return c  # MuJoCo does no gamma; we pick values by eye

def png(path, a):
    h, w, _ = a.shape
    raw = b"".join(b"\x00" + a[y].tobytes() for y in range(h))
    ch = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + ch(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + ch(b"IDAT", zlib.compress(raw, 6)) + ch(b"IEND", b""))

scene = json.loads((ROOT / "tests/fixtures/runs/uc2_ex2_success/scene.json").read_text())
cat = load_catalogue(); w = build_world(scene_from_dict(scene, cat), cat); m = w.model
m.vis.global_.offwidth, m.vis.global_.offheight = W * 2, H * 2
m.vis.global_.fovy = FOVY
m.vis.quality.shadowsize = 8192
m.vis.quality.offsamples = 8
floor = next(g for g in range(m.ngeom) if m.geom_type[g] == mujoco.mjtGeom.mjGEOM_PLANE)
m.geom_size[floor][:2] = [60, 60]
fm = m.geom_matid[floor]; m.mat_texid[fm][:] = -1; m.mat_reflectance[fm] = 0.0
page = [float(x) for x in sys.argv[7].split(",")]
floor_rgb = [float(x) for x in sys.argv[8].split(",")]
m.mat_rgba[fm] = floor_rgb + [1]
robot_grey, obj_grey, pad = float(sys.argv[9]), float(sys.argv[10]), [float(x) for x in sys.argv[11].split(",")]
for g in range(m.ngeom):
    root = mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_BODY, m.body_rootid[m.geom_bodyid[g]]) or ""
    mat = m.geom_matid[g]
    if root.startswith("R"):
        shade = robot_grey * (0.55 if m.geom_rgba[g][0] < 0.3 and mat < 0 else 1.0)
        m.geom_rgba[g][:3] = shade
        if mat >= 0:
            base = m.mat_rgba[mat][:3].mean()
            v = robot_grey * (0.45 if base < 0.25 else 1.0)
            m.mat_rgba[mat][:3] = v; m.mat_specular[mat] = 0.15; m.mat_shininess[mat] = 0.2; m.mat_texid[mat][:] = -1
    elif root in scene["objects"]:
        m.geom_rgba[g][:3] = obj_grey
    elif root == "world" and g != floor:
        m.geom_rgba[g][:3] = pad
m.vis.headlight.ambient[:] = [float(sys.argv[12])] * 3
m.vis.headlight.diffuse[:] = [float(sys.argv[13])] * 3
m.vis.headlight.specular[:] = [0.05] * 3
m.light_diffuse[:] = [float(sys.argv[14])] * 3; m.light_ambient[:] = 0; m.light_specular[:] = 0.1
m.vis.rgba.fog[:] = page + [1]
m.vis.map.fogstart, m.vis.map.fogend = float(sys.argv[15]), float(sys.argv[16])
cam = mujoco.MjvCamera(); cam.lookat[:] = CAM["lookat"]; cam.distance, cam.azimuth, cam.elevation = CAM["distance"], CAM["azimuth"], CAM["elevation"]
r = mujoco.Renderer(m, H * 2, W * 2)
r.update_scene(w.data, cam)
r.scene.flags[mujoco.mjtRndFlag.mjRND_SKYBOX] = 0
r.scene.flags[mujoco.mjtRndFlag.mjRND_FOG] = 1
r.scene.flags[mujoco.mjtRndFlag.mjRND_SHADOW] = 1
print("extent", m.stat.extent)
img = r.render(); glc = r.scene.camera[0]
p = OUT.with_suffix(".png"); png(p, img)
subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "86", str(p), "--out", str(OUT.with_suffix(".jpg"))], check=True, capture_output=True); p.unlink()
pos, fwd, up = np.array(glc.pos), np.array(glc.forward), np.array(glc.up); right = np.cross(fwd, up)
hh = (glc.frustum_top - glc.frustum_bottom) / 2; hw = glc.frustum_width or hh * W / H
def proj(q):
    d = np.asarray(q, float) - pos; z = d @ fwd
    xn, yn = (d @ right) * glc.frustum_near / z, (d @ up) * glc.frustum_near / z
    return [round(float((xn - (glc.frustum_center - hw)) / (2 * hw) * W), 1), round(float((glc.frustum_top - yn) / (glc.frustum_top - glc.frustum_bottom) * H), 1)]
def ring(x, y, rad, n=48): return [proj([x + rad*math.cos(a), y + rad*math.sin(a), 0.0]) for a in np.linspace(0, 2*math.pi, n+1)]
objs = {}
for n in scene["objects"]:
    b = mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_BODY, n); objs[n] = proj(w.data.xpos[b])
grid = []
for x in np.arange(-4.0, 4.01, 0.5): grid.append({"a": proj([x, -2.0, 0]), "b": proj([x, 5.0, 0]), "major": bool(abs(x % 1) < 1e-6)})
for y in np.arange(-2.0, 5.01, 0.5): grid.append({"a": proj([-4.0, y, 0]), "b": proj([4.0, y, 0]), "major": bool(abs(y % 1) < 1e-6), "y": float(y)})
out = {"width": W, "height": H,
       "places": {n: proj([q["pos"][0], q["pos"][1], 0]) for n, q in scene["places"].items()},
       "rings": {n: ring(q["pos"][0], q["pos"][1], 0.22) for n, q in scene["places"].items()},
       "bases": {n: ring(q["pos"][0], q["pos"][1], 0.34) for n, q in scene["robots"].items()},
       "robots": {n: proj([q["pos"][0], q["pos"][1], 0]) for n, q in scene["robots"].items()},
       "labels": {n: proj([q["pos"][0], q["pos"][1], 0.95]) for n, q in scene["robots"].items()},
       "objects": objs, "grid": grid,
       "commit": [proj([2.08*math.cos(a), -0.66 + 0.46*math.sin(a), 0.0]) for a in np.linspace(0, 2*math.pi, 73)]}
OUT.with_suffix(".json").write_text(json.dumps(out))
print("ok", OUT)

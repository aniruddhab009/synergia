"""The 3D stage's geometry (plan §3.3, Phase 2): the GLB export, its 1 mm landmark test, and the scene routes.

The landmark test re-implements the browser's transform in plain numpy (root rotation × recorded body pose ×
node offset) and compares it with MuJoCo's own world positions, with every arm mid-motion."""
import json
import math
import shutil
from pathlib import Path

import mujoco
import numpy as np
import pytest

from synergia.api import scene_export as se
from synergia.catalogue import load_catalogue
from synergia.pipeline import build_world
from synergia.runs.recorder import PoseRecorder, decode_frames, dynamic_bodies
from synergia.scene.model import scene_from_dict

ROOT = Path(__file__).resolve().parent
RUNS = ROOT / "fixtures" / "runs"
SCENE_FIX = ROOT / "fixtures" / "scene"
RUN = RUNS / "uc2_ex2_success"
MM = 1e-3


# ----------------------------------------------------------------------------------------- the client transform
def rotate(q_xyzw, v):
    """v rotated by the unit quaternion (x, y, z, w): written out, not taken from MuJoCo or three.js."""
    q = np.asarray(q_xyzw, dtype=np.float64)
    u, w = q[:3], q[3]
    v = np.asarray(v, dtype=np.float64)
    t = 2.0 * np.cross(u, v)
    return v + w * t + np.cross(u, t)


def client_world(root_q, body_t, body_q, local_t=(0, 0, 0), local_q=(0, 0, 0, 1), point=(0, 0, 0)):
    """What three.js computes for a point in a child node of a body node under the root (Y-up world)."""
    p_body = np.asarray(local_t, dtype=np.float64) + rotate(local_q, point)
    p_world = np.asarray(body_t, dtype=np.float64) + rotate(body_q, p_body)
    return rotate(root_q, p_world)


def yup(p):
    return np.array(se.zup_to_yup(p))


# ----------------------------------------------------------------------------------------- fixtures
@pytest.fixture(scope="module")
def world():
    cat = load_catalogue()
    return build_world(scene_from_dict(json.loads((RUN / "scene.json").read_text()), cat), cat)


@pytest.fixture(scope="module")
def exported(world):
    return se.export_scene(world.model, "0" * 64, sorted(world.scene.robots))


@pytest.fixture(scope="module")
def glb(exported):
    return se.read_glb(exported.glb)


def mid_motion(model) -> mujoco.MjData:
    """Every robot joint part-way through its range (or 0.7 rad when unlimited): arms bent, grippers part-open,
    bases moved and turned. Objects stay where they are."""
    d = mujoco.MjData(model)
    for j in range(model.njnt):
        if int(model.jnt_type[j]) not in (mujoco.mjtJoint.mjJNT_HINGE, mujoco.mjtJoint.mjJNT_SLIDE):
            continue
        a = int(model.jnt_qposadr[j])
        lo, hi = model.jnt_range[j]
        d.qpos[a] = lo + 0.37 * (hi - lo) if model.jnt_limited[j] and hi > lo else 0.7
    mujoco.mj_forward(model, d)
    return d


def recorded_poses(model, data, tmp: Path) -> np.ndarray:
    """The poses exactly as a run stores them (float32, x, y, z, qx, qy, qz, qw), through PoseRecorder."""
    rec = PoseRecorder(tmp, model, "0" * 64, 0.02)
    rec.capture(data, 1.0)
    rec.close()
    (frame,) = decode_frames((tmp / "frames.bin").read_bytes())
    return frame.poses


# ----------------------------------------------------------------------------------------- structure
def test_the_glb_is_one_root_with_every_body_a_direct_child(glb, world):
    doc, _ = glb
    (root,) = doc["scenes"][0]["nodes"]
    node = doc["nodes"][root]
    assert node["name"] == se.ROOT_NAME
    assert node["rotation"] == pytest.approx([-math.sqrt(0.5), 0, 0, math.sqrt(0.5)])
    bodies = se.body_map(doc)
    assert sorted(bodies.values()) == sorted(node["children"])
    m = world.model
    moving = [m.body(b).name for b in dynamic_bodies(m)]
    assert set(moving) <= set(bodies)
    # the run's recorded body list resolves, one node each
    recorded = json.loads((RUN / "manifest.json").read_text())["bodies"]
    assert all(name in bodies for name in recorded)


def test_glb_container_is_well_formed(exported):
    buf = exported.glb
    assert buf[:4] == b"glTF" and len(buf) % 4 == 0
    doc, binary = se.read_glb(buf)
    assert doc["asset"]["version"] == "2.0"
    assert doc["buffers"][0]["byteLength"] == len(binary)
    for v in doc["bufferViews"]:
        assert v["byteOffset"] % 4 == 0 and v["byteOffset"] + v["byteLength"] <= len(binary)
    for a in doc["accessors"]:
        if a["type"] == "VEC3" and "min" in a:
            pts = se.accessor_array(doc, binary, doc["accessors"].index(a))
            assert np.allclose(pts.min(axis=0), a["min"]) and np.allclose(pts.max(axis=0), a["max"])


def test_equal_meshes_are_stored_once(exported, glb, world):
    doc, _ = glb
    m = world.model
    keys = {se.mesh_key(m, int(m.geom_dataid[g])) for g in se.visual_geoms(m)
            if int(m.geom_type[g]) == mujoco.mjtGeom.mjGEOM_MESH}
    assert exported.manifest["stats"]["meshes"] == len(keys)
    # R2 and R3 carry the same Robotiq gripper: their base meshes share one position accessor
    accessor = {}
    for n in doc["nodes"]:
        if "mesh" in n:
            mesh_name = m.mesh(int(m.geom_dataid[n["extras"]["geom"]])).name
            accessor[mesh_name] = doc["meshes"][n["mesh"]]["primitives"][0]["attributes"]["POSITION"]
    assert accessor["R2/arm/grip/base"] == accessor["R3/arm/grip/base"]
    assert accessor["R2/arm/grip/base"] != accessor["R1/arm/vx300s_7_gripper"]


def test_the_triangle_budget_holds_and_is_reported(exported, glb):
    doc, binary = glb
    s = exported.manifest["stats"]
    assert s["triangle_budget"] == round(se.TRIANGLE_BUDGET_6 * 3 / 6)
    assert s["within_budget"] == (s["triangles_drawn"] <= s["triangle_budget"])
    assert s["triangles_drawn"] <= s["triangles_source"]
    drawn = 0
    for n in doc["nodes"]:
        if "mesh" in n:
            prim = doc["meshes"][n["mesh"]]["primitives"][0]
            faces = doc["accessors"][prim["indices"]]["count"] // 3
            assert faces <= se.FACE_CAP
            drawn += faces
    assert drawn == s["triangles_drawn"]
    print(f"\nGLB {s['glb_bytes'] / 1e6:.2f} MB; triangles drawn {s['triangles_drawn']} of {s['triangles_source']} "
          f"(budget {s['triangle_budget']}, cap {s['face_cap']} faces, {s['simplified_meshes']} meshes simplified)")


def test_export_is_deterministic(world, exported):
    assert se.export_scene(world.model, "0" * 64, sorted(world.scene.robots)).glb == exported.glb


def test_primitives_and_cameras_are_in_the_manifest(exported, world):
    man = exported.manifest
    prims = {p["name"]: p for b in man["bodies"] for p in b["primitives"]}
    assert prims["floor"]["type"] == "plane" and prims["floor"]["checker"]["repeat"] == [12.0, 12.0]
    assert {"block_a", "box_b", "cyl_c"} == {o["id"] for o in man["objects"]}
    assert [r["base"] for r in man["robots"]] == ["R1/base_link", "R2/base_link", "R3/base_link"]
    (cam,) = man["cameras"]
    assert cam["id"] == "overview" and cam["fov"] == 50.0
    m = world.model
    assert cam["position"] == pytest.approx(list(m.cam_pos[0]), abs=1e-4)


# ----------------------------------------------------------------------------------------- the 1 mm landmark test
def test_landmarks_are_within_1_mm_mid_motion(world, glb, tmp_path):
    """Plan §3.3: with every arm mid-motion, each gripper site (and every geom origin, and the vertices of every
    unsimplified mesh) placed by GLB node × recorded pose is within 1 mm of where MuJoCo has it."""
    m = world.model
    d = mid_motion(m)
    poses = recorded_poses(m, d, tmp_path)
    ids = dynamic_bodies(m)
    pose_of = {m.body(b).name: poses[i] for i, b in enumerate(ids)}
    doc, binary = glb
    root_q = doc["nodes"][0]["rotation"]
    bodies = se.body_map(doc)

    def body_pose(name):
        if name in pose_of:
            p = pose_of[name]
            return p[:3], p[3:]
        n = doc["nodes"][bodies[name]]
        return n["translation"], n["rotation"]

    worst = {"site": 0.0, "geom": 0.0, "vertex": 0.0}
    checked_sites = []
    for b, i in bodies.items():
        bt, bq = body_pose(b)
        for c in doc["nodes"][i].get("children", []):
            child = doc["nodes"][c]
            ex = child.get("extras", {})
            if "site" in ex:
                s = m.site(ex["site"]).id
                got = client_world(root_q, bt, bq, child["translation"], child["rotation"])
                err = float(np.linalg.norm(got - yup(d.site_xpos[s])))
                worst["site"] = max(worst["site"], err)
                checked_sites.append(ex["site"])
            if "geom" in ex:
                g = ex["geom"]
                got = client_world(root_q, bt, bq, child["translation"], child["rotation"])
                worst["geom"] = max(worst["geom"], float(np.linalg.norm(got - yup(d.geom_xpos[g]))))
                prim = doc["meshes"][child["mesh"]]["primitives"][0]
                verts = se.accessor_array(doc, binary, prim["attributes"]["POSITION"])
                mesh = int(m.geom_dataid[g])
                if doc["accessors"][prim["indices"]]["count"] // 3 == int(m.mesh_facenum[mesh]):
                    # unsimplified: MuJoCo's own vertex world positions
                    va, vn = int(m.mesh_vertadr[mesh]), int(m.mesh_vertnum[mesh])
                    want = d.geom_xpos[g] + m.mesh_vert[va:va + vn] @ d.geom_xmat[g].reshape(3, 3).T
                    sample = verts[:: max(1, len(verts) // 50)]
                    for v in sample:
                        got_v = client_world(root_q, bt, bq, child["translation"], child["rotation"], v)
                        near = np.min(np.linalg.norm(want - np.array([got_v[0], -got_v[2], got_v[1]]), axis=1))
                        worst["vertex"] = max(worst["vertex"], float(near))
    fingertips = [s for s in checked_sites if "pinch" in s]
    assert len(fingertips) >= 3, checked_sites            # one gripper site per robot at least
    print(f"\nworst error: sites {worst['site'] * 1e3:.4f} mm, geoms {worst['geom'] * 1e3:.4f} mm, "
          f"vertices {worst['vertex'] * 1e3:.4f} mm over {len(checked_sites)} sites")
    assert worst["site"] < MM and worst["geom"] < MM and worst["vertex"] < MM


def test_simplified_meshes_keep_their_shape(world, glb):
    """A simplified mesh's outline stays within SHAPE_TOL (1 mm) of its source's."""
    m = world.model
    doc, binary = glb
    seen = 0
    for n in doc["nodes"]:
        if "mesh" not in n:
            continue
        g = n["extras"]["geom"]
        mesh = int(m.geom_dataid[g])
        prim = doc["meshes"][n["mesh"]]["primitives"][0]
        if doc["accessors"][prim["indices"]]["count"] // 3 == int(m.mesh_facenum[mesh]):
            continue
        va, vn = int(m.mesh_vertadr[mesh]), int(m.mesh_vertnum[mesh])
        src = m.mesh_vert[va:va + vn]
        got = se.accessor_array(doc, binary, prim["attributes"]["POSITION"])
        assert se.shape_error(m, mesh, got) <= se.SHAPE_TOL + 1e-7, m.mesh(mesh).name
        assert np.all(np.abs(got.min(axis=0) - src.min(axis=0)) <= MM + 1e-7), m.mesh(mesh).name
        seen += 1
    assert seen > 0


# ----------------------------------------------------------------------------------------- shared conversion cases
def transform_cases() -> dict:
    """Cases the TypeScript tests check their conversion against: a MuJoCo pose (w, x, y, z) and a local point,
    and the Y-up world point three.js must produce. Expected values come from MuJoCo's own rotation."""
    rng = np.random.default_rng(7)
    cases = []
    for _ in range(8):
        q = rng.normal(size=4)
        q /= np.linalg.norm(q)
        pos, point = rng.uniform(-2, 2, 3), rng.uniform(-0.3, 0.3, 3)
        out = np.zeros(3)
        mujoco.mju_rotVecQuat(out, point, q)
        cases.append({"pos": [round(float(v), 6) for v in pos], "quat_wxyz": [round(float(v), 6) for v in q],
                      "point": [round(float(v), 6) for v in point]})
    for c in cases:
        q = np.array(c["quat_wxyz"]) / np.linalg.norm(c["quat_wxyz"])
        out = np.zeros(3)
        mujoco.mju_rotVecQuat(out, np.array(c["point"]), q)
        c["world_yup"] = [round(v, 6) for v in se.zup_to_yup(np.array(c["pos"]) + out)]
    return {"root_rotation": list(se.ROOT_ROTATION), "cases": cases}


def test_conversion_cases_match_the_committed_fixture():
    """tests/fixtures/scene/transform_cases.json is what web/src/stage3d tests read; regenerate it with
    SYNERGIA_WRITE_FIXTURES=1 if the conversion is ever changed on purpose."""
    want = transform_cases()
    f = SCENE_FIX / "transform_cases.json"
    import os
    if os.environ.get("SYNERGIA_WRITE_FIXTURES"):
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(want, indent=2) + "\n")
    got = json.loads(f.read_text())
    assert got["root_rotation"] == pytest.approx(want["root_rotation"])
    for a, b in zip(got["cases"], want["cases"], strict=True):
        assert a["world_yup"] == pytest.approx(b["world_yup"], abs=1e-6)
    # and the Python client transform agrees with MuJoCo
    for c in got["cases"]:
        _pos, q_xyzw = se.mj_to_node(c["pos"], np.array(c["quat_wxyz"]) / np.linalg.norm(c["quat_wxyz"]))
        w = client_world(got["root_rotation"], c["pos"], q_xyzw, point=c["point"])
        assert w == pytest.approx(c["world_yup"], abs=1e-6)


def landmarks(world, frames_t: float = 10.0) -> dict:
    """Where the gripper sites are, Y-up, at the recorded frame at or just before `frames_t` in the fixture run:
    MuJoCo's formula (xpos + R(xquat) · site_pos) applied to the recorded pose. The Playwright check compares
    the page's site nodes with these."""
    from synergia.runs.recorder import read_frames
    m = world.model
    manifest, frames = read_frames(RUN)
    k = max(i for i, f in enumerate(frames) if f.t_sim <= frames_t)
    f = frames[k]
    out = {}
    for s in range(m.nsite):
        name = m.site(s).name
        if "pinch" not in name:
            continue
        body = m.body(int(m.site_bodyid[s])).name
        p = f.poses[manifest["bodies"].index(body)].astype(np.float64)
        q_wxyz = np.array([p[6], p[3], p[4], p[5]])
        off = np.zeros(3)
        mujoco.mju_rotVecQuat(off, np.asarray(m.site_pos[s], dtype=np.float64), q_wxyz / np.linalg.norm(q_wxyz))
        out[name] = [round(v, 6) for v in se.zup_to_yup(p[:3] + off)]
    return {"run": RUN.name, "t": round(float(f.t_sim), 6), "sites": out}


def test_landmark_fixture_for_the_page_check_is_current(world):
    """web/e2e/stage3d.spec.ts reads tests/fixtures/scene/uc2_ex2_landmarks.json."""
    want = landmarks(world)
    f = SCENE_FIX / "uc2_ex2_landmarks.json"
    import os
    if os.environ.get("SYNERGIA_WRITE_FIXTURES"):
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(want, indent=2) + "\n")
    got = json.loads(f.read_text())
    assert got["t"] == pytest.approx(want["t"]) and set(got["sites"]) == set(want["sites"])
    for k, v in want["sites"].items():
        assert got["sites"][k] == pytest.approx(v, abs=1e-6)


# ----------------------------------------------------------------------------------------- small pieces
def test_crease_normals_keep_a_cube_hard_and_a_sphere_smooth():
    v = np.array([[x, y, z] for x in (0, 1) for y in (0, 1) for z in (0, 1)], dtype=np.float32)
    quads = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    tris = np.array([t for a, b, c, d in quads for t in ((a, b, c), (a, c, d))])
    pos, nrm, idx = se.crease_normals(v, tris)
    assert len(pos) == 24                                       # 8 corners × 3 faces: every edge stays hard
    assert np.allclose(np.abs(nrm).max(axis=1), 1.0)
    assert len(idx) == 12


def test_srgb_to_linear():
    assert se.srgb_to_linear(0.0) == 0.0 and se.srgb_to_linear(1.0) == pytest.approx(1.0)
    assert se.srgb_to_linear(0.5) == pytest.approx(0.21404, abs=1e-4)


# ----------------------------------------------------------------------------------------- routes
fastapi = pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from synergia.api import create_app  # noqa: E402
from synergia.api.routes import scene as scene_route  # noqa: E402


@pytest.fixture()
def runs_copy(tmp_path):
    root = tmp_path / "runs"
    root.mkdir()
    for name in ("uc2_ex2_success", "legacy_success"):
        shutil.copytree(RUNS / name, root / name)
    return root


def test_scene_route_exports_once_then_serves_the_cache(runs_copy, tmp_path, monkeypatch):
    cache = tmp_path / "cache"
    client = TestClient(create_app(api_only=True, runs_dir=runs_copy, scene_cache=cache))
    r = client.get("/api/runs/uc2_ex2_success/scene")
    assert r.status_code == 200, r.text
    man = r.json()
    mh = json.loads((runs_copy / "uc2_ex2_success" / "run.json").read_text())["model_hash"]
    assert man["model_hash"] == mh and man["glb"] == f"/api/scene/{mh}.glb?v={se.EXPORT_VERSION}"
    assert (cache / f"{mh}.glb").is_file() and (cache / f"{mh}.json").is_file()

    def boom(*_a, **_k):
        raise AssertionError("exported again")
    monkeypatch.setattr(scene_route, "export_scene", boom)
    assert client.get("/api/runs/uc2_ex2_success/scene").json() == man

    g = client.get(man["glb"])
    assert g.status_code == 200 and g.content[:4] == b"glTF"
    assert g.headers["content-type"] == "model/gltf-binary"
    assert "immutable" in g.headers["cache-control"]
    assert len(g.content) == man["stats"]["glb_bytes"]


def test_scene_route_says_why_3d_is_unavailable(runs_copy, tmp_path):
    client = TestClient(create_app(api_only=True, runs_dir=runs_copy, scene_cache=tmp_path / "c"))
    legacy = client.get("/api/runs/legacy_success/scene")
    assert legacy.status_code == 404 and legacy.json()["code"] == "scene_unavailable"

    run = runs_copy / "uc2_ex2_success"
    man = json.loads((run / "manifest.json").read_text())
    man["bodies"] = man["bodies"][::-1]
    (run / "manifest.json").write_text(json.dumps(man))
    wrong = client.get("/api/runs/uc2_ex2_success/scene")
    assert wrong.status_code == 409 and "bodies the run recorded" in wrong.json()["message"]

    (run / "scene.json").unlink()
    gone = client.get("/api/runs/uc2_ex2_success/scene")
    assert gone.status_code == 409 and "did not save its workspace" in gone.json()["message"]

    for bad in ("../../etc/passwd", "a" * 63, "Z" * 64):
        assert client.get(f"/api/scene/{bad}.glb").status_code == 404
    assert client.get(f"/api/scene/{'a' * 64}.glb").json()["code"] == "scene_not_exported"

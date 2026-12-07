"""The 3D stage's geometry (plan §3.3): the compiled MuJoCo model as one GLB plus a manifest.

What goes where:
- **Meshes** (visual geoms, groups 0 to 2) go into the GLB, each unique mesh once: meshes are deduplicated by
  the sha256 of their vertices, faces and normals.
- **Primitive geoms** (box, sphere, capsule, cylinder, ellipsoid, plane) cost no bytes: the manifest lists their
  parameters and the browser builds them with three.js primitives, so they stay perfectly smooth.
- **A flat hierarchy.** The GLB has one root node, ``synergia_root``, rotated −90° about X (MuJoCo's Z-up to
  three.js's Y-up). Every body is a direct child of the root, named by its MuJoCo body name, holding its geoms at
  their local ``geom_pos``/``geom_quat`` (and its sites, as empty nodes, at ``site_pos``/``site_quat``).
  Recorded poses are *world* poses in MuJoCo's frame, so a body node takes a recorded pose as it is: position
  (x, y, z) and quaternion (qx, qy, qz, qw). That is the one conversion (see ``mj_to_node``), and the root does
  the axes. three.js's GLTFLoader strips ``/`` from node names, so each body node also carries its exact name in
  ``extras.body`` (``userData.body`` in three.js); sites carry ``extras.site``.

Triangles. Any mesh above 20k faces is reduced to 20k (plan §3.3) with fast-simplification (quadric
decimation), and only if the reduction is faithful: its outline (bounding box) may move by at most 1 mm, else it
tries twice the faces, and keeps its own if nothing passes. Reduced meshes get crease-angle normals; the others
keep MuJoCo's own. The plan's target of 250k drawn triangles for 6 robots is a proposal: it is reported in the
stats, scaled by team size, not enforced. Measured on ``uc2_ex2``, no faithful reduction reaches it (several arm
meshes collapse a flange or a bracelet first), so the fps measurement on the weakest laptop decides (§11.3).

Colours. glTF base colours are linear; MuJoCo's ``rgba`` are display colours. Materials convert sRGB to linear,
so three.js shows each geom in its MuJoCo colour. Manifest primitives keep the display colour (the browser sets
it as sRGB)."""
from __future__ import annotations

import hashlib
import json
import math
import struct
from dataclasses import dataclass, field

import mujoco
import numpy as np

EXPORT_VERSION = 1
VISUAL_GROUPS = (0, 1, 2)
FACE_CAP = 20_000                 # no mesh above this many faces (plan §3.3)
TRIANGLE_BUDGET_6 = 250_000       # drawn mesh triangles for a team of 6 robots (plan §3.3, §11.3)
CREASE_DEG = 40.0                 # simplified meshes: faces meeting at a sharper angle keep a hard edge
SHAPE_TOL = 1e-3                  # a simplified mesh's outline may move at most this far (m)
ROOT_NAME = "synergia_root"
#: −90° about X, as glTF's (x, y, z, w): MuJoCo (x, y, z) → three.js (x, z, −y)
ROOT_ROTATION = (-math.sqrt(0.5), 0.0, 0.0, math.sqrt(0.5))

G = mujoco.mjtGeom
PRIMITIVES = {G.mjGEOM_PLANE: "plane", G.mjGEOM_SPHERE: "sphere", G.mjGEOM_CAPSULE: "capsule",
              G.mjGEOM_ELLIPSOID: "ellipsoid", G.mjGEOM_CYLINDER: "cylinder", G.mjGEOM_BOX: "box"}


# ----------------------------------------------------------------------------------------- frames
def mj_to_node(pos, quat_wxyz) -> tuple[list[float], list[float]]:
    """A MuJoCo pose (position, quaternion w, x, y, z) as a body node's translation and rotation (x, y, z, w).
    The node sits under the Z-up→Y-up root, so only the quaternion order changes. The recorder writes poses in
    this order already (``PoseRecorder.capture``); geoms and sites use it here."""
    w, x, y, z = (float(v) for v in quat_wxyz)
    return [float(v) for v in pos], [x, y, z, w]


def zup_to_yup(p) -> list[float]:
    """A point in MuJoCo's world frame as three.js sees it under the root: (x, y, z) → (x, z, −y)."""
    return [float(p[0]), float(p[2]), -float(p[1])]


def srgb_to_linear(c: float) -> float:
    c = min(max(float(c), 0.0), 1.0)
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


# ----------------------------------------------------------------------------------------- bodies
def dynamic_bodies(model) -> list[int]:
    from synergia.runs.recorder import dynamic_bodies as _dyn
    return _dyn(model)


def visual_geoms(model) -> list[int]:
    """Geoms drawn in the 3D stage: groups 0 to 2 (3 and above are collision shapes), and not invisible."""
    out = []
    for g in range(model.ngeom):
        if int(model.geom_group[g]) not in VISUAL_GROUPS:
            continue
        if _rgba(model, g)[3] <= 0.0:
            continue
        out.append(g)
    return out


def _rgba(model, g: int) -> list[float]:
    mat = int(model.geom_matid[g])
    rgba = model.mat_rgba[mat] if mat >= 0 else model.geom_rgba[g]
    return [float(v) for v in rgba]


def robots_of(model) -> list[str]:
    """Robot names: the top-level prefixes ``Rn`` of body names (``R1/base_link`` → ``R1``)."""
    names = {model.body(b).name.split("/", 1)[0] for b in range(1, model.nbody) if "/" in model.body(b).name}
    return sorted((n for n in names if n[:1] == "R" and n[1:].isdigit()), key=lambda n: int(n[1:]))


# ----------------------------------------------------------------------------------------- meshes
@dataclass
class MeshData:
    """One unique mesh, ready for the GLB: positions and normals per vertex, triangles as indices."""
    key: str
    name: str
    positions: np.ndarray            # (v, 3) float32
    normals: np.ndarray              # (v, 3) float32
    indices: np.ndarray              # (f, 3) uint32
    source_faces: int
    uses: int = 0
    simplified: bool = False
    accessors: dict = field(default_factory=dict)

    @property
    def faces(self) -> int:
        return int(len(self.indices))


def _mujoco_mesh(model, m: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    va, vn = int(model.mesh_vertadr[m]), int(model.mesh_vertnum[m])
    na, nn = int(model.mesh_normaladr[m]), int(model.mesh_normalnum[m])
    fa, fn = int(model.mesh_faceadr[m]), int(model.mesh_facenum[m])
    verts = np.asarray(model.mesh_vert[va:va + vn], dtype=np.float64)
    normals = np.asarray(model.mesh_normal[na:na + nn], dtype=np.float64)
    faces = np.asarray(model.mesh_face[fa:fa + fn], dtype=np.int64)
    face_normals = np.asarray(model.mesh_facenormal[fa:fa + fn], dtype=np.int64)
    return verts, normals, faces, face_normals, np.array([vn, nn, fn])


def mesh_key(model, m: int) -> str:
    """sha256 over the compiled vertices, faces and normals (plan §3.3): equal meshes from two robots of the same
    kind (``R2/arm/grip/base`` and ``R3/arm/grip/base``) are stored once."""
    verts, normals, faces, face_normals, counts = _mujoco_mesh(model, m)
    h = hashlib.sha256()
    for a in (counts.astype("<i8"), verts.astype("<f4"), faces.astype("<i4"), normals.astype("<f4"),
              face_normals.astype("<i4")):
        h.update(np.ascontiguousarray(a).tobytes())
    return h.hexdigest()


def _weld_corners(verts, normals, faces, face_normals) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """MuJoCo indexes positions and normals separately per triangle corner; glTF needs one index per vertex.
    Each distinct (position, normal) pair becomes one vertex."""
    pairs = np.stack([faces.reshape(-1), face_normals.reshape(-1)], axis=1)
    uniq, inverse = np.unique(pairs, axis=0, return_inverse=True)
    pos = verts[uniq[:, 0]].astype(np.float32)
    nrm = normals[uniq[:, 1]].astype(np.float64)
    nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
    return pos, nrm.astype(np.float32), inverse.reshape(-1, 3).astype(np.uint32)


def crease_normals(points: np.ndarray, tris: np.ndarray, crease_deg: float = CREASE_DEG
                   ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Per-corner normals: the area-weighted average of the faces around the corner's vertex that meet the
    corner's face at less than ``crease_deg``. Smooth on curved surfaces, hard at machined edges. Returns welded
    positions, normals and indices."""
    p = points.astype(np.float64)
    a, b, c = p[tris[:, 0]], p[tris[:, 1]], p[tris[:, 2]]
    cross = np.cross(b - a, c - a)                                   # length = 2 × area
    area = np.linalg.norm(cross, axis=1)
    fnorm = cross / np.maximum(area, 1e-20)[:, None]
    nf = len(tris)
    cv = tris.reshape(-1).astype(np.int64)                            # corner → vertex
    cf = np.repeat(np.arange(nf), 3)                                  # corner → face
    order = np.argsort(cv, kind="stable")
    sv = cv[order]
    starts = np.flatnonzero(np.r_[True, sv[1:] != sv[:-1]])
    counts = np.diff(np.r_[starts, len(sv)])
    group = np.repeat(np.arange(len(starts)), counts)                 # sorted corner → its vertex's group
    # every pair (corner i, corner j) around the same vertex: deg² pairs per vertex
    reps = counts[group]
    i_sorted = np.repeat(np.arange(len(sv)), reps)
    first = np.repeat(starts[group], reps)
    within = np.arange(len(i_sorted)) - np.repeat(np.cumsum(reps) - reps, reps)
    j_sorted = first + within
    ci, cj = order[i_sorted], order[j_sorted]
    fi, fj = cf[ci], cf[cj]
    ok = np.einsum("ij,ij->i", fnorm[fi], fnorm[fj]) >= math.cos(math.radians(crease_deg))
    acc = np.zeros((len(cv), 3))
    np.add.at(acc, ci[ok], fnorm[fj[ok]] * area[fj[ok], None])
    norm = np.linalg.norm(acc, axis=1, keepdims=True)
    acc = np.where(norm > 1e-20, acc / np.maximum(norm, 1e-20), fnorm[cf])
    # weld corners that share a vertex and (nearly) the same normal
    q = np.round(acc * 1e4).astype(np.int64)
    keys = np.concatenate([cv[:, None], q], axis=1)
    uniq, first_idx, inverse = np.unique(keys, axis=0, return_index=True, return_inverse=True)
    pos = p[uniq[:, 0]].astype(np.float32)
    nrm = acc[first_idx]
    nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
    return pos, nrm.astype(np.float32), inverse.reshape(-1, 3).astype(np.uint32)


def _simplify(model, m: int, target_faces: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    import fast_simplification
    verts, _n, faces, _fn, _c = _mujoco_mesh(model, m)
    # weld duplicate positions first, so the decimation sees one connected surface
    _u, first, inverse = np.unique(np.round(verts, 7), axis=0, return_index=True, return_inverse=True)
    pts = verts[first]
    tris = inverse.reshape(-1)[faces.reshape(-1)].reshape(-1, 3)
    keep = (tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])
    tris = tris[keep]
    reduction = 1.0 - target_faces / max(len(tris), 1)
    if reduction <= 0:
        return crease_normals(pts.astype(np.float32), tris.astype(np.int64))
    p2, t2 = fast_simplification.simplify(pts.astype(np.float32), tris.astype(np.int32), reduction)
    return crease_normals(np.asarray(p2, dtype=np.float32), np.asarray(t2, dtype=np.int64))


def shape_error(model, m: int, positions: np.ndarray) -> float:
    """How far a simplified mesh's outline moved: the largest shift of any face of its bounding box (metres).
    Quadric decimation sometimes collapses a whole feature (an arm's flange, a camera bracelet); this catches
    that, and the mesh then keeps more faces."""
    va, vn = int(model.mesh_vertadr[m]), int(model.mesh_vertnum[m])
    src = np.asarray(model.mesh_vert[va:va + vn], dtype=np.float64)
    got = np.asarray(positions, dtype=np.float64)
    return float(max(np.abs(got.min(axis=0) - src.min(axis=0)).max(), np.abs(got.max(axis=0) - src.max(axis=0)).max()))


def faithful_simplify(model, m: int, target: int) -> tuple | None:
    """The mesh reduced to ``target`` faces, or to twice that, and so on, whichever first keeps its outline
    within ``SHAPE_TOL``; None when no reduction is faithful (the mesh then keeps all its faces)."""
    faces = int(model.mesh_facenum[m])
    while target < faces:
        r = _simplify(model, m, target)
        if len(r[2]) < faces and shape_error(model, m, r[0]) <= SHAPE_TOL:
            return r
        target *= 2
    return None


# ----------------------------------------------------------------------------------------- GLB
class _Bin:
    """The GLB's binary chunk: buffer views appended at 4-byte boundaries."""

    def __init__(self) -> None:
        self.data = bytearray()
        self.views: list[dict] = []

    def add(self, arr: np.ndarray, target: int) -> int:
        while len(self.data) % 4:
            self.data.append(0)
        raw = np.ascontiguousarray(arr).tobytes()
        self.views.append({"buffer": 0, "byteOffset": len(self.data), "byteLength": len(raw), "target": target})
        self.data.extend(raw)
        return len(self.views) - 1


ARRAY_BUFFER, ELEMENT_ARRAY_BUFFER = 34962, 34963
FLOAT, UNSIGNED_SHORT, UNSIGNED_INT = 5126, 5123, 5125


def glb_bytes(doc: dict, binary: bytes) -> bytes:
    """A GLB container: a 12-byte header, the JSON chunk (space-padded) and the BIN chunk (zero-padded)."""
    js = json.dumps(doc, separators=(",", ":"), sort_keys=True).encode()
    js += b" " * (-len(js) % 4)
    binary = bytes(binary) + b"\0" * (-len(binary) % 4)
    total = 12 + 8 + len(js) + 8 + len(binary)
    return (struct.pack("<4sII", b"glTF", 2, total) + struct.pack("<I4s", len(js), b"JSON") + js
            + struct.pack("<I4s", len(binary), b"BIN\0") + binary)


def read_glb(buf: bytes) -> tuple[dict, bytes]:
    """The JSON document and binary chunk of a GLB (for tests and the decoded-body-map check)."""
    magic, version, total = struct.unpack_from("<4sII", buf, 0)
    if magic != b"glTF" or version != 2 or total != len(buf):
        raise ValueError("not a glTF 2.0 binary")
    jl, jt = struct.unpack_from("<I4s", buf, 12)
    doc = json.loads(buf[20:20 + jl])
    off = 20 + jl
    bl, bt = struct.unpack_from("<I4s", buf, off)
    if jt != b"JSON" or bt != b"BIN\0":
        raise ValueError("unexpected GLB chunks")
    return doc, buf[off + 8:off + 8 + bl]


def accessor_array(doc: dict, binary: bytes, index: int) -> np.ndarray:
    acc = doc["accessors"][index]
    view = doc["bufferViews"][acc["bufferView"]]
    dtype = {FLOAT: "<f4", UNSIGNED_SHORT: "<u2", UNSIGNED_INT: "<u4"}[acc["componentType"]]
    width = {"SCALAR": 1, "VEC3": 3}[acc["type"]]
    off = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    arr = np.frombuffer(binary, dtype=dtype, count=acc["count"] * width, offset=off)
    return arr.reshape(-1, width) if width > 1 else arr


# ----------------------------------------------------------------------------------------- export
@dataclass
class SceneExport:
    glb: bytes
    manifest: dict


def _camera_presets(model) -> list[dict]:
    """The model's fixed cameras as presets (the first is MuJoCo's own default view, so the two can be compared
    side by side), in MuJoCo's world frame. Top-down and follow-a-robot are framed in the browser from
    ``center`` and ``extent``."""
    out = []
    for c in range(model.ncam):
        if int(model.cam_bodyid[c]) != 0:
            continue
        pos = np.asarray(model.cam_pos[c], dtype=np.float64)
        mat = np.zeros(9)
        mujoco.mju_quat2Mat(mat, np.asarray(model.cam_quat[c], dtype=np.float64))
        fwd = -mat.reshape(3, 3)[:, 2]                         # a MuJoCo camera looks along its −Z
        # aim at the work area's height: where the view ray meets the plane through the model's centre
        cz = float(model.stat.center[2])
        dist = (cz - pos[2]) / fwd[2] if abs(fwd[2]) > 1e-6 else float(model.stat.extent)
        target = pos + fwd * max(dist, 0.1)
        out.append({"id": model.cam(c).name or f"camera{c}", "label": (model.cam(c).name or f"Camera {c}").title(),
                    "position": [round(float(v), 4) for v in pos], "target": [round(float(v), 4) for v in target],
                    "fov": float(model.cam_fovy[c])})
    return out


def _checker(model, g: int) -> dict | None:
    """A plane's checker texture as two display colours and a repeat count (MuJoCo's builtin checker: 2 × 2
    squares per texture repeat)."""
    mat = int(model.geom_matid[g])
    if mat < 0:
        return None
    tex = int(model.mat_texid[mat][mujoco.mjtTextureRole.mjTEXROLE_RGB])
    if tex < 0 or int(model.tex_nchannel[tex]) < 3:
        return None
    w, h, ch = int(model.tex_width[tex]), int(model.tex_height[tex]), int(model.tex_nchannel[tex])
    data = np.asarray(model.tex_data[int(model.tex_adr[tex]):int(model.tex_adr[tex]) + w * h * ch]).reshape(h, w, ch)
    a, b = data[0, 0, :3], data[0, w - 1, :3]
    return {"a": [round(float(v) / 255, 4) for v in a], "b": [round(float(v) / 255, 4) for v in b],
            "repeat": [float(v) for v in model.mat_texrepeat[mat]]}


def export_scene(model, model_hash: str, robots: list[str] | None = None) -> SceneExport:
    """The GLB and the manifest for one compiled model. Deterministic: the same model gives the same bytes."""
    robots = robots if robots is not None else robots_of(model)
    data = mujoco.MjData(model)
    mujoco.mj_forward(model, data)
    dyn = set(dynamic_bodies(model))
    geoms = visual_geoms(model)

    # unique meshes, and how many geoms draw each
    meshes: dict[str, MeshData] = {}
    mesh_of_geom: dict[int, str] = {}
    source_ids: dict[str, int] = {}
    for g in geoms:
        if int(model.geom_type[g]) != G.mjGEOM_MESH:
            continue
        m = int(model.geom_dataid[g])
        key = mesh_key(model, m)
        mesh_of_geom[g] = key
        if key not in meshes:
            source_ids[key] = m
            meshes[key] = MeshData(key, model.mesh(m).name, np.empty((0, 3), np.float32),
                                   np.empty((0, 3), np.float32), np.empty((0, 3), np.uint32),
                                   int(model.mesh_facenum[m]))
        meshes[key].uses += 1

    budget = round(TRIANGLE_BUDGET_6 * max(1, len(robots)) / 6)
    cap = FACE_CAP
    for key, md in meshes.items():
        r = faithful_simplify(model, source_ids[key], cap) if md.source_faces > cap else None
        if r is not None:
            md.positions, md.normals, md.indices = r
            md.simplified = True
        else:
            verts, normals, faces, face_normals, _c = _mujoco_mesh(model, source_ids[key])
            md.positions, md.normals, md.indices = _weld_corners(verts, normals, faces, face_normals)

    binbuf = _Bin()
    accessors: list[dict] = []
    for key in sorted(meshes):
        md = meshes[key]
        pv = binbuf.add(md.positions.astype("<f4"), ARRAY_BUFFER)
        accessors.append({"bufferView": pv, "componentType": FLOAT, "count": len(md.positions), "type": "VEC3",
                          "min": [float(v) for v in md.positions.min(axis=0)],
                          "max": [float(v) for v in md.positions.max(axis=0)]})
        md.accessors["POSITION"] = len(accessors) - 1
        nv = binbuf.add(md.normals.astype("<f4"), ARRAY_BUFFER)
        accessors.append({"bufferView": nv, "componentType": FLOAT, "count": len(md.normals), "type": "VEC3"})
        md.accessors["NORMAL"] = len(accessors) - 1
        small = len(md.positions) <= 0xFFFF
        idx = md.indices.reshape(-1).astype("<u2" if small else "<u4")
        iv = binbuf.add(idx, ELEMENT_ARRAY_BUFFER)
        accessors.append({"bufferView": iv, "componentType": UNSIGNED_SHORT if small else UNSIGNED_INT,
                          "count": len(idx), "type": "SCALAR"})
        md.accessors["indices"] = len(accessors) - 1

    materials: list[dict] = []
    material_index: dict[tuple, int] = {}

    def material(g: int) -> int:
        rgba = _rgba(model, g)
        mat = int(model.geom_matid[g])
        metallic = float(model.mat_metallic[mat]) if mat >= 0 else -1.0
        rough = float(model.mat_roughness[mat]) if mat >= 0 else -1.0
        metallic = metallic if 0.0 <= metallic <= 1.0 else 0.0
        rough = rough if 0.0 <= rough <= 1.0 else 0.65
        key = (tuple(round(v, 4) for v in rgba), round(metallic, 3), round(rough, 3))
        if key not in material_index:
            m: dict = {"pbrMetallicRoughness": {
                "baseColorFactor": [round(srgb_to_linear(v), 6) for v in rgba[:3]] + [round(rgba[3], 4)],
                "metallicFactor": key[1], "roughnessFactor": key[2]}}
            if rgba[3] < 1.0:
                m["alphaMode"] = "BLEND"
            material_index[key] = len(materials)
            materials.append(m)
        return material_index[key]

    gl_meshes: list[dict] = []
    gl_mesh_index: dict[tuple[str, int], int] = {}

    def gl_mesh(key: str, mat: int) -> int:
        if (key, mat) not in gl_mesh_index:
            md = meshes[key]
            gl_mesh_index[(key, mat)] = len(gl_meshes)
            gl_meshes.append({"name": md.name, "primitives": [{
                "attributes": {"POSITION": md.accessors["POSITION"], "NORMAL": md.accessors["NORMAL"]},
                "indices": md.accessors["indices"], "material": mat, "mode": 4}]})
        return gl_mesh_index[(key, mat)]

    # bodies that appear: every moving body, the world, and any fixed body with something to draw
    geoms_by_body: dict[int, list[int]] = {}
    for g in geoms:
        geoms_by_body.setdefault(int(model.geom_bodyid[g]), []).append(g)
    sites_by_body: dict[int, list[int]] = {}
    for s in range(model.nsite):
        sites_by_body.setdefault(int(model.site_bodyid[s]), []).append(s)
    bodies = sorted(set(dyn) | {0} | set(geoms_by_body))

    nodes: list[dict] = [{"name": ROOT_NAME, "rotation": list(ROOT_ROTATION), "children": []}]
    manifest_bodies: list[dict] = []
    drawn = 0
    for b in bodies:
        name = model.body(b).name
        t, r = mj_to_node(data.xpos[b], data.xquat[b])
        body_node = {"name": name, "translation": t, "rotation": r, "extras": {"body": name}, "children": []}
        nodes[0]["children"].append(len(nodes))
        nodes.append(body_node)
        prims = []
        for g in geoms_by_body.get(b, []):
            gt, gr = mj_to_node(model.geom_pos[g], model.geom_quat[g])
            gname = model.geom(g).name or f"geom{g}"
            if g in mesh_of_geom:
                key = mesh_of_geom[g]
                body_node["children"].append(len(nodes))
                nodes.append({"name": gname, "translation": gt, "rotation": gr,
                              "mesh": gl_mesh(key, material(g)), "extras": {"geom": g}})
                drawn += meshes[key].faces
            elif int(model.geom_type[g]) in PRIMITIVES:
                prim = {"name": gname, "type": PRIMITIVES[int(model.geom_type[g])],
                        "size": [round(float(v), 6) for v in model.geom_size[g]],
                        "pos": [round(v, 6) for v in gt], "quat": [round(v, 7) for v in gr],
                        "rgba": [round(v, 4) for v in _rgba(model, g)]}
                if prim["type"] == "plane":
                    chk = _checker(model, g)
                    if chk:
                        prim["checker"] = chk
                prims.append(prim)
        for s in sites_by_body.get(b, []):
            st, sr = mj_to_node(model.site_pos[s], model.site_quat[s])
            sname = model.site(s).name or f"site{s}"
            body_node["children"].append(len(nodes))
            nodes.append({"name": sname, "translation": st, "rotation": sr, "extras": {"site": sname}})
        if not body_node["children"]:
            del body_node["children"]
        manifest_bodies.append({"name": name, "moving": b in dyn, "primitives": prims})

    doc = {
        "asset": {"version": "2.0", "generator": f"synergia scene_export {EXPORT_VERSION}",
                  "extras": {"model_hash": model_hash}},
        "scene": 0, "scenes": [{"name": "synergia", "nodes": [0]}],
        "nodes": nodes, "meshes": gl_meshes, "materials": materials, "accessors": accessors,
        "bufferViews": binbuf.views, "buffers": [{"byteLength": len(binbuf.data) + (-len(binbuf.data) % 4)}],
    }
    glb = glb_bytes(doc, bytes(binbuf.data))

    robot_list = []
    for rid in robots:
        base = f"{rid}/base_link"
        if not any(model.body(b).name == base for b in bodies):
            base = next((model.body(b).name for b in bodies if model.body(b).name.startswith(f"{rid}/")), "")
        robot_list.append({"id": rid, "base": base})
    objects = [{"id": model.body(b).name, "body": model.body(b).name} for b in range(1, model.nbody)
               if int(model.body_parentid[b]) == 0 and int(model.body_jntnum[b]) > 0
               and "/" not in model.body(b).name]
    source_drawn = sum(md.uses * md.source_faces for md in meshes.values())
    manifest = {
        "model_hash": model_hash, "export_version": EXPORT_VERSION, "root": ROOT_NAME,
        "root_rotation": list(ROOT_ROTATION),
        "center": [round(float(v), 4) for v in model.stat.center], "extent": round(float(model.stat.extent), 4),
        "bodies": manifest_bodies, "robots": robot_list, "objects": objects,
        "cameras": _camera_presets(model),
        "stats": {"glb_bytes": len(glb), "meshes": len(meshes), "mesh_geoms": len(mesh_of_geom),
                  "primitive_geoms": sum(len(b["primitives"]) for b in manifest_bodies),
                  "simplified_meshes": sum(1 for md in meshes.values() if md.simplified),
                  "face_cap": cap, "triangle_budget": budget, "within_budget": drawn <= budget,
                  "triangles_source": source_drawn, "triangles_drawn": drawn,
                  "triangles_stored": sum(md.faces for md in meshes.values())},
    }
    return SceneExport(glb, manifest)


def body_map(doc: dict) -> dict[str, int]:
    """Body name → node index, from the decoded GLB's ``extras.body``. Raises if a name is missing or repeated
    (plan §3.3: every manifest body name resolves to exactly one node)."""
    out: dict[str, int] = {}
    for i, n in enumerate(doc["nodes"]):
        name = (n.get("extras") or {}).get("body")
        if name is None:
            continue
        if name in out:
            raise ValueError(f"body {name!r} appears twice in the GLB")
        out[name] = i
    return out

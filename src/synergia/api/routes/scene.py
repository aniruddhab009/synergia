"""The 3D stage's geometry over the API (plan §3.2, §3.3): a run's scene manifest and the GLB it names.

The GLB is cached at ``<runs>/.cache/scene/<model_hash>.glb`` beside its manifest, keyed by the model hash the
run recorded. When the cache has no entry (first open, cache cleared, run copied from another machine), the
model is rebuilt from the run's own ``scene.json`` (the workspace and team it ran with) and exported. The rebuilt
model must move the same bodies, in the same order, as the run's recorded poses (``manifest.json``); if it does
not, or the workspace cannot be rebuilt here, the answer is "3D model unavailable" and the 2D plan still works.

The recorded ``model_hash`` is a key, not a proof: MuJoCo stores mesh file paths in the compiled model, so the
same scene compiled in two checkouts hashes differently. The body check above is what ties a rebuild to a run."""
from __future__ import annotations

import json
import os
import re
import threading
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse
from starlette.exceptions import HTTPException

from synergia.runs.recorder import MANIFEST, read_json

from ..scene_export import EXPORT_VERSION, export_scene
from ..schemas import ApiError, SceneManifest
from .runs import run_dir

router = APIRouter(tags=["scene"], responses={422: {"model": ApiError}})    # app.py's plain validation errors
HASH = re.compile(r"^[0-9a-f]{64}$")
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


class SceneUnavailable(Exception):
    """The run's 3D model cannot be shown; the message says why, in plain words."""


def cache_dir(request: Request) -> Path:
    return request.app.state.scene_cache


def _lock(key: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(key, threading.Lock())


def _write_atomic(path: Path, data: bytes) -> None:
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def glb_url(model_hash: str) -> str:
    return f"/api/scene/{model_hash}.glb?v={EXPORT_VERSION}"


def cached(root: Path, model_hash: str) -> dict | None:
    """The cached manifest when both files are there and were written by this export version."""
    meta = read_json(root / f"{model_hash}.json")
    if meta is None or meta.get("export_version") != EXPORT_VERSION or not (root / f"{model_hash}.glb").is_file():
        return None
    return meta


def store(root: Path, model_hash: str, glb: bytes, manifest: dict) -> None:
    """GLB first, manifest last: a manifest in the cache vouches for the GLB beside it."""
    root.mkdir(parents=True, exist_ok=True)
    _write_atomic(root / f"{model_hash}.glb", glb)
    _write_atomic(root / f"{model_hash}.json", json.dumps(manifest, sort_keys=True).encode())


def rebuild(path: Path):
    """The compiled model of a recorded run, from its own scene.json; checked against its recorded body list."""
    raw = read_json(path / "scene.json")
    if raw is None:
        raise SceneUnavailable("This run did not save its workspace, so its 3D model cannot be rebuilt.")
    try:
        from synergia.catalogue import load_catalogue
        from synergia.pipeline import build_model
        from synergia.scene.model import scene_from_dict
        cat = load_catalogue()
        scene = scene_from_dict(raw, cat)
        model = build_model(scene, cat)                    # geometry only: no world is built, nothing steps
    except Exception as ex:  # noqa: BLE001 - any failure to compile means the same thing to the reader
        raise SceneUnavailable(f"The robots' models could not be loaded on this machine ({type(ex).__name__}).") from ex
    from synergia.runs.recorder import dynamic_bodies
    recorded = read_json(path / MANIFEST)
    if recorded is not None:
        names = [model.body(b).name for b in dynamic_bodies(model)]
        if names != recorded.get("bodies"):
            raise SceneUnavailable("This workspace no longer rebuilds to the bodies the run recorded, so its 3D "
                                   "model would be wrong.")
    return model, sorted(scene.robots)


def scene_for_run(root: Path, path: Path, model_hash: str) -> dict:
    with _lock(model_hash):
        meta = cached(root, model_hash)
        if meta is None:
            model, robots = rebuild(path)
            out = export_scene(model, model_hash, robots)
            store(root, model_hash, out.glb, out.manifest)
            meta = out.manifest
    return {**meta, "glb": glb_url(model_hash)}


def scene_for_model(root: Path, model, model_hash: str, robots: list[str]) -> dict:
    """The manifest of a model already compiled here (the live session's world), exported once per hash."""
    with _lock(model_hash):
        meta = cached(root, model_hash)
        if meta is None:
            out = export_scene(model, model_hash, robots)
            store(root, model_hash, out.glb, out.manifest)
            meta = out.manifest
    return {**meta, "glb": glb_url(model_hash)}


UNAVAILABLE = {404: {"model": ApiError}, 409: {"model": ApiError}}


@router.get("/api/runs/{run_id}/scene", response_model=SceneManifest, responses=UNAVAILABLE)
def run_scene(request: Request, run_id: str) -> dict:
    """The run's 3D scene: bodies, primitives, camera presets and the GLB to fetch. The first request for a
    model exports it (a few seconds); later ones read the cache. 409 `scene_unavailable` when the model cannot
    be rebuilt: the 2D plan still shows the run."""
    path = run_dir(request, run_id)
    run = read_json(path / "run.json") or {}
    mh = run.get("model_hash")
    if not isinstance(mh, str) or not HASH.match(mh):
        raise HTTPException(404, {"code": "scene_unavailable", "run_id": run_id,
                                  "message": "This run recorded no 3D model (it was recorded before 3D replay)."})
    try:
        return scene_for_run(cache_dir(request), path, mh)
    except SceneUnavailable as ex:
        raise HTTPException(409, {"code": "scene_unavailable", "message": str(ex), "run_id": run_id}) from ex


@router.get("/api/scene/{model_hash}.glb", responses={404: {"model": ApiError}})
def scene_glb(request: Request, model_hash: str) -> FileResponse:
    """A model's GLB, as exported for a run's scene manifest. Immutable: cache it forever."""
    f = cache_dir(request) / f"{model_hash}.glb"
    if not HASH.match(model_hash) or not f.is_file():
        raise HTTPException(404, {"code": "scene_not_exported",
                                  "message": "No 3D model with that hash has been exported; open a run's scene first."})
    return FileResponse(f, media_type="model/gltf-binary",
                        headers={"Cache-Control": "public, max-age=31536000, immutable"})

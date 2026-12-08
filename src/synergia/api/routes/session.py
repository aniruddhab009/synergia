"""The live session (plan §3.2): one MuJoCo world and robot team that stays up across missions.

`POST /api/session` starts one (replacing the previous), `GET` reads it, `PATCH` changes its pacing and
`DELETE` stops it. Its events and poses stream on `/ws` (synergia.api.ws); its runs are written to the
server's runs folder, so `/api/runs/{id}` serves them while they are still recording."""
from __future__ import annotations

import math
import re
from pathlib import Path

from fastapi import APIRouter, Request, Response
from fastapi.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from synergia.runs.recorder import _world_model_hash

from .. import views
from ..schemas import ApiError, RunView, SceneManifest, SessionInfo, SessionPatch, SessionStart, SessionWorkspace
from .scene import cache_dir, scene_for_model

router = APIRouter(prefix="/api/session", tags=["live"])
WORKSPACE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")
ERRORS = {404: {"model": ApiError}, 409: {"model": ApiError}, 422: {"model": ApiError}, 500: {"model": ApiError}}


def refuse_replay_only(request: Request) -> None:
    if request.app.state.replay_only:
        raise HTTPException(409, {"code": "replay_only", "message": "This server only replays recorded runs "
                                  "(started with --replay-only): restart it without that flag to run missions."})


def current(request: Request):
    s = request.app.state.sessions.session
    if s is None or not s.alive:
        raise HTTPException(404, {"code": "no_session",
                                  "message": "No live session is running: start one from the set-up screen."})
    return s


def run_id_of(run_dir: str | None) -> str | None:
    return Path(run_dir).name if run_dir else None


def where_now(snap: dict) -> dict[str, str | None]:
    """Each object's place now, from the session's live positions, by the rule the planner uses
    (`World.observed_scene`): the nearest place within its radius, and nothing while it is held."""
    out: dict[str, str | None] = {}
    taken: set[str] = set()
    for name in sorted(snap["objects"]):
        o = snap["objects"][name]
        near = sorted((math.hypot(o["x"] - p["pos"][0], o["y"] - p["pos"][1]), n) for n, p in snap["places"].items()
                      if math.hypot(o["x"] - p["pos"][0], o["y"] - p["pos"][1]) <= max(p["radius"], 0.12))
        place = near[0][1] if near and not o.get("held") else None
        if place is not None and snap["places"][place]["kind"] == "slot" and place in taken:
            place = None
        if place is not None:
            taken.add(place)
        out[name] = place
    return out


def suggestions(request: Request, snap: dict) -> list[dict]:
    from synergia.library import suggest_tasks
    raw = request.app.state.session_workspace
    if not raw:
        return []
    where = {o: p for o, p in where_now(snap).items() if p is not None}
    try:
        return suggest_tasks(raw, request.app.state.sessions.session.cat, where)
    except Exception:                               # a suggestion is a convenience: never fail the session for it
        return []


def info(request: Request, s) -> dict:
    snap = s.snapshot()
    hub = request.app.state.hub
    raw = request.app.state.session_workspace or {}
    return {
        "session_epoch": s.epoch, "scene": snap["scene"], "workspace": raw.get("_library_name"),
        # a session started without a title shows its workspace's, not the scene's file name
        "title": raw.get("title") if snap["title"] == snap["scene"] and raw.get("title") else snap["title"],
        "status": snap["status"],
        "busy": s.busy, "sim_time": snap["sim_time"], "speed": snap["speed"],
        "stage_pause_s": snap["stage_pause_s"], "run_id": hub.run_id, "last_seq": hub.last_seq,
        "model_hash": _world_model_hash(s.world), "bodies": list(s.body_names),
        "rate_hz": round(1.0 / s.world.control_dt, 6), "team": snap["team"], "suggestions": suggestions(request, snap),
        "history": [{"no": h["no"], "text": h["text"], "status": h["status"], "message": h["message"],
                     "run_id": run_id_of(h.get("run_dir")), "provider": h.get("provider"), "model": h.get("model"),
                     "confirm": list(h.get("confirm") or [])} for h in snap["history"]],
        "error": snap["error"],
    }


def _bad(field: str, message: str) -> HTTPException:
    return HTTPException(422, {"code": "invalid_session", "field": field, "message": message})


@router.post("", status_code=201, response_model=SessionInfo, responses=ERRORS)
async def start(request: Request, body: SessionStart) -> dict:
    """Start a live session: build the workspace's world with the chosen team. Replaces the running session;
    while one of its missions runs that needs `replace_running` (409 otherwise)."""
    refuse_replay_only(request)
    app = request.app
    if isinstance(body.workspace, str) and not WORKSPACE_NAME.match(body.workspace):
        raise _bad("workspace", f"{body.workspace!r} is not a workspace name.")
    async with app.state.live_lock:
        mgr, hub = app.state.sessions, app.state.hub
        old = mgr.session
        if old is not None and old.alive and old.busy and not body.replace_running:
            raise HTTPException(409, {"code": "session_busy", "run_id": hub.run_id,
                                      "message": "A mission is running in the current session. Wait for it to "
                                                 "finish, or replace the session anyway (it is cancelled)."})
        await run_in_threadpool(mgr.stop)              # the old session's last messages reach the hub first
        hub.end_session()
        app.state.model_hash = None
        app.state.session_workspace = None
        epoch = hub.next_epoch()
        hub.begin_session(epoch, status="starting")
        try:
            s = await run_in_threadpool(
                lambda: mgr.start(body.workspace, body.team, speed=body.speed, view=False,
                                  stage_pause_s=body.stage_pause_s, title=body.title,
                                  listener=hub.listener_for(epoch), epoch=epoch, runs_root=app.state.runs_dir,
                                  realtime=app.state.live_realtime))
        except FileNotFoundError:
            hub.end_session()
            raise _bad("workspace", f"There is no workspace called {body.workspace!r}.") from None
        except ValueError as ex:                        # unknown robot profile, too many robots, malformed workspace
            hub.end_session()
            field = "team" if "robot" in str(ex) else "workspace"
            raise _bad(field, str(ex)) from None
        except Exception as ex:
            hub.end_session()
            raise HTTPException(500, {"code": "session_failed",
                                      "message": f"The world could not be built: {type(ex).__name__}: {ex}"}) from ex
        hub.put(epoch, "status", {"status": s.snapshot()["status"], "error": None})
        app.state.model_hash = _world_model_hash(s.world)
        app.state.session_workspace = await run_in_threadpool(_workspace_dict, body.workspace)
        return await run_in_threadpool(info, request, s)


def _workspace_dict(workspace: str | dict) -> dict | None:
    """The workspace as a dict, for its ready-made tasks; a library one remembers its name."""
    if isinstance(workspace, dict):
        return workspace
    from synergia.library import load_workspace
    try:
        return load_workspace(workspace) | {"_library_name": workspace}
    except (OSError, ValueError):
        return None


@router.get("/workspace", response_model=SessionWorkspace, responses=ERRORS)
async def session_workspace(request: Request) -> dict:
    """The workspace the live session started from, as the set-up sent it (an edited or imported one too),
    with the session's team: "Change set-up" starts from it rather than from a library workspace."""
    s = current(request)
    raw = request.app.state.session_workspace or {}
    return {"workspace": {k: v for k, v in raw.items() if k != "_library_name"} or None,
            "library_name": raw.get("_library_name"),
            "team": [v.get("profile", "") for _, v in sorted((s.snapshot()["team"] or {}).items())]}


@router.get("/view", response_model=RunView, responses=ERRORS)
async def world_view(request: Request) -> dict:
    """The session's world as it is now (objects on the places they rest on), shaped as a run view with no
    mission, so the stage draws it between missions."""
    s = current(request)

    def build() -> dict:
        from synergia.scene import scene_to_dict
        snap = s.snapshot()
        scene = scene_to_dict(s.scene)
        where = where_now(snap)
        scene["objects"] = {n: o | {"at": where.get(n)} for n, o in scene["objects"].items()}
        return views.session_view(scene, snap["team"], snap["title"])
    return await run_in_threadpool(build)


@router.get("/scene", response_model=SceneManifest, responses=ERRORS)
async def world_scene(request: Request) -> dict:
    """The session's 3D scene. Exported once per model; a run recorded in this session shares it."""
    s = current(request)
    return await run_in_threadpool(scene_for_model, cache_dir(request), s.world.model, _world_model_hash(s.world),
                                   sorted(s.scene.robots))


@router.get("", response_model=SessionInfo, responses=ERRORS)
async def get(request: Request) -> dict:
    """The live session: its team, pacing, missions so far, and the run now streaming on /ws."""
    return await run_in_threadpool(info, request, current(request))


@router.patch("", response_model=SessionInfo, responses=ERRORS)
async def patch(request: Request, body: SessionPatch) -> dict:
    """Change the simulation speed or the demo pause after each decision stage; takes effect at once."""
    async with request.app.state.live_lock:
        s = current(request)
        if body.speed is not None:
            s.set_speed(body.speed)
        if body.stage_pause_s is not None:
            s.set_stage_pause(body.stage_pause_s)
        return await run_in_threadpool(info, request, s)


@router.delete("", status_code=204, responses=ERRORS)
async def stop(request: Request) -> Response:
    """Stop the live session. A running mission is cancelled and recorded as such."""
    app = request.app
    async with app.state.live_lock:
        await run_in_threadpool(app.state.sessions.stop)
        app.state.hub.end_session()
        app.state.model_hash = None
        app.state.session_workspace = None
    return Response(status_code=204)

"""The live session (plan §3.2): one MuJoCo world and robot team that stays up across missions.

`POST /api/session` starts one (replacing the previous), `GET` reads it, `PATCH` changes its pacing and
`DELETE` stops it. Its events and poses stream on `/ws` (synergia.api.ws); its runs are written to the
server's runs folder, so `/api/runs/{id}` serves them while they are still recording."""
from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, Request, Response
from fastapi.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from synergia.runs.recorder import _world_model_hash

from ..schemas import ApiError, SessionInfo, SessionPatch, SessionStart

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


def info(request: Request, s) -> dict:
    snap = s.snapshot()
    hub = request.app.state.hub
    return {
        "session_epoch": s.epoch, "scene": snap["scene"], "title": snap["title"], "status": snap["status"],
        "busy": s.busy, "sim_time": snap["sim_time"], "speed": snap["speed"],
        "stage_pause_s": snap["stage_pause_s"], "run_id": hub.run_id, "last_seq": hub.last_seq,
        "model_hash": _world_model_hash(s.world), "bodies": list(s.body_names), "team": snap["team"],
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
        return await run_in_threadpool(info, request, s)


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
    return Response(status_code=204)

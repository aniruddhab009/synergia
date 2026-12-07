"""Recorded runs (plan §3.2, §6.1, §9): the list, one run's view, its event log, its pose frames and Python's
verification. Read-only; serves the folder given to `create_app(runs_dir=...)` (`synergia serve --runs`)."""
from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, Query, Request
from fastapi.responses import FileResponse
from starlette.exceptions import HTTPException

from synergia.runs import read_events, verify_run

from .. import views
from ..schemas import ApiError, EventPage, RunSummary, RunView, Verification

# 422: a request the API cannot use, in the plain ApiError shape (app.py's validation handler)
router = APIRouter(prefix="/api/runs", tags=["runs"], responses={422: {"model": ApiError}})
SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
NOT_FOUND = {404: {"model": ApiError}}


def runs_root(request: Request) -> Path:
    return request.app.state.runs_dir


def is_run(p: Path) -> bool:
    return p.is_dir() and any((p / f).exists() for f in ("run.json", "result.json", "events.ndjson"))


def run_dir(request: Request, run_id: str) -> Path:
    """The run's folder, only when `run_id` names a run directly inside the runs folder."""
    root = runs_root(request)
    p = (root / run_id).resolve() if SAFE_ID.match(run_id) else None
    if p is None or p.parent != root.resolve() or not is_run(p):
        raise HTTPException(404, {"code": "run_not_found", "message": f"There is no run called {run_id!r}.",
                                  "run_id": run_id})
    return p


@router.get("", response_model=list[RunSummary])
def list_runs(request: Request) -> list[dict]:
    """Every recorded run, newest first (run folders are named by their UTC start time)."""
    root = runs_root(request)
    if not root.is_dir():
        return []
    return [views.summary(p) for p in sorted(root.iterdir(), key=lambda p: p.name, reverse=True) if is_run(p)]


@router.get("/{run_id}", response_model=RunView, responses=NOT_FOUND)
def get_run(request: Request, run_id: str) -> dict:
    """One run: everything the replay shows that does not depend on the cursor."""
    return views.run_view(run_dir(request, run_id))


@router.get("/{run_id}/events", response_model=EventPage, responses=NOT_FOUND)
def get_events(request: Request, run_id: str, since: int = Query(0, ge=0)) -> dict:
    """The run's records after `since`, through the last intact one (a torn line ends the log, §3.1)."""
    log = read_events(run_dir(request, run_id), since=since)
    return {"records": log.records, "last_seq": log.last_seq, "ended": log.ended, "damaged": log.damaged}


@router.get("/{run_id}/verify", response_model=Verification, responses=NOT_FOUND)
def verify(request: Request, run_id: str) -> dict:
    """Python's independent re-check of the run's ledger, task graph and signed messages."""
    path = run_dir(request, run_id)
    if not (path / "ledger.json").exists():
        return {"verdict": "no_ledger", "lines": ["The mission ended before any bidding: there is no ledger."]}
    ok, lines = verify_run(path)
    return {"verdict": "verified" if ok else "not_verified", "lines": lines}


@router.get("/{run_id}/manifest", responses=NOT_FOUND)
def manifest(request: Request, run_id: str) -> FileResponse:
    """The pose stream's manifest: the body order and the frame layout (§3.3)."""
    f = run_dir(request, run_id) / "manifest.json"
    if not f.is_file():
        raise HTTPException(404, {"code": "no_frames", "message": "This run has no recorded poses.",
                                  "run_id": run_id})
    return FileResponse(f, media_type="application/json")


@router.get("/{run_id}/frames", responses=NOT_FOUND)
def frames(request: Request, run_id: str) -> FileResponse:
    """The recorded pose frames as stored: frames.bin.gz for a finished run, frames.bin for an interrupted one.
    `X-Frames-Encoding` says which; the browser decompresses gzip itself."""
    path = run_dir(request, run_id)
    for name, enc in (("frames.bin.gz", "gzip"), ("frames.bin", "raw")):
        if (path / name).is_file():
            return FileResponse(path / name, media_type="application/octet-stream",
                                headers={"X-Frames-Encoding": enc, "Cache-Control": "no-cache"})
    raise HTTPException(404, {"code": "no_frames", "message": "This run has no recorded poses.", "run_id": run_id})

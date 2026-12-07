"""Missions in the live session (plan §3.2): `POST /api/missions` with an `Idempotency-Key` header.

The answer is 202 as soon as the mission's run folder exists (the recorder creates it before anything is
understood or planned), with the run's ID; the mission itself goes on in the sim thread and streams on /ws.
A request repeated with the same key, for example a retry after a dropped connection, gets the same
answer and starts nothing; the same key with a different body is refused. 409 while a mission runs.

A mission that stopped with NEEDS_CONFIRMATION is carried out with `confirm: true` and `confirms`: that
mission's run ID. The server reuses its text, provider and model, so a confirmation can only ever run what
the user was shown."""
from __future__ import annotations

from collections import OrderedDict
from typing import Annotated

from fastapi import APIRouter, Header, Request
from fastapi.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from synergia.session import MissionTicket

from ..schemas import ApiError, MissionAccepted, MissionRequest
from .session import current, refuse_replay_only, run_id_of

router = APIRouter(prefix="/api/missions", tags=["live"])
KEYS_KEPT = 1000
RUN_ID_WAIT_S = 15.0
ERRORS = {404: {"model": ApiError}, 409: {"model": ApiError}, 422: {"model": ApiError}, 500: {"model": ApiError}}


class IdempotencyStore:
    """The answers to the last KEYS_KEPT keys, with the body each was for."""

    def __init__(self, keep: int = KEYS_KEPT):
        self.keep = keep
        self._d: OrderedDict[str, tuple[str, dict]] = OrderedDict()

    def get(self, key: str) -> tuple[str, dict] | None:
        return self._d.get(key)

    def put(self, key: str, fingerprint: str, answer: dict) -> None:
        self._d[key] = (fingerprint, answer)
        while len(self._d) > self.keep:
            self._d.popitem(last=False)


def _bad(field: str, message: str, code: str = "invalid_mission") -> HTTPException:
    return HTTPException(422, {"code": code, "field": field, "message": message})


@router.post("", status_code=202, response_model=MissionAccepted, responses=ERRORS)
async def submit(request: Request, body: MissionRequest,
                 idempotency_key: Annotated[str, Header(min_length=1, max_length=200,
                                                        description="Any unique string per mission, e.g. a UUID; "
                                                                    "reuse it to retry the same request.")]) -> dict:
    """Send an instruction to the robots of the live session."""
    refuse_replay_only(request)
    app = request.app
    store: IdempotencyStore = app.state.idempotency
    fingerprint = body.model_dump_json()
    async with app.state.live_lock:
        seen = store.get(idempotency_key)
        if seen is not None:
            if seen[0] != fingerprint:
                raise _bad("Idempotency-Key", "This Idempotency-Key was already used for a different mission. "
                                              "Use a new key for a new mission.", code="idempotency_key_reused")
            return seen[1]
        s = current(request)
        hub = app.state.hub
        if s.busy:
            raise HTTPException(409, {"code": "mission_busy", "run_id": hub.run_id,
                                      "message": "A mission is already running. Wait for it to finish, then send "
                                                 "the next instruction."})
        text, provider, model = body.text.strip(), body.provider, body.model
        if not text:
            raise _bad("text", "Type an instruction for the robots.")
        if body.confirm:
            history = (await run_in_threadpool(s.snapshot))["history"]
            last = history[-1] if history else None
            if body.confirms is None:
                raise _bad("confirms", "A confirmation must name the run that asked for it.")
            if last is None or run_id_of(last.get("run_dir")) != body.confirms:
                raise _bad("confirms", "Only the session's latest mission can be confirmed.")
            if last["status"] != "NEEDS_CONFIRMATION":
                raise _bad("confirms", "That mission did not ask for confirmation.")
            if last["text"].strip() != text:
                raise _bad("text", "A confirmation runs the instruction as it was shown; edit it as a new mission.")
            provider, model = last.get("provider"), last.get("model")
        elif body.confirms is not None:
            raise _bad("confirms", "`confirms` goes with `confirm: true`.")
        ticket = MissionTicket()
        if not s.submit(text, provider, model, confirm=body.confirm, ticket=ticket):
            raise HTTPException(409, {"code": "mission_busy", "run_id": hub.run_id,
                                      "message": "A mission is already running. Wait for it to finish."})
        await run_in_threadpool(ticket.ready.wait, RUN_ID_WAIT_S)
        if ticket.run_id is None and ticket.ready.is_set():
            error = (await run_in_threadpool(s.snapshot))["error"] or "unknown error"
            raise HTTPException(500, {"code": "mission_failed",
                                      "message": f"The mission stopped before it was recorded: {error.splitlines()[0]}"})
        answer = {"mission": ticket.no, "run_id": ticket.run_id, "session_epoch": s.epoch,
                  "idempotency_key": idempotency_key, "confirm": body.confirm}
        store.put(idempotency_key, fingerprint, answer)
        return answer

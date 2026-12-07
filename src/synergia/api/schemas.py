"""Pydantic models for every REST payload: the source of the TypeScript types (plan §3.5)."""
from __future__ import annotations

from pydantic import BaseModel, Field


class Versions(BaseModel):
    synergia: str
    mujoco: str
    python: str
    fastapi: str
    recorder: int = Field(description="Version of the run recording format (events.ndjson, frames.bin).")


class Health(BaseModel):
    status: str = Field(description="'ok' while the server is up.")
    versions: Versions
    model_hash: str | None = Field(
        default=None, description="sha256 of the compiled MuJoCo model of the current session; null without one.")
    replay_only: bool = Field(description="True when serving recorded runs without a simulator (--replay-only).")


class ApiError(BaseModel):
    """Every non-2xx response, in plain words (plan §3.2)."""
    code: str
    message: str
    field: str | None = None
    run_id: str | None = None

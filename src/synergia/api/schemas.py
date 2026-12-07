"""Pydantic models for every REST payload: the source of the TypeScript types (plan §3.5)."""
from __future__ import annotations

from typing import Any, Literal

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


# ---------------------------------------------------------------------------------- runs (Phase 1, replay)
OutcomeKind = Literal["success", "failed", "infeasible", "partial", "not_started", "infra", "cancelled",
                      "needs_confirmation", "unknown", "rejected"]


class Outcome(BaseModel):
    """The mission outcome (§6.4). One axis; the recording state is the other, and they are never merged."""
    kind: OutcomeKind
    cause: str | None = Field(description="The recorded cause, or for a legacy run the one its status implies.")
    title: str = Field(description="The outcome in plain words, e.g. 'Goal reached'.")
    reason: str = Field(description="Why, from the run's own record (verbatim where it is a message).")
    nothing_moved: bool = Field(description="True when the mission stopped before any robot moved.")


class Recording(BaseModel):
    state: Literal["complete", "incomplete", "legacy"]
    last_seq: int = Field(description="The last intact record of events.ndjson; 0 without one.")
    has_events: bool
    has_frames: bool
    has_result: bool


class RunSummary(BaseModel):
    id: str = Field(description="The run's folder name.")
    scene: str
    workspace_title: str
    text: str = Field(description="The instruction as typed.")
    status: str | None
    outcome: Outcome
    recording: Recording
    duration_s: float | None = Field(description="Simulated mission time, when the mission ran.")
    robots: list[str]
    messages: int | None


class Place(BaseModel):
    id: str
    label: str
    kind: str
    x: float
    y: float
    radius: float = Field(0.12, description="Metres; the pad drawn in the scene is a square of half-side 0.8 × radius.")


class SceneObject(BaseModel):
    id: str
    label: str
    kind: str
    mass_kg: float | None
    start: str | None = Field(description="The place the object starts on.")
    shape: str = Field("", description="box, cylinder or sphere, from the catalogue; empty if unknown.")
    size: list[float] = Field(default_factory=list,
                              description="Half-extents in metres as MuJoCo sizes them: box (x, y, z), "
                                          "cylinder (radius, half-height), sphere (radius).")


class Robot(BaseModel):
    id: str
    n: int = Field(description="1-based index: picks the robot's colour and shape (§5.2).")
    profile: str
    arm: str
    role: str
    payload_kg: float | None
    grippers: list[str]
    speed_mps: float | None
    mass_kg: float | None
    start: list[float]


class GoalAtom(BaseModel):
    pred: str
    args: list[str]
    text: str = Field(description="As written in the goal, e.g. 'at(box_b, station_2)'.")
    sentence: str = Field(description="In words, e.g. 'box b on station 2'.")


class Understanding(BaseModel):
    compiler: str | None
    goal: list[GoalAtom]
    unparsed: list[str]
    negated: list[Any]
    confirm: list[Any]
    errors: list[Any]


class Task(BaseModel):
    id: str
    object: str
    src: str
    dst: str
    mass_kg: float | None
    required_payload_kg: float | None
    grippers: list[str]
    title: str


class Edge(BaseModel):
    a: str
    b: str
    reason: str = Field(description="Why a must finish before b, in words.")


class Bid(BaseModel):
    robot: str
    task: str
    feasible: bool
    energy_J: float | None = Field(description="Predicted, uncalibrated.")
    time_s: float | None
    reason: str | None = Field(description="The robot's logged reason when it could not bid.")
    plain_reason: str | None
    seq: int | None = Field(description="The BID_SET record; null for a legacy run.")


class Ranked(BaseModel):
    assignment: dict[str, str]
    tasks: int
    energy_J: float
    time_s: float


class Deciding(BaseModel):
    criterion: Literal["tasks", "energy", "time", "robot order", "tie", "only", "none"] = Field(
        description="The first criterion, in the robots' order, that separates the award from the runner-up.")
    committed: float | None
    runner_up: float | None


class Commit(BaseModel):
    seq: int | None
    t: float | None
    index: int | None
    hash: str | None
    prev: str | None
    award_hash: str | None
    bids_digest: str | None
    endorsements: dict[str, str]
    endorse_seqs: dict[str, int]
    same: int
    of: int


class Round(BaseModel):
    round: int
    t: float | None = Field(description="When the round committed; null for a legacy run.")
    participants: list[str]
    ready: list[str]
    assignment: dict[str, str]
    bids: list[Bid]
    ranking: list[Ranked] | None = Field(description="The top 6 whole-round assignments; null when too many.")
    ranking_unavailable: bool
    runner_up: Ranked | None
    deciding: Deciding
    why: str
    award_matches_top: bool = Field(description="False is the award re-check's red notice (§7.6).")
    commit: Commit | None


class TaskEvent(BaseModel):
    t: float | None
    seq: int | None
    robot: str | None
    task: str | None
    event: str | None
    reason: str


class Verdict(BaseModel):
    success: bool
    atoms: dict[str, bool]
    details: dict[str, str]
    goal_of: dict[str, str] = Field(description="object -> its goal atom")
    distance_cm: dict[str, float | None]
    seq: int | None


class LedgerSummary(BaseModel):
    check: str
    blocks: int
    identical_on_all_robots: bool | None


class RunView(RunSummary):
    """Everything the replay shows that does not depend on the cursor. The browser derives the rest from the
    event log at the cursor seq (§6.2)."""
    message: str
    places: dict[str, Place]
    objects: dict[str, SceneObject]
    team: list[Robot] = Field(description="The robots in full, in ID order.")
    understanding: Understanding | None
    tasks: dict[str, Task]
    edges: list[Edge]
    waves: list[list[str]]
    dag_dot: str | None = Field(description="The task graph as class-based Graphviz DOT (§8.2).")
    rounds: list[Round]
    task_events: list[TaskEvent]
    failed: dict[str, str]
    unassignable: dict[str, str]
    message_ticks: dict[str, dict[str, int]] = Field(description="Message counts per type at each recorded t.")
    verdict: Verdict | None
    metrics: dict[str, Any] | None
    ledger: LedgerSummary | None


class EventRecord(BaseModel):
    seq: int
    t: float | None = None
    kind: str
    data: dict[str, Any] = Field(default_factory=dict)
    ref: dict[str, Any] | None = None


class EventPage(BaseModel):
    records: list[EventRecord]
    last_seq: int = Field(description="The last intact record of the whole log.")
    ended: bool = Field(description="The log ends with its end marker.")
    damaged: bool = Field(description="The log stops at a torn or out-of-order line.")


class Verification(BaseModel):
    """Python's independent re-check of the run's files (`synergia verify`), §9.3."""
    verdict: Literal["verified", "not_verified", "no_ledger"]
    lines: list[str]

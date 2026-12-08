"""Pydantic models for every REST payload: the source of the TypeScript types (plan §3.5)."""
from __future__ import annotations

from typing import Annotated, Any, Literal, Union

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


# ---------------------------------------------------------------------------------- live session (Phase 3)
class SessionStart(BaseModel):
    workspace: str | dict[str, Any] = Field(
        description="A workspace name from configs/scenes (e.g. 'uc2_ex2'), or a whole workspace as the set-up "
                    "screen edited or imported it.")
    team: list[str] | None = Field(None, min_length=1, max_length=6,
                                   description="Robot profiles, 1 to 6 (e.g. ['panda', 'ur5e']); null keeps the "
                                               "workspace's own team.")
    title: str = Field("", max_length=200, description="Shown instead of the workspace name; empty for the name.")
    speed: float = Field(1.0, gt=0, le=8, description="Simulation speed against wall time.")
    stage_pause_s: float = Field(0.0, ge=0, le=30, description="Demo pacing: hold after each decision stage.")
    replace_running: bool = Field(False, description="Replace the session even while a mission runs (the mission "
                                                     "is cancelled and recorded as such). Without it: 409.")


class SessionPatch(BaseModel):
    speed: float | None = Field(None, gt=0, le=8)
    stage_pause_s: float | None = Field(None, ge=0, le=30)


class MissionHistory(BaseModel):
    no: int
    text: str
    status: str
    message: str
    run_id: str | None = Field(description="The mission's run folder; null when it was not recorded.")
    provider: str | None
    model: str | None
    confirm: list[Any] = Field(description="What a NEEDS_CONFIRMATION mission asks the user to confirm.")


class Suggestion(BaseModel):
    title: str
    text: str = Field(description="The instruction, ready to send; it parses offline with the keyword parser.")
    source: Literal["workspace", "generated"] = Field(description="The workspace's own task, or one generated "
                                                                  "for an object with none.")


class WorkspaceRobot(BaseModel):
    id: str
    profile: str


class DraftPlace(BaseModel):
    id: str
    label: str
    kind: Literal["slot", "bin"]
    x: float
    y: float
    radius: float
    free: bool = Field(description="It can take one more object: an empty slot, or any bin.")


class DraftRobot(BaseModel):
    id: str
    profile: str
    x: float
    y: float


class Outline(BaseModel):
    """A workspace from above, for its card: the places, which hold an object, and where the robots dock."""
    places: list[DraftPlace]
    objects: list[str] = Field(description="The place each object starts on.")
    robots: list[DraftRobot]


class Workspace(BaseModel):
    """One workspace of the library (configs/scenes), as the set-up screen's gallery shows it (§7.1)."""
    name: str
    title: str
    category: str
    description: str
    places: int
    objects: int
    team: list[WorkspaceRobot] = Field(description="The workspace's own team, used when none is chosen.")
    tasks: list[Suggestion]
    outline: Outline


class LibraryObject(BaseModel):
    """An object a workspace can be given (configs/library/objects.yaml)."""
    key: str
    label: str
    category: str
    kind: str
    kind_label: str
    mass_kg: float


class DraftEdit(BaseModel):
    """One change to the workspace's objects (§7.1): move one to a place, add one from the library, remove one."""
    op: Literal["move", "add", "remove"]
    object: str | None = Field(None, description="move, remove: the object's name in the workspace.")
    item: str | None = Field(None, description="add: the library object's key.")
    place: str | None = Field(None, description="move, add: where it goes.")


class DraftRequest(BaseModel):
    workspace: str | dict[str, Any] = Field(description="A library workspace's name, or a draft's `workspace`.")
    team: list[str] | None = Field(None, min_length=1, max_length=6,
                                   description="Robot profiles; null keeps the workspace's own team.")
    edit: DraftEdit | None = None


class DraftObject(BaseModel):
    id: str
    label: str
    kind: str
    kind_label: str
    mass_kg: float
    at: str
    movers: list[str] = Field(description="The team's robots (profiles) that can carry it.")
    refusals: dict[str, str] = Field(description="Why each of the team's other profiles cannot.")
    aliases: list[str] = Field(default_factory=list, description="What an instruction may call it.")


class WorkspaceDraft(BaseModel):
    """A workspace as the set-up screen edits it: send `workspace` back with the next edit, or to
    POST /api/session to start it."""
    workspace: dict[str, Any]
    name: str | None = Field(description="The library workspace, while it is unchanged; null once edited.")
    title: str
    category: str
    description: str
    places: list[DraftPlace]
    objects: list[DraftObject]
    robots: list[DraftRobot] = Field(description="Where the team docks: R1..Rn in the order of `team`.")
    warnings: list[str] = Field(description="Layout warnings: places too close for robots to pass.")
    nobody: list[str] = Field(description="Objects no robot of the team can carry.")


class Problem(BaseModel):
    field: str = Field(description="Where it is: 'yaml', 'places', 'objects.box_b.mass', …")
    message: str


class ImportRequest(BaseModel):
    text: str = Field(max_length=200_000, description="The workspace file, YAML as in configs/scenes.")
    team: list[str] | None = Field(None, min_length=1, max_length=6)


class ImportResult(BaseModel):
    """An imported file: a draft to edit and start, or what to fix in it, field by field."""
    draft: WorkspaceDraft | None
    problems: list[Problem]


class RobotProfileInfo(BaseModel):
    """A robot that can join a team (configs/catalogue)."""
    profile: str
    label: str
    role: str
    summary: str
    payload_kg: float = Field(description="The arm's rated payload.")
    carries_kg: float = Field(description="The heaviest object it takes: the rated payload over the safety factor.")
    grippers: list[str]
    speed_mps: float


class ProviderInfo(BaseModel):
    """A language-model provider (configs/llm.yaml). Keys are never sent; `ready` says whether one is set."""
    name: str
    model: str
    ready: bool = Field(description="Its key is set and a model is chosen: it can understand instructions.")


class SessionWorkspace(BaseModel):
    workspace: dict[str, Any] | None = Field(description="As the session was started with it; null if unknown.")
    library_name: str | None = Field(description="The library workspace it came from; null for an edited or "
                                                 "imported one.")
    team: list[str] = Field(description="The session's robots' profiles, in robot order.")


class SessionInfo(BaseModel):
    session_epoch: int = Field(description="Changes with every new session; pose frames carry it.")
    scene: str
    workspace: str | None = Field(description="The library workspace it started from; null for an edited one.")
    title: str
    status: str = Field(description="idle, running or 'returning to docks'.")
    busy: bool = Field(description="A mission is queued or running: POST /api/missions answers 409.")
    sim_time: float
    speed: float
    stage_pause_s: float
    run_id: str | None = Field(description="The session's current or last run.")
    last_seq: int = Field(description="The last record of that run the server has streamed.")
    model_hash: str
    bodies: list[str] = Field(description="The moving bodies, in pose-frame order.")
    rate_hz: float = Field(description="Pose frames per second of simulated time.")
    team: dict[str, Any]
    suggestions: list[Suggestion] = Field(description="Ready-made instructions for the world as it is now.")
    history: list[MissionHistory]
    error: str | None


class MissionRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000, description="The instruction, as typed.")
    provider: str | None = Field(None, description="A language-model provider; null for the keyword parser.")
    model: str | None = None
    confirm: bool = Field(False, description="Run the understood part of a mission that asked for confirmation.")
    confirms: str | None = Field(None, description="With confirm: the run ID of the mission that asked. Its text, "
                                                   "provider and model are used; `text` must match it.")


class MissionAccepted(BaseModel):
    mission: int | None = Field(description="The mission's number in this session; null only with run_id null.")
    run_id: str | None = Field(description="Its run folder; null only if the recorder had not started within "
                                           "15 s (the `run` message on /ws then names it).")
    session_epoch: int
    idempotency_key: str
    confirm: bool


# ---------------------------------------------------------------------------------- /ws messages (Phase 3)
class WsHello(BaseModel):
    """First message on every connection."""
    kind: Literal["hello"]
    protocol: int
    session_epoch: int | None
    run_id: str | None
    last_seq: int
    ended: bool
    status: str | None
    server_mono_ns: int


class WsSession(BaseModel):
    """A session started (an epoch) or stopped (null). Run state starts over."""
    kind: Literal["session"]
    session_epoch: int | None
    status: str | None


class WsRun(BaseModel):
    """A new run started recording in the session; its seq starts at 1."""
    kind: Literal["run"]
    run_id: str
    session_epoch: int


class WsEvent(BaseModel):
    """One record, exactly as written to the run's events.ndjson."""
    kind: Literal["event"]
    run_id: str
    record: EventRecord


class WsBacklog(BaseModel):
    """The answer to `since`: the records after it, in chunks (`more` is true on all but the last)."""
    kind: Literal["backlog"]
    run_id: str | None
    last_seq: int
    ended: bool
    more: bool
    records: list[EventRecord]


class WsResync(BaseModel):
    """`since` is older than the server keeps: read GET /api/runs/{run_id}/events?since= then send `since` again."""
    kind: Literal["resync"]
    run_id: str
    since: int
    ring_from: int


class WsEnd(BaseModel):
    """The run stopped recording (complete: finalised; false: interrupted)."""
    kind: Literal["end"]
    run_id: str
    last_seq: int
    complete: bool


class WsStatus(BaseModel):
    kind: Literal["status"]
    status: str
    error: str | None


class RobotNow(BaseModel):
    task: str | None = Field(description="The task the robot is on; null when it has none.")
    doing: str | None = Field(description="Its step in words ('lowering the gripper'); null without a task.")


class WsRobots(BaseModel):
    """What each robot of the live session is doing, sent when any of it changes (and to each new client).
    Live only: a recording does not keep the robots' steps."""
    kind: Literal["robots"]
    robots: dict[str, RobotNow]


class WsEcho(BaseModel):
    """The answer to `ping`, sent ahead of queued events."""
    kind: Literal["echo"]
    client_ms: float
    server_mono_ns: int


class WsError(BaseModel):
    """A client message the server could not use; the connection stays open."""
    kind: Literal["error"]
    code: str
    message: str


class WsSince(BaseModel):
    """Join (or rejoin after resync): the client holds `run_id` through record `since` (0: nothing)."""
    kind: Literal["since"]
    run_id: str | None = None
    since: int = Field(0, ge=0)


class WsPing(BaseModel):
    """Clock alignment (§3.4), every 2 s: `client_ms` is the client's own clock, echoed back."""
    kind: Literal["ping"]
    client_ms: float


WsServerMessage = Annotated[Union[WsHello, WsSession, WsRun, WsEvent, WsBacklog, WsResync, WsEnd, WsStatus,
                                  WsRobots, WsEcho, WsError], Field(discriminator="kind")]
WsClientMessage = Annotated[Union[WsSince, WsPing], Field(discriminator="kind")]


class WsProtocol(BaseModel):
    """The /ws protocol. JSON text messages are `server` (to the browser) and `client` (from it); binary
    messages are pose frames in the recorder's format (§3.3), latest-only."""
    protocol: int
    server: list[WsServerMessage]
    client: list[WsClientMessage]
    close_codes: dict[str, str]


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


class BidCost(BaseModel):
    """Where a feasible bid's energy comes from: E = c_r × (m_robot × drive + (m_robot + m_object) × carry)
    + E_manip, from where the robot stood when it bid. Given only when it reproduces the recorded bid."""
    drive_m: float = Field(description="From where the robot stood to the pick-up place.")
    carry_m: float = Field(description="From the pick-up place to the drop-off place.")
    robot_kg: float
    object_kg: float
    c_r: float = Field(description="Rolling resistance, J/(kg·m), from the run's recorded energy model.")
    manip_J: float = Field(description="Grasp and place, J.")
    energy_J: float


class Bid(BaseModel):
    robot: str
    task: str
    feasible: bool
    energy_J: float | None = Field(description="Predicted, uncalibrated.")
    time_s: float | None
    reason: str | None = Field(description="The robot's logged reason when it could not bid.")
    plain_reason: str | None
    seq: int | None = Field(description="The BID_SET record; null for a legacy run.")
    cost: BidCost | None = Field(None, description="The energy's arithmetic; null when it cannot be rebuilt "
                                                   "from the recorded files exactly.")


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
    allocation_dot: str | None = Field(
        description="The round's bids and award as class-based Graphviz DOT (§8.2); null without bids.")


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


class UnavailableObject(BaseModel):
    object: str
    label: str
    why: str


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
    unavailable_objects: list[UnavailableObject] = Field(
        default_factory=list, description="Objects in the workspace that this mission could not use, and why.")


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


CheckStatus = Literal["pass", "fail", "unavailable"]
BundleFile = Literal["ledger.json", "messages.jsonl", "taskgraph.json", "taskgraph.canonical.json"]


class VerifyPart(BaseModel):
    """One part of Python's check of the signed records: the task graph, the ledger without the allocator, the
    message log. `unavailable`: its file is missing, never a silent pass."""
    part: Literal["graph", "ledger", "messages"]
    status: CheckStatus
    line: str


class AwardCheck(BaseModel):
    """One block's award re-derived by Python's allocator from the block's signed bids."""
    index: int
    round: int
    status: CheckStatus
    line: str


class Verification(BaseModel):
    """Python's independent re-check of the run's files (`synergia verify`), §9.3. `verdict` and `lines` are
    `synergia verify`'s; `records` and `award` split them into two of the three verdicts the Check view shows
    (the third, the physical goal, is the evaluator's, recorded at run end)."""
    verdict: Literal["verified", "not_verified", "no_ledger"]
    lines: list[str]
    records: Literal["verified", "not_verified", "incomplete", "no_ledger"] = Field(
        description="The signed records: the task graph, the ledger's signatures and chain, the messages.")
    award: Literal["recomputed", "differs", "incomplete", "not_checked", "no_ledger"] = Field(
        description="Each award re-derived from the signed bids by the allocator; Python only.")
    parts: list[VerifyPart]
    awards: list[AwardCheck]


# about 4 MiB per file once decoded: a run's ledger and message log are tens of kB
BUNDLE_B64_MAX = 5_600_000


class VerifyBundle(BaseModel):
    """A run's verification files, each as stored (base64 of the exact bytes), possibly edited in the browser's
    in-memory copy. Python checks exactly these bytes. A missing file is left out, as on disk."""
    files: dict[BundleFile, Annotated[str, Field(max_length=BUNDLE_B64_MAX)]]


# ---------------------------------------------------------------------------------- scene (Phase 2, 3D stage)
Vec3 = list[float]


class Checker(BaseModel):
    """A plane's checker texture: two display colours (sRGB, 0 to 1) and MuJoCo's texture repeat."""
    a: Vec3
    b: Vec3
    repeat: list[float]


class Primitive(BaseModel):
    """A primitive geom, built in the browser with a three.js primitive, in its body's frame (MuJoCo axes)."""
    name: str
    type: Literal["plane", "sphere", "capsule", "ellipsoid", "cylinder", "box"]
    size: Vec3 = Field(description="MuJoCo geom_size: half-sizes, radius and half-length, as the type uses them.")
    pos: Vec3
    quat: list[float] = Field(description="Rotation in its body as (x, y, z, w).")
    rgba: list[float] = Field(description="Display colour (sRGB) and alpha.")
    checker: Checker | None = None


class SceneBody(BaseModel):
    name: str = Field(description="The MuJoCo body name; the GLB node with extras.body equal to it.")
    moving: bool = Field(description="True when recorded poses move it; false for the world and fixed bodies.")
    primitives: list[Primitive]


class SceneRobot(BaseModel):
    id: str
    base: str = Field(description="The body that carries the robot (its base link).")


class SceneObjectBody(BaseModel):
    id: str
    body: str


class CameraPreset(BaseModel):
    """A camera in MuJoCo's world frame (z up, metres)."""
    id: str
    label: str
    position: Vec3
    target: Vec3
    fov: float = Field(description="Vertical field of view, degrees.")


class SceneStats(BaseModel):
    glb_bytes: int
    meshes: int = Field(description="Unique meshes stored in the GLB (deduplicated by sha256).")
    mesh_geoms: int
    primitive_geoms: int
    simplified_meshes: int
    face_cap: int = Field(description="No mesh draws more faces than this.")
    triangle_budget: int = Field(description="250k drawn triangles for 6 robots, scaled by the team's size.")
    within_budget: bool
    triangles_source: int = Field(description="Mesh triangles drawn before simplification.")
    triangles_drawn: int = Field(description="Mesh triangles drawn, each mesh once per geom that uses it.")
    triangles_stored: int


class SceneManifest(BaseModel):
    """What the 3D stage needs besides the GLB (plan §3.3). The GLB root node is rotated −90° about X (MuJoCo's
    Z-up to three.js's Y-up); every body node is its direct child and takes a recorded world pose unchanged."""
    model_hash: str
    export_version: int
    glb: str = Field(description="Where to fetch the GLB (immutable: the URL changes when the export does).")
    root: str
    root_rotation: list[float] = Field(description="The root node's rotation as (x, y, z, w).")
    center: Vec3 = Field(description="The work area's centre (MuJoCo world frame).")
    extent: float = Field(description="The work area's size in metres.")
    bodies: list[SceneBody]
    robots: list[SceneRobot]
    objects: list[SceneObjectBody]
    cameras: list[CameraPreset]
    stats: SceneStats


# ---------------------------------------------------------------------------------- run comparison (§10)
AdmissionStatus = Literal["same", "differs", "absent", "intervention", "follows"]


class AdmissionField(BaseModel):
    """One field of the admission check, as each run recorded it."""
    field: str = Field(description="The run.json key.")
    label: str
    a: str | None = Field(description="Run A's value as printed; null when not recorded.")
    b: str | None
    status: AdmissionStatus = Field(
        description="`intervention`: the declared change, and it differs. `follows`: differs only because of a "
                    "declared team change (the workspace file and the compiled model include the robots).")


class ComparedRun(BaseModel):
    """What the comparison table shows for one run."""
    id: str
    text: str
    outcome: Outcome
    recording: Literal["complete", "incomplete", "legacy"]
    goal_atoms: int | None = Field(description="Goal atoms the evaluator checked; null without a verdict.")
    goal_atoms_met: int | None
    rounds: int | None
    messages: dict[str, int] | None = Field(description="Messages by type; null when messages.jsonl is missing.")
    message_bytes: dict[str, int] | None = Field(
        description="Signed bytes by type (the message cost); null when the run did not record payload_hex.")
    sim_time_s: float | None = Field(description="Simulated mission time. Compared only when both succeeded.")
    predicted_energy_J: float | None = Field(description="The allocator's model, uncalibrated.")
    measured_work_J: float | None = Field(description="Measured motor work, summed over the robots.")
    measured_work_by_robot: dict[str, float] | None


class AwardDifference(BaseModel):
    """The first task both runs awarded in the same round, to different robots."""
    round: int
    task: str
    a_robot: str
    b_robot: str
    a_seq: int | None = Field(description="The commit record in run A (null for a legacy run).")
    b_seq: int | None


class Comparison(BaseModel):
    a: ComparedRun
    b: ComparedRun
    intervention: str | None = Field(description="The declared intervention: the one field allowed to differ.")
    kind: Literal["controlled", "repeat", "exploratory"]
    admission: list[AdmissionField]
    mismatched: list[str] = Field(description="The fields that make the comparison exploratory.")
    reason: str = Field(description="Why it is this kind, in plain words.")
    both_succeeded: bool = Field(description="Completion times are compared only when true.")
    first_award_difference: AwardDifference | None
    awards_compared: int = Field(description="(round, task) pairs both runs awarded, compared in order.")
    note: str = Field(description="Always '2 runs: illustration, not evidence'.")

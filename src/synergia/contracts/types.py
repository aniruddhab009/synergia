"""The five contracts (implementation plan §4) as plain data types.

Costs are integers (mJ, ms) so that every robot computes a bit-identical decision.
"""
from __future__ import annotations

import enum
import hashlib
import json
from dataclasses import asdict, dataclass, field
from typing import Any, Protocol, runtime_checkable


def canonical_json(obj: Any) -> str:
    """Deterministic JSON: sorted keys, no whitespace. Used for hashes and signatures."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


# ---------------------------------------------------------------- 4.1 Goal
@dataclass(frozen=True, order=True)
class Atom:
    pred: str
    args: tuple[str, ...]

    def __str__(self) -> str:
        return f"{self.pred}({', '.join(self.args)})"


@dataclass(frozen=True)
class Goal:
    atoms: tuple[Atom, ...]
    unparsed: tuple[str, ...] = ()

    def to_dict(self) -> dict:
        return {"goal": [{"pred": a.pred, "args": list(a.args)} for a in self.atoms],
                "unparsed": list(self.unparsed)}


# ---------------------------------------------------------------- 4.2 Task graph
@dataclass(frozen=True)
class Task:
    id: str
    operator: str
    args: tuple[str, ...]
    object: str
    src: str
    dst: str
    mass_kg: float
    grippers: tuple[str, ...]          # grippers able to hold the object
    payload_kg: float                  # required rated payload (mass x safety factor)


@dataclass(frozen=True)
class TaskGraph:
    tasks: tuple[Task, ...]
    edges: tuple[tuple[str, str], ...]  # (before, after)

    @property
    def hash(self) -> str:
        return hashlib.sha256(canonical_json(self.to_dict()).encode()).hexdigest()

    def to_dict(self) -> dict:
        return {"tasks": [asdict(t) for t in self.tasks], "edges": [list(e) for e in self.edges]}

    def task(self, tid: str) -> Task:
        return next(t for t in self.tasks if t.id == tid)

    def predecessors(self, tid: str) -> list[str]:
        return sorted(a for a, b in self.edges if b == tid)


# ---------------------------------------------------------------- 4.3 Bids
@dataclass(frozen=True)
class Bid:
    robot: str
    task: str
    feasible: bool
    energy_mJ: int = 0
    time_ms: int = 0
    reason: str = ""


@dataclass(frozen=True)
class Award:
    """task id -> robot name, plus the tasks nobody could take and why."""
    assignment: dict[str, str]
    unassigned: dict[str, str] = field(default_factory=dict)
    graph_hash: str = ""
    objective: dict[str, int] = field(default_factory=dict)


# ---------------------------------------------------------------- 4.4 Robot adapter
@dataclass(frozen=True)
class RobotManifest:
    name: str
    profile: str
    payload_kg: float
    grippers: tuple[str, ...]
    mobile: bool
    speed_mps: float
    mass_kg: float


@dataclass(frozen=True)
class Eligibility:
    ok: bool
    reason: str = ""


@dataclass(frozen=True)
class Estimate:
    energy_mJ: int
    time_ms: int


class SkillState(str, enum.Enum):
    IDLE = "idle"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"


@dataclass(frozen=True)
class SkillStatus:
    state: SkillState
    task: str | None = None
    phase: str = ""
    reason: str = ""


@runtime_checkable
class RobotAdapter(Protocol):
    """What a researcher implements to bring a new robot. The core never imports adapters."""

    def manifest(self) -> RobotManifest: ...
    def build(self, spec: Any, name: str, pose: tuple[float, float]) -> None: ...
    def check(self, task: Task) -> Eligibility: ...
    def estimate(self, task: Task, state: Any) -> Estimate: ...
    def start(self, task: Task, world: Any) -> None: ...
    def step(self, world: Any) -> None: ...
    def status(self) -> SkillStatus: ...
    def stop(self, world=None, reason: str = "") -> None: ...

"""Natural language -> validated Goal. LLM proposal, deterministic validation, one repair round."""
from __future__ import annotations

from dataclasses import dataclass, field

from synergia.catalogue import Catalogue
from synergia.contracts import Goal
from synergia.scene import Scene

from . import keyword
from .llm import LLMClient
from .prompt import build_messages, repair_message
from .validator import validate


@dataclass
class CompileResult:
    goal: Goal | None
    errors: list[str]
    source: str                                   # "keyword" or "<provider>:<model>"
    records: list[dict] = field(default_factory=list)   # raw LLM exchanges, for the run directory

    @property
    def ok(self) -> bool:
        return self.goal is not None


def compile_goal(text: str, scene: Scene, cat: Catalogue, llm: LLMClient | None = None,
                 repairs: int = 1) -> CompileResult:
    if llm is None:
        goal, errors = validate(keyword.parse(text, scene), scene, cat)
        return CompileResult(goal, errors, "keyword")

    system, user = build_messages(text, scene, cat)
    records: list[dict] = []
    proposal, rec = llm.complete_json(system, user)
    records.append(rec)
    goal, errors = validate(proposal, scene, cat)
    for _ in range(repairs):
        if goal is not None:
            break
        proposal, rec = llm.complete_json(system, user + "\n\n" + repair_message(proposal, errors))
        records.append(rec)
        goal, errors = validate(proposal, scene, cat)
    return CompileResult(goal, errors, f"{llm.provider.name}:{llm.provider.model}", records)

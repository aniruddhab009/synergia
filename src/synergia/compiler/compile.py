"""Natural language -> validated Goal. LLM proposal, deterministic validation, one repair round.

Safety review (for every compiler): an instruction is only carried out without asking when it was
understood completely and contains no negation. Otherwise the result says what needs the user's
confirmation, and the pipeline stops before planning until the user confirms.
"""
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
    negated: list[str] = field(default_factory=list)    # clauses that say what NOT to do
    confirm: list[str] = field(default_factory=list)    # why the user must confirm before anything runs

    @property
    def ok(self) -> bool:
        return self.goal is not None

    @property
    def needs_confirmation(self) -> bool:
        return self.ok and bool(self.confirm)


def review(result: CompileResult) -> CompileResult:
    """Fill in `confirm` (and a clearer error when only a prohibition was given)."""
    neg = result.negated
    if not result.ok:
        if neg:
            result.errors = [f"the instruction says what NOT to do ({'; '.join(repr(n) for n in neg)}). "
                             "Robots only carry out goals: say where things should end up instead."] + result.errors
        return result
    if neg:
        if result.source == "keyword":
            result.confirm.append("ignored the negative part " + "; ".join(repr(n) for n in neg)
                                  + ": prohibitions cannot be enforced, so nothing is planned for it")
        else:
            result.confirm.append("the instruction contains a negation (" + "; ".join(repr(n) for n in neg)
                                  + "): check that the goal below is really what you want")
    if result.goal.unparsed:
        result.confirm.append("not understood: " + "; ".join(repr(u) for u in result.goal.unparsed)
                              + ". Only the understood part would be carried out")
    return result


def compile_goal(text: str, scene: Scene, cat: Catalogue, llm: LLMClient | None = None,
                 repairs: int = 1) -> CompileResult:
    if llm is None:
        parsed = keyword.parse(text, scene)
        goal, errors = validate(parsed, scene, cat)
        return review(CompileResult(goal, errors, "keyword", negated=parsed.get("negated", [])))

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
    return review(CompileResult(goal, errors, f"{llm.provider.name}:{llm.provider.model}", records,
                                negated=keyword.negated_clauses(text)))

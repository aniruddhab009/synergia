"""Deterministic check of an LLM (or parser) goal proposal against the scene and catalogue.

Nothing the LLM says reaches the planner unless it passes here.
"""
from __future__ import annotations

import re

from synergia.catalogue import Catalogue
from synergia.contracts import Atom, Goal
from synergia.scene import Scene


def norm(s: str) -> str:
    return re.sub(r"[\s_\-]+", " ", s.strip().lower())


def alias_index(scene: Scene) -> dict[str, str]:
    idx = {}
    for o in scene.objects.values():
        for a in (o.name, *o.aliases):
            idx.setdefault(norm(a), o.name)
    for p in scene.places.values():
        for a in (p.name, *p.aliases):
            idx.setdefault(norm(a), p.name)
    return idx


def validate(proposal: dict | None, scene: Scene, cat: Catalogue) -> tuple[Goal | None, list[str]]:
    if not isinstance(proposal, dict):
        return None, ["reply is not a JSON object"]
    items = proposal.get("goal")
    if not isinstance(items, list):
        return None, ['missing list field "goal"']
    unparsed = tuple(str(u) for u in proposal.get("unparsed", []) if str(u).strip())
    idx = alias_index(scene)
    errors, atoms = [], set()
    for k, it in enumerate(items):
        if not isinstance(it, dict) or not isinstance(it.get("args"), list):
            errors.append(f"goal[{k}] must be {{'pred': str, 'args': [str]}}")
            continue
        pred = str(it.get("pred", ""))
        if pred not in cat.goal_predicates:
            errors.append(f"goal[{k}]: unknown predicate {pred!r}; allowed {sorted(cat.goal_predicates)}")
            continue
        sig = cat.goal_predicates[pred]
        if len(it["args"]) != len(sig):
            errors.append(f"goal[{k}]: {pred} takes {len(sig)} argument(s)")
            continue
        args = []
        for a, typ in zip(it["args"], sig):
            ent = idx.get(norm(str(a)))
            if ent is None:
                errors.append(f"goal[{k}]: {a!r} is not in the scene")
            elif typ == "object" and ent not in scene.objects:
                errors.append(f"goal[{k}]: {a!r} must be an object")
            elif typ == "place" and ent not in scene.places:
                errors.append(f"goal[{k}]: {a!r} must be a place")
            else:
                args.append(ent)
        if len(args) == len(sig):
            atoms.add(Atom(pred, tuple(args)))
    if not errors:
        errors += _contradictions(atoms, scene)
    if errors:
        return None, errors
    if not atoms:
        return None, ["nothing in the instruction maps to the catalogue"
                      + (f" (unparsed: {list(unparsed)})" if unparsed else "")]
    return Goal(tuple(sorted(atoms)), unparsed), []


def _contradictions(atoms: set[Atom], scene: Scene) -> list[str]:
    errs = []
    where: dict[str, str] = {}
    holders: dict[str, str] = {}
    for a in sorted(atoms):
        if a.pred != "at":
            continue
        o, p = a.args
        if o in where and where[o] != p:
            errs.append(f"{o} cannot be at both {where[o]} and {p}")
        where[o] = p
        if scene.places[p].kind == "slot":
            if p in holders and holders[p] != o:
                errs.append(f"slot {p} cannot hold both {holders[p]} and {o}")
            holders[p] = o
    for a in atoms:                              # "empty p" contradicts anything that must end up at p
        if a.pred == "free":
            inside = sorted(o for o, p in where.items() if p == a.args[0])
            if inside:
                errs.append(f"{a.args[0]} cannot be both empty and hold {', '.join(inside)}")
    return errs

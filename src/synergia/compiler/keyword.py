"""Keyword baseline: a rule-based parser with no LLM. Used offline, in tests, and as the
comparison baseline in the LLM evaluation. It handles simple "put X on Y", "clear Y" and
"swap A and B" instructions only.

Safety: a clause that contains a negation ("do not move the apple", "never touch the box") never
becomes a goal. It is reported in "negated" so that the caller can ask the user, instead of
executing the opposite of what was said."""
from __future__ import annotations

import re

from synergia.scene import Scene

from .validator import alias_index, norm

_CLEAR = re.compile(r"\b(clear|empty|free|vacate)\b")
_SWAP = re.compile(r"\b(swap|exchange)\b")
# words that turn a clause into a prohibition, a condition or a hold that the planner cannot express
NEGATION = re.compile(r"\b(do not|does not|don ?t|doesn ?t|dont|never|not|no longer|without|except|avoid|"
                      r"stop|cancel|undo|leave|keep|stay|unless|instead of)\b")
_SEP = re.compile(r",|;|\band then\b|\bthen\b|\band\b|\bbut\b")


def _spans(clause: str, idx: dict[str, str]) -> list[tuple[int, int, str]]:
    """(start, end, entity) for every entity mentioned, in order (longest alias wins)."""
    found, taken = [], [False] * len(clause)
    for alias in sorted(idx, key=len, reverse=True):
        for m in re.finditer(rf"(?<![a-z0-9]){re.escape(alias)}(?![a-z0-9])", clause):
            if not any(taken[m.start():m.end()]):
                taken[m.start():m.end()] = [True] * (m.end() - m.start())
                found.append((m.start(), m.end(), idx[alias]))
    return sorted(found)


def _mentions(clause: str, idx: dict[str, str]) -> list[str]:
    return [e for _, _, e in _spans(clause, idx)]


def negated_clauses(text: str) -> list[str]:
    """Clauses of the raw instruction that contain a negation (used for every compiler, LLM included)."""
    t = norm(text).replace("’", "'").replace("'", " ")
    return [c.strip() for c in _SEP.split(t) if c.strip() and NEGATION.search(c)]


def parse(text: str, scene: Scene) -> dict:
    idx = alias_index(scene)
    t = norm(text).replace("’", "'").replace("'", " ")
    goal, unparsed, pending, negated = [], [], [], []
    sw = _SWAP.search(t)
    if sw:
        seps = [m.end() for m in _SEP.finditer(t, 0, sw.start())]
        start = seps[-1] if seps else 0
        if NEGATION.search(t[start:sw.start()]):          # "do not swap a and b"
            negated.append(t[start:].strip())
            t = t[:start]
            sw = None
    if sw:
        # the swap's two operands are the first two places (or objects) after the verb
        spans = _spans(t[sw.end():], idx)
        places = [sp for sp in spans if sp[2] in scene.places][:2]
        objs = [sp for sp in spans if sp[2] in scene.objects][:2]
        used = places if len(places) == 2 else objs if len(objs) == 2 else []
        if used and used is places:
            a, b = places[0][2], places[1][2]
            for o in scene.objects.values():
                if o.at == a:
                    goal.append({"pred": "at", "args": [o.name, b]})
                elif o.at == b:
                    goal.append({"pred": "at", "args": [o.name, a]})
        elif used:
            x, y = scene.objects[objs[0][2]], scene.objects[objs[1][2]]
            goal += [{"pred": "at", "args": [x.name, y.at]}, {"pred": "at", "args": [y.name, x.at]}]
        cut = sw.end() + used[1][1] if used else sw.end()
        t = t[:sw.start()] + " , " + t[cut:]
    for clause in _SEP.split(t):
        clause = clause.strip()
        if not clause:
            continue
        if NEGATION.search(clause):              # never turn a prohibition into a goal
            negated.append(clause)
            pending = []
            continue
        ents = _mentions(clause, idx)
        objs = pending + [e for e in ents if e in scene.objects]
        places = [e for e in ents if e in scene.places]
        if _CLEAR.search(clause) and places and not [e for e in ents if e in scene.objects]:
            goal += [{"pred": "free", "args": [p]} for p in places]
            continue
        if objs and places:
            goal += [{"pred": "at", "args": [o, places[-1]]} for o in objs]
            pending = []
        elif objs:
            pending = objs                         # "put block a and block b on tray 2"
        else:
            unparsed.append(clause)
    unparsed += [f"no destination for {o}" for o in pending]
    return {"goal": goal, "unparsed": unparsed, "negated": negated}

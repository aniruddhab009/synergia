"""Prompt that asks the LLM for a goal state over the current scene's entities only."""
from __future__ import annotations

from synergia.catalogue import Catalogue
from synergia.contracts import canonical_json
from synergia.scene import Scene

SYSTEM = """You convert a user's instruction for a team of robots into a GOAL STATE.
You never plan actions and never choose robots; a planner and the robots do that.

Allowed predicates:
{predicates}

Entities in the current scene (use the id exactly):
{entities}

Reply with ONE JSON object and nothing else:
{{"goal": [{{"pred": "<predicate>", "args": ["<id>", ...]}}], "unparsed": ["<phrase>", ...]}}

Rules:
- Use only the predicates and entity ids listed above. Never invent ids.
- Describe where things must END UP, not how to move them. Leave out facts that need not change.
- A "slot" place holds one object; a "bin" holds many.
- If part of the instruction cannot be expressed with these predicates (e.g. speed, colour,
  a robot preference, an unknown object), copy that phrase into "unparsed" instead of guessing.
- Never turn a prohibition ("do not move X", "never touch Y", "leave Z where it is") into a goal:
  copy that phrase into "unparsed". The goal only lists where things must end up.
- If nothing can be expressed, return an empty "goal" list."""

EXAMPLE_USER = 'Scene example: objects cup_1 at shelf_1; places shelf_1 (slot), table_1 (slot), bin_1 (bin).\nInstruction: "move the cup to the table and empty the shelf quickly"'
EXAMPLE_REPLY = '{"goal": [{"pred": "at", "args": ["cup_1", "table_1"]}, {"pred": "free", "args": ["shelf_1"]}], "unparsed": ["quickly"]}'


def build_messages(text: str, scene: Scene, cat: Catalogue) -> tuple[str, str]:
    preds = "\n".join(f"- {n}({', '.join(args)})" for n, args in cat.goal_predicates.items())
    ents = []
    for o in sorted(scene.objects.values(), key=lambda o: o.name):
        ents.append(f"- object {o.name}: kind {o.kind}, {o.mass_kg} kg, now at {o.at}"
                    + (f"; also called {', '.join(o.aliases)}" if o.aliases else ""))
    for p in sorted(scene.places.values(), key=lambda p: p.name):
        ents.append(f"- place {p.name}: {p.kind}" + (f"; also called {', '.join(p.aliases)}" if p.aliases else ""))
    system = SYSTEM.format(predicates=preds, entities="\n".join(ents))
    system += f"\n\nExample.\n{EXAMPLE_USER}\nReply: {EXAMPLE_REPLY}"
    return system, f'Instruction: "{text}"'


def repair_message(previous: dict | None, errors: list[str]) -> str:
    shown = canonical_json(previous) if previous is not None else "(not valid JSON)"
    return ("Your previous reply was rejected.\nReply: " + shown + "\nProblems:\n- " + "\n- ".join(errors)
            + "\nReturn a corrected JSON object only.")

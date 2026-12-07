"""What a live session can be started from (plan §7.1, §7.2): the workspace library, the robots that can join
a team, the object library, and the language-model providers. Thin wrappers over `synergia.library`, the
catalogue and configs/llm.yaml.

A workspace is edited as a draft (§7.1): the client sends the workspace dict back with one edit (move, add or
remove an object) and gets the next draft, checked here; nothing is stored on the server. A draft's
`workspace` is what POST /api/session starts."""
from __future__ import annotations

import functools
import os

import yaml
from fastapi import APIRouter, HTTPException
from fastapi.concurrency import run_in_threadpool

from synergia import CONFIG_DIR

from ..schemas import (ApiError, DraftRequest, ImportRequest, ImportResult, LibraryObject, ProviderInfo,
                       RobotProfileInfo, Workspace, WorkspaceDraft)
from .session import WORKSPACE_NAME

router = APIRouter(tags=["live"], responses={422: {"model": ApiError}})


@functools.lru_cache(maxsize=1)
def _catalogue():
    from synergia.catalogue import load_catalogue
    return load_catalogue()


def _bad(code: str, field: str, message: str) -> HTTPException:
    return HTTPException(422, {"code": code, "field": field, "message": message})


def _places(raw: dict) -> list[dict]:
    from synergia.library import free_places
    from synergia.api.views import _label
    free = set(free_places(raw))
    return [{"id": n, "label": _label(p.get("aliases"), n), "kind": p.get("kind", "slot"),
             "x": float(p["pos"][0]), "y": float(p["pos"][1]), "radius": float(p.get("radius", 0.12)),
             "free": n in free} for n, p in raw["places"].items()]


def _robots(raw: dict, team: list[str] | None) -> list[dict]:
    """Where the team docks: the workspace's own robots, or R1..Rn of a chosen team in a row in front."""
    if team is None:
        robots = raw.get("robots") or {}
        return [{"id": r, "profile": robots[r]["profile"], "x": float(robots[r]["pos"][0]),
                 "y": float(robots[r]["pos"][1])} for r in sorted(robots)]
    from synergia.scene import scene_from_dict, team_layout
    docks = team_layout(scene_from_dict(raw, _catalogue()), len(team))
    return [{"id": f"R{i + 1}", "profile": p, "x": x, "y": y} for i, (p, (x, y)) in enumerate(zip(team, docks))]


def workspace_card(name: str, raw: dict) -> dict:
    from synergia.library import suggest_tasks
    robots = raw.get("robots") or {}
    return {"name": name, "title": raw.get("title") or name, "category": raw.get("category") or "Other",
            "description": raw.get("description") or "", "places": len(raw.get("places") or {}),
            "objects": len(raw.get("objects") or {}),
            "team": [{"id": r, "profile": (robots[r] or {}).get("profile", "")} for r in sorted(robots)],
            "tasks": [t for t in suggest_tasks(raw, _catalogue()) if t["source"] == "workspace"],
            "outline": {"places": _places(raw), "objects": [o["at"] for o in (raw.get("objects") or {}).values()],
                        "robots": _robots(raw, None)}}


def draft(raw: dict, team: list[str] | None, name: str | None) -> dict:
    """The set-up screen's view of a workspace: its places, which objects the team can carry, where the team
    docks, and what to watch for (§7.1)."""
    from synergia.library import can_move, display_name, layout_warnings
    cat = _catalogue()
    profiles = list(dict.fromkeys(team if team is not None else [r["profile"] for r in (raw.get("robots") or {}).values()]))
    objects = []
    for n, o in (raw.get("objects") or {}).items():
        movers, refusals = [], {}
        for p in profiles:
            ok, why = can_move(cat.robot_profiles[p], o, cat)
            if ok:
                movers.append(p)
            else:
                refusals[p] = why
        kind = cat.object_kinds.get(o["kind"])
        objects.append({"id": n, "label": display_name(n, o), "kind": o["kind"],
                        "kind_label": (kind.label if kind is not None else "") or o["kind"],
                        "mass_kg": float(o["mass"]), "at": o["at"], "movers": movers, "refusals": refusals,
                        "aliases": [str(a) for a in o.get("aliases") or []]})
    return {"workspace": raw, "name": name, "title": raw.get("title") or name or "Workspace",
            "category": raw.get("category") or "Other", "description": raw.get("description") or "",
            "places": _places(raw), "objects": objects, "robots": _robots(raw, team),
            "warnings": layout_warnings(raw), "nobody": [o["id"] for o in objects if not o["movers"]]}


def _check_team(team: list[str] | None) -> None:
    if team is None:
        return
    unknown = [p for p in team if p not in _catalogue().robot_profiles]
    if unknown:
        raise _bad("unknown_robot", "team", f"There is no robot called {unknown[0]!r}.")


@router.get("/api/workspaces", response_model=list[Workspace])
def workspaces() -> list[dict]:
    """The workspace library, grouped by category in the order the files sort."""
    from synergia.library import load_workspace, workspace_index
    return [workspace_card(w["name"], load_workspace(w["name"])) for w in workspace_index()]


@router.get("/api/robots", response_model=list[RobotProfileInfo])
def robots() -> list[dict]:
    """Every robot a team can include, in catalogue order: the real arms (the carriers are for tests)."""
    cat = _catalogue()
    return [{"profile": p.name, "label": p.label or p.name, "role": p.role, "summary": p.summary,
             "payload_kg": p.payload_kg, "carries_kg": round(p.payload_kg / cat.safety_factor, 3),
             "grippers": list(p.grippers), "speed_mps": p.speed_mps}
            for p in cat.robot_profiles.values() if p.adapter == "mobile_manipulator"]


@router.get("/api/objects", response_model=list[LibraryObject])
def objects() -> list[dict]:
    """The object library a workspace can be given (configs/library/objects.yaml), in file order."""
    from synergia.library import object_library
    kinds = _catalogue().object_kinds
    return [{"key": k, "label": o["label"], "category": o.get("category") or "Other", "kind": o["kind"],
             "kind_label": (kinds[o["kind"]].label if o["kind"] in kinds else "") or o["kind"],
             "mass_kg": float(o["mass"])} for k, o in object_library().items()]


def _draft(body: DraftRequest) -> dict:
    from synergia.library import load_workspace, workspace_problems
    from synergia.scene import scene_from_dict
    cat = _catalogue()
    _check_team(body.team)
    if isinstance(body.workspace, str):
        if not WORKSPACE_NAME.match(body.workspace):
            raise _bad("bad_request", "workspace", f"{body.workspace!r} is not a workspace name.")
        try:
            raw, name = load_workspace(body.workspace), body.workspace
        except FileNotFoundError:
            raise _bad("unknown_workspace", "workspace", f"There is no workspace called {body.workspace!r}.") from None
    else:
        raw, name = body.workspace, None
        problems = workspace_problems(raw, cat)
        if problems:
            raise _bad("bad_workspace", problems[0]["field"], problems[0]["message"])
        try:
            scene_from_dict(raw, cat)
        except ValueError as ex:
            raise _bad("bad_workspace", "workspace", str(ex)) from None
    e = body.edit
    if e is not None:
        raw = _apply(raw, e, cat)
        name = None
    return draft(raw, body.team, name)


def _apply(raw: dict, e, cat) -> dict:
    """The workspace with one edit made, or 422 `edit_refused` saying, in the screen's words, why not."""
    from synergia.library import add_library_object, display_name, move_object, object_library, remove_object
    from synergia.api.views import _label
    objs = raw.get("objects") or {}
    places = raw["places"]

    def refuse(message: str) -> HTTPException:
        return _bad("edit_refused", "edit", message)

    def place_name(n: str) -> str:
        return _label(places[n].get("aliases"), n)

    if e.op != "add" and e.object not in objs:
        raise refuse(f"There is no object called {e.object!r}.")
    if e.op != "remove":
        if e.place not in places:
            raise refuse(f"There is no place called {e.place!r}.")
        held = [n for n, o in objs.items() if o["at"] == e.place and n != e.object]
        if held and places[e.place].get("kind", "slot") == "slot":
            raise refuse(f"{place_name(e.place).capitalize()} already holds {display_name(held[0], objs[held[0]])}: "
                         f"a slot holds one object.")
    try:
        if e.op == "add":
            if e.item not in object_library():
                raise refuse(f"There is no library object called {e.item!r}.")
            return add_library_object(raw, e.item, e.place, cat)[0]
        if e.op == "remove":
            return remove_object(raw, e.object)
        return move_object(raw, e.object, e.place, cat)
    except ValueError as ex:                          # the scene checker's last word
        raise refuse(str(ex)) from None


@router.post("/api/workspaces/draft", response_model=WorkspaceDraft)
async def workspace_draft(body: DraftRequest) -> dict:
    """A workspace to edit before starting it (§7.1): a library one by name, or the previous draft's
    `workspace` with one edit. Answers 422 `edit_refused` when the edit does not fit (a full slot, say)."""
    return await run_in_threadpool(_draft, body)


def _import(body: ImportRequest) -> dict:
    from synergia.library import read_workspace_yaml
    _check_team(body.team)
    raw, problems, _ = read_workspace_yaml(body.text, _catalogue())
    if raw is None:
        return {"draft": None, "problems": problems}
    return {"draft": draft(raw, body.team, None), "problems": []}


@router.post("/api/workspaces/import", response_model=ImportResult)
async def workspace_import(body: ImportRequest) -> dict:
    """A workspace file (YAML, as in configs/scenes): a draft to edit and start, or its problems, each with the
    field (or YAML line) to fix. The file is never stored."""
    return await run_in_threadpool(_import, body)


@router.get("/api/providers", response_model=list[ProviderInfo])
def providers() -> list[dict]:
    """The language-model providers. The keyword parser needs none and is always available."""
    from synergia.compiler.llm import load_dotenv
    load_dotenv()
    cfg = yaml.safe_load((CONFIG_DIR / "llm.yaml").read_text(encoding="utf-8")) or {}
    out = []
    for name, p in (cfg.get("providers") or {}).items():
        model = p.get("model") or ""
        out.append({"name": name, "model": model, "ready": bool(model) and bool(os.environ.get(p.get("key_env", "")))})
    return out

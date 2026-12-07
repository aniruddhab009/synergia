"""What a live session can be started from (plan §7.1, §7.2): the workspace library, the robots that can join
a team, and the language-model providers. Thin wrappers over `synergia.library`, the catalogue and
configs/llm.yaml. Read-only."""
from __future__ import annotations

import functools
import os

import yaml
from fastapi import APIRouter

from synergia import CONFIG_DIR

from ..schemas import ApiError, ProviderInfo, RobotProfileInfo, Workspace

router = APIRouter(tags=["live"], responses={422: {"model": ApiError}})


@functools.lru_cache(maxsize=1)
def _catalogue():
    from synergia.catalogue import load_catalogue
    return load_catalogue()


def workspace_card(name: str, raw: dict) -> dict:
    from synergia.library import suggest_tasks
    robots = raw.get("robots") or {}
    return {"name": name, "title": raw.get("title") or name, "category": raw.get("category") or "Other",
            "description": raw.get("description") or "", "places": len(raw.get("places") or {}),
            "objects": len(raw.get("objects") or {}),
            "team": [{"id": r, "profile": (robots[r] or {}).get("profile", "")} for r in sorted(robots)],
            "tasks": [t for t in suggest_tasks(raw, _catalogue()) if t["source"] == "workspace"]}


@router.get("/api/workspaces", response_model=list[Workspace])
def workspaces() -> list[dict]:
    """The workspace library, grouped by category in the order the files sort."""
    from synergia.library import load_workspace, workspace_index
    return [workspace_card(w["name"], load_workspace(w["name"])) for w in workspace_index()]


@router.get("/api/robots", response_model=list[RobotProfileInfo])
def robots() -> list[dict]:
    """Every robot a team can include, in catalogue order: the real arms (the carriers are for tests)."""
    return [{"profile": p.name, "label": p.label or p.name, "role": p.role, "summary": p.summary,
             "payload_kg": p.payload_kg, "grippers": list(p.grippers), "speed_mps": p.speed_mps}
            for p in _catalogue().robot_profiles.values() if p.adapter == "mobile_manipulator"]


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

"""Run directory (implementation plan §4.5). Everything needed to audit or replay a run."""
from __future__ import annotations

import datetime as _dt
import json
from pathlib import Path
from typing import Any

from synergia import REPO_ROOT


def _default(o: Any):
    if hasattr(o, "to_dict"):
        return o.to_dict()
    if hasattr(o, "__dict__"):
        return o.__dict__
    if hasattr(o, "tolist"):
        return o.tolist()
    return str(o)


class RunDir:
    def __init__(self, scene_name: str, tag: str = "", root: Path | None = None):
        stamp = _dt.datetime.now(_dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        name = f"{stamp}_{scene_name}" + (f"_{tag}" if tag else "")
        self.path = (root or REPO_ROOT / "runs") / name
        self.path.mkdir(parents=True, exist_ok=False)

    def write(self, rel: str, obj: Any) -> Path:
        p = self.path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(obj, indent=2, default=_default, sort_keys=True), encoding="utf-8")
        return p

    def append(self, rel: str, obj: Any) -> None:
        p = self.path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open("a", encoding="utf-8") as f:
            f.write(json.dumps(obj, default=_default, sort_keys=True) + "\n")

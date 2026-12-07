"""Run directory (implementation plan §4.5). Everything needed to audit or replay a run."""
from __future__ import annotations

import datetime as _dt
import json
import os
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
        # microseconds, plus a counter if two runs still collide; creation stays exclusive
        stamp = _dt.datetime.now(_dt.timezone.utc).strftime("%Y%m%dT%H%M%S_%fZ")
        base = (root or REPO_ROOT / "runs") / (f"{stamp}_{scene_name}" + (f"_{tag}" if tag else ""))
        base.parent.mkdir(parents=True, exist_ok=True)
        for i in range(1000):
            self.path = base if i == 0 else base.with_name(f"{base.name}_{i}")
            try:
                self.path.mkdir(exist_ok=False)
                break
            except FileExistsError:
                continue
        else:
            raise FileExistsError(f"could not create a unique run directory for {base}")

    def write(self, rel: str, obj: Any) -> Path:
        p = self.path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(obj, indent=2, default=_default, sort_keys=True), encoding="utf-8")
        return p

    def write_bytes(self, rel: str, data: bytes) -> Path:
        """Exact bytes, for example the canonical task graph whose sha256 the robots signed."""
        p = self.path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        return p

    def write_atomic(self, rel: str, obj: Any) -> Path:
        """Like write(), but a reader only ever sees the old file or the complete new one: the JSON goes
        to a temporary file, which is synced to disk and then renamed over the target."""
        p = self.path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(p.name + ".tmp")
        with tmp.open("w", encoding="utf-8") as f:
            f.write(json.dumps(obj, indent=2, default=_default, sort_keys=True))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, p)
        return p

    def append(self, rel: str, obj: Any) -> None:
        p = self.path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open("a", encoding="utf-8") as f:
            f.write(json.dumps(obj, default=_default, sort_keys=True) + "\n")

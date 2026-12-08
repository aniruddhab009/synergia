"""The live page's e2e fixture (UI revamp plan §11.4: e2e never runs a live simulation): a real session on
uc2_ex2, captured once through the API after one mission, as the page reads it (GET /api/session,
/api/session/view and /api/session/workspace). The e2e serves these to the page in place of a running simulator.

    python scripts/make_live_fixture.py           # writes web/e2e/fixtures/live_session.json
"""
import json
import sys
import tempfile
import time
from pathlib import Path

from fastapi.testclient import TestClient

from synergia.api import create_app

OUT = Path(__file__).resolve().parents[1] / "web" / "e2e" / "fixtures" / "live_session.json"


def main() -> int:
    with tempfile.TemporaryDirectory() as runs, \
            TestClient(create_app(api_only=True, runs_dir=Path(runs), live_realtime=False)) as c:
        r = c.post("/api/session", json={"workspace": "uc2_ex2", "speed": 1, "stage_pause_s": 0})
        assert r.status_code == 201, r.json()
        r = c.post("/api/missions", json={"text": "put box b on station 3"}, headers={"Idempotency-Key": "fx-1"})
        assert r.status_code == 202, r.json()
        for _ in range(600):
            s = c.get("/api/session").json()
            if not s["busy"] and s["history"] and s["status"] == "idle":
                break
            time.sleep(0.5)
        else:
            raise SystemExit("the mission did not finish")
        view = c.get("/api/session/view").json()
        workspace = c.get("/api/session/workspace").json()
        c.delete("/api/session")
    s["run_id"], s["last_seq"] = None, 0           # the page joins between missions
    for h in s["history"]:
        h["run_id"] = None                         # the recording is not part of the fixture
    OUT.write_text(json.dumps({"session": s, "view": view, "workspace": workspace}, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    print(f"wrote {OUT} ({OUT.stat().st_size // 1024} kB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())

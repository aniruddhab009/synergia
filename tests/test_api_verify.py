"""Verification over the API (UI revamp plan v2.1 §9.3, Phase 4A): the stored files served byte for byte, and
`POST /api/verify` running Python's checks over exactly the bytes sent, edited or not."""
import base64
import json
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from synergia.api import create_app  # noqa: E402
from synergia.api.schemas import BUNDLE_B64_MAX  # noqa: E402
from synergia.runs import BUNDLE_FILES, read_bundle, verify_run  # noqa: E402

RUNS = Path(__file__).resolve().parent / "fixtures" / "runs"
INDEX = json.loads((RUNS / "index.json").read_text(encoding="utf-8"))
WITH_LEDGER = sorted(r for r in INDEX if (RUNS / r / "ledger.json").exists())


@pytest.fixture(scope="module")
def client():
    return TestClient(create_app(replay_only=True, api_only=True, runs_dir=RUNS))


def sent(files: dict[str, bytes]) -> dict:
    return {"files": {n: base64.b64encode(b).decode() for n, b in files.items()}}


@pytest.mark.parametrize("rid", sorted(INDEX))
def test_stored_files_are_served_byte_for_byte(client, rid):
    for name in BUNDLE_FILES:
        r = client.get(f"/api/runs/{rid}/files/{name}")
        f = RUNS / rid / name
        if f.is_file():
            assert r.status_code == 200 and r.content == f.read_bytes()
        else:
            assert r.status_code == 404 and r.json()["code"] == "no_file"


def test_only_the_verification_files_are_served(client):
    assert client.get("/api/runs/uc2_ex2_success/files/run.json").status_code == 422
    assert client.get("/api/runs/uc2_ex2_success/files/..%2Findex.json").status_code in (404, 422)
    assert client.get("/api/runs/nope/files/ledger.json").json()["code"] == "run_not_found"


@pytest.mark.parametrize("rid", WITH_LEDGER)
def test_post_verify_on_the_stored_bytes_equals_the_runs_own_check(client, rid):
    """The same bytes give the same answer, line for line, as `GET /verify` and `synergia verify`."""
    got = client.post("/api/verify", json=sent(read_bundle(RUNS / rid)))
    assert got.status_code == 200
    assert got.json() == client.get(f"/api/runs/{rid}/verify").json()
    assert got.json()["verdict"] == INDEX[rid]["verify"]
    assert got.json()["lines"] == verify_run(RUNS / rid)[1]


def test_the_three_verdicts_are_split(client):
    v = client.get("/api/runs/uc2_ex2_success/verify").json()
    assert (v["records"], v["award"]) == ("verified", "recomputed")
    assert [p["part"] for p in v["parts"]] == ["graph", "ledger", "messages"]
    assert [a["status"] for a in v["awards"]] == ["pass", "pass"]
    # a missing message log is unavailable, not passed (Python's overall verdict stays as `synergia verify`'s)
    v = client.get("/api/runs/missing_messages/verify").json()
    assert (v["verdict"], v["records"]) == ("verified", "incomplete")
    assert next(p for p in v["parts"] if p["part"] == "messages")["status"] == "unavailable"
    # an edited award breaks the signed records and is not the allocator's result
    v = client.get("/api/runs/tampered_award/verify").json()
    assert (v["records"], v["award"]) == ("not_verified", "differs")
    assert "t1: recorded R1, allocator R2" in v["awards"][0]["line"]
    # an edited graph breaks the records; the awards still re-derive from the signed bids
    v = client.get("/api/runs/tampered_graph_old_hash/verify").json()
    assert (v["records"], v["award"]) == ("not_verified", "recomputed")
    v = client.get("/api/runs/cancelled/verify").json()
    assert (v["verdict"], v["records"], v["award"]) == ("no_ledger", "no_ledger", "no_ledger")


def test_an_edited_copy_is_checked_as_sent_and_the_run_is_untouched(client):
    """The tamper demonstration: one award edited in memory, the rest of the bytes as stored."""
    files = read_bundle(RUNS / "uc2_ex2_success")
    before = {n: b for n, b in files.items()}
    ledger = json.loads(files["ledger.json"])
    ledger["blocks"][0]["award"]["t1"] = "R1"
    files["ledger.json"] = json.dumps(ledger, indent=2, sort_keys=True).encode()
    v = client.post("/api/verify", json=sent(files)).json()
    assert (v["verdict"], v["records"], v["award"]) == ("not_verified", "not_verified", "differs")
    assert "award was altered" in " ".join(v["lines"])
    assert read_bundle(RUNS / "uc2_ex2_success") == before
    assert client.get("/api/runs/uc2_ex2_success/verify").json()["verdict"] == "verified"


def test_a_file_left_out_is_checked_as_missing(client):
    files = read_bundle(RUNS / "uc2_ex2_success")
    del files["messages.jsonl"]
    v = client.post("/api/verify", json=sent(files)).json()
    assert v["records"] == "incomplete"
    assert client.post("/api/verify", json={"files": {}}).json()["verdict"] == "no_ledger"


def test_malformed_bundles_are_refused_in_plain_words(client):
    r = client.post("/api/verify", json={"files": {"ledger.json": "not base64!"}})
    assert r.status_code == 422 and r.json()["field"] == "files.ledger.json"
    assert client.post("/api/verify", json={"files": {"run.json": ""}}).status_code == 422
    assert client.post("/api/verify", json={"files": {"ledger.json": "A" * (BUNDLE_B64_MAX + 4)}}).status_code == 422
    # readable bytes that are not a ledger: a failed check, not a crash
    v = client.post("/api/verify", json=sent({"ledger.json": b"{"})).json()
    assert v["verdict"] == "not_verified" and v["records"] == "not_verified"

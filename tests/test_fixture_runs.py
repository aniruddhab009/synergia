"""The committed run fixtures (tests/fixtures/runs/, made by scripts/make_fixture_runs.py) and the
canonical-byte fixtures (tests/fixtures/canonical/, written by this module), which the browser's
verifier will be tested against too (UI revamp plan §9.3).

The canonical-byte files hold, for every fixture with a ledger or messages, the exact bytes Python hashes
or signs: each message payload, the task graph, and each ledger block's award-hash input and block-hash
input. Regenerate them after changing the fixtures with

    SYNERGIA_REGEN_FIXTURES=1 pytest tests/test_fixture_runs.py
"""
import hashlib
import json
import os
from dataclasses import asdict
from pathlib import Path

import pytest

from synergia.bus import Envelope
from synergia.contracts import canonical_json
from synergia.ledger import Block
from synergia.runs import read_events, read_frames, recording_info, verify_run

FIX = Path(__file__).parent / "fixtures"
RUNS = FIX / "runs"
CANON = FIX / "canonical"
INDEX = json.loads((RUNS / "index.json").read_text(encoding="utf-8"))
REGEN = os.environ.get("SYNERGIA_REGEN_FIXTURES") == "1"


def _jsonl(p: Path) -> list[dict]:
    return [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()] if p.exists() else []


def _has_float(o) -> bool:
    if isinstance(o, float):
        return True
    if isinstance(o, dict):
        return any(_has_float(v) for v in o.values())
    if isinstance(o, list):
        return any(_has_float(v) for v in o)
    return False


def _entry(b: bytes) -> dict:
    return {"hex": b.hex(), "sha256": hashlib.sha256(b).hexdigest()}


def canonical_bytes(run: Path) -> dict | None:
    """What Python hashes and signs for this run, rebuilt from its parsed files."""
    tg = json.loads((run / "taskgraph.json").read_text(encoding="utf-8")) if (run / "taskgraph.json").exists() else None
    ledger = json.loads((run / "ledger.json").read_text(encoding="utf-8")) if (run / "ledger.json").exists() else None
    msgs = _jsonl(run / "messages.jsonl")
    if tg is None and ledger is None and not msgs:
        return None
    out: dict = {"fixture": run.name}
    if tg is not None:
        g = canonical_json({"tasks": tg["tasks"], "edges": tg["edges"]}).encode()
        out["graph"] = _entry(g) | {"floats": _has_float(tg["tasks"])}
    out["messages"] = []
    for i, m in enumerate(msgs):
        raw = Envelope(m["type"], m["round"], m["sender"], m["graph_hash"], m["body"]).payload()
        out["messages"].append({"i": i, "type": m["type"], "round": m["round"], "sender": m["sender"],
                                "floats": _has_float(m["body"])} | _entry(raw))
    out["blocks"] = []
    for b in (ledger or {}).get("blocks", []):
        blk = Block.from_dict(b)
        award_input = canonical_json({"round": blk.round, "assignment": blk.award}).encode()
        block_input = canonical_json(asdict(blk)).encode()
        out["blocks"].append({"index": blk.index, "award_input": _entry(award_input),
                              "block_input": _entry(block_input)})
    return out


def test_index_lists_exactly_the_fixtures():
    # hidden folders are not runs: `synergia serve` caches exported 3D scenes in <runs>/.cache (plan §3.3)
    dirs = sorted(p.name for p in RUNS.iterdir() if p.is_dir() and not p.name.startswith("."))
    assert dirs == sorted(INDEX)


@pytest.mark.parametrize("name", sorted(INDEX))
def test_fixture_matches_its_index_entry(name):
    spec, run = INDEX[name], RUNS / name
    info = recording_info(run)
    assert info.state == spec["recording"]
    res = json.loads((run / "result.json").read_text(encoding="utf-8")) if info.has_result else None
    assert (res or {}).get("status") == spec["status"]
    assert (res or {}).get("cause") == spec["cause"]
    ok, lines = verify_run(run)
    verdict = "verified" if ok else ("no_ledger" if not (run / "ledger.json").exists() else "not_verified")
    assert verdict == spec["verify"], lines
    assert info.has_frames == spec["frames"]
    if spec["recording"] == "legacy":
        assert not (run / "events.ndjson").exists() and "recorder_version" not in info.run
        assert all("payload_hex" not in m for m in _jsonl(run / "messages.jsonl"))


@pytest.mark.parametrize("name", sorted(INDEX))
def test_fixtures_hold_no_machine_specific_paths(name):
    for p in (RUNS / name).rglob("*"):
        if p.is_file() and p.suffix in (".json", ".jsonl", ".ndjson", ".txt"):
            text = p.read_text(encoding="utf-8", errors="replace")
            assert "/Users/" not in text and "/home/" not in text and "C:\\" not in text, p


def test_the_interrupted_fixture_reads_through_its_last_whole_record():
    run = RUNS / "interrupted"
    ev = read_events(run)
    assert ev.damaged and not ev.ended and ev.last_seq == len(ev.records) > 0
    assert {"bidding", "message", "commit"} <= {r["kind"] for r in ev.records}
    _, frames = read_frames(run)
    raw = (run / "frames.bin").stat().st_size
    assert frames and len(frames) < raw / 1000 and [f.frame_no for f in frames] == list(range(len(frames)))


def test_legacy_rejections_keep_their_messages():
    assert json.loads((RUNS / "legacy_no_robot" / "result.json").read_text())["message"].startswith("no robot can do it:")
    assert json.loads((RUNS / "legacy_rejected_instruction" / "result.json").read_text())["message"].startswith(
        "goal not understood:")


def test_uc2_ex2_fixture_is_the_award_inspector_case():
    rounds = _jsonl(RUNS / "uc2_ex2_success" / "rounds.jsonl")
    assert len(rounds) >= 2 and len(json.loads((RUNS / "uc2_ex2_success" / "team.json").read_text())) == 3
    assert any(not b["feasible"] for b in rounds[0]["bids"])            # an excluded robot with a reason


@pytest.mark.parametrize("name", sorted(INDEX))
def test_canonical_bytes_fixture(name):
    data = canonical_bytes(RUNS / name)
    path = CANON / f"{name}.json"
    if data is None:
        assert not path.exists()
        return
    text = json.dumps(data, indent=1, sort_keys=True) + "\n"
    if REGEN:
        CANON.mkdir(exist_ok=True)
        path.write_text(text, encoding="utf-8")
    assert path.exists(), f"missing {path}: run SYNERGIA_REGEN_FIXTURES=1 pytest {__file__}"
    assert path.read_text(encoding="utf-8") == text
    # the bytes are what was signed and hashed
    msgs = _jsonl(RUNS / name / "messages.jsonl")
    for m, c in zip(msgs, data["messages"]):
        if "payload_hex" in m and name != "tampered_payload_hex":
            assert m["payload_hex"] == c["hex"]
    if name == "tampered_payload_hex":
        assert any(m["payload_hex"] != c["hex"] for m, c in zip(msgs, data["messages"]))
    run = json.loads((RUNS / name / "run.json").read_text())
    if "graph" in data and not name.startswith("tampered_graph"):
        tg = json.loads((RUNS / name / "taskgraph.json").read_text())
        assert data["graph"]["sha256"] == tg["hash"]
        if (RUNS / name / "taskgraph.canonical.json").exists():
            assert (RUNS / name / "taskgraph.canonical.json").read_bytes().hex() == data["graph"]["hex"]
            assert run["graph_hash"] == tg["hash"]
    ledger = json.loads((RUNS / name / "ledger.json").read_text()) if (RUNS / name / "ledger.json").exists() else {}
    for b, c in zip(ledger.get("blocks", []), data["blocks"]):
        if name != "tampered_award":                    # its award was edited after the hashes were made
            assert c["block_input"]["sha256"] == b["hash"] and c["award_input"]["sha256"] == b["award_hash"]
    if name == "tampered_award":
        assert data["blocks"][0]["award_input"]["sha256"] != ledger["blocks"][0]["award_hash"]


def test_no_stray_canonical_files():
    if CANON.exists():
        assert {p.stem for p in CANON.glob("*.json")} <= set(INDEX)

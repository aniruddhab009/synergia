"""Recorded runs over the API (UI revamp plan v2.1, Phase 1): the list, each run's view, the event log, the
pose frames and verification, checked against every committed fixture run and its expectations in index.json."""
import json
import re
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from synergia.api import create_app  # noqa: E402
from synergia.api.schemas import RunView  # noqa: E402
from synergia.api.views import outcome  # noqa: E402

RUNS = Path(__file__).resolve().parent / "fixtures" / "runs"
INDEX = json.loads((RUNS / "index.json").read_text(encoding="utf-8"))

# §6.4: the outcome each fixture must show (kind, title)
EXPECTED = {
    "uc2_ex2_success": ("success", "Goal reached"),
    "needs_confirmation": ("needs_confirmation", "Needs your confirmation"),
    "failed_timeout": ("failed", "Execution failed"),
    "unplannable": ("infeasible", "No plan reaches this goal"),
    "no_eligible_robot": ("infeasible", "No robot in this team can do it"),
    "partly_unassignable": ("partial", "Partly done"),
    "instruction_rejected": ("not_started", "Instruction not accepted"),
    "provider_failure": ("infra", "The language model could not be reached"),
    "internal_error": ("infra", "System error"),
    "cancelled": ("cancelled", "Cancelled"),
    "interrupted": ("unknown", "Outcome unknown"),
    "tampered_award": ("success", "Goal reached"),
    "tampered_graph_old_hash": ("success", "Goal reached"),
    "tampered_payload_hex": ("success", "Goal reached"),
    "missing_messages": ("success", "Goal reached"),
    "legacy_success": ("success", "Goal reached"),
    "legacy_no_robot": ("infeasible", "No robot in this team can do it"),
    "legacy_rejected_instruction": ("rejected", "Rejected: cause not recorded"),
    "compare_seed3": ("success", "Goal reached"),
    "compare_seed11": ("success", "Goal reached"),
    "compare_seed11_short": ("success", "Goal reached"),
}


@pytest.fixture(scope="module")
def client():
    return TestClient(create_app(api_only=True, runs_dir=RUNS))


def test_every_fixture_has_an_expected_outcome():
    assert set(EXPECTED) == set(INDEX)


def test_the_list_has_every_run_with_its_outcome_and_recording_state(client):
    rows = {r["id"]: r for r in client.get("/api/runs").json()}
    assert set(rows) == set(INDEX)
    for rid, want in INDEX.items():
        row = rows[rid]
        assert (row["outcome"]["kind"], row["outcome"]["title"]) == EXPECTED[rid], rid
        assert row["recording"]["state"] == want["recording"], rid
        assert row["status"] == want["status"], rid
        assert row["recording"]["has_frames"] == bool(want.get("frames")), rid


def test_an_empty_or_missing_runs_folder_lists_nothing(tmp_path):
    assert TestClient(create_app(api_only=True, runs_dir=tmp_path / "none")).get("/api/runs").json() == []


@pytest.mark.parametrize("rid", sorted(INDEX))
def test_every_run_view_validates_and_keeps_both_axes_apart(client, rid):
    r = client.get(f"/api/runs/{rid}")
    assert r.status_code == 200
    view = RunView.model_validate(r.json())
    assert (view.outcome.kind, view.outcome.title) == EXPECTED[rid]
    assert view.recording.state == INDEX[rid]["recording"]
    # a complete recording can hold a failed mission; an incomplete one never claims an outcome
    if view.recording.state == "incomplete":
        assert view.outcome.kind == "unknown"


def test_legacy_rejections_are_never_guessed():
    assert outcome({"status": "REJECTED", "message": "no robot can do it: t1: ..."}, "legacy")["cause"] == \
        "no_eligible_robot"
    other = outcome({"status": "REJECTED", "message": "goal not understood: x"}, "legacy")
    assert other["kind"] == "rejected" and other["reason"] == "goal not understood: x"


def test_nothing_moved_is_said_only_where_nothing_started(client):
    moved = {rid: client.get(f"/api/runs/{rid}").json()["outcome"]["nothing_moved"] for rid in INDEX}
    assert {r for r, v in moved.items() if v} == {"instruction_rejected", "provider_failure", "needs_confirmation"}


def test_the_award_inspector_view_of_uc2_ex2(client):
    """The three questions of §7.6, with the record behind every claim."""
    v = client.get("/api/runs/uc2_ex2_success").json()
    r1, r2 = v["rounds"]
    # who got it and why: whole-round assignments ranked the robots' way, the first separating criterion
    assert r1["assignment"] == {"t1": "R2", "t2": "R3"} and r1["award_matches_top"]
    assert r1["deciding"] == {"criterion": "energy", "committed": 97.229, "runner_up": 117.608}
    assert r1["runner_up"]["assignment"] == {"t1": "R3", "t2": "R2"}
    excluded = [b for b in r1["bids"] if not b["feasible"]]
    assert {b["robot"] for b in excluded} == {"R1"} and all(b["reason"].startswith("payload") for b in excluded)
    assert {(b["robot"], b["seq"]) for b in r1["bids"]} == {("R1", 43), ("R2", 41), ("R3", 45)}
    # what the peers agreed to: the signed block and every ENDORSE record
    c = r1["commit"]
    assert (c["seq"], c["index"], c["same"], c["of"]) == (54, 0, 3, 3) and c["prev"] == "0" * 64
    assert c["endorse_seqs"] == {"R1": 49, "R2": 51, "R3": 47}
    assert r1["t"] == 0.0 and r2["t"] == pytest.approx(18.6)
    # did the physical action achieve the goal: the outcome event and the evaluator's reason
    done = next(e for e in v["task_events"] if e["task"] == "t1" and e["event"] == "done")
    assert (done["t"], done["seq"], done["robot"]) == (18.58, 66, "R2")
    assert v["verdict"]["goal_of"]["box_b"] == "at(box_b, station_2)"
    assert v["verdict"]["distance_cm"]["at(box_b, station_2)"] == 1.5 and v["verdict"]["seq"] == 97
    # counts per t equal the record (§5.4)
    assert sum(sum(x.values()) for x in v["message_ticks"].values()) == v["metrics"]["messages"] == 17
    assert v["workspace_title"] == "Mixed team: block, box and cylinder"
    # geometry for the 2D plan view, in metres (§7.9)
    assert v["places"]["station_2"]["radius"] == 0.12
    assert (v["objects"]["box_b"]["shape"], v["objects"]["box_b"]["size"]) == ("box", [0.035, 0.035, 0.045])
    assert v["objects"]["cyl_c"]["shape"] == "cylinder"


def test_an_interrupted_run_rebuilds_its_rounds_from_the_log(client):
    """No rounds.jsonl or ledger.json yet: the commit record and the BID_SETs carry the round (§6.1)."""
    v = client.get("/api/runs/interrupted").json()
    (r1,) = v["rounds"]
    assert r1["assignment"] == {"t1": "R2", "t2": "R3"} and r1["commit"]["seq"] == 54
    assert r1["commit"]["endorse_seqs"] == {"R1": 49, "R2": 51, "R3": 47}
    assert {(b["robot"], b["seq"]) for b in r1["bids"]} == {("R1", 43), ("R2", 41), ("R3", 45)}
    assert r1["deciding"]["criterion"] == "energy" and r1["award_matches_top"]


def test_a_legacy_run_has_its_story_but_no_seqs(client):
    v = client.get("/api/runs/legacy_success").json()
    assert len(v["rounds"]) == 2 and v["rounds"][0]["commit"]["seq"] is None
    assert all(b["seq"] is None for b in v["rounds"][0]["bids"])
    assert len(v["task_events"]) == 6 and v["message_ticks"] == {}


def test_the_task_graph_is_class_based_dot(client):
    dot = client.get("/api/runs/uc2_ex2_success").json()["dag_dot"]
    assert dot.startswith("digraph") and 'class="task t1"' in dot and 'class="dep t1 t3"' in dot
    assert not re.search(r"#[0-9a-fA-F]{6}", dot)              # theme-neutral: the browser styles by class


def test_each_round_has_a_class_based_allocation_graph(client):
    rounds = client.get("/api/runs/uc2_ex2_success").json()["rounds"]
    final = rounds[-1]
    dot = final["allocation_dot"]
    assert dot.startswith("digraph") and not re.search(r"#[0-9a-fA-F]{6}", dot)
    # every participant is a robot node, every bid an edge, the award marked `won` on its edge and its task
    for r in final["participants"]:
        assert f'id="robot-{r}", class="robot {r}"' in dot
    feasible = [b for b in final["bids"] if b["feasible"]]
    assert dot.count('class="bid ') == len(feasible) > 0
    for task, robot in final["assignment"].items():
        assert f'id="bid-{robot}-{task}", class="bid {robot} {task} won"' in dot
        assert f'class="task {task} awarded {robot}"' in dot
    assert dot.count(" won\"") == len(final["assignment"])


def test_a_round_without_bids_has_no_allocation_graph(client):
    for rid in sorted(INDEX):
        for rd in client.get(f"/api/runs/{rid}").json()["rounds"]:
            assert (rd["allocation_dot"] is None) == (not rd["bids"]), (rid, rd["round"])


def test_events_page_from_since_and_through_a_torn_line(client):
    page = client.get("/api/runs/uc2_ex2_success/events", params={"since": 90}).json()
    assert [r["seq"] for r in page["records"]] == list(range(91, 98))
    assert page["last_seq"] == 97 and page["ended"] and not page["damaged"]
    torn = client.get("/api/runs/interrupted/events").json()
    assert torn["damaged"] and not torn["ended"]
    assert [r["seq"] for r in torn["records"]] == list(range(1, torn["last_seq"] + 1))
    assert client.get("/api/runs/legacy_success/events").json() == {"records": [], "last_seq": 0, "ended": False,
                                                                    "damaged": False}


@pytest.mark.parametrize("rid", sorted(INDEX))
def test_verify_agrees_with_the_fixture_index(client, rid):
    assert client.get(f"/api/runs/{rid}/verify").json()["verdict"] == INDEX[rid]["verify"]


def test_frames_are_served_as_stored(client):
    r = client.get("/api/runs/uc2_ex2_success/frames")
    assert r.status_code == 200 and r.headers["x-frames-encoding"] == "gzip"
    assert r.content == (RUNS / "uc2_ex2_success" / "frames.bin.gz").read_bytes()
    assert client.get("/api/runs/interrupted/frames").headers["x-frames-encoding"] == "raw"
    assert client.get("/api/runs/uc2_ex2_success/manifest").json()["format"] == "SYNP"
    missing = client.get("/api/runs/legacy_success/frames")
    assert missing.status_code == 404 and missing.json()["code"] == "no_frames"


@pytest.mark.parametrize("bad", ["nope", ".hidden", "a b", "..%2Findex.json", "index.json"])
def test_only_runs_inside_the_folder_are_served(client, bad):
    r = client.get(f"/api/runs/{bad}")
    assert r.status_code == 404 and set(r.json()) >= {"code", "message"}

"""Run comparison over the API (UI revamp plan v2.1 §10, Phase 4D): the admission check decides whether two runs
make a controlled comparison, a repeat or an exploratory one, and names what stops it; the table compares what
can be compared, and says that two runs are an illustration, not evidence."""
import json
import shutil
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from synergia.api import create_app  # noqa: E402
from synergia.api.compare import FIELDS, first_award_difference  # noqa: E402
from synergia.runs import read_events  # noqa: E402

RUNS = Path(__file__).parent / "fixtures" / "runs"


@pytest.fixture(scope="module")
def client():
    return TestClient(create_app(api_only=True, runs_dir=RUNS, replay_only=True))


def get(c, a, b, intervention=None):
    q = f"/api/compare?a={a}&b={b}" + (f"&intervention={intervention}" if intervention else "")
    r = c.get(q)
    assert r.status_code == 200, r.json()
    return r.json()


def status(cmp, field):
    return next(r["status"] for r in cmp["admission"] if r["field"] == field)


def test_the_matched_pair_is_a_controlled_comparison_of_its_one_declared_change(client):
    cmp = get(client, "compare_seed3", "compare_seed11", "shuffle_seed")
    assert cmp["kind"] == "controlled" and cmp["mismatched"] == []
    assert [r["field"] for r in cmp["admission"]] == FIELDS
    assert status(cmp, "shuffle_seed") == "intervention"
    assert all(r["status"] == "same" for r in cmp["admission"] if r["field"] != "shuffle_seed")
    assert "3 → 11" in cmp["reason"]
    assert cmp["note"] == "2 runs: illustration, not evidence"
    # the shuffle reorders delivery only: every award is the same, and the table says how many were compared
    assert cmp["first_award_difference"] is None and cmp["awards_compared"] == 3
    assert cmp["both_succeeded"] is True
    for side in ("a", "b"):
        f = cmp[side]
        assert (f["goal_atoms_met"], f["goal_atoms"], f["rounds"]) == (3, 3, 2)
        assert sum(f["messages"].values()) == 17 and set(f["message_bytes"]) == set(f["messages"])
        assert f["predicted_energy_J"] == 141.46 and f["measured_work_J"] == round(60.3 + 55.06 + 16.38, 2)


def test_without_a_declared_intervention_a_difference_makes_it_exploratory(client):
    cmp = get(client, "compare_seed3", "compare_seed11")
    assert cmp["kind"] == "exploratory" and cmp["mismatched"] == ["shuffle_seed"]
    assert cmp["reason"].startswith("No intervention declared.") and "Message shuffle seed differs." in cmp["reason"]


def test_the_mismatched_pair_names_the_conflicting_field(client):
    cmp = get(client, "compare_seed3", "compare_seed11_short", "shuffle_seed")
    assert cmp["kind"] == "exploratory" and cmp["mismatched"] == ["max_sim_s"]
    assert status(cmp, "max_sim_s") == "differs" and status(cmp, "shuffle_seed") == "intervention"
    row = next(r for r in cmp["admission"] if r["field"] == "max_sim_s")
    assert (row["a"], row["b"]) == ("900 s", "120 s")
    assert cmp["reason"] == "Mission deadline differs."


def test_a_declared_change_that_did_not_happen_is_named(client):
    cmp = get(client, "compare_seed11", "compare_seed11_short", "shuffle_seed")
    assert cmp["kind"] == "exploratory" and cmp["mismatched"] == ["shuffle_seed", "max_sim_s"]
    assert cmp["reason"] == "The declared change, message shuffle seed, is the same in both; mission deadline differs."


def test_a_field_not_recorded_is_listed_never_assumed(client):
    cmp = get(client, "uc2_ex2_success", "compare_seed3", "git_rev")
    assert cmp["kind"] == "exploratory"
    assert status(cmp, "evaluator_version") == "absent" and "evaluator_version" in cmp["mismatched"]
    assert "evaluator version not recorded in run A" in cmp["reason"]
    legacy = get(client, "legacy_success", "uc2_ex2_success")
    assert {"scene_hash", "model_hash", "graph_hash", "team", "git_rev"} <= set(legacy["mismatched"])
    assert legacy["a"]["message_bytes"] is None          # v0.5 runs did not keep the signed bytes


def test_the_first_differing_award_opens_its_commit_in_each_run(client):
    cmp = get(client, "uc2_ex2_success", "partly_unassignable")
    d = cmp["first_award_difference"]
    assert (d["round"], d["task"], d["a_robot"], d["b_robot"]) == (1, "t1", "R2", "R1")
    for run, seq in (("uc2_ex2_success", d["a_seq"]), ("partly_unassignable", d["b_seq"])):
        rec = next(r for r in read_events(RUNS / run).records if r["seq"] == seq)
        assert rec["kind"] == "commit" and rec["data"]["award"]["t1"] in ("R1", "R2")
    assert cmp["both_succeeded"] is False                # partly done: no completion times compared


def test_completion_time_is_compared_only_when_both_succeeded(client):
    cmp = get(client, "uc2_ex2_success", "failed_timeout")
    assert cmp["both_succeeded"] is False and cmp["a"]["outcome"]["kind"] == "success"
    assert cmp["b"]["outcome"]["kind"] == "failed"


def test_missing_messages_are_null_not_zero(client):
    cmp = get(client, "uc2_ex2_success", "missing_messages")
    assert cmp["b"]["messages"] is None and cmp["b"]["message_bytes"] is None


def _copy(tmp: Path, src: str, name: str) -> Path:
    d = tmp / name
    shutil.copytree(RUNS / src, d)
    return d


def _edit(path: Path, fn) -> None:
    data = json.loads(path.read_text())
    fn(data)
    path.write_text(json.dumps(data, indent=2, sort_keys=True))


def test_a_team_change_lets_the_workspace_and_model_hashes_follow_only_when_nothing_else_changed(tmp_path):
    a = _copy(tmp_path, "compare_seed3", "a")
    b = _copy(tmp_path, "compare_seed3", "b")
    _copy(tmp_path, "compare_seed3", "same")

    def team(run):
        run["team"] = {**run["team"], "R1": "ur5e"}
        run["scene_hash"], run["model_hash"] = "1" * 64, "2" * 64
    _edit(b / "run.json", team)
    _edit(b / "scene.json", lambda s: s["robots"]["R1"].update(profile="ur5e"))
    c = TestClient(create_app(api_only=True, runs_dir=tmp_path, replay_only=True))
    cmp = c.get("/api/compare?a=a&b=b&intervention=team").json()
    assert cmp["kind"] == "controlled", cmp["reason"]
    assert status(cmp, "scene_hash") == status(cmp, "model_hash") == "follows"
    assert "differ only because they include the team" in cmp["reason"]
    # without the declaration, the same differences are just differences
    assert c.get("/api/compare?a=a&b=b").json()["mismatched"] == ["scene_hash", "model_hash", "team"]
    # and with anything else in the workspace changed too, they no longer follow
    _edit(b / "scene.json", lambda s: s["places"][next(iter(s["places"]))].update(pos=[9.0, 9.0]))
    cmp = c.get("/api/compare?a=a&b=b&intervention=team").json()
    assert cmp["kind"] == "exploratory" and cmp["mismatched"] == ["scene_hash", "model_hash"]
    # two runs recorded under the same conditions are a repeat
    rep = c.get("/api/compare?a=a&b=same").json()
    assert rep["kind"] == "repeat" and rep["mismatched"] == [] and rep["intervention"] is None


def test_a_robot_moved_off_the_dock_row_is_a_change_the_team_does_not_account_for(tmp_path):
    a = _copy(tmp_path, "compare_seed3", "a")
    moved = _copy(tmp_path, "compare_seed3", "moved")
    smaller = _copy(tmp_path, "compare_seed3", "smaller")

    def hashes(run, team):
        run["team"], run["scene_hash"], run["model_hash"] = team, "1" * 64, "2" * 64

    # R1's profile changes, and R1 is moved somewhere the set-up would never dock it
    _edit(moved / "run.json", lambda r: hashes(r, {**r["team"], "R1": "ur5e"}))
    _edit(moved / "scene.json", lambda s: s["robots"]["R1"].update(profile="ur5e", pos=[99.0, 99.0]))
    # a team of two, docked in the set-up's row for two: the positions follow from the team
    _edit(smaller / "run.json", lambda r: hashes(r, {"R1": "vx300s", "R2": "gen3"}))
    _edit(smaller / "scene.json", lambda s: s.update(robots={"R1": {"pos": [-1.6, -0.7], "profile": "vx300s"},
                                                            "R2": {"pos": [1.6, -0.7], "profile": "gen3"}}))
    c = TestClient(create_app(api_only=True, runs_dir=tmp_path, replay_only=True))
    cmp = c.get("/api/compare?a=a&b=moved&intervention=team").json()
    assert cmp["kind"] == "exploratory" and cmp["mismatched"] == ["scene_hash", "model_hash"]
    assert cmp["reason"] == "Workspace differs; compiled model differs."
    cmp = c.get("/api/compare?a=a&b=smaller&intervention=team").json()
    assert cmp["kind"] == "controlled", cmp["reason"]


def test_an_interrupted_recording_with_a_torn_last_message_still_compares(tmp_path):
    _copy(tmp_path, "compare_seed3", "a")
    b = _copy(tmp_path, "compare_seed11", "b")
    with (b / "messages.jsonl").open("a", encoding="utf-8") as f:
        f.write('{"type": "BID_SET", "payload_he')
    c = TestClient(create_app(api_only=True, runs_dir=tmp_path, replay_only=True))
    r = c.get("/api/compare?a=a&b=b&intervention=shuffle_seed")
    assert r.status_code == 200
    assert sum(r.json()["b"]["messages"].values()) == 17     # the messages before the torn line


def test_the_first_award_difference_is_looked_for_round_by_round_over_shared_tasks():
    r = lambda n, award, seq=None: {"round": n, "assignment": award, "commit": {"seq": seq}}  # noqa: E731
    assert first_award_difference([r(1, {"t1": "R1", "t2": "R2"}), r(2, {"t3": "R1"}, 9)],
                                  [r(1, {"t1": "R1", "t2": "R2"}), r(2, {"t3": "R2"}, 7)]) == (
        {"round": 2, "task": "t3", "a_robot": "R1", "b_robot": "R2", "a_seq": 9, "b_seq": 7}, 3)
    # natural task order: t2 before t10; a task only one run awarded is not a difference
    assert first_award_difference([r(1, {"t10": "R1", "t2": "R1", "t5": "R1"})],
                                  [r(1, {"t10": "R2", "t2": "R2"})])[0]["task"] == "t2"
    # rounds out of step: nothing after the first mismatch of round numbers is compared
    assert first_award_difference([r(1, {"t1": "R1"}), r(2, {"t2": "R1"})],
                                  [r(2, {"t1": "R2"})]) == (None, 0)


def test_bad_requests_are_refused_plainly(client):
    r = client.get("/api/compare?a=compare_seed3&b=compare_seed11&intervention=colour")
    assert r.status_code == 422 and r.json()["field"] == "intervention" and "shuffle seed" in r.json()["message"]
    r = client.get("/api/compare?a=compare_seed3&b=compare_seed3")
    assert r.status_code == 422 and r.json()["message"] == "Choose two different runs to compare."
    assert client.get("/api/compare?a=nope&b=compare_seed3").status_code == 404


def _set_goal(run: Path, atoms: list[dict]) -> None:
    """Rewrite the goal wherever the recording keeps it: the understood record, result.json and goal.json."""
    lines = []
    for line in (run / "events.ndjson").read_text().splitlines():
        rec = json.loads(line)
        if rec.get("kind") == "understood":
            rec["data"]["goal"]["goal"] = atoms
        lines.append(json.dumps(rec, separators=(",", ":"), sort_keys=True))
    (run / "events.ndjson").write_text("\n".join(lines) + "\n")
    _edit(run / "result.json", lambda r: r.update(goal={"goal": atoms, "unparsed": []}))
    _edit(run / "goal.json", lambda g: g.update(goal=atoms))


def test_the_same_task_graph_under_a_different_goal_is_not_a_repeat(tmp_path):
    a = _copy(tmp_path, "compare_seed3", "a")
    b = _copy(tmp_path, "compare_seed3", "b")
    goal = json.loads((a / "goal.json").read_text())["goal"]
    # the same tasks, judged by a different criterion: box b counted done only on station 1
    _set_goal(b, [g if g["args"][0] != "box_b" else {**g, "args": ["box_b", "station_1"]} for g in goal])
    c = TestClient(create_app(api_only=True, runs_dir=tmp_path, replay_only=True))
    cmp = c.get("/api/compare?a=a&b=b").json()
    assert cmp["kind"] == "exploratory" and cmp["mismatched"] == ["goal_hash"]
    assert status(cmp, "graph_hash") == "same" and cmp["reason"] == "No intervention declared. Goal differs."
    # a goal change can be the declared one
    cmp = c.get("/api/compare?a=a&b=b&intervention=goal_hash").json()
    assert cmp["kind"] == "controlled" and status(cmp, "goal_hash") == "intervention"
    # declaring a task graph change that did not happen does not let the goal follow it
    cmp = c.get("/api/compare?a=a&b=b&intervention=graph_hash").json()
    assert cmp["kind"] == "exploratory" and cmp["mismatched"] == ["graph_hash", "goal_hash"]
    # a new instruction: the task graph changed, and the goal differs with it
    _edit(b / "run.json", lambda r: r.update(graph_hash="3" * 64))
    cmp = c.get("/api/compare?a=a&b=b&intervention=graph_hash").json()
    assert cmp["kind"] == "controlled", cmp["reason"]
    assert status(cmp, "goal_hash") == "follows" and "The goal differs with it" in cmp["reason"]
    # the goal is read the same way however it is ordered
    _set_goal(b, list(reversed(goal)))
    assert status(c.get("/api/compare?a=a&b=b&intervention=graph_hash").json(), "goal_hash") == "same"

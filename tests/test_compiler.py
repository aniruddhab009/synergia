import json
from types import SimpleNamespace

from synergia.compiler import LLMClient, Provider, compile_goal, extract_json, validate
from synergia.compiler import keyword


def test_validator_accepts_aliases_and_sorts(cat, scene):
    sc = scene("uc2_ex2")
    goal, errs = validate({"goal": [{"pred": "at", "args": ["Box B", "s2"]},
                                    {"pred": "at", "args": ["block_a", "station_1"]}]}, sc, cat)
    assert not errs
    assert [str(a) for a in goal.atoms] == ["at(block_a, station_1)", "at(box_b, station_2)"]


def test_validator_rejects_invented_entities_and_types(cat, scene):
    sc = scene("uc2_ex2")
    _, errs = validate({"goal": [{"pred": "at", "args": ["laptop", "station_1"]}]}, sc, cat)
    assert "not in the scene" in errs[0]
    _, errs = validate({"goal": [{"pred": "at", "args": ["station_1", "block_a"]}]}, sc, cat)
    assert any("must be an object" in e for e in errs)
    _, errs = validate({"goal": [{"pred": "fly", "args": ["block_a"]}]}, sc, cat)
    assert "unknown predicate" in errs[0]


def test_validator_rejects_contradictions(cat, scene):
    sc = scene("uc2_ex2")
    _, errs = validate({"goal": [{"pred": "at", "args": ["block_a", "station_1"]},
                                 {"pred": "at", "args": ["box_b", "station_1"]}]}, sc, cat)
    assert "cannot hold both" in errs[0]
    _, errs = validate({"goal": [{"pred": "at", "args": ["block_a", "station_1"]},
                                 {"pred": "free", "args": ["station_1"]}]}, sc, cat)
    assert "both empty" in errs[0]


def test_keyword_parser(cat, scene):
    sc = scene("swap_trays")
    p = keyword.parse("swap tray 1 and tray 2, and put block c on station 3", sc)
    assert {tuple(g["args"]) for g in p["goal"]} == {("block_a", "tray_2"), ("block_b", "tray_1"),
                                                     ("block_c", "station_3")}
    p = keyword.parse("clear tray 1", sc)
    assert p["goal"] == [{"pred": "free", "args": ["tray_1"]}]
    p = keyword.parse("put the apple, the orange and the plum in the basket", scene("uc2_fruits"))
    assert len(p["goal"]) == 3


def test_extract_json_tolerates_fences():
    assert extract_json('```json\n{"goal": []}\n```') == {"goal": []}
    assert extract_json("no json here") is None


class FakeOpenAI:
    """Stands in for the OpenAI SDK client: returns scripted replies, records requests."""

    def __init__(self, replies):
        self.replies, self.requests = list(replies), []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _create(self, **kw):
        self.requests.append(kw)
        msg = SimpleNamespace(content=self.replies.pop(0))
        return SimpleNamespace(choices=[SimpleNamespace(message=msg)], model=kw["model"], usage=None)


def test_llm_compile_with_one_repair_round(cat, scene):
    sc = scene("uc1_ex1")
    fake = FakeOpenAI(['{"goal": [{"pred": "at", "args": ["banana", "tray_1"]}]}',
                       '{"goal": [{"pred": "at", "args": ["fruit_1", "tray_1"]}], "unparsed": ["gently"]}'])
    llm = LLMClient(Provider("fake", "http://x", "NONE", "m"), client=fake)
    res = compile_goal("put the fruit on the tray gently", sc, cat, llm)
    assert res.ok and str(res.goal.atoms[0]) == "at(fruit_1, tray_1)" and res.goal.unparsed == ("gently",)
    assert len(res.records) == 2 and "rejected" in fake.requests[1]["messages"][1]["content"]
    assert fake.requests[0]["response_format"] == {"type": "json_object"}
    assert "Authorization" not in json.dumps(res.records)


def test_llm_never_reaches_planner_when_invalid(cat, scene):
    fake = FakeOpenAI(['not json', '{"goal": [{"pred": "launch", "args": []}]}'])
    llm = LLMClient(Provider("fake", "http://x", "NONE", "m"), client=fake)
    res = compile_goal("do something", scene("uc1_ex1"), cat, llm)
    assert not res.ok and res.errors

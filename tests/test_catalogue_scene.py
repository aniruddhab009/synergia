import pytest

from synergia.catalogue import parse_fact
from synergia.scene.model import Place, Robot, Scene, SceneObject, check_scene
from synergia import CONFIG_DIR


def test_catalogue_v1_loads(cat):
    assert cat.version == 1
    assert {"transfer_to_slot", "transfer_to_bin"} <= set(cat.operators)
    assert set(cat.goal_predicates) == {"at", "free"}
    assert cat.robot_profiles["heavy"].payload_kg == 4.0


def test_parse_fact():
    assert parse_fact("at(o, src)") == ("at", ("o", "src"))
    with pytest.raises(ValueError):
        parse_fact("at o src")


@pytest.mark.parametrize("name", sorted(p.stem for p in (CONFIG_DIR / "scenes").glob("*.yaml")))
def test_every_scene_is_valid(scene, name):
    s = scene(name)
    assert s.robots and s.objects and s.places


def test_scene_rejects_two_objects_in_one_slot(cat):
    s = Scene("bad", {"p": Place("p", (0, 0), "slot")},
              {"a": SceneObject("a", "block", 0.5, "p"), "b": SceneObject("b", "block", 0.5, "p")},
              {"R1": Robot("R1", "light", (0, 0))})
    with pytest.raises(ValueError, match="holds both"):
        check_scene(s, cat)


def test_scene_rejects_mass_outside_kind_range(cat):
    s = Scene("bad", {"p": Place("p", (0, 0), "slot")}, {"a": SceneObject("a", "fruit", 5.0, "p")},
              {"R1": Robot("R1", "light", (0, 0))})
    with pytest.raises(ValueError, match="outside fruit range"):
        check_scene(s, cat)

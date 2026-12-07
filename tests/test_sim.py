"""Physics tests (a few seconds each)."""
import numpy as np
import pytest

from synergia.adapters import make_adapter
from synergia.contracts import SkillState, Task
from synergia.pipeline import run
from synergia.sim import World

pytestmark = pytest.mark.sim


def test_weld_grasp_does_not_jump(cat, scene):
    """The grasp weld switches on where the object already is: it must not pull the object."""
    sc = scene("uc1_ex1")
    ad = {"R1": make_adapter("R1", sc, cat)}
    w = World(sc, cat, ad)
    task = Task("t1", "transfer_to_slot", ("fruit_1", "pick_1", "tray_1"), "fruit_1", "pick_1", "tray_1",
                0.2, ("parallel",), 0.25)
    eq = w.model.eq("R1__fruit_1").id
    ad["R1"].start(task, w)
    welded, z0, ztop = False, float(w.body_xyz("fruit_1")[2]), 0.0
    while ad["R1"].status().state == SkillState.RUNNING:
        before = w.body_xyz("fruit_1").copy()
        was = bool(w.data.eq_active[eq])
        w.step_control()
        if not was and w.data.eq_active[eq]:
            welded = True
            assert np.linalg.norm(w.body_xyz("fruit_1") - before) < 0.002
        ztop = max(ztop, float(w.body_xyz("fruit_1")[2]))
        assert w.time < 60
    assert welded and ad["R1"].status().state == SkillState.DONE
    assert ztop > z0 + 0.05                       # it was really carried, not pushed


@pytest.mark.parametrize("text,scene_name,expected", [
    ("put fruit 1 on tray 1", "uc1_ex1", {"t1": "R1"}),
    ("put the parcel on station 1", "energy_2kg", {"t1": "L"}),
])
def test_g0_end_to_end(text, scene_name, expected):
    s = run(text, scene_name, write=False)
    assert s.status == "SUCCESS", s.message
    assert s.details["assignment"] == expected


def test_uc2_parallel_heterogeneous_team():
    s = run("move block a to station 1, box b to station 2 and cylinder c to station 3", "uc2_ex2", write=False)
    assert s.status == "SUCCESS", s.message
    by_object = {s.details["tasks"][t].split("(")[1].split(",")[0]: r for t, r in s.details["assignment"].items()}
    assert by_object == {"block_a": "R1", "box_b": "R2", "cyl_c": "R3"}


def test_too_heavy_is_refused_not_attempted():
    s = run("put box 1 on station 1", "uc1_heavy", write=False)
    assert s.status == "REJECTED" and "payload" in s.message


def test_shared_basket_four_fruits_three_robots():
    """Rolling rounds, a shared drop zone (one arm at the basket at a time), three different arms."""
    s = run("put the apple, the orange, the mango and the plum in the basket", "uc2_fruits", write=False)
    assert s.status == "SUCCESS", s.message
    assert set(s.details["assignment"].values()) == {"R1", "R2", "R3"}

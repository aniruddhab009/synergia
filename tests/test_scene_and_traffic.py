"""Place furniture (visual only), traffic without forced straight drives, energy calibration, CLI import."""
import json
import math

import mujoco
import pytest

from synergia.catalogue import load_catalogue
from synergia.pipeline import make_scene
from synergia.scene import scene_from_dict, scene_to_dict  # noqa: F401
from synergia.scene.builder import PAD_TOP, build_scene_spec
from synergia.scene.furniture import LOOKS, parse_look
from synergia.sim.world import CLEAR, World

CAT = load_catalogue()


# ------------------------------------------------------------------------------------ furniture
@pytest.mark.parametrize("name", ["home_tidy", "kitchen_counter", "lab_samples", "warehouse_picking"])
def test_furniture_is_drawn_but_never_collides_and_pads_keep_their_height(name):
    scene = make_scene(name, CAT, None)
    m = build_scene_spec(scene, CAT).compile()
    looks = [i for i in range(m.ngeom) if (mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_GEOM, i) or "").startswith("look_")]
    assert looks, "the workspace should have furniture"
    assert all(m.geom_contype[i] == 0 and m.geom_conaffinity[i] == 0 for i in looks)
    for p in scene.places.values():
        g = m.geom(f"place_{p.name}")
        assert g.size[2] * 2 == pytest.approx(PAD_TOP) and g.pos[2] == pytest.approx(PAD_TOP / 2)


def test_bookshelf_place_looks_like_a_bookshelf():
    scene = make_scene("home_tidy", CAT, None)
    assert scene.places["bookshelf"].look == "bookshelf"
    m = build_scene_spec(scene, CAT).compile()
    parts = [mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_GEOM, i) for i in range(m.ngeom)]
    assert sum(1 for n in parts if n and n.startswith("look_bookshelf_")) > 20      # case, shelves and books


@pytest.mark.parametrize("look", LOOKS)
def test_every_look_compiles(look):
    d = scene_to_dict(make_scene("uc1_ex1", CAT, None))
    first = sorted(d["places"])[0]
    d["places"][first]["look"] = {"type": look, "rgba": [0.2, 0.4, 0.6, 1]}
    scene = scene_from_dict(d, CAT)
    build_scene_spec(scene, CAT).compile()
    assert scene_to_dict(scene)["places"][first]["look"] == {"type": look, "rgba": [0.2, 0.4, 0.6, 1]}


def test_unknown_look_is_a_plain_pad():
    assert parse_look("spaceship") == ("", None) and parse_look(None) == ("", None)


# ------------------------------------------------------------------------------------ traffic
class _Stand:
    def __init__(self, xy):
        self.xy = xy

    def position(self, world):
        return self.xy


def _world(positions):
    w = World.__new__(World)
    w.adapters = {r: _Stand(xy) for r, xy in positions.items()}
    w.paths, w.blocked, w.wants, w.retreats, w.zone_wait, w.zones = {}, {}, {}, set(), {}, {}
    return w


def test_a_blocked_robot_waits_instead_of_driving_through_even_after_a_long_wait():
    # R2 stands right on R1's goal: no detour can reach it, so R1 must wait (no straight drive through R2)
    w = _world({"R1": (0.0, 0.0), "R2": (2.0, 0.0)})
    assert w.route("R1", (2.0, 0.0), patient=True) is None
    assert w.blocked["R1"] == ["R2"] and "R1" not in w.paths


def test_a_robot_in_the_way_is_driven_around():
    w = _world({"R1": (0.0, 0.0), "R2": (1.5, 0.0)})
    r = w.route("R1", (3.0, 0.0))
    assert r is not None and len(r) == 2 and abs(r[0][1]) >= CLEAR       # a side waypoint, clear of R2
    assert "R1" not in w.blocked


# ------------------------------------------------------------------------------------ energy calibration
def _fake_run(root, i, measured, bids):
    d = root / f"run{i:02d}"
    d.mkdir()
    (d / "result.json").write_text(json.dumps({"status": "SUCCESS", "metrics": {"measured_energy_J": measured}}))
    (d / "team.json").write_text(json.dumps({r: {"profile": "p_" + r} for r in measured}))
    assign = {t: r for r, t, _ in bids}
    (d / "rounds.jsonl").write_text(json.dumps({"assignment": assign, "bids": [
        {"robot": r, "task": t, "energy_mJ": e, "feasible": True} for r, t, e in bids]}) + "\n")


def test_calibration_recovers_coefficients_and_reports_the_error(tmp_path):
    from synergia.runs.calibrate import report
    coeffs = {"c_r": 0.2, "manip_J": 4.0}
    true_c, true_m = 0.5, 10.0                                   # what the "simulation" really spends
    for i, motion in enumerate([50, 80, 120, 160, 220]):
        pred = coeffs["c_r"] * motion + coeffs["manip_J"]
        _fake_run(tmp_path, i, {"R1": true_c * motion + true_m}, [("R1", "t1", int(pred * 1000))])
    fits, lines = report(tmp_path, coeffs)
    f = fits[0]
    assert f.c_r == pytest.approx(true_c, rel=1e-2) and f.manip_J == pytest.approx(true_m, rel=5e-2)
    assert f.bias_before < 0 and f.mae_loo < 1.0
    assert any("p_R1: {c_r: 0.5" in x for x in lines)


def test_calibrated_coefficients_change_the_bids():
    from dataclasses import replace

    from synergia.allocation.costs import estimate
    from synergia.contracts import Task
    scene = make_scene("uc1_ex1", CAT, None)
    prof = CAT.robot_profiles["panda"]
    task = Task("t1", "transfer", ("fruit_1", "pick_1", "tray_1"), "fruit_1", "pick_1", "tray_1", 0.2,
                ("parallel",), 0.3)
    base = estimate(prof, (0.0, -0.8), task, scene, CAT)
    cal = replace(CAT, energy={**CAT.energy, "profiles": {"panda": {"c_r": 1.0, "manip_J": 0.0}}})
    assert estimate(prof, (0.0, -0.8), task, scene, cal).energy_mJ != base.energy_mJ


# ------------------------------------------------------------------------------------ CLI
def test_cli_imports_and_lists_its_commands(capsys):
    from synergia import cli
    with pytest.raises(SystemExit):
        cli.main(["--help"])
    out = capsys.readouterr().out
    for cmd in ("run", "plan", "verify", "calibrate-energy"):
        assert cmd in out


def test_robots_waiting_on_each_other_make_room_instead_of_waiting_forever():
    # R3 waits for the basket, which R2 holds; R2 waits for R1 to clear its route; R1 waits for R3.
    # R1 is the one standing in a waiting robot's way and free to move: it steps aside for R2.
    w = _world({"R1": (-0.65, 1.75), "R2": (-0.49, 0.45), "R3": (1.01, 0.57)})
    w.zones["basket"] = "R2"
    assert not w.reserve("basket", "R3")
    assert w.route("R2", (-0.11, 2.16), patient=True) is None           # R2 is blocked by R1: not its turn
    assert w.route("R1", (1.62, 1.05), patient=False) is None             # not waited long yet: just waits
    r = w.route("R1", (1.62, 1.05), patient=True)
    assert r is not None and "R1" in w.retreats and len(r) == 1
    gap = min(math.dist(r[0], p) for p in [(-0.49 + k * (-0.11 + 0.49) / 20, 0.45 + k * (2.16 - 0.45) / 20)
                                             for k in range(21)])
    assert gap >= CLEAR - 1e-6                                          # R2's way to the basket is now clear

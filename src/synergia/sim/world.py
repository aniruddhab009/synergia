"""World = scene spec + every robot adapter's model, compiled once, stepped at the control rate."""
from __future__ import annotations

import mujoco

from synergia.catalogue import Catalogue
from synergia.scene import Scene
from synergia.scene.builder import build_scene_spec

CONTROL_HZ = 50


class World:
    def __init__(self, scene: Scene, cat: Catalogue, adapters: dict):
        self.scene, self.cat, self.adapters = scene, cat, adapters
        spec = build_scene_spec(scene, cat)
        for name in sorted(adapters):
            adapters[name].build(spec, name, scene.robots[name].pos)
        self.model = spec.compile()
        self.data = mujoco.MjData(self.model)
        mujoco.mj_forward(self.model, self.data)
        self.substeps = max(1, round(1.0 / (CONTROL_HZ * self.model.opt.timestep)))
        self.control_dt = self.substeps * self.model.opt.timestep
        for name in sorted(adapters):
            adapters[name].bind(self)

    @property
    def time(self) -> float:
        return float(self.data.time)

    def step_control(self) -> None:
        """One controller tick: every adapter acts, then physics advances 1/CONTROL_HZ s."""
        for name in sorted(self.adapters):
            self.adapters[name].step(self)
        for _ in range(self.substeps):
            mujoco.mj_step(self.model, self.data)

    def settle(self, seconds: float = 0.5) -> None:
        for _ in range(int(seconds / self.control_dt)):
            self.step_control()

    def body_xyz(self, body: str):
        return self.data.xpos[self.model.body(body).id].copy()

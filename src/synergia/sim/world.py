"""World = scene spec + every robot adapter's model, compiled once, stepped at the control rate."""
from __future__ import annotations

import math
from dataclasses import replace

import mujoco

from synergia.catalogue import Catalogue
from synergia.scene import Scene, SceneObject
from synergia.scene.builder import build_scene_spec

CONTROL_HZ = 50
CLEAR = 0.9               # minimum distance (m) between robot base centres along a planned drive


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
        self.zones: dict[str, str] = {}             # place -> robot currently working there
        self.paths: dict[str, list] = {}            # robot -> waypoints (world x, y) it is driving through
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

    def settle(self, seconds: float = 0.5, on_tick=None) -> None:
        for _ in range(int(seconds / self.control_dt)):
            self.step_control()
            if on_tick:
                on_tick(self)

    def reserve(self, place: str, robot: str) -> bool:
        """One robot works at a place at a time (arms would collide). Released after leaving."""
        holder = self.zones.get(place)
        if holder in (None, robot):
            self.zones[place] = robot
            return True
        return False

    def release(self, place: str, robot: str) -> None:
        if self.zones.get(place) == robot:
            del self.zones[place]

    # ------------------------------------------------------------------ traffic between mobile bases
    def route(self, robot: str, goal, force: bool = False) -> list | None:
        """Waypoints (world x, y) for `robot` to drive to `goal` without passing within CLEAR of another
        robot or of another robot's current drive, or None to wait. An idle robot standing in the way is
        asked to step back to its dock. `force` takes the straight line (used after a long wait, so two
        robots can never wait for each other forever)."""
        start = tuple(self.adapters[robot].position(self))
        goal = (float(goal[0]), float(goal[1]))
        if force or not self._blockers(robot, [start, goal]):
            self.paths[robot] = [goal]
            return [goal]
        blockers = self._blockers(robot, [start, goal])
        for other, _ in blockers:
            ad = self.adapters[other]
            if hasattr(ad, "yield_to") and other not in self.paths:
                ad.yield_to(self)
        dx, dy = goal[0] - start[0], goal[1] - start[1]
        n = math.hypot(dx, dy) or 1.0
        perp = (-dy / n, dx / n)
        options = []
        for _, c in blockers:
            for off in (CLEAR + 0.25, CLEAR + 0.6):
                for side in (1, -1):
                    w = (c[0] + side * perp[0] * off, c[1] + side * perp[1] * off)
                    if not self._blockers(robot, [start, w, goal]):
                        options.append((math.dist(start, w) + math.dist(w, goal), w))
        if options:
            w = min(options)[1]
            self.paths[robot] = [w, goal]
            return [w, goal]
        return None

    def drive_done(self, robot: str) -> None:
        self.paths.pop(robot, None)

    def _blockers(self, robot: str, poly: list) -> list:
        """Other robots (and the closest point of theirs) that the polyline would come too close to.
        A robot already closer than CLEAR only blocks the move if the path comes closer still."""
        out = []
        start = poly[0]
        for other, ad in self.adapters.items():
            if other == robot or not hasattr(ad, "position"):
                continue
            pos = tuple(ad.position(self))
            theirs = [pos] + list(self.paths.get(other, []))
            d0 = math.dist(start, pos)
            limit = min(CLEAR, d0 - 0.05)
            best, point = math.inf, pos
            for a, b in zip(poly, poly[1:]):
                if len(theirs) == 1:
                    d, q = _seg_point(a, b, pos), pos
                else:
                    d, q = min((_seg_seg(a, b, c, e), _closest_on(c, e, a, b)) for c, e in zip(theirs, theirs[1:]))
                if d < best:
                    best, point = d, q
            if best < limit:
                out.append((other, point))
        return out

    def body_xyz(self, body: str):
        return self.data.xpos[self.model.body(body).id].copy()

    # ------------------------------------------------------------------ what is where now
    def held(self, body: str) -> bool:
        bid = self.model.body(body).id
        m, d = self.model, self.data
        return any(d.eq_active[e] and m.eq_type[e] == mujoco.mjtEq.mjEQ_WELD
                   and bid in (m.eq_obj1id[e], m.eq_obj2id[e]) for e in range(m.neq))

    def observed_scene(self) -> tuple[Scene, dict[str, str]]:
        """The scene as it is now, read from physics: every object is put at the place it rests on.
        This is what the next instruction is planned against, so missions can follow one another
        in the same world. Objects that rest on no place (dropped, or still held) are left out
        and reported."""
        objects, lost, taken = {}, {}, {}
        for o in sorted(self.scene.objects.values(), key=lambda o: o.name):
            x, y, _ = self.body_xyz(o.name)
            if self.held(o.name):
                lost[o.name] = "still held by a robot"
                continue
            near = sorted((math.hypot(x - p.pos[0], y - p.pos[1]), p.name) for p in self.scene.places.values()
                          if math.hypot(x - p.pos[0], y - p.pos[1]) <= max(p.radius, 0.12))
            if not near:
                lost[o.name] = f"not on any place (at x={x:+.2f}, y={y:+.2f})"
                continue
            place = near[0][1]
            if self.scene.places[place].kind == "slot" and place in taken:
                lost[o.name] = f"shares slot {place} with {taken[place]}"
                continue
            taken[place] = o.name
            objects[o.name] = SceneObject(o.name, o.kind, o.mass_kg, place, o.aliases)
        return replace(self.scene, objects=objects), lost


def _seg_point(a, b, p) -> float:
    ax, ay = a
    dx, dy = b[0] - ax, b[1] - ay
    L = dx * dx + dy * dy
    t = 0.0 if L == 0 else max(0.0, min(1.0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L))
    return math.hypot(ax + t * dx - p[0], ay + t * dy - p[1])


def _closest_on(c, e, a, b):
    """Point on segment c-e closest to segment a-b (sampled; segments are short)."""
    best, pt = math.inf, c
    for k in range(21):
        t = k / 20
        q = (c[0] + t * (e[0] - c[0]), c[1] + t * (e[1] - c[1]))
        d = _seg_point(a, b, q)
        if d < best:
            best, pt = d, q
    return pt


def _seg_seg(a, b, c, e) -> float:
    return min(_seg_point(a, b, c), _seg_point(a, b, e), _seg_point(c, e, a), _seg_point(c, e, b),
               _seg_point(a, b, _closest_on(c, e, a, b)))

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


def compile_model(scene: Scene, cat: Catalogue, adapters: dict) -> mujoco.MjModel:
    """The scene and every robot's model, compiled: geometry only. Nothing is bound or stepped, so a replay can
    draw a run's 3D scene without building a world (``synergia serve --replay-only``)."""
    spec = build_scene_spec(scene, cat)
    for name in sorted(adapters):
        adapters[name].build(spec, name, scene.robots[name].pos)
    return spec.compile()


class World:
    def __init__(self, scene: Scene, cat: Catalogue, adapters: dict):
        self.scene, self.cat, self.adapters = scene, cat, adapters
        self.model = compile_model(scene, cat, adapters)
        self.data = mujoco.MjData(self.model)
        mujoco.mj_forward(self.model, self.data)
        self.substeps = max(1, round(1.0 / (CONTROL_HZ * self.model.opt.timestep)))
        self.control_dt = self.substeps * self.model.opt.timestep
        self.zones: dict[str, str] = {}             # place -> robot currently working there
        self.paths: dict[str, list] = {}            # robot -> waypoints (world x, y) it is driving through
        self.blocked: dict[str, list] = {}          # robot -> robots that block every route it could take
        self.wants: dict[str, tuple] = {}           # robot -> where a waiting robot wants to go
        self.retreats: set[str] = set()             # robots whose current route only makes room (then re-plan)
        self.zone_wait: dict[str, str] = {}         # robot -> robot holding the place it waits to work at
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
            self.zone_wait.pop(robot, None)
            return True
        self.zone_wait[robot] = holder
        return False

    def release(self, place: str, robot: str) -> None:
        if self.zones.get(place) == robot:
            del self.zones[place]

    # ------------------------------------------------------------------ traffic between mobile bases
    def route(self, robot: str, goal, patient: bool = False) -> list | None:
        """Waypoints (world x, y) for `robot` to drive to `goal` without passing within CLEAR of another
        robot or of another robot's current drive, or None to wait. An idle robot standing in the way is
        asked to step back to its dock. A robot that has waited long (`patient`) also tries wider detours,
        and if robots wait on each other in a cycle, the one with the last name first moves aside (a short
        "make room" route; see World.retreats), then plans again.
        There is no "drive straight through anyway": a robot that never gets a clear route keeps waiting
        and its task fails on the phase timeout, with the blocking robots named in `self.blocked`."""
        start = tuple(self.adapters[robot].position(self))
        goal = (float(goal[0]), float(goal[1]))
        blockers = self._blockers(robot, [start, goal])
        self.retreats.discard(robot)
        if not blockers:
            self.blocked.pop(robot, None)
            self.wants.pop(robot, None)
            self.paths[robot] = [goal]
            return [goal]
        for other, _ in blockers:
            ad = self.adapters[other]
            if hasattr(ad, "yield_to") and other not in self.paths:
                ad.yield_to(self)
        dx, dy = goal[0] - start[0], goal[1] - start[1]
        n = math.hypot(dx, dy) or 1.0
        perp = (-dy / n, dx / n)
        offsets = (CLEAR + 0.25, CLEAR + 0.6) + ((CLEAR + 1.0, CLEAR + 1.5) if patient else ())
        options = []
        for _, c in blockers:
            for off in offsets:
                for side in (1, -1):
                    w = (c[0] + side * perp[0] * off, c[1] + side * perp[1] * off)
                    if not self._blockers(robot, [start, w, goal]):
                        options.append((math.dist(start, w) + math.dist(w, goal), w))
        if options:
            w = min(options)[1]
            self.blocked.pop(robot, None)
            self.wants.pop(robot, None)
            self.paths[robot] = [w, goal]
            return [w, goal]
        self.blocked[robot] = sorted(o for o, _ in blockers)
        self.wants[robot] = goal
        if patient:
            helped = self._deadlock_role(robot)
            if helped:
                w = self._make_room(robot, start, helped)
                if w is not None:
                    self.blocked.pop(robot, None)
                    self.retreats.add(robot)
                    self.paths[robot] = [w]
                    return [w]
        return None

    def _waits_on(self, robot: str) -> list:
        return list(self.blocked.get(robot, [])) + ([self.zone_wait[robot]] if robot in self.zone_wait else [])

    def _wait_cycle(self, robot: str) -> list | None:
        """Robots in a waiting cycle through `robot` (A waits for B's route or B's place, B waits for
        A, ...), in waiting order starting at `robot`; None if there is no such cycle."""
        stack, seen = [(robot, [robot])], set()
        while stack:
            cur, path = stack.pop()
            for nxt in sorted(self._waits_on(cur)):
                if nxt == robot:
                    return path
                if nxt not in seen and self._waits_on(nxt):
                    seen.add(nxt)
                    stack.append((nxt, path + [nxt]))
        return None

    def _deadlock_role(self, robot: str) -> list:
        """In a waiting cycle, the robots that `robot` should make room for (empty: not its turn).
        Only a robot that is itself waiting for a route is free to move (it is not working at a place);
        among those that stand in another waiting robot's way, the last name moves."""
        cycle = self._wait_cycle(robot)
        if not cycle:
            return []
        movers = {}
        for i, x in enumerate(cycle):
            y = cycle[(i + 1) % len(cycle)]
            if y in self.blocked and y in self.blocked.get(x, []):
                movers.setdefault(y, []).append(x)
        if not movers or max(movers) != robot:
            return []
        return movers[robot]

    def _make_room(self, robot: str, start, others: list):
        """A nearby point `robot` can reach safely that clears the straight drives the others are waiting
        for (or, failing that, the clear point farthest from them)."""
        cx = sum(self.adapters[o].position(self)[0] for o in others) / len(others)
        cy = sum(self.adapters[o].position(self)[1] for o in others) / len(others)
        ux, uy = start[0] - cx, start[1] - cy
        n = math.hypot(ux, uy) or 1.0
        ux, uy = ux / n, uy / n
        best_clear, best_far = None, None
        for dist in (0.6, 0.9, 1.2):
            for deg in (0, 45, -45, 90, -90, 135, -135):
                a = math.radians(deg)
                w = (start[0] + dist * (ux * math.cos(a) - uy * math.sin(a)),
                     start[1] + dist * (ux * math.sin(a) + uy * math.cos(a)))
                if max(abs(w[0]), abs(w[1])) > 7.0 or self._blockers(robot, [start, w]):
                    continue
                gap = min(_seg_point(self.adapters[o].position(self), self.wants.get(o, self.adapters[o].position(self)), w)
                          for o in others)
                if gap >= CLEAR and best_clear is None:
                    best_clear = w
                if best_far is None or gap > best_far[0]:
                    best_far = (gap, w)
            if best_clear is not None:
                return best_clear
        return best_far[1] if best_far else None

    def drive_done(self, robot: str) -> None:
        self.paths.pop(robot, None)
        self.retreats.discard(robot)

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
            objects[o.name] = replace(o, at=place)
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

"""What a place looks like: shelves, bowls, boxes, racks, machines around its pad. Visual only.

A place is still a flat pad of height PAD_TOP: that is what robots reach for, what objects rest on and
what the evaluator checks. The furniture is drawn around it (contype 0, conaffinity 0), so it never
changes a grasp, a drop or a collision. It is placed behind the pad (the side away from the robots'
docks, +y) or kept low, so arms and bases do not pass through it on the way in.

Looks (scene YAML, per place): `look: bookshelf`, or `look: {type: shelf, rgba: [r, g, b, a]}`.
  shelf / bookshelf   open bookcase behind the pad, the pad is its front plinth (bookshelf adds books)
  box / crate / basket rim walls around the pad
  bowl                tilted ring around the pad
  tray                low rim
  rack                low test-tube rack behind the pad
  station             a machine behind the pad (screen and status light)
  centrifuge          a round machine behind the pad
  fridge              a tall cabinet behind the pad plus a rim
  pallet              wooden slats under the pad (low enough to drive past)
"""
from __future__ import annotations

import math

import mujoco

LOOKS = ("shelf", "bookshelf", "box", "crate", "basket", "bowl", "tray", "rack", "station", "centrifuge",
         "fridge", "pallet")

_WOOD = [0.55, 0.38, 0.22, 1]
_DEFAULT_RGBA = {"shelf": _WOOD, "bookshelf": _WOOD, "box": [0.85, 0.55, 0.2, 1], "crate": [0.6, 0.45, 0.28, 1],
                 "basket": [0.72, 0.58, 0.36, 1], "bowl": [0.92, 0.9, 0.85, 1], "tray": [0.25, 0.25, 0.28, 1],
                 "rack": [0.85, 0.87, 0.9, 1], "station": [0.88, 0.89, 0.9, 1], "centrifuge": [0.9, 0.91, 0.93, 1],
                 "fridge": [0.95, 0.96, 0.97, 1], "pallet": [0.72, 0.56, 0.36, 1]}
_BOOKS = ([0.6, 0.15, 0.15, 1], [0.15, 0.3, 0.55, 1], [0.2, 0.45, 0.25, 1], [0.85, 0.7, 0.2, 1],
          [0.35, 0.2, 0.4, 1], [0.9, 0.9, 0.85, 1], [0.1, 0.1, 0.12, 1])


def parse_look(raw) -> tuple[str, list | None]:
    """YAML value -> (look type, rgba or None). Unknown looks fall back to "" (a plain pad)."""
    if not raw:
        return "", None
    if isinstance(raw, str):
        return (raw, None) if raw in LOOKS else ("", None)
    if isinstance(raw, (tuple, list)) and len(raw) == 2:
        raw = {"type": raw[0], "rgba": raw[1]}
    if isinstance(raw, dict) and raw.get("type") in LOOKS:
        rgba = raw.get("rgba")
        return raw["type"], [float(v) for v in rgba] if rgba and len(rgba) == 4 else None
    return "", None


class _Drawer:
    def __init__(self, wb, name: str):
        self.wb, self.name, self.n = wb, name, 0

    def box(self, center, half, rgba, quat=None):
        self._add(mujoco.mjtGeom.mjGEOM_BOX, list(half), center, rgba, quat)

    def cyl(self, center, radius, half_h, rgba):
        self._add(mujoco.mjtGeom.mjGEOM_CYLINDER, [radius, half_h, 0], center, rgba, None)

    def ball(self, center, radius, rgba):
        self._add(mujoco.mjtGeom.mjGEOM_SPHERE, [radius, 0, 0], center, rgba, None)

    def _add(self, typ, size, center, rgba, quat):
        kw = {"quat": quat} if quat is not None else {}
        self.wb.add_geom(name=f"look_{self.name}_{self.n}", type=typ, size=size, pos=[float(c) for c in center],
                         rgba=list(rgba), contype=0, conaffinity=0, group=1, **kw)
        self.n += 1


def _shade(rgba, f: float) -> list:
    return [min(1.0, c * f) for c in rgba[:3]] + [rgba[3]]


def pad_rgba(look: str, rgba: list | None) -> list | None:
    """Pad colour that matches the furniture (None keeps the theme colour)."""
    if look in ("shelf", "bookshelf", "box", "crate", "basket", "pallet"):
        return _shade(rgba or _DEFAULT_RGBA[look], 0.85)
    if look in ("bowl", "tray"):
        return rgba or _DEFAULT_RGBA[look]
    return None


def draw(wb, place, look: str, rgba: list | None, pad_top: float) -> None:
    """Add the furniture of `place` (a scene Place) to the world body."""
    if look not in LOOKS:
        return
    c = rgba or _DEFAULT_RGBA[look]
    x, y = place.pos
    h = place.radius * 0.8                       # pad half size (see builder)
    d = _Drawer(wb, place.name)
    _DRAW[look](d, x, y, h, c, pad_top, look)


# ----------------------------------------------------------------------------------------- looks
def _shelf(d, x, y, h, c, top, look):
    t = 0.012                                    # board half thickness
    w = h + 0.1                                  # half width of the bookcase
    depth = 0.28
    y0, y1 = y + h, y + h + depth                # the case stands behind the pad
    yc, H = (y0 + y1) / 2, 0.95
    dark = _shade(c, 0.7)
    d.box([x, y, top / 2 - 0.001], [w, h, top / 2 - 0.001], dark)                   # plinth under the pad
    d.box([x, y1 - t, H / 2], [w, t, H / 2], dark)                                  # back board
    for s in (-1, 1):
        d.box([x + s * w, yc, H / 2], [t, depth / 2, H / 2], c)                     # side panels
        d.box([x + s * w, y, 0.05], [t, h, 0.05], c)                                # low lips along the pad
    d.box([x, yc, H], [w + t, depth / 2 + t, t], c)                                 # top
    levels = (top, 0.34, 0.66)
    for z in levels:
        d.box([x, yc, z - t], [w, depth / 2, t], c)                                 # shelves
    if look != "bookshelf":
        return
    k = 0
    for z in levels:                                                                # books, a fixed pattern
        bx = x - w + t + 0.01
        while True:
            bw = 0.018 + 0.008 * ((k * 7) % 3)
            bh = 0.11 + 0.03 * ((k * 5) % 4)
            if bx + 2 * bw > x + w - t - 0.01:
                break
            if k % 9 != 8:                                                          # a gap now and then
                d.box([bx + bw, yc + 0.02, z + bh], [bw, depth / 2 - 0.04, bh], _BOOKS[k % len(_BOOKS)])
            bx += 2 * bw + 0.004
            k += 1


def _rim(d, x, y, h, c, top, height, t=0.012):
    for s in (-1, 1):
        d.box([x + s * (h + t), y, top + height / 2], [t, h + 2 * t, height / 2], c)
        d.box([x, y + s * (h + t), top + height / 2], [h, t, height / 2], c)


def _box(d, x, y, h, c, top, look):
    _rim(d, x, y, h, c, top, 0.14)
    _rim(d, x, y, h + 0.012, _shade(c, 0.75), top + 0.14, 0.012, t=0.006)           # top edge



def _basket(d, x, y, h, c, top, look):
    _rim(d, x, y, h, c, top, 0.1)
    for z in (0.03, 0.065):                                                         # woven bands
        _rim(d, x, y, h + 0.004, _shade(c, 0.7), top + z, 0.008, t=0.012)


def _tray(d, x, y, h, c, top, look):
    _rim(d, x, y, h, c, top, 0.025, t=0.008)


def _bowl(d, x, y, h, c, top, look):
    n, r, tilt, hz = 24, h * 1.02, math.radians(35), 0.045
    for i in range(n):
        a = 2 * math.pi * i / n
        cx = x + (r + math.sin(tilt) * hz) * math.cos(a)
        cy = y + (r + math.sin(tilt) * hz) * math.sin(a)
        qz = (math.cos(a / 2), 0.0, 0.0, math.sin(a / 2))
        qy = (math.cos(tilt / 2), 0.0, math.sin(tilt / 2), 0.0)
        d.box([cx, cy, top + math.cos(tilt) * hz], [0.006, math.pi * r / n * 1.15, hz], c, quat=_qmul(qz, qy))


def _rack(d, x, y, h, c, top, look):
    yb = y + h + 0.05
    d.box([x, yb, top + 0.04], [h + 0.04, 0.04, 0.04], c)                           # block with holes
    for i in range(4):
        hx = x - h + 0.02 + i * (2 * h - 0.04) / 3
        d.cyl([hx, yb, top + 0.081], 0.012, 0.001, [0.15, 0.15, 0.18, 1])
        if i % 2 == 0:                                                              # a few tubes in it
            d.cyl([hx, yb, top + 0.12], 0.009, 0.05, [0.6, 0.85, 0.95, 0.7])


def _station(d, x, y, h, c, top, look):
    depth, H = 0.32, 0.5
    yc = y + h + 0.02 + depth / 2
    d.box([x, yc, H / 2], [h + 0.08, depth / 2, H / 2], c)
    d.box([x, yc - depth / 2 - 0.004, H * 0.72], [h, 0.004, H * 0.15], [0.1, 0.12, 0.16, 1])    # screen
    d.ball([x + h + 0.03, yc - depth / 2 - 0.006, H * 0.35], 0.012, [0.2, 0.85, 0.3, 1])        # status light


def _centrifuge(d, x, y, h, c, top, look):
    r = h + 0.06
    yc = y + h + 0.02 + r
    d.cyl([x, yc, 0.2], r, 0.2, c)
    d.cyl([x, yc, 0.405], r * 0.8, 0.005, [0.3, 0.35, 0.4, 1])                      # lid
    d.box([x, yc - r - 0.004, 0.3], [0.05, 0.004, 0.03], [0.1, 0.12, 0.16, 1])      # display


def _fridge(d, x, y, h, c, top, look):
    depth, H = 0.4, 1.1
    yc = y + h + 0.03 + depth / 2
    d.box([x, yc, H / 2], [h, depth / 2, H / 2], c)
    d.box([x + h * 0.7, yc - depth / 2 - 0.015, H * 0.6], [0.01, 0.01, 0.15], [0.6, 0.6, 0.62, 1])  # handle
    d.box([x, yc - depth / 2 - 0.002, H * 0.45], [h, 0.002, 0.004], _shade(c, 0.8))            # door line
    _rim(d, x, y, h, _shade(c, 0.9), top, 0.08)


def _pallet(d, x, y, h, c, top, look):
    for i in range(5):                                                              # slats under the pad
        sx = x - h + i * h / 2
        d.box([sx, y, top / 2 - 0.002], [0.03, h + 0.05, top / 2 - 0.002], c)


def _qmul(a, b):
    aw, ax, ay, az = a
    bw, bx, by, bz = b
    return [aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw]


_DRAW = {"shelf": _shelf, "bookshelf": _shelf, "box": _box, "crate": _box, "basket": _basket, "bowl": _bowl,
         "tray": _tray, "rack": _rack, "station": _station, "centrifuge": _centrifuge, "fridge": _fridge,
         "pallet": _pallet}

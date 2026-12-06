"""One colour per robot, shared by the 3D scene (base stripe) and the dashboard charts.

Fixed categorical order (validated for colour-vision deficiency); robot i in sorted-name order
always gets slot i, so R1 is the same colour in the viewer, the Gantt chart and every table.
"""
from __future__ import annotations

ROBOT_HEX = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]


def robot_hex(name: str, robots) -> str:
    return ROBOT_HEX[sorted(robots).index(name) % len(ROBOT_HEX)]


def robot_rgba(name: str, robots) -> list[float]:
    h = robot_hex(name, robots).lstrip("#")
    return [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)] + [1.0]

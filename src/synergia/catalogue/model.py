"""Catalogue: operators (for the planner), object kinds and robot profiles (for eligibility)."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

import yaml

from synergia import CONFIG_DIR

_FACT = re.compile(r"^\s*(\w+)\s*\(\s*([\w\s,]*)\)\s*$")


def parse_fact(text: str) -> tuple[str, tuple[str, ...]]:
    """'at(o,src)' -> ('at', ('o', 'src'))."""
    m = _FACT.match(text)
    if not m:
        raise ValueError(f"bad fact syntax: {text!r}")
    args = tuple(a.strip() for a in m.group(2).split(",") if a.strip())
    return m.group(1), args


@dataclass(frozen=True)
class Operator:
    name: str
    params: dict[str, str]                          # parameter -> type
    pre: tuple[tuple[str, tuple[str, ...]], ...]
    add: tuple[tuple[str, tuple[str, ...]], ...]
    dele: tuple[tuple[str, tuple[str, ...]], ...]
    task: dict[str, str]                            # object/src/dst -> parameter

    def ground(self, binding: dict[str, str]):
        """Return grounded (pre, add, del) sets of (pred, args) for a parameter binding."""
        g = lambda facts: frozenset((p, tuple(binding[a] for a in args)) for p, args in facts)
        return g(self.pre), g(self.add), g(self.dele)


@dataclass(frozen=True)
class ObjectKind:
    name: str
    shape: str
    size: tuple[float, ...]
    mass_range: tuple[float, float]
    grippers: tuple[str, ...]
    label: str = ""                 # how people call it ("can / bottle")

    @property
    def half_height(self) -> float:
        if self.shape == "box":
            return self.size[2]
        if self.shape == "cylinder":
            return self.size[1]
        return self.size[0]                         # sphere radius


@dataclass(frozen=True)
class RobotProfile:
    name: str
    adapter: str
    payload_kg: float
    grippers: tuple[str, ...]
    speed_mps: float
    mass_kg: float
    model: str = ""                 # adapter-specific robot model key (e.g. "panda")
    label: str = ""                 # human-readable robot name
    role: str = ""                  # what it is for, in plain words ("Heavy-duty handling robot")
    summary: str = ""               # what it can handle, in plain words


@dataclass(frozen=True)
class Catalogue:
    version: int
    safety_factor: float
    energy: dict[str, float]
    goal_predicates: dict[str, tuple[str, ...]]
    operators: dict[str, Operator]
    grippers: tuple[str, ...]
    object_kinds: dict[str, ObjectKind]
    robot_profiles: dict[str, RobotProfile]


def load_catalogue(path: str | Path | None = None) -> Catalogue:
    path = Path(path) if path else CONFIG_DIR / "catalogue" / "v1.yaml"
    raw = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    grippers = tuple(raw["grippers"])

    ops = {}
    for name, o in raw["operators"].items():
        params = dict(o["params"])
        facts = {k: tuple(parse_fact(f) for f in o.get(k, [])) for k in ("pre", "add", "del")}
        for fs in facts.values():
            for pred, args in fs:
                unknown = [a for a in args if a not in params]
                if unknown:
                    raise ValueError(f"operator {name}: {pred} uses unknown parameter(s) {unknown}")
        ops[name] = Operator(name, params, facts["pre"], facts["add"], facts["del"], dict(o["task"]))

    kinds = {}
    for name, k in raw["object_kinds"].items():
        bad = set(k["grippers"]) - set(grippers)
        if bad:
            raise ValueError(f"object kind {name}: unknown grippers {bad}")
        kinds[name] = ObjectKind(name, k["shape"], tuple(k["size"]), tuple(k["mass"]), tuple(k["grippers"]),
                                 k.get("label", name))

    profiles = {}
    for name, p in raw["robot_profiles"].items():
        bad = set(p["grippers"]) - set(grippers)
        if bad:
            raise ValueError(f"robot profile {name}: unknown grippers {bad}")
        profiles[name] = RobotProfile(name, p["adapter"], float(p["payload_kg"]), tuple(p["grippers"]),
                                      float(p["speed_mps"]), float(p["mass_kg"]), p.get("model", ""),
                                      p.get("label", name), p.get("role", ""), p.get("summary", ""))

    preds = {n: tuple(v["args"]) for n, v in raw["goal_predicates"].items()}
    return Catalogue(int(raw["version"]), float(raw["safety_factor"]), dict(raw["energy"]), preds,
                     ops, grippers, kinds, profiles)

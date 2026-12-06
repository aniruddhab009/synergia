"""Energy calibration: how far the bids' predicted energy is from the energy measured in simulation,
and which coefficients would fit the saved runs better (`synergia calibrate-energy`).

The prediction model (allocation.costs) is
    E = c_r * [m_r * d_approach + (m_r + m_obj) * d_carry] + manip_J        per task
Each winning bid in a saved run gives its own E and, with the coefficients it was made with, the
"motion" term  X = (E - manip_J) / c_r.  For every robot in every successful run:
    predicted = sum of its winning bids,   measured = metrics.measured_energy_J[robot]
    and the fit is  measured ~ c_r * sum(X) + manip_J * n_tasks,
done per robot profile (a ViperX on a TidyBot base and a two-wheel carrier use energy very
differently), by non-negative least squares. The report gives the error before, the in-sample error
after, and the leave-one-run-out error, which is the honest number: if it is not clearly lower than
"before", the suggested coefficients are not worth using.

Until a team's profiles have coefficients in the catalogue (energy.profiles), every energy figure the
system shows is an uncalibrated model estimate, and energy "savings" claims are premature.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np


@dataclass
class Sample:
    run: str
    robot: str
    profile: str
    n_tasks: int
    motion: float              # sum of X over the robot's winning bids (kg*m)
    predicted_J: float
    measured_J: float


@dataclass
class Fit:
    profile: str
    samples: list[Sample] = field(default_factory=list)
    c_r: float = 0.0
    manip_J: float = 0.0
    mae_before: float = 0.0
    bias_before: float = 0.0   # mean(predicted - measured): > 0 means overpredicted
    mae_after: float = 0.0
    mae_loo: float | None = None


def collect(runs_dir: str | Path, coeffs: dict) -> tuple[list[Sample], list[str]]:
    """Samples from every successful saved run. `coeffs` = the catalogue's energy block, used for runs
    that did not record the coefficients their bids were made with."""
    out, skipped = [], []
    for d in sorted(Path(runs_dir).iterdir()) if Path(runs_dir).is_dir() else []:
        res, rounds, team = d / "result.json", d / "rounds.jsonl", d / "team.json"
        if not (res.exists() and rounds.exists() and team.exists()):
            continue
        try:
            r = json.loads(res.read_text(encoding="utf-8"))
            if r.get("status") != "SUCCESS":
                skipped.append(f"{d.name}: {r.get('status')}")
                continue
            measured = r.get("metrics", {}).get("measured_energy_J", {})
            tm = json.loads(team.read_text(encoding="utf-8"))
            run_meta = json.loads((d / "run.json").read_text(encoding="utf-8")) if (d / "run.json").exists() else {}
            e = run_meta.get("energy_model") or coeffs
            per: dict[str, list] = {}
            for line in rounds.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                rd = json.loads(line)
                bids = {(b["robot"], b["task"]): b for b in rd.get("bids", [])}
                for task, robot in rd.get("assignment", {}).items():
                    b = bids.get((robot, task))
                    if b is not None:
                        per.setdefault(robot, []).append(b["energy_mJ"] / 1000)
            for robot, bids_J in per.items():
                if robot not in measured:
                    continue
                prof = tm.get(robot, {}).get("profile", "?")
                ce = (e.get("profiles", {}).get(prof) or e)
                motion = sum((x - ce["manip_J"]) / ce["c_r"] for x in bids_J)
                out.append(Sample(d.name, robot, prof, len(bids_J), motion, sum(bids_J), float(measured[robot])))
        except (ValueError, KeyError, TypeError, OSError) as ex:
            skipped.append(f"{d.name}: unreadable ({ex})")
    return out, skipped


def _nnls2(X: np.ndarray, y: np.ndarray) -> tuple[float, float]:
    """Least squares y ~ a*X[:,0] + b*X[:,1] with a, b >= 0 (two unknowns: try every active set)."""
    best, best_err = (0.0, 0.0), float(np.sum(y ** 2))
    cands = []
    if len(y) >= 2:
        sol, *_ = np.linalg.lstsq(X, y, rcond=None)
        cands.append((float(sol[0]), float(sol[1])))
    for j in (0, 1):
        den = float(X[:, j] @ X[:, j])
        if den > 0:
            v = float(X[:, j] @ y) / den
            cands.append((v, 0.0) if j == 0 else (0.0, v))
    for a, b in cands:
        if a < 0 or b < 0:
            continue
        err = float(np.sum((X @ np.array([a, b]) - y) ** 2))
        if err < best_err:
            best, best_err = (a, b), err
    return best


def fit(samples: list[Sample]) -> list[Fit]:
    fits = []
    for prof in sorted({s.profile for s in samples}):
        ss = [s for s in samples if s.profile == prof]
        X = np.array([[s.motion, s.n_tasks] for s in ss], float)
        y = np.array([s.measured_J for s in ss], float)
        pred = np.array([s.predicted_J for s in ss], float)
        f = Fit(prof, ss)
        f.c_r, f.manip_J = _nnls2(X, y)
        f.mae_before = float(np.mean(np.abs(pred - y)))
        f.bias_before = float(np.mean(pred - y))
        f.mae_after = float(np.mean(np.abs(X @ np.array([f.c_r, f.manip_J]) - y)))
        runs = sorted({s.run for s in ss})
        if len(runs) >= 3:                                          # leave one run out
            errs = []
            for held in runs:
                tr = [i for i, s in enumerate(ss) if s.run != held]
                te = [i for i, s in enumerate(ss) if s.run == held]
                a, b = _nnls2(X[tr], y[tr])
                errs += list(np.abs(X[te] @ np.array([a, b]) - y[te]))
            f.mae_loo = float(np.mean(errs))
        fits.append(f)
    return fits


def report(runs_dir: str | Path, coeffs: dict) -> tuple[list[Fit], list[str]]:
    samples, skipped = collect(runs_dir, coeffs)
    fits = fit(samples)
    lines = [f"Energy calibration from {len({s.run for s in samples})} successful runs in {runs_dir} "
             f"({len(samples)} robot-runs; {len(skipped)} runs skipped)."]
    if not samples:
        return fits, lines + ["No usable runs. Run some missions first (each saves a run directory)."]
    lines.append(f"Current model: c_r = {coeffs['c_r']} J/(kg m), manip_J = {coeffs['manip_J']} J per task.")
    lines.append("")
    lines.append(f"{'profile':10s} {'n':>3s} {'MAE now':>9s} {'bias now':>9s} {'c_r fit':>8s} {'manip fit':>9s} "
                 f"{'MAE fit':>8s} {'MAE held-out':>12s}")
    for f in fits:
        loo = f"{f.mae_loo:10.2f} J" if f.mae_loo is not None else "   (<3 runs)"
        lines.append(f"{f.profile:10s} {len(f.samples):3d} {f.mae_before:7.2f} J {f.bias_before:+7.2f} J "
                     f"{f.c_r:8.3f} {f.manip_J:7.2f} J {f.mae_after:6.2f} J {loo}")
    worth = [f for f in fits if f.mae_loo is not None and f.mae_loo < 0.8 * f.mae_before]
    lines.append("")
    if worth:
        lines.append("Suggested catalogue entry (configs/catalogue/v1.yaml, under energy:), only for profiles whose "
                     "held-out error is at least 20% lower than now:")
        lines.append("  profiles:")
        for f in worth:
            lines.append(f"    {f.profile}: {{c_r: {f.c_r:.4f}, manip_J: {f.manip_J:.2f}}}")
    else:
        lines.append("No profile has enough runs for a held-out improvement of 20% or more; keep the current model "
                     "and treat energy figures as uncalibrated estimates.")
    lines.append("bias > 0 means the bids overpredict energy; < 0 means they underpredict.")
    return fits, lines


def is_calibrated(cat, profiles) -> bool:
    """True when the catalogue has fitted energy coefficients for every given robot profile."""
    have = cat.energy.get("profiles", {}) if isinstance(cat.energy, dict) else {}
    return bool(profiles) and all(p in have for p in profiles)

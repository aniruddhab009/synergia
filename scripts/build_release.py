"""Put the built web app inside the Python package, and optionally make the offline release zip
(UI revamp plan v2.1 §12).

    pnpm -C web build                             # first: the web app, into web/dist
    python scripts/build_release.py               # copies web/dist into src/synergia/api/static
    python scripts/build_release.py --zip         # ...and writes release/synergia-<version>-offline.zip

`synergia serve` serves src/synergia/api/static when it holds a build (git-ignored; setuptools ships it as
package data). The zip is a complete checkout for a machine with no Node and no network at run time:

- every file git tracks, plus the web build (source maps left out);
- the robot models from MuJoCo Menagerie (third_party/menagerie, fetched by scripts/fetch_menagerie.py),
  each folder with its own licence, so a live mission needs no download;
- a few recorded demo runs in runs/, so `synergia serve --replay-only` has something to open;
- the web app's third-party licences (release/web-licenses.json, if `pnpm licenses list` wrote it), by
  package, without the build machine's paths.

Installing still needs Python and its packages once (`pip install -e ".[web]"`); see README, "Offline
release". The fonts, the 3D lighting (a procedural room, no image), Graphviz (WebAssembly inside its own
script) and the PDF writer are all inside the web build: nothing is fetched from a CDN.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tomllib
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "web" / "dist"
STATIC = ROOT / "src" / "synergia" / "api" / "static"
MENAGERIE = ROOT / "third_party" / "menagerie"
FIXTURE_RUNS = ROOT / "tests" / "fixtures" / "runs"
LICENSES = ROOT / "release" / "web-licenses.json"     # `pnpm licenses list --prod --json`, from CI
# demo runs for the release: a success, a partial outcome, a timeout, and the matched pair for comparison
DEMO_RUNS = ["uc2_ex2_success", "partly_unassignable", "failed_timeout", "compare_seed3", "compare_seed11"]


def version() -> str:
    return tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]


def copy_static() -> int:
    """web/dist -> src/synergia/api/static, without source maps. Returns the number of files copied."""
    if not (DIST / "index.html").exists():
        raise SystemExit("web/dist has no build: run `pnpm -C web build` first")
    if STATIC.exists():
        shutil.rmtree(STATIC)
    shutil.copytree(DIST, STATIC, ignore=shutil.ignore_patterns("*.map"))
    return sum(1 for p in STATIC.rglob("*") if p.is_file())


def web_licenses(path: Path) -> str:
    """pnpm's licence list by licence, each package with its versions, homepage and author: no local paths."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    keep = ("name", "versions", "license", "author", "homepage", "description")
    out = {lic: sorted(({k: p[k] for k in keep if k in p} for p in pkgs), key=lambda p: p.get("name", ""))
           for lic, pkgs in sorted(raw.items())}
    return json.dumps(out, indent=1) + "\n"


def tracked() -> list[Path]:
    out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, check=True, capture_output=True).stdout
    return [ROOT / p for p in out.decode("utf-8").split("\0") if p and (ROOT / p).is_file()]


def write_zip(out_dir: Path, *, menagerie: bool) -> Path:
    if menagerie and not (MENAGERIE / "LICENSE").exists():
        raise SystemExit("third_party/menagerie is missing: run `python scripts/fetch_menagerie.py` first "
                         "(or pass --no-menagerie for a zip that fetches the robot models on first use)")
    name = f"synergia-{version()}-offline"
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / f"{name}.zip"
    entries: dict[str, Path] = {}
    for p in tracked():
        entries[p.relative_to(ROOT).as_posix()] = p
    for p in STATIC.rglob("*"):
        if p.is_file():
            entries[f"src/synergia/api/static/{p.relative_to(STATIC).as_posix()}"] = p
    if menagerie:
        for p in MENAGERIE.rglob("*"):
            rel = p.relative_to(MENAGERIE)
            if p.is_file() and rel.parts[0] != ".git":
                entries[f"third_party/menagerie/{rel.as_posix()}"] = p
    for run in DEMO_RUNS:
        for p in (FIXTURE_RUNS / run).rglob("*"):
            if p.is_file():
                entries[f"runs/{run}/{p.relative_to(FIXTURE_RUNS / run).as_posix()}"] = p
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for arc in sorted(entries):
            z.write(entries[arc], f"{name}/{arc}")
        if LICENSES.exists():
            z.writestr(f"{name}/THIRD_PARTY_WEB_LICENSES.json", web_licenses(LICENSES))
    return target


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--zip", action="store_true", help="also write the offline release zip")
    ap.add_argument("--out", default=str(ROOT / "release"), help="folder for the zip (default: release/)")
    ap.add_argument("--no-menagerie", action="store_true", help="leave the robot models out of the zip")
    a = ap.parse_args(argv)
    n = copy_static()
    print(f"web build copied into {STATIC.relative_to(ROOT)} ({n} files)")
    if a.zip:
        z = write_zip(Path(a.out), menagerie=not a.no_menagerie)
        print(f"wrote {z} ({z.stat().st_size / 1e6:.1f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())

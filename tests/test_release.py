"""Packaging (UI revamp plan v2.1 §12): the web build goes inside the package, is served with the right types
on any machine, and the offline release zip holds what a machine with no network needs at run time."""
import importlib.util
import mimetypes
import os
import zipfile
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from synergia.api import app as app_module  # noqa: E402
from synergia.api import create_app  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("build_release", ROOT / "scripts" / "build_release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


def _build(d: Path, stamp: float | None = None) -> Path:
    (d / "assets").mkdir(parents=True)
    (d / "index.html").write_text("<!doctype html><title>x</title>")
    (d / "assets" / "index-1.js").write_text("export {}")
    (d / "assets" / "index-1.js.map").write_text("{}")
    (d / "assets" / "viz.wasm").write_bytes(b"\0asm")
    (d / "assets" / "plex.woff2").write_bytes(b"wOF2")
    if stamp is not None:
        os.utime(d / "index.html", (stamp, stamp))
    return d


def test_scripts_are_served_as_javascript_whatever_the_registry_says(tmp_path):
    mimetypes.add_type("text/plain", ".js")         # what a Windows registry often says
    import importlib
    importlib.reload(app_module)                    # the server pins the types again at import
    c = TestClient(app_module.create_app(static_dir=_build(tmp_path / "web")))
    assert c.get("/assets/index-1.js").headers["content-type"].startswith("text/javascript")
    assert c.get("/assets/viz.wasm").headers["content-type"] == "application/wasm"
    assert c.get("/assets/plex.woff2").headers["content-type"] == "font/woff2"


def test_the_newer_build_is_served(tmp_path, monkeypatch):
    packaged, checkout = _build(tmp_path / "static", 1_000), _build(tmp_path / "dist", 2_000)
    monkeypatch.setattr(app_module, "STATIC", packaged)
    monkeypatch.setattr(app_module, "WEB_DIST", checkout)
    assert app_module.default_static() == checkout
    os.utime(packaged / "index.html", (3_000, 3_000))
    assert app_module.default_static() == packaged
    monkeypatch.setattr(app_module, "WEB_DIST", tmp_path / "nothing")
    assert app_module.default_static() == packaged


def test_the_build_is_copied_into_the_package_without_source_maps(tmp_path, monkeypatch):
    monkeypatch.setattr(release, "DIST", _build(tmp_path / "dist"))
    monkeypatch.setattr(release, "STATIC", tmp_path / "pkg" / "static")
    assert release.copy_static() == 4
    assert not list((tmp_path / "pkg" / "static").rglob("*.map"))
    assert TestClient(create_app(static_dir=tmp_path / "pkg" / "static")).get("/runs").status_code == 200


def test_no_build_no_copy(tmp_path, monkeypatch):
    monkeypatch.setattr(release, "DIST", tmp_path / "empty")
    with pytest.raises(SystemExit, match="pnpm -C web build"):
        release.copy_static()


def test_the_offline_zip_holds_the_checkout_the_build_and_demo_runs(tmp_path, monkeypatch):
    static = _build(tmp_path / "static")
    (static / "assets" / "index-1.js.map").unlink()
    monkeypatch.setattr(release, "STATIC", static)
    monkeypatch.setattr(release, "ROOT", ROOT)
    z = release.write_zip(tmp_path / "out", menagerie=False)
    prefix = f"synergia-{release.version()}-offline/"
    assert z.name == prefix.rstrip("/") + ".zip"
    names = set(zipfile.ZipFile(z).namelist())
    assert all(n.startswith(prefix) for n in names)
    for must in ("pyproject.toml", "README.md", "src/synergia/cli.py", "configs/robots.yaml",
                 "src/synergia/api/static/index.html", "src/synergia/api/static/assets/viz.wasm",
                 "scripts/fetch_menagerie.py", "runs/uc2_ex2_success/run.json",
                 "runs/compare_seed11/events.ndjson"):
        assert prefix + must in names, must
    assert not any("/.git/" in n or n.endswith(".map") for n in names)


def test_the_web_licences_keep_no_paths_of_the_build_machine(tmp_path):
    raw = tmp_path / "web-licenses.json"
    raw.write_text('{"MIT": [{"name": "three", "versions": ["0.180.0"], "license": "MIT", '
                   '"paths": ["/home/someone/web/node_modules/three"], "homepage": "https://threejs.org"}]}')
    out = release.web_licenses(raw)
    assert "/home/someone" not in out and '"three"' in out and "threejs.org" in out

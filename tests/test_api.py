"""The web API skeleton (UI revamp plan §3.2, Phase 0): health, errors, SPA fallback, the OpenAPI document."""
import json
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

import synergia  # noqa: E402
from synergia.api import create_app  # noqa: E402
from synergia.api.app import HOST, PORT  # noqa: E402
from synergia.api.openapi import document  # noqa: E402
from synergia.runs import RECORDER_VERSION  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]


def test_health_reports_versions():
    r = TestClient(create_app(api_only=True)).get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok" and body["model_hash"] is None and body["replay_only"] is False
    assert body["versions"]["synergia"] == synergia.__version__ and body["versions"]["recorder"] == RECORDER_VERSION


def test_unknown_endpoint_is_a_plain_error():
    r = TestClient(create_app(api_only=True)).get("/api/nope")
    assert r.status_code == 404 and set(r.json()) >= {"code", "message"}


def test_spa_fallback_serves_index_but_not_for_api(tmp_path):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>x</title>")
    (tmp_path / "assets" / "a.js").write_text("1")
    c = TestClient(create_app(static_dir=tmp_path))
    assert c.get("/dev/gallery").text.startswith("<!doctype html>")
    assert c.get("/assets/a.js").text == "1"
    r = c.get("/api/missing")
    assert r.status_code == 404 and r.json()["code"] in ("not_found", "http_404")


def test_spa_never_serves_a_file_outside_the_build(tmp_path):
    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    (web / "index.html").write_text("<!doctype html><title>x</title>")
    (tmp_path / "secret.txt").write_text("nope")
    c = TestClient(create_app(static_dir=web))
    for path in ("/../secret.txt", "/%2e%2e/secret.txt", "/..%2Fsecret.txt", "/runs/x"):
        r = c.get(path)
        assert r.status_code == 200 and "nope" not in r.text, path


def test_server_binds_localhost_only():
    assert (HOST, PORT) == ("127.0.0.1", 8600)


def test_committed_openapi_document_is_current():
    """CI also regenerates the TypeScript types from it and fails on any difference."""
    committed = json.loads((ROOT / "web" / "openapi.json").read_text(encoding="utf-8"))
    assert committed == json.loads(json.dumps(document(), sort_keys=True))

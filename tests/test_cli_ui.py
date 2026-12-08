"""`synergia ui` opens the web interface; `synergia ui --legacy` keeps the Streamlit dashboard for this release
(UI revamp plan v2.1, Phase 5). No server is started here: uvicorn, the browser and Streamlit are stand-ins."""
from __future__ import annotations

import subprocess
import sys
import threading
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("uvicorn")

import uvicorn  # noqa: E402

from synergia import cli  # noqa: E402
from synergia.api import app as api_app  # noqa: E402


@pytest.fixture
def served(monkeypatch, tmp_path):
    """uvicorn.run and the browser thread recorded instead of run; a web build present."""
    calls: dict = {"run": [], "opened": []}
    monkeypatch.setattr(uvicorn, "run", lambda app, host, port: calls["run"].append((host, port)))
    monkeypatch.setattr(cli, "_open_when_up", lambda url, wait_s=30.0: calls["opened"].append(url))
    monkeypatch.setattr(threading.Thread, "start", lambda self: self.run())
    (tmp_path / "index.html").write_text("<!doctype html>", encoding="utf-8")
    (tmp_path / "assets").mkdir()
    monkeypatch.setattr(api_app, "default_static", lambda: tmp_path)
    return calls


def test_ui_serves_the_web_app_and_opens_the_browser(served, capsys):
    assert cli.main(["ui"]) == 0
    assert served["run"] == [("127.0.0.1", 8600)]
    assert served["opened"] == ["http://127.0.0.1:8600/"]
    assert "http://127.0.0.1:8600/" in capsys.readouterr().out


def test_ui_options_port_no_browser_and_replay_only(served, monkeypatch):
    made = []
    real = api_app.create_app
    monkeypatch.setattr("synergia.api.create_app", lambda **kw: made.append(kw) or real(api_only=True))
    assert cli.main(["ui", "--port", "8700", "--no-browser", "--replay-only", "--runs", "somewhere"]) == 0
    assert served["run"] == [("127.0.0.1", 8700)]
    assert served["opened"] == []
    assert made == [{"replay_only": True, "runs_dir": Path("somewhere")}]


def test_ui_without_a_web_build_says_how_to_get_one(served, monkeypatch, capsys):
    monkeypatch.setattr(api_app, "default_static", lambda: None)
    assert cli.main(["ui"]) == 1
    out = capsys.readouterr().out
    assert "pnpm --dir web build" in out and "synergia ui --legacy" in out
    assert served["run"] == [] and served["opened"] == []


def test_serve_never_opens_a_browser_and_runs_without_a_build(served, monkeypatch):
    monkeypatch.setattr(api_app, "default_static", lambda: None)
    assert cli.main(["serve", "--replay-only"]) == 0
    assert served["run"] == [("127.0.0.1", 8600)]
    assert served["opened"] == []


def test_ui_legacy_starts_the_streamlit_dashboard(monkeypatch):
    calls = []
    monkeypatch.setattr(subprocess, "call", lambda argv: calls.append(argv) or 0)
    assert cli.main(["ui", "--legacy"]) == 0
    argv = calls[0]
    assert argv[:4] == [sys.executable, "-m", "streamlit", "run"]
    assert argv[4].endswith(str(Path("ui") / "app.py"))
    assert argv[argv.index("--server.port") + 1] == "8501"


def test_the_browser_opens_once_the_server_answers(monkeypatch):
    import urllib.request
    import webbrowser

    answers = iter([OSError("not yet"), OSError("not yet"), None])

    class Ok:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    def urlopen(url, timeout):
        a = next(answers)
        if a is not None:
            raise a
        assert url == "http://127.0.0.1:8600/api/health"
        return Ok()

    opened = []
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(webbrowser, "open", opened.append)
    monkeypatch.setattr(cli.time, "sleep", lambda s: None)
    cli._open_when_up("http://127.0.0.1:8600/")
    assert opened == ["http://127.0.0.1:8600/"]

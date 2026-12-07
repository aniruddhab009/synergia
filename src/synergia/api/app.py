"""App factory. Binds 127.0.0.1 only (see synergia.cli `serve`). Serves the packaged web build, when
there is one, with a single-page-app fallback."""
from __future__ import annotations

import asyncio
import mimetypes
import platform
from contextlib import asynccontextmanager
from pathlib import Path

import fastapi
import mujoco
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

import synergia
from synergia import REPO_ROOT
from synergia.runs import RECORDER_VERSION

from . import ws
from .hub import EventHub
from .routes import compare, missions, runs, scene, session, verify, workspaces
from .routes.missions import IdempotencyStore
from .schemas import ApiError, Health, Versions

HOST, PORT = "127.0.0.1", 8600
STATIC = Path(__file__).resolve().parent / "static"          # the web build, copied in by CI (git-ignored)
WEB_DIST = REPO_ROOT / "web" / "dist"                        # `pnpm --dir web build` in a checkout


def default_static() -> Path | None:
    """The newer of the packaged build and a checkout's own `web/dist` (a packaged copy left behind by
    scripts/build_release.py never hides a fresh `pnpm build`), else none (API only)."""
    built = [d for d in (STATIC, WEB_DIST) if (d / "index.html").exists()]
    return max(built, key=lambda d: (d / "index.html").stat().st_mtime) if built else None


# Windows takes MIME types from its registry, where `.js` is often text/plain: browsers then refuse the
# app's module scripts. Pin the types the build uses, whatever the machine says.
for _ext, _type in ((".js", "text/javascript"), (".mjs", "text/javascript"), (".css", "text/css"),
                    (".wasm", "application/wasm"), (".svg", "image/svg+xml"), (".woff2", "font/woff2"),
                    (".woff", "font/woff"), (".json", "application/json")):
    mimetypes.add_type(_type, _ext)


def create_app(replay_only: bool = False, static_dir: Path | None = None, runs_dir: Path | None = None,
               *, api_only: bool = False, scene_cache: Path | None = None, live_realtime: bool = True,
               hub: EventHub | None = None) -> FastAPI:
    """`static_dir` defaults to `default_static()`; `api_only` serves no web build at all (tests). Exported 3D
    scenes are cached in `scene_cache`, by default `<runs>/.cache/scene` (plan §3.3).
    `live_realtime=False` runs live sessions as fast as the machine can (tests); `hub` replaces the default
    EventHub (tests with small queues)."""
    from synergia.session import SessionManager

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.hub.bind(asyncio.get_running_loop())
        yield
        app.state.sessions.stop()                              # a running mission is recorded as cancelled

    app = FastAPI(title="SYNERGIA", version=synergia.__version__, docs_url="/api/docs",
                  openapi_url="/api/openapi.json", redoc_url=None, lifespan=lifespan)
    app.state.replay_only = replay_only
    app.state.model_hash = None                                # the live session's, while one runs
    app.state.runs_dir = Path(runs_dir) if runs_dir is not None else REPO_ROOT / "runs"
    app.state.scene_cache = Path(scene_cache) if scene_cache is not None else app.state.runs_dir / ".cache" / "scene"
    app.state.hub = hub or EventHub()
    app.state.sessions = SessionManager()
    app.state.live_lock = asyncio.Lock()
    app.state.live_realtime = live_realtime
    app.state.idempotency = IdempotencyStore()
    app.state.session_workspace = None                         # the live session's workspace dict

    @app.exception_handler(StarletteHTTPException)
    async def _error(_request, exc: StarletteHTTPException):
        body = exc.detail if isinstance(exc.detail, dict) else {"code": f"http_{exc.status_code}",
                                                                 "message": str(exc.detail)}
        return JSONResponse(ApiError(**body).model_dump(), status_code=exc.status_code)

    @app.exception_handler(RequestValidationError)
    async def _invalid(_request, exc: RequestValidationError):
        """A request the API cannot use: the first problem, in the same plain shape as every other error."""
        first = (exc.errors() or [{}])[0]
        loc = [str(p) for p in first.get("loc", ()) if p not in ("body", "query", "header", "path")]
        field = ".".join(loc) or None
        msg = first.get("msg", "invalid request")
        return JSONResponse(ApiError(code="invalid_request", field=field,
                                     message=f"{field}: {msg}" if field else msg).model_dump(), status_code=422)

    @app.get("/api/health", response_model=Health, responses={500: {"model": ApiError}}, tags=["system"])
    def health() -> Health:
        """The server is up; which versions it runs."""
        return Health(status="ok", replay_only=app.state.replay_only, model_hash=app.state.model_hash,
                      versions=Versions(synergia=synergia.__version__, mujoco=mujoco.__version__,
                                        python=platform.python_version(), fastapi=fastapi.__version__,
                                        recorder=RECORDER_VERSION))

    app.include_router(runs.router)
    app.include_router(verify.router)
    app.include_router(compare.router)
    app.include_router(scene.router)
    app.include_router(session.router)
    app.include_router(workspaces.router)
    app.include_router(missions.router)
    app.include_router(ws.router)

    web = None if api_only else (static_dir or default_static())
    if web is not None and (web / "index.html").exists():
        root = web.resolve()
        app.mount("/assets", StaticFiles(directory=root / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            if path.startswith(("api/", "ws")):
                raise StarletteHTTPException(404, {"code": "not_found", "message": f"no such endpoint: /{path}"})
            f = (root / path).resolve()
            # a file of the build, never one outside it; every other path is a route of the app
            inside = f.is_relative_to(root) and f.is_file()
            return FileResponse(f if path and inside else root / "index.html")

    return app

"""The web app's API (UI revamp plan v2.1, §3.2). Phase 0: the app factory, /api/health and the schema
the TypeScript types are generated from. Install with the `web` extra."""
from .app import create_app

__all__ = ["create_app"]

"""Write the OpenAPI document the TypeScript types are generated from:

    python -m synergia.api.openapi web/openapi.json

CI regenerates it and web/src/api/schema.d.ts and fails if either differs from the committed files."""
from __future__ import annotations

import json
import sys
from pathlib import Path

from .app import create_app


def document() -> dict:
    return create_app(static_dir=None).openapi()


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    text = json.dumps(document(), indent=2, sort_keys=True) + "\n"
    if argv:
        Path(argv[0]).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())

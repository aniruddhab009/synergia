"""Robot-agnostic rule: the core never imports robot adapters (implementation plan §3)."""
import ast
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src" / "synergia"
CORE = ["contracts", "catalogue", "planner", "allocation", "compiler", "evaluator"]


def _imports(path: Path):
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            yield node.module
        elif isinstance(node, ast.Import):
            yield from (a.name for a in node.names)


def test_core_does_not_import_adapters():
    bad = []
    for pkg in CORE:
        for f in (SRC / pkg).rglob("*.py"):
            bad += [f"{f.relative_to(SRC)} imports {m}" for m in _imports(f) if m.startswith("synergia.adapters")]
    assert not bad, bad


def test_contracts_import_nothing_from_synergia():
    for f in (SRC / "contracts").rglob("*.py"):
        assert not [m for m in _imports(f) if m.startswith("synergia")], f

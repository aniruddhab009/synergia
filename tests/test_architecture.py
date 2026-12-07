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


def test_only_robot_agents_decide_allocations():
    """No central allocator: outside the allocation package, only the robot agent computes an award.
    The dashboard may recompute one from the logged bids, but only to audit the ledger."""
    allowed = {"agents/agent.py", "ui/app.py"}
    callers = set()
    for f in SRC.rglob("*.py"):
        rel = f.relative_to(SRC).as_posix()
        if rel.startswith("allocation/"):
            continue
        if "lexicographic_assign" in f.read_text(encoding="utf-8"):
            callers.add(rel)
    assert callers <= allowed, callers - allowed

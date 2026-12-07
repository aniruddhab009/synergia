"""Independent verification of a saved run, from its files alone (`synergia verify <run_dir>`).

It needs nothing from the run's process: the robots' public keys, the full ledger blocks and the full
signed message log are in the run directory. It checks
  - every ledger block: signatures, that the signed payloads name the block's round, graph and sender,
    the award hash, the bid digest, the chain links, and that each award is exactly what the
    allocator computes from the signed bids;
  - every message in messages.jsonl: its Ed25519 signature;
  - that the task graph hash in the ledger is the one in taskgraph.json.

The checks run over the files' bytes held in memory (`check_bundle`), so the web UI's `POST /api/verify` can hand
Python exactly the bytes the browser checked, edited or not (UI revamp plan §9.3). `verify_run` reads the same
files from a run directory and gives the same answer.
"""
from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from nacl.signing import VerifyKey

# the stored files verification reads: the browser fetches them unparsed and may send them back edited
BUNDLE_FILES = ("ledger.json", "messages.jsonl", "taskgraph.json", "taskgraph.canonical.json")

Status = Literal["pass", "fail", "unavailable"]


@dataclass
class Report:
    """`ok` and `lines` are `synergia verify`'s answer. `parts` splits it for the UI: the task graph, the signed
    ledger records (without the allocator) and the message log, each passed, failed or unavailable. `awards`
    re-derives each block's award from its signed bids (the "award recomputed" verdict, plan §9.3)."""
    ok: bool
    lines: list[str]
    no_ledger: bool = False
    parts: list[dict] = field(default_factory=list)      # {"part", "status", "line"}
    awards: list[dict] = field(default_factory=list)     # {"index", "round", "status", "line"}


def read_bundle(run_dir: str | Path) -> dict[str, bytes]:
    """The run's verification files as stored, by name; a missing file is left out."""
    path = Path(run_dir)
    return {n: (path / n).read_bytes() for n in BUNDLE_FILES if (path / n).is_file()}


def verify_run(run_dir: str | Path) -> tuple[bool, list[str]]:
    r = check_bundle(read_bundle(run_dir), where=str(Path(run_dir)))
    return r.ok, r.lines


def _json(raw: bytes):
    return json.loads(raw.decode("utf-8"))


def check_bundle(files: Mapping[str, bytes], where: str = "this run") -> Report:
    """Every check of `verify_run`, over the files' bytes. `where` names the run in the no-ledger line."""
    from synergia.agents.agent import decide_from_bids
    from synergia.bus import Envelope, verify
    from synergia.ledger import Block, verify_blocks

    out: list[str] = []
    parts: list[dict] = []

    def part(name: str, status: Status, line: str) -> None:
        parts.append({"part": name, "status": status, "line": line})

    if "ledger.json" not in files:
        return Report(False, [f"{where}: no ledger.json (the mission ended before any bidding)"], no_ledger=True)
    try:
        ledger = _json(files["ledger.json"])
    except ValueError as ex:
        line = f"FAIL ledger: ledger.json is not readable JSON ({ex})"
        return Report(False, [line, "NOT VERIFIED"], parts=[{"part": "ledger", "status": "fail", "line": line}])
    if not isinstance(ledger, dict) or not ledger.get("public_keys"):
        line = ("this run was saved before full ledgers and public keys were recorded; it cannot be "
                "verified independently")
        return Report(False, [line], parts=[{"part": "ledger", "status": "fail", "line": line}])
    keys = {r: VerifyKey(bytes.fromhex(k)) for r, k in ledger["public_keys"].items()}
    graph_hash = ledger.get("graph_hash")
    ok = True

    tg = files.get("taskgraph.json")
    if tg is not None and graph_hash:
        import hashlib

        from synergia.contracts import canonical_json
        try:
            data = _json(tg)
            content = {"tasks": data.get("tasks", []), "edges": data.get("edges", [])}   # as TaskGraph.to_dict
            recomputed = hashlib.sha256(canonical_json(content).encode()).hexdigest()
        except (ValueError, AttributeError):
            data, recomputed = {}, None
        if recomputed is None:
            ok = False
            out.append("FAIL task graph: taskgraph.json is not readable JSON")
        elif recomputed != graph_hash:
            ok = False
            out.append("FAIL task graph: the tasks and edges in taskgraph.json do not hash to the graph "
                       "the robots signed")
        elif data.get("hash") not in (None, graph_hash):
            ok = False
            out.append("FAIL task graph: the hash stored in taskgraph.json is not the graph the robots signed")
        else:
            out.append("ok   task graph: matches the graph the robots signed")
        part("graph", "pass" if out[-1].startswith("ok") else "fail", out[-1])
    else:
        part("graph", "unavailable", "task graph: not checked (" +
             ("no taskgraph.json" if tg is None else "the ledger names no graph") + ")")

    try:
        blocks = [Block.from_dict(b) for b in ledger.get("blocks", [])]
    except (TypeError, KeyError) as ex:
        line = f"FAIL ledger: malformed block ({ex})"
        part("ledger", "fail", line)
        return Report(False, out + [line], parts=parts)

    def decide(bids):
        return decide_from_bids(bids, graph_hash or "").assignment

    good, msg = verify_blocks(blocks, keys, decide=decide, graph_hash=graph_hash)
    out.append(("ok   ledger: " if good else "FAIL ledger: ") + msg)
    ok &= good
    stored = [b.get("hash") for b in ledger.get("blocks", [])]
    hashes_ok = stored == [b.hash for b in blocks]
    if not hashes_ok:
        ok = False
        out.append("FAIL ledger: a stored block hash does not match the block's contents")

    # the same ledger checks without the allocator: the signed records alone (the allocator is the award verdict)
    signed, smsg = verify_blocks(blocks, keys, decide=None, graph_hash=graph_hash)
    if signed and not hashes_ok:
        signed, smsg = False, "a stored block hash does not match the block's contents"
    part("ledger", "pass" if signed else "fail", ("ok   ledger: " if signed else "FAIL ledger: ") + smsg)
    awards = [_award(b, keys, decide) for b in blocks]

    mp = files.get("messages.jsonl")
    if mp is not None:
        bad, n = [], 0
        try:
            text = mp.decode("utf-8")
        except UnicodeDecodeError:
            text, bad = "", ["messages.jsonl is not UTF-8 text"]
        for line in text.splitlines():
            if not line.strip():
                continue
            n += 1
            try:
                m = json.loads(line)
                env = Envelope(m["type"], m["round"], m["sender"], m["graph_hash"], m["body"], m.get("sig", ""))
            except (ValueError, KeyError, TypeError):
                bad.append(f"line {n} is not a message record")
                continue
            if m["sender"] not in keys or not verify(env, keys[m["sender"]]):
                bad.append(f"{m['type']} round {m['round']} from {m['sender']}")
        if bad:
            ok = False
            out.append(f"FAIL messages: {len(bad)} of {n} have an invalid signature: " + "; ".join(bad[:5]))
        else:
            out.append(f"ok   messages: all {n} signatures valid")
        part("messages", "pass" if not bad else "fail", out[-1])
    else:
        part("messages", "unavailable", "messages: not checked (no messages.jsonl)")
    out.append("VERIFIED" if ok else "NOT VERIFIED")
    return Report(ok, out, parts=parts, awards=awards)


def _award(b, keys: dict[str, VerifyKey], decide) -> dict:
    """One block's award re-derived from its stored, signed bids. Only bids whose signature holds are used:
    an award re-derived from forged bids would prove nothing."""
    from synergia.ledger.ledger import _signed

    row = {"index": b.index, "round": b.round}
    if b.bid_sets is None:
        return row | {"status": "unavailable", "line": f"block {b.index}: the bids were not stored in the ledger"}
    try:
        bids = {r: _signed(s["payload"], s["sig"], keys[r])["body"]["bids"] for r, s in sorted(b.bid_sets.items())}
        mine = decide(bids)
    except (ValueError, KeyError, TypeError, UnicodeDecodeError):
        return row | {"status": "unavailable",
                      "line": f"block {b.index}: the signed bids could not be read, so the award was not re-derived"}
    if mine == b.award:
        return row | {"status": "pass", "line": f"block {b.index}: the award is the allocator's result for the "
                                                "signed bids"}
    diff = sorted(t for t in set(mine) | set(b.award) if mine.get(t) != b.award.get(t))
    shown = ", ".join(f"{t}: recorded {b.award.get(t) or 'nobody'}, allocator {mine.get(t) or 'nobody'}"
                      for t in diff[:4])
    return row | {"status": "fail", "line": f"block {b.index}: the award differs from the allocator's ({shown})"}

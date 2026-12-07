"""Independent verification of a saved run, from its files alone (`synergia verify <run_dir>`).

It needs nothing from the run's process: the robots' public keys, the full ledger blocks and the full
signed message log are in the run directory. It checks
  - every ledger block: signatures, that the signed payloads name the block's round, graph and sender,
    the award hash, the bid digest, the chain links, and that each award is exactly what the
    allocator computes from the signed bids;
  - every message in messages.jsonl: its Ed25519 signature;
  - that the task graph hash in the ledger is the one in taskgraph.json.
"""
from __future__ import annotations

import json
from pathlib import Path

from nacl.signing import VerifyKey


def verify_run(run_dir: str | Path) -> tuple[bool, list[str]]:
    from synergia.agents.agent import decide_from_bids
    from synergia.bus import Envelope, verify
    from synergia.ledger import Block, verify_blocks

    path = Path(run_dir)
    out: list[str] = []
    lp = path / "ledger.json"
    if not lp.exists():
        return False, [f"{path}: no ledger.json (the mission ended before any bidding)"]
    ledger = json.loads(lp.read_text(encoding="utf-8"))
    if not ledger.get("public_keys"):
        return False, ["this run was saved before full ledgers and public keys were recorded; it cannot be "
                       "verified independently"]
    keys = {r: VerifyKey(bytes.fromhex(k)) for r, k in ledger["public_keys"].items()}
    graph_hash = ledger.get("graph_hash")
    ok = True

    tg = path / "taskgraph.json"
    if tg.exists() and graph_hash:
        import hashlib

        from synergia.contracts import canonical_json
        data = json.loads(tg.read_text(encoding="utf-8"))
        content = {"tasks": data.get("tasks", []), "edges": data.get("edges", [])}   # as TaskGraph.to_dict
        recomputed = hashlib.sha256(canonical_json(content).encode()).hexdigest()
        if recomputed != graph_hash:
            ok = False
            out.append("FAIL task graph: the tasks and edges in taskgraph.json do not hash to the graph "
                       "the robots signed")
        elif data.get("hash") not in (None, graph_hash):
            ok = False
            out.append("FAIL task graph: the hash stored in taskgraph.json is not the graph the robots signed")
        else:
            out.append("ok   task graph: matches the graph the robots signed")

    try:
        blocks = [Block.from_dict(b) for b in ledger.get("blocks", [])]
    except (TypeError, KeyError) as ex:
        return False, out + [f"FAIL ledger: malformed block ({ex})"]
    good, msg = verify_blocks(blocks, keys, decide=lambda bids: decide_from_bids(bids, graph_hash or "").assignment,
                              graph_hash=graph_hash)
    out.append(("ok   ledger: " if good else "FAIL ledger: ") + msg)
    ok &= good
    stored = [b.get("hash") for b in ledger.get("blocks", [])]
    if stored != [b.hash for b in blocks]:
        ok = False
        out.append("FAIL ledger: a stored block hash does not match the block's contents")

    mp = path / "messages.jsonl"
    if mp.exists():
        bad, n = [], 0
        for line in mp.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            m = json.loads(line)
            n += 1
            env = Envelope(m["type"], m["round"], m["sender"], m["graph_hash"], m["body"], m.get("sig", ""))
            if m["sender"] not in keys or not verify(env, keys[m["sender"]]):
                bad.append(f"{m['type']} round {m['round']} from {m['sender']}")
        if bad:
            ok = False
            out.append(f"FAIL messages: {len(bad)} of {n} have an invalid signature: " + "; ".join(bad[:5]))
        else:
            out.append(f"ok   messages: all {n} signatures valid")
    out.append("VERIFIED" if ok else "NOT VERIFIED")
    return ok, out

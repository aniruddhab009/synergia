"""Signed, hash-chained award log. One block per committed bidding round (certificate).

Every robot keeps its own copy. A block carries everything needed to re-check it independently:
  - every participant's signed BID_SET (payload + signature), so the bids cannot be altered;
  - every participant's signed ENDORSE of the award hash and the bid digest;
  - the award itself, whose hash is recomputed and must equal the endorsed hash;
  - the hash of the previous block.
`verify` checks all of it: signatures, that each signed payload names this block's round, graph
and sender, that the stored award/round/graph/bid digest match what was signed, the chain links,
and (optionally) that the award really is the allocator's result for the signed bids.

This is the "ledger, not blockchain" design: writers are known and sign everything, so no
proof-of-work or consensus protocol is needed.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass
from typing import Callable

from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey

from synergia.contracts import canonical_json

GENESIS = "0" * 64


def award_hash(round_: int, assignment: dict) -> str:
    """The hash every robot signs: the round number and the task -> robot assignment."""
    return hashlib.sha256(canonical_json({"round": round_, "assignment": assignment}).encode()).hexdigest()


def bids_digest(sigs_by_robot: dict[str, str]) -> str:
    """Digest of every signed bid set of a round (their signatures, in robot order)."""
    return hashlib.sha256("".join(sigs_by_robot[r] for r in sorted(sigs_by_robot)).encode()).hexdigest()


@dataclass(frozen=True)
class Block:
    index: int
    round: int
    graph_hash: str
    participants: tuple[str, ...]
    award: dict                       # task -> robot
    award_hash: str
    bids_digest: str                  # hash of every signed bid set in the round
    endorsements: dict                # robot -> signature (hex) over its ENDORSE message payload
    endorse_payloads: dict            # robot -> payload (hex) that was signed
    prev: str
    bid_sets: dict | None = None      # robot -> {"payload": hex, "sig": hex}: the signed BID_SET messages

    @property
    def hash(self) -> str:
        return hashlib.sha256(canonical_json(asdict(self)).encode()).hexdigest()

    def to_dict(self) -> dict:
        """Everything, at full length (for run files and independent verification)."""
        return asdict(self) | {"participants": list(self.participants), "hash": self.hash}

    @staticmethod
    def from_dict(d: dict) -> "Block":
        fields = {k: v for k, v in d.items() if k != "hash"}
        fields["participants"] = tuple(fields["participants"])
        return Block(**fields)


def _signed(payload_hex: str, sig_hex: str, key: VerifyKey) -> dict:
    """The signed message as a dict; raises ValueError if the signature does not verify."""
    raw = bytes.fromhex(payload_hex)
    try:
        key.verify(raw, bytes.fromhex(sig_hex))
    except BadSignatureError as ex:
        raise ValueError("bad signature") from ex
    return json.loads(raw.decode())


class Ledger:
    def __init__(self):
        self.blocks: list[Block] = []

    @property
    def head(self) -> str:
        return self.blocks[-1].hash if self.blocks else GENESIS

    def append(self, **fields) -> Block:
        b = Block(index=len(self.blocks), prev=self.head, **fields)
        self.blocks.append(b)
        return b

    def verify(self, keys: dict[str, VerifyKey], decide: Callable[[dict[str, list[dict]]], dict] | None = None,
               graph_hash: str | None = None) -> tuple[bool, str]:
        """keys: robot -> public key. decide: optional allocator, signed bids by robot -> assignment;
        when given, every award must equal its result. graph_hash: the mission's task graph, if known."""
        return verify_blocks(self.blocks, keys, decide, graph_hash)


def verify_blocks(blocks: list[Block], keys: dict[str, VerifyKey],
                  decide: Callable[[dict[str, list[dict]]], dict] | None = None,
                  graph_hash: str | None = None) -> tuple[bool, str]:
    prev = GENESIS
    for i, b in enumerate(blocks):
        where = f"block {b.index}"
        if b.index != i:
            return False, f"{where}: wrong index (expected {i})"
        if b.prev != prev:
            return False, f"{where}: broken link to the previous block"
        if graph_hash is not None and b.graph_hash != graph_hash:
            return False, f"{where}: belongs to a different task graph"
        parts = set(b.participants)
        if not parts or set(b.endorsements) != parts or set(b.endorse_payloads) != parts:
            return False, f"{where}: endorsements do not match the participants"
        if b.award_hash != award_hash(b.round, b.award):
            return False, f"{where}: the stored award does not match its hash (award was altered)"
        if set(b.award.values()) - parts:
            return False, f"{where}: a task was awarded to a robot that did not take part"
        # every participant signed exactly this round, graph, award and bid set
        for r in sorted(parts):
            if r not in keys:
                return False, f"{where}: unknown robot {r}"
            try:
                msg = _signed(b.endorse_payloads[r], b.endorsements[r], keys[r])
            except (ValueError, UnicodeDecodeError):
                return False, f"{where}: bad endorsement signature from {r}"
            body = msg.get("body", {})
            if (msg.get("type"), msg.get("sender"), msg.get("round"), msg.get("graph_hash")) != \
                    ("ENDORSE", r, b.round, b.graph_hash):
                return False, f"{where}: {r}'s endorsement is for another round, graph or sender"
            if body.get("award_hash") != b.award_hash:
                return False, f"{where}: {r} endorsed a different award"
            if body.get("bids_digest") != b.bids_digest:
                return False, f"{where}: {r} endorsed a different set of bids"
        # the bids themselves (blocks written before bid sets were stored skip this part)
        if b.bid_sets is not None:
            if set(b.bid_sets) != parts:
                return False, f"{where}: bid sets do not match the participants"
            bids: dict[str, list[dict]] = {}
            for r in sorted(parts):
                try:
                    msg = _signed(b.bid_sets[r]["payload"], b.bid_sets[r]["sig"], keys[r])
                except (ValueError, KeyError, UnicodeDecodeError):
                    return False, f"{where}: bad bid signature from {r}"
                if (msg.get("type"), msg.get("sender"), msg.get("round"), msg.get("graph_hash")) != \
                        ("BID_SET", r, b.round, b.graph_hash):
                    return False, f"{where}: {r}'s bids are for another round, graph or sender"
                bids[r] = msg["body"]["bids"]
            if bids_digest({r: b.bid_sets[r]["sig"] for r in parts}) != b.bids_digest:
                return False, f"{where}: bid digest does not match the signed bids"
            if decide is not None and decide(bids) != b.award:
                return False, f"{where}: the award is not the allocator's result for the signed bids"
        prev = b.hash
    extra = " and awards re-derived from the signed bids" if decide is not None else ""
    return True, f"{len(blocks)} blocks, chain intact, all signatures and fields valid{extra}"

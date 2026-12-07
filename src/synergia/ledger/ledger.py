"""Signed, hash-chained award log. One block per committed bidding round (certificate).

Every robot keeps its own copy. Because each block carries every participant's signed
endorsement of the same award, and links to the previous block's hash, tampering with any
past award breaks the chain. This is the "ledger, not blockchain" design: writers are known
and trusted to sign, so no proof-of-work or consensus protocol is needed.
"""
from __future__ import annotations

import hashlib
from dataclasses import asdict, dataclass

from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey

from synergia.contracts import canonical_json

GENESIS = "0" * 64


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

    @property
    def hash(self) -> str:
        return hashlib.sha256(canonical_json(asdict(self)).encode()).hexdigest()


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

    def verify(self, keys: dict[str, VerifyKey]) -> tuple[bool, str]:
        prev = GENESIS
        for b in self.blocks:
            if b.prev != prev:
                return False, f"block {b.index}: broken link"
            if set(b.endorsements) != set(b.participants):
                return False, f"block {b.index}: missing endorsements"
            for r, sig in b.endorsements.items():
                try:
                    keys[r].verify(bytes.fromhex(b.endorse_payloads[r]), bytes.fromhex(sig))
                except (BadSignatureError, KeyError, ValueError):
                    return False, f"block {b.index}: bad signature from {r}"
                if b.award_hash not in bytes.fromhex(b.endorse_payloads[r]).decode():
                    return False, f"block {b.index}: {r} endorsed a different award"
            prev = b.hash
        return True, f"{len(self.blocks)} blocks, chain intact, all signatures valid"

"""Simulated all-to-all message bus with Ed25519-signed envelopes.

The bus only delivers. It never decides anything: every robot agent receives the same messages
and computes the same award by itself. Delivery order can be shuffled (seeded) to show that the
decision does not depend on it. Every delivered envelope is logged for the run record.
"""
from __future__ import annotations

import hashlib
import random
from dataclasses import dataclass, field
from typing import Any, Callable

from nacl.exceptions import BadSignatureError
from nacl.signing import SigningKey, VerifyKey

from synergia.contracts import canonical_json


@dataclass(frozen=True)
class Envelope:
    type: str                      # REQUEST, BID_SET, ENDORSE, STATUS
    round: int
    sender: str
    graph_hash: str
    body: dict
    sig: str = ""

    def payload(self) -> bytes:
        return canonical_json({"type": self.type, "round": self.round, "sender": self.sender,
                               "graph_hash": self.graph_hash, "body": self.body}).encode()

    def digest(self) -> str:
        return hashlib.sha256(self.payload()).hexdigest()

    def to_dict(self) -> dict:
        return {"type": self.type, "round": self.round, "sender": self.sender,
                "graph_hash": self.graph_hash[:12], "body": self.body, "sig": self.sig[:16]}


def sign(env: Envelope, key: SigningKey) -> Envelope:
    return Envelope(env.type, env.round, env.sender, env.graph_hash, env.body,
                    key.sign(env.payload()).signature.hex())


def verify(env: Envelope, key: VerifyKey) -> bool:
    try:
        key.verify(env.payload(), bytes.fromhex(env.sig))
        return True
    except (BadSignatureError, ValueError):
        return False


@dataclass
class Bus:
    seed: int | None = None                       # set to shuffle delivery order
    log: list[dict] = field(default_factory=list)
    _subs: dict[str, Callable[[Envelope], None]] = field(default_factory=dict)
    _queue: list[Envelope] = field(default_factory=list)
    clock: Callable[[], float] = lambda: 0.0

    def __post_init__(self):
        self._rng = random.Random(self.seed) if self.seed is not None else None

    def subscribe(self, name: str, handler: Callable[[Envelope], None]) -> None:
        self._subs[name] = handler

    def broadcast(self, env: Envelope) -> None:
        self._queue.append(env)

    def deliver_all(self, max_waves: int = 50) -> int:
        """Deliver queued messages to every subscriber (including the sender), wave by wave,
        until no handler sends anything new. Returns the number of envelopes delivered."""
        n = 0
        for _ in range(max_waves):
            if not self._queue:
                break
            wave, self._queue = self._queue, []
            if self._rng:
                self._rng.shuffle(wave)
            for env in wave:
                self.log.append({"t": round(self.clock(), 3)} | env.to_dict())
                n += 1
                names = list(self._subs)
                if self._rng:
                    self._rng.shuffle(names)
                for name in names:
                    self._subs[name](env)
        return n

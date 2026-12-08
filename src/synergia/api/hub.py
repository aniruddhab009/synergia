"""EventHub (plan §3.2): the live session's listener, and the fan-out to every browser on `/ws`.

Threads. The sim thread calls `listener_for(epoch)(kind, payload)`; it never waits: events are handed to the
event loop with `call_soon_threadsafe`, and pose frames go through one latest-only slot, so a slow loop
costs pose frames, never sim time. Everything else runs on the event loop thread, so the hub's state needs
no lock and a client's backlog and its live events can never overlap or leave a gap.

Events. The hub keeps the current run's last `ring` records, each as the exact line the recorder wrote to
events.ndjson. A client says `since` (the last seq it holds): the hub answers with the records after it
(`backlog`), then streams new ones (`event`). If `since` is older than the ring, the answer is `resync`: the
client reads `GET /api/runs/{id}/events?since=` from disk and says `since` again. Events are never dropped
silently: a client whose queue reaches `client_queue` messages is disconnected (close code 4008) and
reconnects from its own last seq.

Poses. Each client has one latest-only slot. A frame that replaces an unsent one keeps its reset flag, so a
teleport is never interpolated across.

Clock. A client's `ping` carrying its own clock is answered at once with `echo` and the server's
`time.monotonic_ns()`, the same clock the pose frames are stamped with (§3.4)."""
from __future__ import annotations

import asyncio
import json
import secrets
import struct
import threading
import time
from collections import deque
from typing import Any, Callable

from synergia.runs.recorder import FLAG_RESET, POSE_HEADER

PROTOCOL = 1
RING = 20_000
CLIENT_QUEUE = 5_000
BACKLOG_CHUNK = 500
CLOSE_OVERFLOW = 4008
_FLAGS = struct.Struct("<H")
_FLAGS_AT, _EPOCH_AT = 6, 8          # byte offsets in the pose header: magic 4s, version u16, flags u16, epoch u32


def frame_epoch(frame: bytes) -> int:
    return struct.unpack_from("<I", frame, _EPOCH_AT)[0]


def keep_reset(old: bytes | None, new: bytes) -> bytes:
    """`new`, carrying the reset flag too when the unsent frame it replaces had one."""
    if old is None or len(new) < POSE_HEADER.size or not (_FLAGS.unpack_from(old, _FLAGS_AT)[0] & FLAG_RESET):
        return new
    flags = _FLAGS.unpack_from(new, _FLAGS_AT)[0]
    if flags & FLAG_RESET:
        return new
    out = bytearray(new)
    _FLAGS.pack_into(out, _FLAGS_AT, flags | FLAG_RESET)
    return bytes(out)


def _msg(**fields: Any) -> str:
    return json.dumps(fields, separators=(",", ":"))


# A robot with a task but between skill phases (just given it, or just done with it) says so by its state: a
# robot with a task always has words for what it is doing.
_BETWEEN = {"idle": "about to start", "running": "starting the task", "done": "finished the task",
            "failed": "stopped: the task failed"}


def robots_now(doing: dict) -> dict:
    """Each robot's task and step in words, from the session's {robot: {state, task, phase}} (WsRobots)."""
    from synergia.ui.explain import phase_text

    def words(v: dict) -> str | None:
        if not v.get("task"):
            return None
        return phase_text(v.get("phase")) or _BETWEEN.get(str(v.get("state")), "working on it")
    return {r: {"task": v.get("task") or None, "doing": words(v)} for r, v in sorted(doing.items())}


class Client:
    """One `/ws` connection: an ordered queue of JSON messages and a latest-only pose slot."""

    def __init__(self, limit: int):
        self.out: deque[str] = deque()
        self.pose: bytes | None = None
        self.live = False                     # receives events: set by `since`, cleared by `resync`
        self.overflowed = False
        self.limit = limit
        self.wake = asyncio.Event()

    def send(self, text: str, first: bool = False) -> None:
        if self.overflowed:
            return
        if len(self.out) >= self.limit:
            self.overflowed = True            # the sender closes the socket; the client resumes from its seq
            self.out.clear()
        elif first:
            self.out.appendleft(text)
        else:
            self.out.append(text)
        self.wake.set()

    def set_pose(self, frame: bytes) -> None:
        self.pose = keep_reset(self.pose, frame)
        self.wake.set()


class EventHub:
    def __init__(self, ring: int = RING, client_queue: int = CLIENT_QUEUE):
        self.loop: asyncio.AbstractEventLoop | None = None
        self.client_queue = client_queue
        self.clients: set[Client] = set()
        self.epoch: int | None = None                 # the current session's; None without one
        self.status: str | None = None
        self.robots: str | None = None                # the last "robots" message, sent to each new client
        self.run_id: str | None = None                # the session's current or last run
        self.ended = False
        self.last_seq = 0
        self.ring: deque[tuple[int, str]] = deque(maxlen=ring)
        self._next_epoch = secrets.randbelow(1 << 30) + 1   # not 0 or 1: a restarted server never reuses an epoch
        self._pose_lock = threading.Lock()
        self._pose: bytes | None = None
        self._pose_pending = False

    def bind(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop

    # ---------------------------------------------------------------- sim thread
    def listener_for(self, epoch: int) -> Callable[[str, Any], None]:
        """The session's listener. Never blocks; drops nothing but superseded pose frames."""
        def listener(kind: str, payload: Any) -> None:
            loop = self.loop
            if loop is None or loop.is_closed():
                return
            try:
                if kind == "pose":
                    if epoch != self.epoch:             # a replaced session's frame must not displace a current one
                        return
                    with self._pose_lock:
                        self._pose = keep_reset(self._pose, payload)
                        if self._pose_pending:
                            return
                        self._pose_pending = True
                    loop.call_soon_threadsafe(self._flush_pose)
                else:
                    loop.call_soon_threadsafe(self.put, epoch, kind, payload)
            except RuntimeError:                      # the loop closed under us: the server is stopping
                pass
        return listener

    # ---------------------------------------------------------------- event loop
    def _flush_pose(self) -> None:
        with self._pose_lock:
            frame, self._pose, self._pose_pending = self._pose, None, False
        if frame is None or frame_epoch(frame) != self.epoch:
            return
        for c in self.clients:
            c.set_pose(frame)

    def next_epoch(self) -> int:
        epoch, self._next_epoch = self._next_epoch, (self._next_epoch + 1) & 0xFFFFFFFF or 1
        return epoch

    def begin_session(self, epoch: int, status: str = "idle") -> None:
        self.epoch, self.status, self.robots = epoch, status, None
        self.run_id, self.ended, self.last_seq = None, False, 0
        self.ring.clear()
        self._all(_msg(kind="session", session_epoch=epoch, status=status))

    def end_session(self) -> None:
        self.epoch, self.status, self.robots = None, None, None
        self.run_id, self.ended, self.last_seq = None, False, 0
        self.ring.clear()
        self._all(_msg(kind="session", session_epoch=None, status=None))

    def put(self, epoch: int, kind: str, payload: Any) -> None:
        """One message from the session `epoch`; a replaced session's late messages are ignored."""
        if epoch != self.epoch:
            return
        if kind == "record":
            seq, line = payload
            self.ring.append((seq, line))
            self.last_seq = seq
            text = f'{{"kind":"event","run_id":{json.dumps(self.run_id)},"record":{line}}}'
            for c in self.clients:
                if c.live:
                    c.send(text)
        elif kind == "run":
            self.run_id, self.ended, self.last_seq = payload["run_id"], False, 0
            self.ring.clear()
            self._live(_msg(kind="run", run_id=self.run_id, session_epoch=epoch))
        elif kind == "end":
            self.ended = True
            self._live(_msg(kind="end", run_id=payload["run_id"], last_seq=payload["last_seq"],
                            complete=bool(payload.get("complete"))))
        elif kind == "status":
            self.status = payload["status"]
            self._all(_msg(kind="status", status=payload["status"], error=payload.get("error")))
        elif kind == "robots":
            self.robots = _msg(kind="robots", robots=robots_now(payload))
            self._all(self.robots)

    def _all(self, text: str) -> None:
        for c in self.clients:
            c.send(text)

    def _live(self, text: str) -> None:
        for c in self.clients:
            if c.live:
                c.send(text)

    def connect(self) -> Client:
        c = Client(self.client_queue)
        c.send(_msg(kind="hello", protocol=PROTOCOL, session_epoch=self.epoch, run_id=self.run_id,
                    last_seq=self.last_seq, ended=self.ended, status=self.status,
                    server_mono_ns=time.monotonic_ns()))
        if self.robots is not None:
            c.send(self.robots)
        self.clients.add(c)
        return c

    def disconnect(self, c: Client) -> None:
        self.clients.discard(c)

    def since(self, c: Client, run_id: str | None, since: int) -> None:
        """The client holds `run_id` through `since`: send what follows, then stream (or say resync)."""
        cur = self.run_id
        if cur is None:
            c.live = True
            c.send(_msg(kind="backlog", run_id=None, records=[], last_seq=0, ended=False, more=False))
            return
        if run_id != cur:
            since = 0
        ring_from = self.ring[0][0] if self.ring else self.last_seq + 1
        if since < ring_from - 1:
            c.live = False
            c.send(_msg(kind="resync", run_id=cur, since=since, ring_from=ring_from))
            return
        lines = [line for seq, line in self.ring if seq > since]
        head = f'{{"kind":"backlog","run_id":{json.dumps(cur)},"last_seq":{self.last_seq},' \
               f'"ended":{json.dumps(self.ended)},'
        chunks = [lines[i:i + BACKLOG_CHUNK] for i in range(0, len(lines), BACKLOG_CHUNK)] or [[]]
        for i, chunk in enumerate(chunks):
            c.send(head + f'"more":{json.dumps(i < len(chunks) - 1)},"records":[{",".join(chunk)}]}}')
        c.live = True

    def ping(self, c: Client, client_ms: float) -> None:
        c.send(_msg(kind="echo", client_ms=client_ms, server_mono_ns=time.monotonic_ns()), first=True)

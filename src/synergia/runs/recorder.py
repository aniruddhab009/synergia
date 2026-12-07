"""Run recording: a durable, ordered record of a mission, written while it happens.

(UI revamp plan v2.1, §3.1 and §3.3.) A run directory written by this recorder gains, next to the files
it already had:

events.ndjson
    One JSON record per line, appended and flushed when it happens:
    ``{"seq": 1, 2, ..., "t": mission-relative sim seconds, "kind": ..., "data": {...}, "ref"?: {...}}``.
    ``seq`` is the order of decisions; stepping goes by ``seq``. ``t`` places a record on the timeline;
    several records often share one ``t``. Kinds: start, team, understood, plan, bidding, message,
    commit, event, narration and result. ``ref`` points to the same record in a file written when the
    mission ends (``{"file": "messages.jsonl", "i": 41}``); the record's ``data`` is complete without
    it, so an interrupted run keeps every decision made before the interruption. The last line of a
    finished recording is ``{"kind": "end", "last_seq": n, "t": ...}``.
frames.bin, then frames.bin.gz, and manifest.json
    The pose of every moving body at every control tick (50 Hz of sim time), in the binary format
    below. manifest.json names the bodies in frame order. frames.bin is gzipped when the run is
    finalised.
taskgraph.canonical.json
    The exact bytes whose sha256 is the task graph hash the robots signed.
messages.jsonl
    Each record gains ``payload_hex``: the exact bytes its sender signed.
run.json
    It gains ``recorder_version``, ``complete``, ``shuffle_seed``, ``max_sim_s``, ``timestep``,
    ``control_dt``, ``team`` (robot -> profile), ``graph_hash``, ``scene_hash``, ``model_hash``,
    ``git_rev``, ``evaluator_version`` (since 0.6; a run comparison needs it) and, once complete, ``last_seq``.

Finalisation: ``complete: true`` is written last, after everything it vouches for is on disk:
  1. rounds/events/messages.jsonl, ledger.json and result.json (by the pipeline);
  2. frames.bin is gzipped to frames.bin.gz through a synced temporary file, then frames.bin is removed;
  3. the "end" record is appended to events.ndjson, and the file is synced;
  4. run.json is rewritten with ``complete: true`` (temporary file + ``os.replace``).

Recording state is separate from the mission outcome:
  complete    ``recorder_version`` present and ``complete`` is true;
  incomplete  ``recorder_version`` present (or, if run.json is unreadable, events.ndjson exists) and
              ``complete`` is not true;
  legacy      no ``recorder_version``: every run written before this recorder. Never called interrupted.

Live listener (optional): a recorder given ``listener(kind, payload)`` also hands each record to it as it is
written, for the live view (plan §3.2). ``("run", {"run_id", "t0", "epoch"})`` when recording starts,
``("record", (seq, line))`` per record with ``line`` the exact JSON written to events.ndjson (no newline), and
``("end", {"run_id", "last_seq", "complete"})`` when recording stops. The listener must not block; anything
it raises is ignored, so a live view can never stop or change a recording.

Readers never raise on a damaged run. The NDJSON reader stops at the first truncated, unparsable or
out-of-order line. The frame reader ignores a trailing partial frame.

Pose frame (little-endian), one per control tick::

    'SYNP' | u16 version=1 | u16 flags (bit 0 = reset) | u32 session_epoch | u32 frame_no |
    f64 t_sim (mission-relative) | f64 world_time | u64 server_mono_ns | u16 n |
    f32[n*7] = (x, y, z, qx, qy, qz, qw) per body

Positions and quaternions are in MuJoCo's world frame (z up, metres), with the quaternion reordered from
MuJoCo's w,x,y,z to x,y,z,w. They are MuJoCo's ``xpos``/``xquat`` after the last physics step, i.e. the
kinematics computed at the start of that step (at most one physics timestep behind ``qpos``).
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import shutil
import struct
import subprocess
import time
import zlib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import numpy as np

from synergia.evaluator.truth import EVALUATOR_VERSION

from .rundir import RunDir, _default

RECORDER_VERSION = 1

EVENTS = "events.ndjson"
FRAMES = "frames.bin"
FRAMES_GZ = "frames.bin.gz"
MANIFEST = "manifest.json"
CANONICAL_GRAPH = "taskgraph.canonical.json"

POSE_MAGIC = b"SYNP"
POSE_VERSION = 1
FLAG_RESET = 1
POSE_HEADER = struct.Struct("<4sHHIIddQH")       # magic, version, flags, epoch, frame_no, t_sim, world_time, mono_ns, n
POSE_FIELDS = 7                                   # x, y, z, qx, qy, qz, qw
POSE_BYTES = POSE_FIELDS * 4


# ----------------------------------------------------------------------------------------- exact bytes
def payload_hex(message: dict) -> str:
    """The exact bytes the sender of a logged bus message signed (``Envelope.payload()``), as hex."""
    from synergia.bus import Envelope
    return Envelope(message["type"], message["round"], message["sender"], message["graph_hash"],
                    message["body"]).payload().hex()


def canonical_graph_bytes(graph) -> bytes:
    """The bytes whose sha256 is ``graph.hash``."""
    from synergia.contracts import canonical_json
    return canonical_json(graph.to_dict()).encode()


def model_hash(model) -> str:
    """sha256 of the compiled MuJoCo model (its binary MJB form)."""
    import mujoco
    buf = np.empty(mujoco.mj_sizeModel(model), dtype=np.uint8)
    mujoco.mj_saveModel(model, None, buf)
    return hashlib.sha256(buf.tobytes()).hexdigest()


def _world_model_hash(world) -> str:
    """model_hash, computed once per world (a live session runs many missions on one model)."""
    cached = getattr(world, "_recorder_model_hash", None)
    if cached is None:
        cached = model_hash(world.model)
        try:
            world._recorder_model_hash = cached
        except AttributeError:
            pass
    return cached


_GIT_REV: list[str | None] = []


def git_rev() -> str | None:
    """The checkout's commit, with a ``-dirty`` suffix when tracked files have changed; None when this
    is not a git checkout or git is unavailable (best effort, looked up once per process)."""
    if not _GIT_REV:
        rev = None
        try:
            from synergia import REPO_ROOT
            cmd = ["git", "-C", str(REPO_ROOT)]
            out = subprocess.run(cmd + ["rev-parse", "HEAD"], capture_output=True, text=True, timeout=2)
            if out.returncode == 0 and out.stdout.strip():
                rev = out.stdout.strip()
                dirty = subprocess.run(cmd + ["status", "--porcelain", "--untracked-files=no"],
                                       capture_output=True, text=True, timeout=2)
                if dirty.returncode == 0 and dirty.stdout.strip():
                    rev += "-dirty"
        except (OSError, subprocess.SubprocessError):
            rev = None
        _GIT_REV.append(rev)
    return _GIT_REV[0]


# ----------------------------------------------------------------------------------------- poses
def dynamic_bodies(model) -> list[int]:
    """Bodies that can move: a body with a joint or a mocap body, and every descendant of one.
    Static furniture and pads belong to the world body and are not streamed."""
    dyn = [False] * model.nbody
    for b in range(1, model.nbody):
        dyn[b] = bool(model.body_jntnum[b] > 0 or model.body_mocapid[b] >= 0 or dyn[model.body_parentid[b]])
    return [b for b in range(model.nbody) if dyn[b]]


def encode_frame(frame_no: int, t_sim: float, world_time: float, mono_ns: int, poses: np.ndarray,
                 flags: int = 0, epoch: int = 0) -> bytes:
    """One pose frame. poses: (n, 7) array of x, y, z, qx, qy, qz, qw."""
    arr = np.ascontiguousarray(poses, dtype="<f4").reshape(-1, POSE_FIELDS)
    return POSE_HEADER.pack(POSE_MAGIC, POSE_VERSION, flags, epoch, frame_no, t_sim, world_time, mono_ns,
                            len(arr)) + arr.tobytes()


@dataclass(frozen=True)
class PoseFrame:
    flags: int
    epoch: int
    frame_no: int
    t_sim: float
    world_time: float
    mono_ns: int
    poses: np.ndarray = field(repr=False)          # (n, 7) float32: x, y, z, qx, qy, qz, qw

    @property
    def reset(self) -> bool:
        return bool(self.flags & FLAG_RESET)


def decode_frames(buf: bytes) -> list[PoseFrame]:
    """Every whole frame in buf, in order. Stops at a trailing partial frame or at bytes that are not a
    frame header (a damaged file), and never raises."""
    out: list[PoseFrame] = []
    off, size = 0, POSE_HEADER.size
    while off + size <= len(buf):
        magic, version, flags, epoch, no, t_sim, world_time, mono, n = POSE_HEADER.unpack_from(buf, off)
        end = off + size + n * POSE_BYTES
        if magic != POSE_MAGIC or version != POSE_VERSION or end > len(buf):
            break
        poses = np.frombuffer(buf, dtype="<f4", count=n * POSE_FIELDS, offset=off + size).reshape(n, POSE_FIELDS)
        out.append(PoseFrame(flags, epoch, no, t_sim, world_time, mono, poses))
        off = end
    return out


class PoseRecorder:
    """Appends one frame per control tick to frames.bin. A crash leaves a readable frames.bin (at most
    the last few frames and a partial frame are lost); ``finalise`` gzips it."""

    def __init__(self, run_dir: Path, model, model_hash_: str | None, control_dt: float, epoch: int = 0,
                 flush_every: int = 10):
        self.dir = Path(run_dir)
        self.ids = np.array(dynamic_bodies(model), dtype=np.intp)
        self.epoch, self.frame_no, self.flush_every = epoch, 0, max(1, flush_every)
        manifest = {
            "format": "SYNP", "version": POSE_VERSION, "byte_order": "little",
            "header": "4s magic 'SYNP', u16 version, u16 flags (bit 0 = reset), u32 session_epoch, "
                      "u32 frame_no, f64 t_sim, f64 world_time, u64 server_mono_ns, u16 n",
            "header_bytes": POSE_HEADER.size,
            "pose": "f32 x, y, z, qx, qy, qz, qw per body; MuJoCo world frame (z up, metres)",
            "pose_bytes": POSE_BYTES, "rate_hz": round(1.0 / control_dt) if control_dt else None,
            "model_hash": model_hash_,
            "bodies": [model.body(int(b)).name for b in self.ids], "body_ids": [int(b) for b in self.ids],
        }
        (self.dir / MANIFEST).write_text(json.dumps(manifest, indent=2, sort_keys=True), encoding="utf-8")
        self._f = (self.dir / FRAMES).open("ab")

    def capture(self, data, t_sim: float, reset: bool = False) -> None:
        if self._f is None:
            return
        q = data.xquat[self.ids]
        poses = np.empty((len(self.ids), POSE_FIELDS), dtype="<f4")
        poses[:, :3] = data.xpos[self.ids]
        poses[:, 3:6] = q[:, 1:4]
        poses[:, 6] = q[:, 0]
        self._f.write(encode_frame(self.frame_no, t_sim, float(data.time), time.monotonic_ns(), poses,
                                   FLAG_RESET if reset else 0, self.epoch))
        self.frame_no += 1
        if self.frame_no % self.flush_every == 0:
            self._f.flush()

    def close(self) -> None:
        if self._f is not None:
            self._f.close()
            self._f = None

    def finalise(self) -> None:
        """frames.bin -> frames.bin.gz.tmp (synced) -> frames.bin.gz, then frames.bin is removed."""
        self.close()
        src, dst = self.dir / FRAMES, self.dir / FRAMES_GZ
        if not src.exists():
            return
        tmp = dst.with_name(dst.name + ".tmp")
        with src.open("rb") as fin, tmp.open("wb") as raw:
            with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as gz:   # mtime=0: same bytes every time
                shutil.copyfileobj(fin, gz)
            raw.flush()
            os.fsync(raw.fileno())
        os.replace(tmp, dst)
        src.unlink()


# ----------------------------------------------------------------------------------------- recorder
class MissionRecorder:
    """Gives every stage callback, narration line and commit a ``seq`` and a ``t`` and appends it to
    events.ndjson at once; records a pose frame every control tick; finalises the run in a fixed order.

    With no run directory (``write=False``) it records nothing and hands the callbacks back unchanged."""

    def __init__(self, rd: RunDir | None, world, run_info: dict, scene=None, shuffle_seed: int | None = None,
                 max_sim_s: float | None = None, epoch: int = 0, listener: Callable[[str, Any], None] | None = None):
        self.rd, self.world = rd, world
        self.listener = listener
        self.t0 = world.time                       # the agents' message clock starts here too (no physics runs before bidding)
        self.seq = 0
        self.finalised = False
        self.result_recorded = False
        self.run_info = dict(run_info)
        self._f = None
        self.poses: PoseRecorder | None = None
        self._counts = {"message": 0, "event": 0}
        if rd is None:
            return
        scene = scene if scene is not None else world.scene
        scene_file = rd.path / "scene.json"
        mh = _world_model_hash(world)
        self.run_info |= {
            "recorder_version": RECORDER_VERSION, "complete": False,
            "shuffle_seed": shuffle_seed, "max_sim_s": max_sim_s,
            "timestep": float(world.model.opt.timestep), "control_dt": float(world.control_dt),
            "team": {r: scene.robots[r].profile for r in sorted(scene.robots)},
            "graph_hash": None,
            "scene_hash": hashlib.sha256(scene_file.read_bytes()).hexdigest() if scene_file.exists() else None,
            "model_hash": mh, "git_rev": git_rev(), "evaluator_version": EVALUATOR_VERSION,
        }
        rd.write_atomic("run.json", self.run_info)
        self._f = (rd.path / EVENTS).open("a", encoding="utf-8")
        self._emit("run", {"run_id": rd.path.name, "t0": self.t0, "epoch": epoch})
        self.poses = PoseRecorder(rd.path, world.model, mh, world.control_dt, epoch)
        self.poses.capture(world.data, 0.0, reset=True)          # where everything is before anything moves

    @property
    def active(self) -> bool:
        return self._f is not None

    @property
    def t(self) -> float:
        return round(self.world.time - self.t0, 4)

    def record(self, kind: str, data: dict | None = None, ref: dict | None = None) -> int:
        """Append one record now (flushed). Returns its seq, or 0 when nothing is recorded."""
        if self._f is None:
            return 0
        self.seq += 1
        rec = {"seq": self.seq, "t": self.t, "kind": kind, "data": data if data is not None else {}}
        if ref is not None:
            rec["ref"] = ref
        line = json.dumps(rec, default=_default, sort_keys=True, separators=(",", ":"))
        self._f.write(line + "\n")
        self._f.flush()
        if kind == "result":
            self.result_recorded = True
        self._emit("record", (self.seq, line))
        return self.seq

    def _emit(self, kind: str, payload: Any) -> None:
        if self.listener is None:
            return
        try:
            self.listener(kind, payload)
        except Exception:                           # a live view never stops or changes the recording
            pass

    def update_run(self, **fields: Any) -> None:
        """Fields for run.json that become known during the mission (graph_hash). run.json is rewritten at
        once (atomically, still complete: false), so an interrupted run keeps them too."""
        self.run_info.update(fields)
        if self.active:
            self.rd.write_atomic("run.json", self.run_info)

    # -- wrappers the pipeline installs around its callbacks
    def wrap_stage(self, stage: Callable[[str, dict], None]) -> Callable[..., None]:
        """stage(name, data, record=None): record (or data) goes to events.ndjson, data to the callback."""
        if not self.active:
            return lambda name, data, record=None: stage(name, data)

        def wrapped(name: str, data: dict, record: dict | None = None) -> None:
            self._record_stage(name, data if record is None else record)
            stage(name, data)
        return wrapped

    def _record_stage(self, name: str, data: dict) -> None:
        ref = None
        if "run_dir" in data:                       # where this machine keeps the run: not part of the record
            data = {k: v for k, v in data.items() if k != "run_dir"}
        if name == "message":
            ref = {"file": "messages.jsonl", "i": self._counts["message"]}
            self._counts["message"] += 1
            data = data | {"payload_hex": payload_hex(data)}
        elif name == "event":
            ref = {"file": "events.jsonl", "i": self._counts["event"]}
            self._counts["event"] += 1
        elif name == "commit" and "index" in data:
            ref = {"file": "ledger.json", "i": data["index"]}
        self.record(name, data, ref)

    def wrap_say(self, say: Callable[[str], None]) -> Callable[[str], None]:
        if not self.active:
            return say

        def wrapped(line: str) -> None:
            self.record("narration", {"line": line})
            say(line)
        return wrapped

    def wrap_tick(self, on_tick: Callable | None) -> Callable | None:
        if not self.active:
            return on_tick

        def wrapped(world) -> None:
            if self.poses is not None:
                self.poses.capture(world.data, world.time - self.t0)
            if on_tick is not None:
                on_tick(world)
        return wrapped

    # -- end of the mission
    def finalise(self, **run_fields: Any) -> None:
        """Steps 2 to 4 of the finalisation order (step 1, the result files, is the pipeline's)."""
        if not self.active or self.finalised:
            return
        self.finalised = True
        if self.poses is not None:
            self.poses.finalise()                                                      # 2
        self._f.write(json.dumps({"kind": "end", "last_seq": self.seq, "t": self.t},
                                 sort_keys=True, separators=(",", ":")) + "\n")
        self._f.flush()
        os.fsync(self._f.fileno())                                                     # 3
        self._f.close()
        self._f = None
        self.run_info.update(run_fields)
        self.run_info |= {"complete": True, "last_seq": self.seq}
        self.rd.write_atomic("run.json", self.run_info)                                # 4
        self._emit("end", {"run_id": self.rd.path.name, "last_seq": self.seq, "complete": True})

    def close(self) -> None:
        """Stop recording without finalising: the run stays incomplete (for example on Ctrl+C)."""
        if self.poses is not None:
            self.poses.close()
        if self._f is not None:
            self._f.close()
            self._f = None
            self._emit("end", {"run_id": self.rd.path.name, "last_seq": self.seq, "complete": False})


# ----------------------------------------------------------------------------------------- readers
def read_json(path: Path) -> dict | None:
    """A JSON object from a file, or None if it is missing, truncated or not an object."""
    try:
        obj = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return obj if isinstance(obj, dict) else None


@dataclass
class EventLog:
    records: list[dict]          # records with seq > since, in seq order
    last_seq: int                # the last valid seq in the file (0 if none)
    ended: bool                  # the "end" record was reached
    damaged: bool                # reading stopped at a truncated, unparsable or out-of-order line


def read_events(run_dir: str | Path, since: int = 0) -> EventLog:
    """Every intact record of events.ndjson up to the first damaged line."""
    try:
        raw = (Path(run_dir) / EVENTS).read_bytes()
    except OSError:
        return EventLog([], 0, False, False)
    records: list[dict] = []
    expected, ended, damaged = 1, False, False
    for line in raw.split(b"\n"):
        if not line.strip():
            continue
        try:
            rec = json.loads(line.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            damaged = True
            break
        if isinstance(rec, dict) and rec.get("kind") == "end" and "seq" not in rec:
            ended = rec.get("last_seq") == expected - 1
            damaged = not ended
            break
        if not isinstance(rec, dict) or rec.get("seq") != expected:
            damaged = True
            break
        records.append(rec)
        expected += 1
    return EventLog([r for r in records if r["seq"] > since], expected - 1, ended, damaged)


def _gunzip_tolerant(path: Path, step: int = 4096) -> bytes:
    """Everything that decompresses from a gzip file, even when it is truncated (no trailer, a cut block)
    or damaged further on. A streaming decompressor is fed small pieces, so output already produced is
    kept: gzip.open would raise at the end of a truncated file and drop the last chunk it decoded."""
    try:
        raw = path.read_bytes()
    except OSError:
        return b""
    out = bytearray()
    d = zlib.decompressobj(16 + zlib.MAX_WBITS)          # gzip header and trailer
    for i in range(0, len(raw), step):
        try:
            out += d.decompress(raw[i:i + step])
        except zlib.error:
            break
        if d.eof:                                        # one member: the recorder writes exactly one
            break
    return bytes(out)


def read_frames(run_dir: str | Path) -> tuple[dict | None, list[PoseFrame]]:
    """(manifest, frames): frames.bin.gz for a finalised run, else frames.bin. Never raises."""
    path = Path(run_dir)
    manifest = read_json(path / MANIFEST)
    if (path / FRAMES_GZ).exists():
        data = _gunzip_tolerant(path / FRAMES_GZ)
    else:
        try:
            data = (path / FRAMES).read_bytes()
        except OSError:
            data = b""
    return manifest, decode_frames(data)


@dataclass
class RecordingInfo:
    state: str                   # complete / incomplete / legacy
    last_seq: int
    has_result: bool
    has_events: bool
    has_frames: bool
    run: dict | None             # run.json, if readable


def recording_info(run_dir: str | Path) -> RecordingInfo:
    path = Path(run_dir)
    run = read_json(path / "run.json")
    has_events = (path / EVENTS).exists()
    if run is not None and run.get("recorder_version") is not None:
        state = "complete" if run.get("complete") is True else "incomplete"
    elif run is None and has_events:            # a recorder run whose run.json was damaged
        state = "incomplete"
    else:
        state = "legacy"
    last_seq = read_events(path).last_seq if has_events else 0
    return RecordingInfo(state, last_seq, read_json(path / "result.json") is not None, has_events,
                         (path / FRAMES_GZ).exists() or (path / FRAMES).exists(), run)


def recording_state(run_dir: str | Path) -> str:
    return recording_info(run_dir).state

"""Live session: one MuJoCo world and one 3D viewer that stay up across many instructions.

A session is a workspace (places and objects from configs/scenes) plus a robot team the user
chose. A background thread owns the physics: between missions it keeps the world running in real
time (so the 3D view never goes dead), and when the user submits an instruction it runs the whole
pipeline on that same world (understand -> decompose -> bid -> execute -> check), then sends the
robots back to their docks. The next instruction is planned against where the objects are now.

Everything the dashboard shows while a mission runs comes from `snapshot()`, a copy of the live
state that the thread fills in stage by stage. Every mission is also written to its own run
directory, exactly like `synergia run`.

The web app's live view (plan §3.2) registers one optional `listener(kind, payload)`. It is called from
the sim thread and must not block; whatever it raises is ignored. Kinds:
  pose    bytes: one pose frame per control tick, in the recorder's binary format (dynamic bodies,
          `body_names` order), stamped with this session's `epoch`; t_sim is NaN between missions and the
          session's first frame carries the reset flag;
  status  {"status": idle / running / returning to docks, "error": str | None};
  run, record, end
          the mission recorder's own (see synergia.runs.recorder): a run started, one record exactly as
          written to events.ndjson, the recording stopped.
Streamlit and the CLI pass no listener and behave as before.
"""
from __future__ import annotations

import copy
import math
import queue
from dataclasses import dataclass, field
from pathlib import Path
import threading
import time
import traceback
from typing import Any, Callable

import numpy as np

from synergia.catalogue import load_catalogue
from synergia.pipeline import Cancelled, RealTime, build_world, make_scene, open_viewer, run_mission, team_info
from synergia.runs.recorder import FLAG_RESET, POSE_FIELDS, dynamic_bodies, encode_frame

HOME_TIMEOUT_S = 40.0
LIVE_EVERY = 5                # refresh robot/object positions every N control ticks (10 Hz)

Listener = Callable[[str, Any], None]


@dataclass
class MissionTicket:
    """What `submit(..., ticket=)` fills in from the sim thread: the mission's number, and its run's ID once
    the recorder has created the run directory (`ready` is set then, or when the mission ends without one)."""
    no: int | None = None
    run_id: str | None = None
    ready: threading.Event = field(default_factory=threading.Event)


class LiveSession:
    def __init__(self, workspace, team: list[str] | None = None, viewer=None, speed: float = 1.0,
                 write: bool = True, realtime: bool = True, stage_pause_s: float = 0.0, title: str = "",
                 listener: Listener | None = None, epoch: int = 0, runs_root: Path | None = None):
        """workspace: a name in configs/scenes, or a workspace dict (edited or imported in the dashboard).
        listener, epoch: the live view's (module docstring); runs_root: where run directories go."""
        self.listener, self.epoch, self.runs_root = listener, epoch, runs_root
        self._doing: dict | None = None             # each robot's state, task and phase, as last sent
        self.cat = load_catalogue()
        self.scene = make_scene(workspace, self.cat, team)
        self.world = build_world(self.scene, self.cat)
        self.viewer = viewer
        if viewer is not None:
            viewer.set_model(self.world.model, data=self.world.data)
        self.write, self.realtime = write, realtime
        self.stage_pause_s = stage_pause_s       # demo pacing: hold after each decision stage
        self._rt = RealTime(viewer, speed) if realtime else None
        self._lock = threading.Lock()
        self._jobs: queue.Queue = queue.Queue()
        self._stop = threading.Event()
        self._busy = threading.Event()
        self._ticks = 0
        self._pose_ids = np.array(dynamic_bodies(self.world.model), dtype=np.intp)
        self.body_names = [self.world.model.body(int(b)).name for b in self._pose_ids]
        self._frame_no = 0
        self._mission_t0: float | None = None      # world time the current recording counts from
        self._live: dict = {
            "scene": self.scene.name, "title": title or self.scene.name, "description": self.scene.description,
            "team": team_info(self.world, self.cat),
            "places": {p.name: {"pos": list(p.pos), "kind": p.kind, "radius": p.radius, "aliases": list(p.aliases)}
                       for p in self.scene.places.values()},
            "object_info": {o.name: {"kind": o.kind, "mass_kg": o.mass_kg, "aliases": list(o.aliases),
                                     "label": o.label or (o.aliases[0] if o.aliases else o.name.replace("_", " ")),
                                     "color": list(o.color) if o.color else None}
                            for o in self.scene.objects.values()},
            "status": "idle", "sim_time": 0.0, "speed": speed, "stage_pause_s": stage_pause_s, "robots": {}, "objects": {},
            "mission": None, "history": [], "error": None,
        }
        self._refresh_positions()
        self._thread = threading.Thread(target=self._loop, name="synergia-sim", daemon=True)
        self._thread.start()

    # ------------------------------------------------------------------ public
    @property
    def busy(self) -> bool:
        return self._busy.is_set() or not self._jobs.empty()

    def submit(self, text: str, provider: str | None = None, model: str | None = None,
               confirm: bool = False, ticket: MissionTicket | None = None) -> bool:
        """Queue an instruction. Returns False (and queues nothing) while a mission is running.
        confirm: the user accepted a partly understood / negated instruction (see run_mission).
        ticket: filled in with the mission's number and run ID (see MissionTicket)."""
        if self.busy or self._stop.is_set():
            return False
        self._busy.set()
        self._jobs.put((text.strip(), provider, model, confirm, ticket))
        return True

    def wait(self, timeout: float | None = None) -> bool:
        """Block until the current mission (and the return to the docks) has finished."""
        t_end = None if timeout is None else time.monotonic() + timeout
        while self.busy:
            if t_end is not None and time.monotonic() > t_end:
                return False
            time.sleep(0.05)
        return True

    def set_speed(self, speed: float) -> None:
        with self._lock:
            self._live["speed"] = speed
        if self._rt is not None:
            self._rt.speed = speed
            self._rt.reset()

    def set_stage_pause(self, seconds: float) -> None:
        self.stage_pause_s = max(0.0, float(seconds))
        with self._lock:
            self._live["stage_pause_s"] = self.stage_pause_s

    def snapshot(self) -> dict:
        with self._lock:
            return copy.deepcopy(self._live)

    def close(self) -> None:
        self._stop.set()
        self._thread.join(timeout=10)

    @property
    def alive(self) -> bool:
        return self._thread.is_alive()

    # ------------------------------------------------------------------ thread
    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                job = self._jobs.get_nowait()
            except queue.Empty:
                job = None
            try:
                if job is not None:
                    self._mission(*job)
                else:
                    self._tick()
            except Cancelled:
                return
            except Exception as ex:                         # keep the world alive whatever happens
                with self._lock:
                    self._live["error"] = f"{type(ex).__name__}: {ex}\n{traceback.format_exc(limit=6)}"
                    if self._live["mission"] is not None and not self._live["mission"].get("result"):
                        self._live["mission"]["result"] = {"status": "ERROR", "message": str(ex)}
                    self._live["status"] = "idle"
                self._mission_t0 = None
                self._emit("status", {"status": "idle", "error": f"{type(ex).__name__}: {ex}"})
            finally:
                if job is not None:
                    self._busy.clear()
                    ticket = job[4]
                    if ticket is not None:
                        ticket.ready.set()                  # the mission ended, with or without a run

    def _tick(self, world=None) -> None:
        """One control tick between missions: physics runs on, the viewer stays live."""
        self.world.step_control()
        self._on_tick(self.world)
        if not self.realtime:
            time.sleep(0.002)

    def _on_tick(self, world) -> None:
        if self._stop.is_set():
            raise Cancelled()
        if self._rt is not None:
            if self._rt.h is not None and not self._viewer_ok():
                self._rt.h = None
            self._rt(world)
        self._ticks += 1
        if self._ticks % LIVE_EVERY == 0:
            self._refresh_positions()
        if self.listener is not None:
            self._emit("pose", self._pose_frame(world))

    def _pose_frame(self, world) -> bytes:
        d = world.data
        q = d.xquat[self._pose_ids]
        poses = np.empty((len(self._pose_ids), POSE_FIELDS), dtype="<f4")
        poses[:, :3] = d.xpos[self._pose_ids]
        poses[:, 3:6] = q[:, 1:4]
        poses[:, 6] = q[:, 0]
        t0 = self._mission_t0
        t_sim = world.time - t0 if t0 is not None else math.nan
        frame = encode_frame(self._frame_no, t_sim, float(d.time), time.monotonic_ns(), poses,
                             FLAG_RESET if self._frame_no == 0 else 0, self.epoch)
        self._frame_no = (self._frame_no + 1) & 0xFFFFFFFF
        return frame

    def _emit(self, kind: str, payload: Any) -> None:
        if self.listener is None:
            return
        try:
            self.listener(kind, payload)
        except Exception:                           # the live view never stops the simulation
            pass

    def _set_status(self, status: str) -> None:
        with self._lock:
            self._live["status"] = status
        self._emit("status", {"status": status, "error": None})

    def _viewer_ok(self) -> bool:
        try:
            return bool(self._rt.h.is_running())
        except Exception:
            return False

    def _refresh_positions(self) -> None:
        w = self.world
        robots = {}
        for r, ad in w.adapters.items():
            st = ad.status()
            x, y = ad.position(w)
            robots[r] = {"x": round(x, 3), "y": round(y, 3), "state": st.state.value, "task": st.task,
                         "phase": st.phase, "energy_J": round(getattr(ad, "energy_J", 0.0), 1)}
        objects = {}
        for o in w.scene.objects:
            x, y, z = w.body_xyz(o)
            objects[o] = {"x": round(float(x), 3), "y": round(float(y), 3), "z": round(float(z), 3),
                          "held": w.held(o)}
        with self._lock:
            self._live["robots"], self._live["objects"] = robots, objects
            self._live["sim_time"] = round(w.time, 2)
        # the live view: what each robot is doing, whenever any of it changes (a few times per task)
        doing = {r: {"state": v["state"], "task": v["task"], "phase": v["phase"]} for r, v in robots.items()}
        if doing != self._doing:
            self._doing = doing
            self._emit("robots", doing)

    # ------------------------------------------------------------------ one mission
    def _mission(self, text: str, provider: str | None, model: str | None, confirm: bool = False,
                 ticket: MissionTicket | None = None) -> None:
        no = len(self._live["history"]) + 1
        if ticket is not None:
            ticket.no = no
        with self._lock:
            self._live["status"] = "running"
            self._live["error"] = None
            self._live["mission"] = {"no": no, "text": text, "provider": provider or "keyword parser",
                                     "stage": "start", "lines": [], "messages": [], "rounds": {}, "events": [],
                                     "team": None, "understood": None, "plan": None, "result": None,
                                     "started_wall": time.time()}
        self._emit("status", {"status": "running", "error": None})
        def recorded(kind: str, payload: Any) -> None:
            if kind == "run":
                self._mission_t0 = payload["t0"]
                if ticket is not None:
                    ticket.run_id = payload["run_id"]
                    ticket.ready.set()
            elif kind == "end":
                self._mission_t0 = None
            self._emit(kind, payload)

        s = run_mission(text, self.world, self.cat, provider=provider, model=model, say=self._say,
                        stage=self._stage, on_tick=self._on_tick, write=self.write, mission_no=no, confirm=confirm,
                        listener=recorded, epoch=self.epoch, runs_root=self.runs_root)
        with self._lock:
            self._live["history"].append({"no": no, "text": text, "status": s.status, "message": s.message,
                                          "run_dir": s.run_dir, "provider": provider, "model": model,
                                          "confirm": list(s.details.get("confirm", []))})
            lines = list(self._live["mission"]["lines"])
        if s.run_dir:
            try:
                (Path(s.run_dir) / "narration.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
            except OSError:
                pass
        if s.details.get("assignment") or s.details.get("failed"):
            self._go_home()
        self._refresh_positions()
        with self._lock:
            self._live["status"] = "idle"
            self._live["team"] = team_info(self.world, self.cat)
        self._emit("status", {"status": "idle", "error": None})

    def _go_home(self) -> None:
        self._set_status("returning to docks")
        self._say("")
        self._say("  robots return to their docks for the next instruction")
        for ad in self.world.adapters.values():
            if hasattr(ad, "go_home"):
                ad.go_home(self.world)
        t_end = self.world.time + HOME_TIMEOUT_S
        while self.world.time < t_end:
            if all(ad.at_home(self.world) for ad in self.world.adapters.values() if hasattr(ad, "at_home")):
                break
            self.world.step_control()
            self._on_tick(self.world)

    def _say(self, line: str) -> None:
        with self._lock:
            m = self._live["mission"]
            if m is not None:
                m["lines"].append(line)

    def _stage(self, name: str, data: dict) -> None:
        with self._lock:
            m = self._live["mission"]
            if m is None:
                return
            if name in ("team", "understood", "plan", "result"):
                m[name] = data
            if name == "bidding":
                m["t0_world"] = round(self.world.time, 3)      # message/event times count from here
            if name == "start":
                m["run_dir"], m["objects_before"], m["lost"] = data["run_dir"], data["objects"], data["lost"]
                m["compiler"] = data["compiler"]
            elif name == "message":
                m["messages"].append(data)
                rd = m["rounds"].setdefault(str(data["round"]), {"request": None, "bids": {}, "endorse": {},
                                                                 "commit": None})
                if data["type"] == "REQUEST":
                    rd["request"] = {"sender": data["sender"], "t": data["t"]} | data["body"]
                elif data["type"] == "BID_SET":
                    rd["bids"][data["sender"]] = data["body"]["bids"]
                elif data["type"] == "ENDORSE":
                    rd["endorse"][data["sender"]] = data["body"]["award_hash"][:12]
            elif name == "commit":
                m["rounds"].setdefault(str(data["round"]), {"request": None, "bids": {}, "endorse": {},
                                                            "commit": None})["commit"] = data
            elif name == "event":
                m["events"].append(data)
            if name not in ("message", "event", "commit"):
                m["stage"] = name
            elif m["stage"] in ("plan", "bidding") and name == "event":
                m["stage"] = "executing"
        # demo pacing: give viewers time to read each decision before the next one is taken
        if self.stage_pause_s > 0 and name in ("understood", "plan", "commit"):
            t_end = time.monotonic() + self.stage_pause_s
            while time.monotonic() < t_end and not self._stop.is_set():
                time.sleep(0.05)
            if self._rt is not None:
                self._rt.reset()


class SessionManager:
    """Process-wide owner of the single 3D viewer (one port) and the current live session.
    Changing the workspace or the team replaces the session; the viewer keeps its connection."""

    def __init__(self, port: int | None = None):
        self.port = port
        self.viewer = None
        self.session: LiveSession | None = None
        self.config: tuple | None = None
        self.viewer_error: str | None = None
        self.viewer_generation = 0                  # bumped per new session: the UI reloads the 3D view (camera reset)
        self._lock = threading.Lock()

    def ensure_viewer(self):
        if self.viewer is not None:
            try:
                if self.viewer.is_running():
                    return self.viewer
            except Exception:
                pass
            self.viewer = None
        try:
            self.viewer = open_viewer(port=self.port) if self.port else open_viewer()
            self.viewer_error = None
        except Exception as ex:                      # e.g. port already in use
            self.viewer, self.viewer_error = None, f"{type(ex).__name__}: {ex}"
        return self.viewer

    def start(self, workspace, team: list[str] | None, speed: float = 1.0, view: bool = True,
              stage_pause_s: float = 0.0, key=None, title: str = "", **session_kw) -> LiveSession:
        """workspace: a scene name or a workspace dict; key: what identifies this configuration
        (defaults to the scene name). session_kw go to LiveSession (listener, epoch, runs_root, realtime)."""
        with self._lock:
            if self.session is not None:
                self.session.close()
                self.session = None
            viewer = self.ensure_viewer() if view else None
            self.session = LiveSession(workspace, team, viewer=viewer, speed=speed, stage_pause_s=stage_pause_s,
                                       title=title, **session_kw)
            self.config = (key if key is not None else workspace, tuple(team or ()))
            self.viewer_generation += 1
            return self.session

    def stop(self) -> None:
        with self._lock:
            if self.session is not None:
                self.session.close()
                self.session = None
                self.config = None

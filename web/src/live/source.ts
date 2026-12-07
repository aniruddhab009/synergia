// LiveSource (plan §3.2, §3.4): the live session over /ws. It joins with `since`, keeps the current run's
// records in order (backlog, then live events; a resync reads the gap from disk), keeps the pose frames in a
// world buffer and a per-run mission buffer, estimates the server's clock from ping/echo, and reconnects with
// backoff, resuming from the last record it holds. React reads it through a small zustand store.

import { createStore, type StoreApi } from "zustand/vanilla";
import { api } from "@/api/client";
import type { components } from "@/api/schema";
import { decodeFrames, gunzip, type Manifest } from "@/replay/frames";
import type { LogRecord } from "@/replay/log";
import { ServerClock } from "./clock";
import { FLAG_RESET, HEADER_BYTES, LiveFrames, POSE_BYTES, parseFrame } from "./frames";

export type SessionInfo = components["schemas"]["SessionInfo"];
export type RobotNow = components["schemas"]["RobotNow"];
type Rec = components["schemas"]["EventRecord"];

export interface LiveState {
  conn: "connecting" | "open" | "closed";
  /** when the connection last dropped (this page's clock), while it is down */
  downSince: number | null;
  /** the session as GET /api/session last said; null with none; undefined before the first answer */
  session: SessionInfo | null | undefined;
  epoch: number | null;
  status: string | null;
  error: string | null;
  /** the session's current (or last) run, and how far this page holds it */
  runId: string | null;
  lastSeq: number;
  ended: boolean;
  complete: boolean | null;
  /** what each robot is doing now, in words (live only: recordings do not keep it); null until the server says */
  robots: Record<string, RobotNow> | null;
}

const WORLD_KEEP_S = 30; // seconds of world frames kept for the idle stage
const PING_MS = 2000;

const norm = (r: Rec): LogRecord => ({ ...r, t: r.t ?? 0, data: r.data ?? {} });

export function wsUrl(loc: Location = window.location) {
  return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/ws`;
}

type Msg =
  | components["schemas"]["WsHello"]
  | components["schemas"]["WsSession"]
  | components["schemas"]["WsRun"]
  | components["schemas"]["WsEvent"]
  | components["schemas"]["WsBacklog"]
  | components["schemas"]["WsResync"]
  | components["schemas"]["WsEnd"]
  | components["schemas"]["WsStatus"]
  | components["schemas"]["WsRobots"]
  | components["schemas"]["WsEcho"]
  | components["schemas"]["WsError"];

export class LiveSource {
  readonly store: StoreApi<LiveState>;
  readonly clock = new ServerClock();
  /** the current run's records, in seq order, dense from 1 */
  records: LogRecord[] = [];
  /** every frame of the session, by world time (the last WORLD_KEEP_S seconds) */
  world: LiveFrames | null = null;
  /** the current mission's frames, by mission time */
  mission: LiveFrames | null = null;
  /** the last frame's arrival on this page's clock, and its latency from the server (ms, when known) */
  lastFrameAt: number | null = null;
  latencyMs: number | null = null;
  /** the last record's arrival on this page's clock */
  lastRecordAt: number | null = null;

  private ws: WebSocket | null = null;
  private closed = false;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private missionOwner: string | null = null;
  private byRun = new Map<string, LiveFrames>();
  private betweenMissions = true;
  private sessionReq = 0;

  constructor(
    private readonly url: string = wsUrl(),
    private readonly Socket: typeof WebSocket = WebSocket,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.store = createStore<LiveState>()(() => ({
      conn: "connecting",
      downSince: null,
      session: undefined,
      epoch: null,
      status: null,
      error: null,
      runId: null,
      lastSeq: 0,
      ended: false,
      complete: null,
      robots: null,
    }));
  }

  get state() {
    return this.store.getState();
  }

  private set(p: Partial<LiveState>) {
    this.store.setState(p);
  }

  start() {
    this.closed = false;
    this.connect();
    void this.refreshSession();
  }

  stop() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.pinger) clearInterval(this.pinger);
    this.ws?.close();
    this.ws = null;
  }

  /** The frames recorded live for a run of this session, if this page saw it. */
  framesFor(runId: string): LiveFrames | null {
    return this.byRun.get(runId) ?? null;
  }

  /** GET /api/session again (its team, history and suggestions change with every mission). */
  async refreshSession(): Promise<SessionInfo | null> {
    const req = ++this.sessionReq;
    try {
      const { data, response } = await api.GET("/api/session");
      if (req !== this.sessionReq) return data ?? null;
      if (data) {
        this.adopt(data);
        return data;
      }
      // no session; while one is being built (status "starting") it is about to exist: keep waiting
      if (response.status === 404 && this.state.status !== "starting") this.set({ session: null });
      return null;
    } catch {
      return this.state.session ?? null; // unreachable: the socket's state says so
    }
  }

  /** Take a session's description (its bodies and rate size the frame buffers). */
  adopt(s: SessionInfo) {
    const tick = s.rate_hz > 0 ? 1 / s.rate_hz : 0.02;
    if (!this.world || this.world.bodies.length !== s.bodies.length || this.state.epoch !== s.session_epoch) {
      this.world = new LiveFrames(s.bodies, tick, Math.ceil(WORLD_KEEP_S * s.rate_hz));
    }
    this.set({ session: s, status: s.status, error: s.error ?? null });
    if (this.state.epoch === null) this.set({ epoch: s.session_epoch });
  }

  // ------------------------------------------------------------------------------------------ socket
  private connect() {
    if (this.closed) return;
    this.set({ conn: "connecting" });
    const ws = new this.Socket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.ping();
      if (this.pinger) clearInterval(this.pinger);
      this.pinger = setInterval(() => this.ping(), PING_MS);
    };
    ws.onmessage = (e: MessageEvent) => {
      if (typeof e.data === "string") this.onText(JSON.parse(e.data) as Msg);
      else if (e.data instanceof ArrayBuffer) this.onFrame(e.data);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.pinger) clearInterval(this.pinger);
      this.set({ conn: "closed", downSince: this.state.downSince ?? this.now() });
      if (this.closed) return;
      const wait = Math.min(5000, 250 * 2 ** this.retry++);
      this.timer = setTimeout(() => this.connect(), wait);
    };
  }

  private send(m: object) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  private ping() {
    this.send({ kind: "ping", client_ms: this.now() });
  }

  /** Join (or rejoin) the stream: everything after the last record held. */
  private since() {
    const s = this.state;
    this.send({ kind: "since", run_id: s.runId, since: s.runId ? s.lastSeq : 0 });
  }

  // ------------------------------------------------------------------------------------------ messages
  onText(m: Msg) {
    switch (m.kind) {
      case "hello": {
        this.set({ conn: "open", downSince: null, status: m.status ?? null });
        if (m.session_epoch !== this.state.epoch) this.newSession(m.session_epoch);
        if (m.run_id && m.run_id !== this.state.runId) this.newRun(m.run_id, m.ended);
        this.since();
        void this.refreshSession();
        if (m.run_id && !m.ended) void this.fillFrames(m.run_id);
        break;
      }
      case "session":
        this.newSession(m.session_epoch);
        this.set({ status: m.status ?? null });
        void this.refreshSession();
        break;
      case "run":
        this.newRun(m.run_id, false);
        this.claimMission(m.run_id);
        break;
      case "backlog":
        if (m.run_id && m.run_id !== this.state.runId) this.newRun(m.run_id, m.ended);
        this.add(m.records);
        if (!m.more) this.set({ ended: m.ended || this.state.ended });
        break;
      case "event":
        if (m.run_id === this.state.runId) this.add([m.record]);
        break;
      case "resync":
        void this.resync(m.run_id, m.since);
        break;
      case "end":
        if (m.run_id === this.state.runId) this.set({ ended: true, complete: m.complete });
        void this.refreshSession();
        break;
      case "status":
        this.set({ status: m.status, error: m.error ?? null });
        void this.refreshSession();
        break;
      case "robots":
        this.set({ robots: m.robots });
        break;
      case "echo":
        this.clock.sample(m.client_ms, m.server_mono_ns / 1e6, this.now());
        break;
      case "error":
        break;
    }
  }

  private newSession(epoch: number | null) {
    this.records = [];
    this.world = null;
    this.mission = null;
    this.missionOwner = null;
    this.byRun.clear();
    this.betweenMissions = true;
    this.set({
      epoch,
      runId: null,
      lastSeq: 0,
      ended: false,
      complete: null,
      session: undefined,
      robots: null,
    });
  }

  private newRun(runId: string, ended: boolean) {
    this.records = [];
    this.set({ runId, lastSeq: 0, ended, complete: null });
  }

  /** The mission buffer belongs to this run: the one its first frames started, or a fresh one. */
  private claimMission(runId: string) {
    // the frames already flowing belong to it only when they started after the last idle frame, unclaimed
    const started = !this.betweenMissions && this.missionOwner === null;
    if (!this.mission || !started) {
      const s = this.state.session;
      this.mission = s ? new LiveFrames(s.bodies, 1 / s.rate_hz) : null;
    }
    this.missionOwner = runId;
    if (this.mission) this.byRun.set(runId, this.mission);
    for (const k of [...this.byRun.keys()].slice(0, -4)) this.byRun.delete(k); // the last few runs only
  }

  private add(recs: Rec[]) {
    let last = this.state.lastSeq;
    for (const r of recs) {
      if (r.seq !== last + 1) {
        if (r.seq <= last) continue; // already held
        this.since(); // a gap (should not happen): ask again from what is held
        break;
      }
      this.records.push(norm(r));
      last = r.seq;
    }
    if (last !== this.state.lastSeq) {
      this.lastRecordAt = this.now();
      this.set({ lastSeq: last });
    }
  }

  private async resync(runId: string, since: number) {
    try {
      let from = since;
      for (;;) {
        const { data } = await api.GET("/api/runs/{run_id}/events", {
          params: { path: { run_id: runId }, query: { since: from } },
        });
        if (!data) break;
        if (runId !== this.state.runId) this.newRun(runId, false);
        this.add(data.records);
        const last = data.records.at(-1)?.seq ?? from;
        if (data.records.length === 0 || last >= data.last_seq) break;
        from = last;
      }
    } catch {
      // unreachable: `since` below asks again, and the server answers with what it still holds
    } finally {
      this.since();
    }
  }

  /** Joining a run that is already moving: the frames it recorded before this page connected. */
  private async fillFrames(runId: string) {
    const s = this.state.session ?? (await this.refreshSession());
    if (!s) return;
    if (!this.mission || this.missionOwner !== runId) this.claimMission(runId);
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/frames`);
      if (!res.ok) return;
      const raw = await res.arrayBuffer();
      const buf = res.headers.get("x-frames-encoding") === "gzip" ? await gunzip(raw) : raw;
      const manifest: Manifest = {
        format: "SYNP",
        version: 1,
        header_bytes: HEADER_BYTES,
        pose_bytes: POSE_BYTES,
        bodies: s.bodies,
        rate_hz: s.rate_hz,
      };
      const target = this.framesFor(runId);
      target?.prepend(decodeFrames(buf, manifest));
    } catch {
      // the stage starts from the first live frame instead
    }
  }

  // ------------------------------------------------------------------------------------------ frames
  onFrame(buf: ArrayBuffer) {
    const f = parseFrame(buf);
    const s = this.state.session;
    if (!f || !s || f.epoch !== this.state.epoch || f.poses.length !== s.bodies.length * 7) return;
    const at = this.now();
    this.lastFrameAt = at;
    const local = this.clock.toLocal(f.serverMs);
    this.latencyMs = local === null ? null : at - local;
    const reset = (f.flags & FLAG_RESET) !== 0;
    if (!this.world)
      this.world = new LiveFrames(s.bodies, 1 / s.rate_hz, Math.ceil(WORLD_KEEP_S * s.rate_hz));
    this.world.append(f.worldTime, f.epoch, reset, f.poses, at);
    if (Number.isNaN(f.tSim)) {
      this.betweenMissions = true;
      return;
    }
    if (this.betweenMissions || !this.mission) {
      // a mission's first frame: into the buffer its `run` message made, or a new one that message will claim
      if (!this.mission || this.mission.length > 0) {
        this.mission = new LiveFrames(s.bodies, 1 / s.rate_hz);
        this.missionOwner = null;
      }
      this.betweenMissions = false;
    }
    this.mission?.append(f.tSim, f.epoch, reset, f.poses, at);
  }
}

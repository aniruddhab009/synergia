import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api/client";
import { RenderClock, ServerClock } from "./clock";
import { LiveFrames, parseFrame } from "./frames";
import { LiveSource, type SessionInfo } from "./source";

// The live client without a server (plan §3.4): the clocks, the pose buffers, and the /ws protocol against a
// fake socket.

const TICK = 0.02;
const pose = (x: number) => new Float32Array([x, 0, 0, 0, 0, 0, 1]);

/** One SYNP frame of one body, as the server sends it. */
function frame(o: { no: number; tSim: number; world: number; epoch?: number; reset?: boolean; x?: number }) {
  const buf = new ArrayBuffer(42 + 28);
  const v = new DataView(buf);
  [0x53, 0x59, 0x4e, 0x50].forEach((c, k) => {
    v.setUint8(k, c);
  });
  v.setUint16(4, 1, true);
  v.setUint16(6, o.reset ? 1 : 0, true);
  v.setUint32(8, o.epoch ?? 7, true);
  v.setUint32(12, o.no, true);
  v.setFloat64(16, o.tSim, true);
  v.setFloat64(24, o.world, true);
  v.setBigUint64(32, 123_000_000n, true);
  v.setUint16(40, 1, true);
  const p = pose(o.x ?? 0);
  for (let k = 0; k < 7; k++) v.setFloat32(42 + k * 4, p[k] as number, true);
  return buf;
}

describe("ServerClock", () => {
  it("takes the offset of the shortest round trip", () => {
    const c = new ServerClock();
    expect(c.toLocal(1000)).toBeNull();
    c.sample(0, 5_010, 30); // rtt 30, server ran 5_010 at local 15: offset 4_995
    c.sample(100, 5_102, 104); // rtt 4, server at local 102: offset 5_000
    c.sample(200, 5_250, 260); // rtt 60
    expect(c.rtt).toBe(4);
    expect(c.toLocal(5_100)).toBe(100);
  });
});

describe("LiveFrames", () => {
  it("parses a frame and breaks only on a reset, an epoch change or a long gap", () => {
    const f = parseFrame(frame({ no: 3, tSim: 1.5, world: 9, x: 2, reset: true }));
    expect(f).toMatchObject({ no: 3, tSim: 1.5, worldTime: 9, epoch: 7, flags: 1, serverMs: 123 });
    expect(f?.poses[0]).toBe(2);
    expect(parseFrame(new ArrayBuffer(10))).toBeNull();

    const b = new LiveFrames(["b"], TICK);
    b.append(0, 7, false, pose(0), 0);
    b.append(0.04, 7, false, pose(1), 5); // one frame dropped by the server: still continuous
    b.append(0.06, 7, true, pose(2), 10); // reset
    b.append(0.08, 8, false, pose(3), 15); // another session
    b.append(0.5, 8, false, pose(4), 20); // a jump of 21 ticks
    expect([...b.cut]).toEqual([0, 0, 1, 1, 1]);
    expect([...b.t]).toEqual([0, 0.04, 0.06, 0.08, 0.5]);
    expect(b.poses[4 * 7]).toBe(4);
  });

  it("keeps only the last `limit` frames, grows without losing any, and starts over when time goes back", () => {
    const b = new LiveFrames(["b"], TICK, 100);
    for (let i = 0; i < 1000; i++) b.append(i * TICK, 7, false, pose(i), i);
    expect(b.length).toBe(100);
    expect(b.t[0]).toBeCloseTo(900 * TICK);
    expect(b.poses[0]).toBe(900);
    expect(b.cut[0]).toBe(0);
    const all = new LiveFrames(["b"], TICK);
    for (let i = 0; i < 1000; i++) all.append(i * TICK, 7, false, pose(i), i);
    expect(all.length).toBe(1000);
    expect(all.poses[999 * 7]).toBe(999);
    all.append(0.1, 7, false, pose(5), 2000);
    expect(all.length).toBe(1);
  });

  it("prepends the recorded frames before the first live one, with a break between", () => {
    const b = new LiveFrames(["b"], TICK);
    b.append(1.0, 7, false, pose(50), 0);
    b.append(1.02, 7, false, pose(51), 5);
    const rec = new LiveFrames(["b"], TICK);
    for (let i = 0; i < 60; i++) rec.append(i * TICK, 7, false, pose(i), 0);
    b.prepend(rec);
    expect(b.length).toBe(52); // 0.00 … 1.00 exclusive is 50 recorded frames, then the 2 live ones
    expect(b.t[0]).toBe(0);
    expect(b.t[50]).toBe(1.0);
    expect(b.cut[50]).toBe(1);
    expect(b.poses[51 * 7]).toBe(51);
  });
});

describe("RenderClock", () => {
  it("stays a fixed delay behind the newest frame, never past it, never backwards", () => {
    const f = new LiveFrames(["b"], TICK);
    const c = new RenderClock(50);
    expect(c.at(f, 0)).toBeNull();
    // 4× real time: 0.02 s of mission time every 5 ms
    for (let i = 0; i <= 200; i++) f.append(i * TICK, 7, false, pose(i), i * 5);
    const last = 200 * TICK;
    expect(c.rate(f)).toBeCloseTo(TICK / 5);
    expect(c.at(f, 1000)).toBeCloseTo(last - 50 * (TICK / 5)); // just arrived: 50 ms behind
    expect(c.at(f, 1030)).toBeCloseTo(last - 20 * (TICK / 5));
    expect(c.at(f, 5000)).toBe(last); // the stream stopped: hold the newest pose, never extrapolate
    expect(c.at(f, 1000)).toBe(last); // a clock that steps back does not move the scene back
  });
});

class FakeSocket {
  static last: FakeSocket | null = null;
  readyState = 1;
  binaryType = "";
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(s: string) {
    this.sent.push(JSON.parse(s));
  }
  close() {
    this.onclose?.();
  }
}

const SESSION = {
  session_epoch: 7,
  bodies: ["b"],
  rate_hz: 50,
  status: "idle",
  error: null,
} as unknown as SessionInfo;

const rec = (seq: number) => ({ seq, t: seq / 10, kind: "narration", data: { line: `#${seq}` } });

function connected() {
  let now = 0;
  const s = new LiveSource("ws://test/ws", FakeSocket as unknown as typeof WebSocket, () => now);
  s.start();
  const ws = FakeSocket.last as FakeSocket;
  ws.onopen?.();
  s.adopt(SESSION);
  const text = (m: object) => ws.onmessage?.({ data: JSON.stringify(m) });
  const bin = (b: ArrayBuffer) => ws.onmessage?.({ data: b });
  return { s, ws, text, bin, tick: (ms: number) => (now += ms) };
}

describe("LiveSource", () => {
  it("joins with since, holds the run's records in order, and asks again on a gap", () => {
    const { s, ws, text } = connected();
    expect(ws.sent[0]).toMatchObject({ kind: "ping" });
    text({
      kind: "hello",
      protocol: 1,
      session_epoch: 7,
      run_id: "r1",
      last_seq: 2,
      ended: false,
      status: "running",
      server_mono_ns: 0,
    });
    expect(ws.sent.at(-1)).toEqual({ kind: "since", run_id: "r1", since: 0 });
    text({
      kind: "backlog",
      run_id: "r1",
      last_seq: 2,
      ended: false,
      more: false,
      records: [rec(1), rec(2)],
    });
    text({ kind: "event", run_id: "r1", record: rec(3) });
    text({ kind: "event", run_id: "r1", record: rec(3) }); // a repeat is dropped
    expect(s.records.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(s.state).toMatchObject({ runId: "r1", lastSeq: 3, ended: false, status: "running" });
    text({ kind: "event", run_id: "r1", record: rec(5) }); // a gap: ask from what is held
    expect(ws.sent.at(-1)).toEqual({ kind: "since", run_id: "r1", since: 3 });
    expect(s.state.lastSeq).toBe(3);

    text({ kind: "end", run_id: "r1", last_seq: 3, complete: true });
    expect(s.state).toMatchObject({ ended: true, complete: true });
    text({ kind: "run", run_id: "r2", session_epoch: 7 });
    expect(s.state).toMatchObject({ runId: "r2", lastSeq: 0, ended: false });
    expect(s.records).toEqual([]);
    s.stop();
  });

  it("files each mission's frames under its run, whichever comes first, the frames or the run", () => {
    const { s, text, bin, tick } = connected();
    text({
      kind: "hello",
      protocol: 1,
      session_epoch: 7,
      run_id: null,
      last_seq: 0,
      ended: false,
      status: "idle",
      server_mono_ns: 0,
    });
    bin(frame({ no: 1, tSim: Number.NaN, world: 1.0 })); // between missions
    expect(s.world?.length).toBe(1);
    expect(s.mission).toBeNull();

    // the run message first, then its frames
    text({ kind: "run", run_id: "r1", session_epoch: 7 });
    tick(5);
    bin(frame({ no: 2, tSim: 0, world: 1.02, x: 1 }));
    bin(frame({ no: 3, tSim: 0.02, world: 1.04, x: 2 }));
    expect(s.framesFor("r1")?.length).toBe(2);
    text({ kind: "end", run_id: "r1", last_seq: 9, complete: true });
    bin(frame({ no: 4, tSim: Number.NaN, world: 1.06 }));

    // the next mission's frames first, then its run message
    bin(frame({ no: 5, tSim: 0, world: 1.08, x: 3 }));
    bin(frame({ no: 6, tSim: 0.02, world: 1.1, x: 4 }));
    text({ kind: "run", run_id: "r2", session_epoch: 7 });
    bin(frame({ no: 7, tSim: 0.04, world: 1.12, x: 5 }));
    expect(s.framesFor("r2")?.length).toBe(3);
    expect(s.framesFor("r2")?.poses[0]).toBe(3);
    expect(s.framesFor("r1")?.length).toBe(2); // the earlier run keeps its own
    expect(s.world?.length).toBe(7);

    bin(frame({ no: 8, tSim: 0.06, world: 1.14, epoch: 99 })); // a replaced session's late frame
    expect(s.world?.length).toBe(7);
    s.stop();
  });

  it("starts over on a new session and says when the connection drops", () => {
    const { s, ws, text } = connected();
    text({
      kind: "hello",
      protocol: 1,
      session_epoch: 7,
      run_id: "r1",
      last_seq: 1,
      ended: true,
      status: "idle",
      server_mono_ns: 0,
    });
    text({ kind: "backlog", run_id: "r1", last_seq: 1, ended: true, more: false, records: [rec(1)] });
    text({ kind: "session", session_epoch: 8, status: "starting" });
    expect(s.state).toMatchObject({ epoch: 8, runId: null, lastSeq: 0, status: "starting" });
    expect(s.records).toEqual([]);
    ws.onclose?.();
    expect(s.state.conn).toBe("closed");
    expect(s.state.downSince).not.toBeNull();
    s.stop();
  });

  it("keeps what each robot is doing, as last said, and forgets it with the session", () => {
    const { s, text } = connected();
    expect(s.state.robots).toBeNull();
    const robots = { R1: { task: "t2", doing: "lowering the gripper" }, R2: { task: null, doing: null } };
    text({ kind: "robots", robots });
    expect(s.state.robots).toEqual(robots);
    text({ kind: "robots", robots: { ...robots, R1: { task: "t2", doing: "grasping" } } });
    expect(s.state.robots?.R1?.doing).toBe("grasping");
    text({ kind: "session", session_epoch: 9, status: "starting" });
    expect(s.state.robots).toBeNull();
    s.stop();
  });
});

// The client half of the overflow exit check (plan §13 Phase 3): the server proves a forced overflow resyncs to
// the recording (tests/test_api_live.py); here, what the page does with the `resync` it is sent.
describe("LiveSource resync", () => {
  afterEach(() => vi.restoreAllMocks());

  /** api.GET answering the session and pages of a run's event log from `log` (the recording on disk). */
  function disk(log: ReturnType<typeof rec>[], page = 2, fail = false) {
    const asked: number[] = [];
    vi.spyOn(api, "GET").mockImplementation((async (
      path: string,
      init?: { params?: { query?: { since?: number } } },
    ) => {
      if (path === "/api/session") return { data: SESSION, response: new Response() };
      if (fail) throw new TypeError("network down");
      const since = init?.params?.query?.since ?? 0;
      asked.push(since);
      const records = log.filter((r) => r.seq > since).slice(0, page);
      return { data: { records, last_seq: log.at(-1)?.seq ?? 0 }, response: new Response() };
    }) as unknown as typeof api.GET);
    return asked;
  }

  const hello = {
    kind: "hello",
    protocol: 1,
    session_epoch: 7,
    ended: false,
    status: "running",
    server_mono_ns: 0,
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("after an overflow, reads the gap from the recording page by page, then rejoins from the last record", async () => {
    const log = [1, 2, 3, 4, 5, 6, 7].map(rec);
    const asked = disk(log);
    const { s, ws, text } = connected();
    text({ ...hello, run_id: "r1", last_seq: 2 });
    text({
      kind: "backlog",
      run_id: "r1",
      last_seq: 2,
      ended: false,
      more: false,
      records: [rec(1), rec(2)],
    });
    // the page fell behind: the server dropped it from the live ring and says where to read from
    text({ kind: "resync", run_id: "r1", since: 2, ring_from: 6 });
    await settle();
    await settle();
    expect(asked).toEqual([2, 4, 6]);
    expect(s.records.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(s.records.map((r) => r.data.line)).toEqual(log.map((r) => r.data.line)); // the same records
    expect(s.state.lastSeq).toBe(7);
    expect(ws.sent.at(-1)).toEqual({ kind: "since", run_id: "r1", since: 7 });
    // live events the ring still holds then continue without a repeat or a gap
    text({ kind: "event", run_id: "r1", record: rec(7) });
    text({ kind: "event", run_id: "r1", record: rec(8) });
    expect(s.records.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    s.stop();
  });

  it("a resync for a run that started meanwhile starts that run over", async () => {
    disk([1, 2, 3].map(rec));
    const { s, ws, text } = connected();
    text({ ...hello, run_id: "r1", last_seq: 1 });
    text({ kind: "backlog", run_id: "r1", last_seq: 1, ended: false, more: false, records: [rec(1)] });
    text({ kind: "resync", run_id: "r2", since: 0, ring_from: 3 });
    await settle();
    await settle();
    expect(s.state).toMatchObject({ runId: "r2", lastSeq: 3 });
    expect(s.records.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(ws.sent.at(-1)).toEqual({ kind: "since", run_id: "r2", since: 3 });
    s.stop();
  });

  it("when the recording cannot be read, rejoins from what it holds and loses nothing it had", async () => {
    disk([], 2, true);
    const { s, ws, text } = connected();
    text({ ...hello, run_id: "r1", last_seq: 2 });
    text({
      kind: "backlog",
      run_id: "r1",
      last_seq: 2,
      ended: false,
      more: false,
      records: [rec(1), rec(2)],
    });
    text({ kind: "resync", run_id: "r1", since: 2, ring_from: 9 });
    await settle();
    expect(s.records.map((r) => r.seq)).toEqual([1, 2]);
    expect(ws.sent.at(-1)).toEqual({ kind: "since", run_id: "r1", since: 2 });
    s.stop();
  });
});

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodeFrames, frameAt, type Manifest, poseAt, trail } from "./frames";
import type { RunView } from "./load";
import { EventLog, foldTo, type LogRecord, Replayer } from "./log";
import { Run } from "./run";
import { formatView, parseView } from "./url";

// The committed fixture runs (tests/fixtures/runs), read the way the API serves them: every intact record
// with a dense seq, stopping at the first damaged line (synergia.runs.read_events).
const RUNS = new URL("../../../tests/fixtures/runs/", import.meta.url);
const ids = readdirSync(RUNS, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

function records(id: string): LogRecord[] {
  const file = new URL(`${id}/events.ndjson`, RUNS);
  if (!existsSync(file)) return [];
  const out: LogRecord[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let r: LogRecord;
    try {
      r = JSON.parse(line);
    } catch {
      break;
    }
    if (r.seq !== out.length + 1) break;
    out.push(r);
  }
  return out;
}

/** A small deterministic generator, so a failure names its seed. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const withEvents = ids.filter((id) => records(id).length > 0);

describe("the derived state at a seq is the same however you get there (plan §6.2)", () => {
  it("covers every fixture that has an event log", () => {
    expect(withEvents.length).toBeGreaterThanOrEqual(15);
  });

  it.each(withEvents)("%s: forward play, backward seek and reload agree at every seq", (id) => {
    const log = new EventLog(records(id));
    const fresh = (seq: number) => foldTo(log.records, seq);

    // forward play, one record at a time
    const forward = new Replayer(log);
    for (let seq = 0; seq <= log.lastSeq; seq++)
      expect(forward.moveTo(seq), `forward ${seq}`).toEqual(fresh(seq));

    // backward seeks from the end, and random jumps both ways
    const back = new Replayer(log);
    back.moveTo(log.lastSeq);
    for (let seq = log.lastSeq; seq >= 0; seq--) expect(back.moveTo(seq), `back ${seq}`).toEqual(fresh(seq));
    const next = rng(id.length * 7919);
    const jumps = new Replayer(log);
    for (let i = 0; i < 200; i++) {
      const seq = Math.floor(next() * (log.lastSeq + 1));
      expect(jumps.moveTo(seq), `jump ${seq}`).toEqual(fresh(seq));
    }

    // reload: the URL alone restores the cursor, and the state with it
    for (let seq = 0; seq <= log.lastSeq; seq += 7) {
      const t = log.timeOf(seq);
      const back = parseView(formatView({ seq, t, task: "t1", q: "signed" }));
      expect(back).toEqual({ seq, t, task: "t1", q: "signed" });
      expect(new Replayer(log).moveTo(back.seq ?? 0)).toEqual(fresh(seq));
    }
  });
});

describe("what the uc2_ex2 log says at its key moments", () => {
  const log = new EventLog(records("uc2_ex2_success"));
  it("is at Allocation once round 1 commits, with t1 to R2 and t2 to R3", () => {
    const s = foldTo(log.records, 54);
    expect(s.stage).toBe("Allocation");
    expect(s.committed).toEqual([1]);
    expect(s.tasks).toEqual({
      t1: { robot: "R2", phase: "allocated", round: 1 },
      t2: { robot: "R3", phase: "allocated", round: 1 },
    });
  });
  it("at 10.42 s, t1 and t2 run, t3 is not yet allocated, and nothing is checked", () => {
    const s = foldTo(log.records, log.seqAt(10.42));
    expect(s.stage).toBe("Execution");
    expect(s.tasks.t1?.phase).toBe("active");
    expect(s.tasks.t3).toBeUndefined();
    expect(s.checked).toBe(false);
    expect(Object.values(s.messages).reduce((a, b) => a + b, 0)).toBe(7);
  });
  it("ends at Check with every task done and 17 messages", () => {
    const s = foldTo(log.records, log.lastSeq);
    expect(s.stage).toBe("Check");
    expect(s.checked).toBe(true);
    expect(Object.values(s.tasks).map((x) => x.phase)).toEqual(["done", "done", "done"]);
    expect(s.messages).toEqual({ REQUEST: 2, BID_SET: 6, ENDORSE: 6, STATUS: 3 });
  });
  it("finds each stage's first record and steps between markers", () => {
    expect(log.stageStarts()).toEqual({
      "Set-up": 0,
      Instruction: 1,
      Understanding: 19,
      Decomposition: 31,
      Bidding: 37,
      Allocation: 47,
      Execution: 56,
      Check: 97,
    });
    expect(log.seqAt(-1)).toBe(0);
    const at = log.seqAt(13.36); // the last record at or before 13.36 s: t2's done event and nothing after it
    expect(log.get(at)?.t).toBeLessThanOrEqual(13.36);
    expect(log.get(at + 1)!.t).toBeGreaterThan(13.36);
    expect(at).toBeGreaterThanOrEqual(62);
    expect(log.markers().map((r) => r.seq)).toContain(66);
  });
});

describe("recorded poses", () => {
  const dir = new URL("uc2_ex2_success/", RUNS);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Manifest;
  const raw = gunzipSync(readFileSync(new URL("frames.bin.gz", dir)));
  const frames = decodeFrames(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), manifest);
  const body = (name: string) => frames.bodies.indexOf(name);

  it("decodes every frame at 50 Hz over the whole mission", () => {
    const size = manifest.header_bytes + manifest.bodies.length * manifest.pose_bytes;
    expect(frames.t.length).toBe(raw.byteLength / size);
    expect(frames.t[1]! - frames.t[0]!).toBeCloseTo(1 / manifest.rate_hz, 6);
    expect(frames.t.at(-1)).toBeGreaterThan(45);
  });

  it("puts each robot at its recorded start and box b where the evaluator found it", () => {
    for (const [id, x] of [
      ["R1", -1.6],
      ["R2", 0],
      ["R3", 1.6],
    ] as const) {
      const p = poseAt(frames, body(`${id}/base_link`), 0)!;
      expect(p.x).toBeCloseTo(x, 2);
      expect(p.y).toBeCloseTo(-0.7, 2);
    }
    // at(box_b, station_2): 1.5 cm from the centre (0, 2.3), as the verdict says
    const box = poseAt(frames, body("box_b"), 46.16)!;
    expect(Math.hypot(box.x - 0, box.y - 2.3) * 100).toBeCloseTo(1.5, 0);
  });

  it("equals the stored sample at a frame time, and interpolates deterministically between", () => {
    const b = body("R2/base_link");
    const i = frameAt(frames, 10.42);
    const n = frames.bodies.length;
    const at = poseAt(frames, b, frames.t[i]!)!;
    expect(at.x).toBe(frames.poses[i * n * 7 + b * 7]);
    const mid = (frames.t[i]! + frames.t[i + 1]!) / 2;
    expect(poseAt(frames, b, mid)).toEqual(poseAt(frames, b, mid));
    const x0 = frames.poses[i * n * 7 + b * 7]!;
    const x1 = frames.poses[(i + 1) * n * 7 + b * 7]!;
    expect(poseAt(frames, b, mid)!.x).toBeCloseTo((x0 + x1) / 2, 6);
  });

  it("drops a torn last frame instead of misreading it", () => {
    const cut = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength - 100);
    expect(decodeFrames(cut, manifest).t.length).toBe(frames.t.length - 1);
  });

  it("draws an observed path that starts and ends where the robot was", () => {
    const b = body("R2/base_link");
    const path = trail(frames, b, 0, 10.42);
    expect(path[0]![0]).toBeCloseTo(0, 2);
    const end = poseAt(frames, b, 10.42)!;
    expect(path.at(-1)).toEqual([end.x, end.y]);
  });
});

describe("URL state", () => {
  it("drops what it cannot trust", () => {
    expect(parseView("?seq=-1&t=abc&task=../x&q=nope&rec=1e3")).toEqual({});
    expect(parseView("?seq=54&t=10.42&task=t1&q=why&rec=54")).toEqual({
      seq: 54,
      t: 10.42,
      task: "t1",
      q: "why",
      rec: 54,
    });
  });
  it("keeps the stage view, and leaves the default out", () => {
    expect(parseView("?view=bids&task=t2")).toEqual({ view: "bids", task: "t2" });
    expect(parseView("?view=plan")).toEqual({});
    expect(parseView("?view=dance")).toEqual({});
    expect(formatView({ seq: 3, view: "check" })).toBe("?seq=3&view=check");
    expect(formatView({ seq: 3, view: "plan" })).toBe("?seq=3");
    expect(parseView("?view=goal")).toEqual({ view: "goal" });
    expect(formatView({ task: "t1", view: "robots" })).toBe("?task=t1&view=robots");
  });
  it("writes keys in one order", () => {
    expect(formatView({ rec: 3, task: "t2", seq: 9 })).toBe("?seq=9&task=t2&rec=3");
    expect(formatView({})).toBe("");
  });
});

describe("the evaluator's verdict belongs to the move that ends at the goal", () => {
  // a swap through a buffer: t1 parks tray a on the buffer, t3 takes it on to station 2
  const view = {
    tasks: {
      t1: { id: "t1", object: "tray_a", src: "station_1", dst: "buffer" },
      t3: { id: "t3", object: "tray_a", src: "buffer", dst: "station_2" },
    },
    understanding: {
      goal: [
        {
          pred: "at",
          args: ["tray_a", "station_2"],
          text: "at(tray_a, station_2)",
          sentence: "tray a on station 2",
        },
      ],
    },
    verdict: {
      success: true,
      seq: 9,
      atoms: { "at(tray_a, station_2)": true },
      details: { "at(tray_a, station_2)": "1.2 cm from centre" },
      distance_cm: { "at(tray_a, station_2)": 1.2 },
      goal_of: { tray_a: "at(tray_a, station_2)" },
    },
    task_events: [],
  } as unknown as RunView;
  const run = new Run(view, [], null);

  it("marks the final move, and only it", () => {
    expect(run.verdictFor("t3")).toMatchObject({ final: true, met: true, cm: 1.2 });
    expect(run.verdictFor("t1")).toMatchObject({ final: false, sentence: "tray a on station 2" });
  });

  it("falls back on the atom's text when the understanding is not recorded", () => {
    const bare = new Run({ ...view, understanding: null } as unknown as RunView, [], null);
    expect(bare.verdictFor("t1")?.final).toBe(false);
    expect(bare.verdictFor("t3")?.final).toBe(true);
  });
});

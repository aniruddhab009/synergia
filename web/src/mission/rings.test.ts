import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { LogRecord } from "@/replay/log";
import { type Ring, ringAt, ringEnd, ringsFor } from "./rings";

// When broadcast rings start (plan §5.4: nothing animates without a cause), on the uc2 fixture: a round's 7
// messages and its commit share t = 0.00, the next round's at t = 18.60, and status reports come in between.

const file = new URL("../../../tests/fixtures/runs/uc2_ex2_success/events.ndjson", import.meta.url);
const records: LogRecord[] = readFileSync(file, "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));
const timeOf = (seq: number) => records.find((r) => r.seq === seq)?.t ?? 0;
const at = (t: number) => records.filter((r) => r.t <= t + 1e-9).at(-1)?.seq ?? 0;

const base = { playing: false, follow: false, stamp: 0, ringMode: "bidding" as const, rings: [] as Ring[] };

describe("ringsFor", () => {
  it("play crossing a burst starts one ring per message, in seq order, then the commit's lock-in", () => {
    const rings = ringsFor(
      records,
      { ...base, playing: true, seq: at(0.02) },
      { seq: 0, stamp: 0 },
      timeOf,
      1000,
    );
    expect(rings?.map((r) => r.type)).toEqual([
      "REQUEST",
      "BID_SET",
      "BID_SET",
      "BID_SET",
      "ENDORSE",
      "ENDORSE",
      "ENDORSE",
      "COMMIT",
    ]);
    expect(rings?.map((r) => r.robots.join(","))).toEqual([
      "R1",
      "R2",
      "R1",
      "R3",
      "R3",
      "R1",
      "R2",
      "R1,R2,R3",
    ]);
    const starts = (rings ?? []).map((r) => r.at);
    expect(starts[0]).toBe(1000);
    for (let i = 1; i < starts.length; i++) expect(starts[i]).toBeGreaterThan(starts[i - 1] as number);
  });

  it("a step that lands on the burst's instant starts them; a seek across the run does not", () => {
    const commit = records.find((r) => r.kind === "commit")?.seq as number;
    const step = ringsFor(records, { ...base, seq: commit, stamp: 1 }, { seq: 38, stamp: 0 }, timeOf, 0);
    expect(step?.length).toBe(8);
    const seek = ringsFor(records, { ...base, seq: at(30), stamp: 1 }, { seq: 0, stamp: 0 }, timeOf, 0);
    expect(seek).toBeNull();
  });

  it("status reports ring only with the 'all' setting, and a seek back ends the rings in flight", () => {
    const from = at(13);
    const to = at(13.4);
    const quiet = ringsFor(records, { ...base, playing: true, seq: to }, { seq: from, stamp: 0 }, timeOf, 0);
    expect(quiet).toBeNull();
    const all = ringsFor(
      records,
      { ...base, ringMode: "all", playing: true, seq: to },
      { seq: from, stamp: 0 },
      timeOf,
      0,
    );
    expect(all?.map((r) => [r.type, r.robots[0]])).toEqual([["STATUS", "R3"]]);
    const back = ringsFor(records, { ...base, rings: all ?? [], seq: 5 }, { seq: to, stamp: 0 }, timeOf, 0);
    expect(back).toEqual([]);
  });

  it("each ring is transient: gone after its end, nothing at rest", () => {
    const [r] =
      ringsFor(records, { ...base, playing: true, seq: at(0) }, { seq: 0, stamp: 0 }, timeOf, 0) ?? [];
    expect(r).toBeDefined();
    const ring = r as Ring;
    expect(ringAt(ring, -1, false)).toBeNull();
    expect(ringAt(ring, ring.at + 1, false)?.alpha).toBeGreaterThan(0.8);
    expect(ringAt(ring, ringEnd(ring), false)).toBeNull();
    expect(ringAt(ring, ringEnd(ring) - 300, true)?.grow).toBe(0.6); // reduced motion: a fade, no movement
  });
});

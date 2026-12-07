import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { burstAt, bursts, instantKey, type Timed } from "./bursts";

// The broadcast rings' acceptance check (plan §5.4): the counts shown for an instant equal the record counts
// for every t, including shared-t bursts. The browser counts from the event log; the bus wrote its own file,
// messages.jsonl, which is the independent record here (e2e checks the screen against the server's counts).

const RUNS = new URL("../../../tests/fixtures/runs/", import.meta.url);
const ids = readdirSync(RUNS, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

/** The file's records up to its first damaged line, as the server reads them. */
function lines(file: URL): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const l of readFileSync(file, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      break;
    }
  }
  return out;
}

/** The event log's messages, as `Run.messages()` reads them (every intact record with a dense seq). */
function logged(id: string): Timed[] {
  const file = new URL(`${id}/events.ndjson`, RUNS);
  if (!existsSync(file)) return [];
  const out: Timed[] = [];
  let seq = 0;
  for (const r of lines(file)) {
    if (r.seq !== seq + 1) break;
    seq = r.seq as number;
    const d = (r.data ?? {}) as Record<string, unknown>;
    if (r.kind === "message") out.push({ seq, t: r.t as number, type: String(d.type ?? "?") });
  }
  return out;
}

/** The bus's own record of the same messages. */
function bus(id: string): Timed[] | null {
  const file = new URL(`${id}/messages.jsonl`, RUNS);
  if (!existsSync(file)) return null;
  return lines(file).map((m, i) => ({ seq: i + 1, t: m.t as number, type: String(m.type ?? "?") }));
}

const counts = (b: { key: string; byType: Record<string, number> }[]) =>
  Object.fromEntries(b.map((x) => [x.key, x.byType]));

describe("instantKey", () => {
  it("keys an instant the way the server does (Python's %.2f), exact binary ties to even", () => {
    // from Python: f"{t:.2f}"
    const python: [number, string][] = [
      [0.125, "0.12"],
      [0.375, "0.38"],
      [0.625, "0.62"],
      [0.875, "0.88"],
      [1.125, "1.12"],
      [1000.875, "1000.88"],
      [2.5, "2.50"],
      [0.005, "0.01"],
      [0.015, "0.01"],
      [1.005, "1.00"],
      [2.675, "2.67"],
      [0.1 + 0.2, "0.30"],
      [0, "0.00"],
      [18.6, "18.60"],
      [13.36, "13.36"],
    ];
    for (const [t, want] of python) expect(instantKey(t), String(t)).toBe(want);
  });
});

const withMessages = ids.filter((id) => logged(id).length > 0);
const withBus = withMessages.filter((id) => bus(id) !== null);

describe("displayed message counts equal the record counts at every instant (plan §5.4)", () => {
  it("covers the fixtures with messages, shared-t bursts among them", () => {
    expect(withMessages.length).toBeGreaterThanOrEqual(8);
    expect(withBus.length).toBeGreaterThanOrEqual(6);
    const shared = bursts(logged("uc2_ex2_success")).filter((b) => b.n > 1);
    expect(shared.map((b) => [b.key, b.byType])).toEqual([
      ["0.00", { REQUEST: 1, BID_SET: 3, ENDORSE: 3 }],
      ["18.60", { REQUEST: 1, BID_SET: 3, ENDORSE: 3 }],
    ]);
  });

  it.each(withBus)("%s: the event log's instants match the bus's own file", (id) => {
    expect(counts(bursts(logged(id)))).toEqual(counts(bursts(bus(id) as Timed[])));
  });

  it.each(withMessages)("%s: stepping through each burst counts up, and its last record shows all", (id) => {
    const msgs = logged(id);
    for (const b of bursts(msgs)) {
      let n = 0;
      for (const seq of b.seqs) {
        const at = burstAt(msgs, b.t, seq);
        expect(at?.n, `${b.key} at ${seq}`).toBe(n + 1);
        expect(Math.max(...(at?.seqs ?? [])), "never a record after the cursor").toBeLessThanOrEqual(seq);
        n += 1;
      }
      expect(burstAt(msgs, b.t, b.seqs.at(-1) as number)?.byType).toEqual(b.byType);
      expect(burstAt(msgs, b.t, (b.seqs[0] as number) - 1), "before the first").toBeNull();
    }
  });
});

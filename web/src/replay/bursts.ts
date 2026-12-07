// Messages by recorded instant (plan §5.4). The bus is a synchronous broadcast: every message of a bidding
// round can share one `t`, so an instant is a burst of messages ordered by `seq`, not by time. The counts shown
// on the stage are these, and must equal the records' (the acceptance check in bursts.test.ts and e2e).

/** The minimal message shape grouped here (a `Run`'s messages, or the log's records). */
export interface Timed {
  seq: number;
  t: number;
  type: string;
}

/** An instant's key, as the server writes `message_ticks` (Python's `f"{t:.2f}"`). JavaScript's `toFixed`
 *  rounds an exact binary tie up where Python rounds it to even: the ties at two decimals are the odd
 *  multiples of 1/8 (1.125 is "1.12" in Python, "1.13" from `toFixed`). */
export function instantKey(t: number): string {
  if (Number.isInteger(t * 8) && !Number.isInteger(t * 4)) {
    const lo = Math.floor(t * 100); // exact: t is a multiple of 1/8
    return ((lo % 2 === 0 ? lo : lo + 1) / 100).toFixed(2);
  }
  return t.toFixed(2);
}

export interface Burst {
  key: string;
  t: number;
  /** messages per type, in the order each type first appears */
  byType: Record<string, number>;
  n: number;
  /** the messages' seqs, ascending */
  seqs: number[];
}

/** Every instant with messages, in time order. */
export function bursts(msgs: readonly Timed[]): Burst[] {
  const out = new Map<string, Burst>();
  for (const m of msgs) {
    const key = instantKey(m.t);
    let b = out.get(key);
    if (!b) {
      b = { key, t: Number(key), byType: {}, n: 0, seqs: [] };
      out.set(key, b);
    }
    b.byType[m.type] = (b.byType[m.type] ?? 0) + 1;
    b.n += 1;
    b.seqs.push(m.seq);
  }
  return [...out.values()]
    .sort((a, b) => a.t - b.t)
    .map((b) => ({ ...b, seqs: b.seqs.sort((x, y) => x - y) }));
}

/** The messages of the instant at time `t` that the cursor has reached (seq ≤ `seq`): never one recorded after
 *  the cursor, so stepping through a burst counts up and its last record shows the instant's full counts. */
export function burstAt(msgs: readonly Timed[], t: number, seq: number): Burst | null {
  const key = instantKey(t);
  const at = msgs.filter((m) => m.seq <= seq && instantKey(m.t) === key);
  return at.length ? (bursts(at)[0] as Burst) : null;
}

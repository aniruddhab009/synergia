// The event log of a recorded run and the state derived from it at a cursor (UI revamp plan v2.1, §6.2).
// Every panel reads the derived state at the cursor `seq`, never the raw records, so forward play, a backward
// seek and a reload to the same URL give the same picture: `Replayer` is checked against a fresh fold in
// `log.test.ts` over every fixture run.

export interface LogRecord {
  seq: number;
  t: number;
  kind: string;
  data: Record<string, unknown>;
  ref?: unknown;
}

export const STAGES = [
  "Set-up",
  "Instruction",
  "Understanding",
  "Decomposition",
  "Bidding",
  "Allocation",
  "Execution",
  "Check",
] as const;
export type StageName = (typeof STAGES)[number];

export type TaskPhase = "allocated" | "active" | "done" | "failed";

export interface TaskState {
  robot: string;
  phase: TaskPhase;
  round: number;
}

/** What the run looks like once every record up to and including `seq` has happened. */
export interface Derived {
  seq: number;
  stage: StageName;
  /** rounds whose commit record has been reached, in order */
  committed: number[];
  tasks: Record<string, TaskState>;
  /** message counts per type so far */
  messages: Record<string, number>;
  /** the result record has been reached: the evaluator's verdict may be shown */
  checked: boolean;
}

export const initial = (): Derived => ({
  seq: 0,
  stage: "Set-up",
  committed: [],
  tasks: {},
  messages: {},
  checked: false,
});

const MESSAGE_STAGE: Record<string, StageName> = {
  REQUEST: "Bidding",
  BID_SET: "Bidding",
  ENDORSE: "Allocation",
  STATUS: "Execution",
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** One record applied to the state. Pure: returns a new object and never mutates `s`. */
export function step(s: Derived, r: LogRecord): Derived {
  const d = r.data ?? {};
  const next: Derived = { ...s, seq: r.seq };
  switch (r.kind) {
    case "start":
      next.stage = "Instruction";
      break;
    case "understood":
      next.stage = "Understanding";
      break;
    case "plan":
      next.stage = "Decomposition";
      break;
    case "bidding":
      next.stage = "Bidding";
      break;
    case "message": {
      const type = str(d.type) || "?";
      next.messages = { ...s.messages, [type]: (s.messages[type] ?? 0) + 1 };
      next.stage = MESSAGE_STAGE[type] ?? s.stage;
      break;
    }
    case "commit": {
      const round = Number(d.round ?? s.committed.length + 1);
      const award = (d.award ?? {}) as Record<string, string>;
      next.stage = "Allocation";
      next.committed = [...s.committed, round];
      next.tasks = { ...s.tasks };
      for (const [task, robot] of Object.entries(award))
        next.tasks[task] = { robot, phase: "allocated", round };
      break;
    }
    case "event": {
      const task = str(d.task);
      const ev = str(d.event);
      const prev = s.tasks[task];
      const phase: TaskPhase | null =
        ev === "start" ? "active" : ev === "done" ? "done" : ev === "failed" ? "failed" : null;
      if (task && phase) {
        next.tasks = {
          ...s.tasks,
          [task]: { robot: str(d.robot) || prev?.robot || "", phase, round: prev?.round ?? 0 },
        };
      }
      next.stage = "Execution";
      break;
    }
    case "result":
      next.stage = "Check";
      next.checked = true;
      break;
  }
  return next;
}

/** The state after every record with seq <= `seq`, folded from the start. The reference the player is held to. */
export function foldTo(records: readonly LogRecord[], seq: number): Derived {
  let s = initial();
  for (const r of records) {
    if (r.seq > seq) break;
    s = step(s, r);
  }
  return s;
}

/** An ordered log keyed by seq, with the lookups the timeline and the keyboard need. */
export class EventLog {
  readonly records: readonly LogRecord[];
  readonly lastSeq: number;

  constructor(records: readonly LogRecord[]) {
    this.records = [...records].sort((a, b) => a.seq - b.seq);
    this.lastSeq = this.records.at(-1)?.seq ?? 0;
  }

  get(seq: number): LogRecord | undefined {
    // seqs are dense from 1 (the recorder's contract); fall back to a search if a log is not
    const r = this.records[seq - 1];
    return r?.seq === seq ? r : this.records.find((x) => x.seq === seq);
  }

  /** The last record at or before time `t` (0 before the first record). */
  seqAt(t: number): number {
    let lo = 0;
    let hi = this.records.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.records[mid] as LogRecord).t <= t + 1e-9) lo = mid + 1;
      else hi = mid;
    }
    return lo === 0 ? 0 : (this.records[lo - 1] as LogRecord).seq;
  }

  /** The time of the record at `seq` (0 before the first). */
  timeOf(seq: number): number {
    return seq <= 0 ? 0 : (this.get(seq)?.t ?? 0);
  }

  /** Records worth stepping to with ← and →: stage boundaries, commits, task events and the result. */
  markers(): LogRecord[] {
    return this.records.filter((r) => MARKER_KINDS.has(r.kind));
  }

  /** The first record that opens each pipeline stage (Set-up is the moment before the first record). */
  stageStarts(): Partial<Record<StageName, number>> {
    const out: Partial<Record<StageName, number>> = { "Set-up": 0 };
    let s = initial();
    for (const r of this.records) {
      s = step(s, r);
      if (out[s.stage] === undefined) out[s.stage] = r.seq;
    }
    return out;
  }
}

const MARKER_KINDS = new Set(["start", "understood", "plan", "bidding", "commit", "event", "result"]);

/** The derived state as the player moves: forward steps apply only the new records; a step back starts again
 *  from the nearest checkpoint at or before the target. Checkpoints are what could go wrong, hence the
 *  property test. */
export class Replayer {
  private state: Derived = initial();
  private readonly checkpoints = new Map<number, Derived>([[0, initial()]]);
  private static readonly EVERY = 32;

  constructor(private readonly log: EventLog) {}

  get current(): Derived {
    return this.state;
  }

  moveTo(seq: number): Derived {
    const target = Math.max(0, Math.min(seq, this.log.lastSeq));
    if (target < this.state.seq) {
      const at = Math.floor(target / Replayer.EVERY) * Replayer.EVERY;
      let from = at;
      while (!this.checkpoints.has(from)) from -= Replayer.EVERY;
      this.state = this.checkpoints.get(from) as Derived;
    }
    for (const r of this.log.records) {
      if (r.seq <= this.state.seq) continue;
      if (r.seq > target) break;
      this.state = step(this.state, r);
      if (r.seq % Replayer.EVERY === 0) this.checkpoints.set(r.seq, this.state);
    }
    return this.state;
  }
}

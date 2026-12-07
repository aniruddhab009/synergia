import type { components } from "@/api/schema";
import type { Frames } from "./frames";
import type { RunView, Verification } from "./load";
import { type Derived, EventLog, type LogRecord, type TaskPhase } from "./log";

type S = components["schemas"];
export type Robot = S["Robot"];
export type Task = S["Task"];
export type Round = S["Round"];
export type Ranked = S["Ranked"];
export type Bid = S["Bid"];
export type TaskEvent = S["TaskEvent"];
export type Outcome = S["Outcome"];

/** The criteria the robots rank whole-round assignments by, in order (synergia.ui.explain.rank_assignments). */
export const CRITERIA = [
  { key: "tasks", label: "Tasks started" },
  { key: "energy", label: "Total predicted energy" },
  { key: "time", label: "Total predicted time" },
  { key: "robot order", label: "Robot order" },
] as const;

const byTask = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** A task's phase in plain words. */
export const PHASE_WORDS: Record<TaskPhase, string> = {
  allocated: "allocated",
  active: "running",
  done: "done",
  failed: "failed",
};

/** One signed protocol message from the event log (REQUEST, BID_SET, ENDORSE or STATUS); all are broadcast. */
export interface Message {
  seq: number;
  t: number;
  type: string;
  sender: string;
  round: number;
  body: Record<string, unknown>;
}

/** One recorded run, ready to replay: the cursor-free view from the API, the event log, the poses, and the
 *  lookups every panel shares. Nothing here depends on the cursor; `Derived` does. */
export class Run {
  readonly log: EventLog;
  /** a v0.5 run: no event log, so nothing to seek through (plan §6.1) */
  readonly legacy: boolean;
  private readonly bodyIndex = new Map<string, number>();
  private readonly recordedEnd: number;

  constructor(
    readonly view: RunView,
    records: LogRecord[],
    readonly frames: Frames | null,
    readonly verification: Verification | null = null,
    readonly damaged = false,
    /** still recording, in the live session: its frames grow as it runs (plan §3.4) */
    readonly live = false,
  ) {
    this.log = new EventLog(records);
    this.legacy = records.length === 0 && !live;
    const ends = [
      view.duration_s ?? 0,
      this.log.records.at(-1)?.t ?? 0,
      frames?.t.at(-1) ?? 0,
      ...view.task_events.map((e) => e.t ?? 0),
    ];
    this.recordedEnd = Math.max(...ends);
    frames?.bodies.forEach((b, i) => {
      this.bodyIndex.set(b, i);
    });
  }

  /** The run's length: to its last record, event or frame (a live run's frames keep arriving). */
  get duration(): number {
    return Math.max(this.frames?.t.at(-1) ?? 0, this.recordedEnd);
  }

  get id() {
    return this.view.id;
  }

  robot(id: string): Robot | undefined {
    return this.view.team.find((r) => r.id === id);
  }

  /** The robot's colour and shape index (1-based); robots outside the team fall back on their number. */
  n(id: string): number {
    return this.robot(id)?.n ?? (Number(id.slice(1)) || 1);
  }

  task(id: string): Task | undefined {
    return this.view.tasks[id];
  }

  tasks(): Task[] {
    return Object.values(this.view.tasks).sort((a, b) => byTask(a.id, b.id));
  }

  placeLabel = (id: string) => this.view.places[id]?.label ?? id;
  objectLabel = (id: string) => this.view.objects[id]?.label ?? id;

  /** The round that committed this task, and the robot it went to. */
  awardOf(taskId: string): { round: Round; robot: string } | null {
    for (const round of this.view.rounds) {
      const robot = round.assignment[taskId];
      if (robot) return { round, robot };
    }
    return null;
  }

  outcomeEvent(taskId: string): TaskEvent | undefined {
    return this.view.task_events.find(
      (e) => e.task === taskId && (e.event === "done" || e.event === "failed"),
    );
  }

  startEvent(taskId: string): TaskEvent | undefined {
    return this.view.task_events.find((e) => e.task === taskId && e.event === "start");
  }

  /** One span per started task, from its start to its done or failed event, or to the end of the run. */
  spans() {
    return this.view.task_events
      .filter((e) => e.event === "start" && e.task && e.robot)
      .map((s) => {
        const end = this.outcomeEvent(s.task as string);
        return {
          robot: s.robot as string,
          task: s.task as string,
          t0: s.t ?? 0,
          t1: end?.t ?? this.duration,
          failed: end?.event === "failed",
        };
      });
  }

  /** Message counts per recorded instant, in time order (plan §5.4: equal-t bursts read as counts). */
  messageInstants() {
    return Object.entries(this.view.message_ticks)
      .map(([t, byType]) => ({ t: Number(t), byType, n: Object.values(byType).reduce((a, b) => a + b, 0) }))
      .sort((a, b) => a.t - b.t);
  }

  /** The record behind a seq, from the event log. */
  record(seq: number): LogRecord | undefined {
    return this.log.get(seq);
  }

  /** The signed messages and each round's commit, in log order. */
  messages(): Message[] {
    return this.log.records
      .filter((r) => r.kind === "message")
      .map((r) => ({
        seq: r.seq,
        t: r.t,
        type: String(r.data.type ?? "?"),
        sender: String(r.data.sender ?? "?"),
        round: Number(r.data.round ?? 0),
        body: (r.data.body ?? {}) as Record<string, unknown>,
      }));
  }

  /** Predicted energy of each robot's awarded bids over the whole run (the bids' model, uncalibrated). */
  predictedEnergy(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.view.rounds)
      for (const [task, robot] of Object.entries(r.assignment)) {
        const bid = r.bids.find((b) => b.task === task && b.robot === robot);
        if (bid?.energy_J != null) out[robot] = (out[robot] ?? 0) + bid.energy_J;
      }
    return out;
  }

  body(name: string): number {
    return this.bodyIndex.get(name) ?? -1;
  }

  /** The goal atom a task's object answers to, and what the evaluator recorded for it. `final` says whether
   *  this task is the move that puts the object where the goal wants it: in a multi-step plan (a swap through
   *  a buffer, say) an earlier move of the same object is a step on the way, and the evaluator's distance is
   *  not about its destination. */
  verdictFor(taskId: string) {
    const t = this.task(taskId);
    const v = this.view.verdict;
    if (!t || !v) return null;
    const atom = v.goal_of[t.object];
    if (!atom) return null;
    const goal = this.view.understanding?.goal.find((g) => g.text === atom);
    const place = goal ? goal.args.at(-1) : /,\s*([^,()]+)\)\s*$/.exec(atom)?.[1];
    return {
      atom,
      sentence: goal?.sentence || atom,
      final: place === t.dst,
      met: v.atoms[atom] ?? false,
      detail: v.details[atom] ?? "",
      cm: v.distance_cm[atom] ?? null,
    };
  }

  /** The state a legacy run shows: everything it recorded has happened (no cursor to move). */
  settled(): Derived {
    const tasks: Derived["tasks"] = {};
    for (const r of this.view.rounds)
      for (const [task, robot] of Object.entries(r.assignment))
        tasks[task] = { robot, phase: "allocated", round: r.round };
    for (const e of this.view.task_events) {
      const prev = e.task ? tasks[e.task] : undefined;
      const phase: TaskPhase | null =
        e.event === "start" ? "active" : e.event === "done" ? "done" : e.event === "failed" ? "failed" : null;
      if (e.task && phase)
        tasks[e.task] = { robot: e.robot ?? prev?.robot ?? "", phase, round: prev?.round ?? 0 };
    }
    return {
      seq: 0,
      stage: this.view.recording.has_result ? "Check" : "Execution",
      committed: this.view.rounds.map((r) => r.round),
      tasks,
      messages: {},
      checked: this.view.recording.has_result,
    };
  }
}

/** Where a step of the decision chain stands at the cursor: passed (settled) or still ahead (§7.6, C7). */
export const reached = (seq: number | null | undefined, d: Derived, legacy: boolean) =>
  legacy || (seq != null && seq <= d.seq);

/** "dcdb 5bc7 cbb5 …": hashes and signatures in 4-character groups. */
export const group4 = (hex: string) => hex.match(/.{1,4}/g) ?? [];

/** "t1 → R2, t2 → R3", in task order. */
export const assignmentPairs = (a: Record<string, string>): [string, string][] =>
  Object.entries(a).sort(([x], [y]) => byTask(x, y));

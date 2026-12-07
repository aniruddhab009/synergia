// Types and small derivations for the static award-inspector mock. The JSON is generated from the committed
// uc2_ex2 fixture by scripts/make_inspector_mock.py; Phase 1 replaces it with synergia.api.views over REST.
import raw from "./uc2_ex2.inspector.json";

export type Assignment = Record<string, string>;

export interface Bid {
  robot: string;
  task: string;
  feasible: boolean;
  energy_J: number | null;
  time_s: number | null;
  reason: string | null;
  seq: number;
}

export interface Ranked {
  assignment: Assignment;
  tasks: number;
  energy_J: number;
  time_s: number;
}

export interface Round {
  round: number;
  t: number;
  participants: string[];
  assignment: Assignment;
  bids: Bid[];
  ranking: Ranked[];
  runner_up: Ranked | null;
  deciding: { criterion: string; committed: unknown; runner_up: unknown };
  commit: {
    seq: number;
    index: number;
    hash: string;
    prev: string;
    award_hash: string;
    bids_digest: string;
    endorsements: Record<string, string>;
    endorse_seqs: Record<string, number>;
    same: number;
    of: number;
  };
}

export interface Robot {
  id: string;
  n: number;
  arm: string;
  profile: string;
  payload_kg: number;
  x: number;
  y: number;
}

export interface Task {
  id: string;
  object: string;
  src: string;
  dst: string;
  mass_kg: number;
  required_payload_kg: number;
  title: string;
}

export interface TaskEvent {
  t: number;
  seq: number;
  robot: string;
  task: string;
  event: string;
  reason: string;
}

export interface InspectorData {
  source: {
    fixture: string;
    scene: string;
    text: string;
    recording: string;
    workspace_title: string;
    graph_hash: string;
    last_seq: number;
  };
  places: Record<string, { x: number; y: number; label: string }>;
  objects: Record<string, { label: string; kind: string; mass_kg: number; start: string }>;
  robots: Robot[];
  tasks: Record<string, Task>;
  edges: [string, string][];
  rounds: Round[];
  events: TaskEvent[];
  message_ticks: Record<string, Record<string, number>>;
  verdict: {
    success: boolean;
    atoms: Record<string, boolean>;
    details: Record<string, string>;
    goal_of: Record<string, string>;
    distance_cm: Record<string, number | null>;
    seq: number;
  };
  metrics: {
    measured_energy_J: Record<string, number>;
    sim_time_s: number;
    messages: number;
    rounds: number;
  };
  status: string;
  cause: string;
  duration_s: number;
  verification: { python_verify: string; ledger_check: string };
  selected_task: string;
  stage: Stage;
}

export type Pt = [number, number];

/** A MuJoCo still of the recorded scene at time `t` (poses from frames.bin.gz) and the overlay anchors projected
 *  through its camera, in image pixels. `objects`, `robots`, `robot_labels` and `trails` are at `t`; `starts` at 0. */
export interface Stage {
  width: number;
  height: number;
  t: number;
  images: { dark: string; light: string };
  places: Record<string, Pt>;
  rings: Record<string, Pt[]>;
  starts: Record<string, Pt>;
  objects: Record<string, Pt>;
  robots: Record<string, Pt>;
  robot_labels: Record<string, Pt>;
  trails: Record<string, Pt[]>;
}

export const data = raw as unknown as InspectorData;

export const robotById = (id: string): Robot => {
  const r = data.robots.find((x) => x.id === id);
  if (!r) throw new Error(`unknown robot ${id}`);
  return r;
};

export const task = (id: string): Task => {
  const t = data.tasks[id];
  if (!t) throw new Error(`unknown task ${id}`);
  return t;
};

/** The round that committed this task, and the robot it went to. */
export function awardOf(taskId: string): { round: Round; robot: string } {
  for (const round of data.rounds) {
    const robot = round.assignment[taskId];
    if (robot) return { round, robot };
  }
  throw new Error(`task ${taskId} was never awarded`);
}

/** The criteria the robots rank whole-round assignments by, in order (synergia.ui.explain.rank_assignments). */
export const CRITERIA = [
  { key: "tasks", label: "Tasks started", better: "more" },
  { key: "energy", label: "Total predicted energy", better: "less" },
  { key: "time", label: "Total predicted time", better: "less" },
  { key: "robot order", label: "Robot order", better: "first" },
] as const;

export const outcomeEvent = (taskId: string): TaskEvent | undefined =>
  data.events.find((e) => e.task === taskId && (e.event === "done" || e.event === "failed"));

export const startEvent = (taskId: string): TaskEvent | undefined =>
  data.events.find((e) => e.task === taskId && e.event === "start");

/** "t1 → R2, t2 → R3", in task order. */
export const assignmentPairs = (a: Assignment): [string, string][] =>
  Object.entries(a).sort(([x], [y]) => x.localeCompare(y, "en", { numeric: true }));

export const placeLabel = (id: string) => data.places[id]?.label ?? id;
export const objectLabel = (id: string) => data.objects[id]?.label ?? id;

/** One span per started task, from its start event to its done/failed event (or the end of the run). */
export const spans = () =>
  data.events
    .filter((e) => e.event === "start")
    .map((s) => ({ robot: s.robot, task: s.task, t0: s.t, t1: outcomeEvent(s.task)?.t ?? data.duration_s }));

/** Where a task stands at time `t`: not yet allocated, allocated and running, or finished. */
export function taskPhase(id: string, t: number): "future" | "active" | "done" {
  if (awardOf(id).round.t > t) return "future";
  const end = outcomeEvent(id);
  return end && end.t <= t ? "done" : "active";
}

/** Message counts per recorded instant, in time order (plan §5.4: equal-t bursts read as counts). */
export const messageInstants = () =>
  Object.entries(data.message_ticks)
    .map(([t, byType]) => ({ t: Number(t), byType, n: Object.values(byType).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => a.t - b.t);

/** "dcdb 5bc7 cbb5 …": hashes and signatures in 4-character groups. */
export const group4 = (hex: string) => hex.match(/.{1,4}/g) ?? [];

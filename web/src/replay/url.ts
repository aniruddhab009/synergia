// URL state of the mission view (plan §5.5):
// /runs/<id>?seq=<n>&t=<s>&task=<id>&q=why|signed|outcome&rec=<n>&view=goal|tasks|messages|bids|robots|check
// &plan=2d.
// A reload or a shared link restores the same cursor, selection and open record. `t` places the playhead
// between records (seq alone cannot say 10.42 s when the records around it are at 0 and 13.36 s); `rec` is the
// record open in the peek; `view` is what the stage shows (the plan view when absent); `plan=2d` asks for the
// plan from above instead of the 3D stage (3D when absent and the browser can draw it). Unknown or malformed values are dropped, never guessed.

export type Question = "why" | "signed" | "outcome";
export type StageView = "plan" | "goal" | "tasks" | "messages" | "bids" | "robots" | "check";
/** How the plan view draws the scene: the 3D stage, or the plan from above. */
export type PlanDim = "3d" | "2d";
export const STAGE_VIEWS: readonly StageView[] = [
  "plan",
  "goal",
  "tasks",
  "messages",
  "bids",
  "robots",
  "check",
];

export interface ViewState {
  seq?: number;
  t?: number;
  task?: string;
  q?: Question;
  rec?: number;
  view?: StageView;
  dim?: PlanDim;
}

const QUESTIONS: readonly Question[] = ["why", "signed", "outcome"];
const ID = /^[A-Za-z0-9_.-]{1,64}$/;

const int = (v: string | null) => (v != null && /^\d{1,9}$/.test(v) ? Number(v) : undefined);
const time = (v: string | null) => (v != null && /^\d{1,6}(\.\d{1,3})?$/.test(v) ? Number(v) : undefined);

export function parseView(search: string): ViewState {
  const p = new URLSearchParams(search);
  const out: ViewState = {};
  const seq = int(p.get("seq"));
  const t = time(p.get("t"));
  const task = p.get("task");
  const q = p.get("q");
  const rec = int(p.get("rec"));
  if (seq !== undefined) out.seq = seq;
  if (t !== undefined) out.t = t;
  if (task && ID.test(task)) out.task = task;
  if (q && (QUESTIONS as readonly string[]).includes(q)) out.q = q as Question;
  if (rec !== undefined) out.rec = rec;
  const view = p.get("view");
  if (view && view !== "plan" && (STAGE_VIEWS as readonly string[]).includes(view))
    out.view = view as StageView;
  if (p.get("plan") === "2d") out.dim = "2d";
  return out;
}

/** The query string for a view state, keys in a fixed order so equal states give equal URLs. */
export function formatView(v: ViewState): string {
  const p = new URLSearchParams();
  if (v.seq !== undefined) p.set("seq", String(v.seq));
  if (v.t !== undefined) p.set("t", String(Math.round(v.t * 1000) / 1000));
  if (v.task) p.set("task", v.task);
  if (v.q) p.set("q", v.q);
  if (v.rec !== undefined) p.set("rec", String(v.rec));
  if (v.view && v.view !== "plan") p.set("view", v.view);
  if (v.dim === "2d") p.set("plan", "2d");
  const s = p.toString();
  return s ? `?${s}` : "";
}

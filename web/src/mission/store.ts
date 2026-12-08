import { createContext, type ReactNode, useContext } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { type Derived, Replayer } from "@/replay/log";
import type { Run } from "@/replay/run";
import type { PlanDim, Question, StageView, ViewState } from "@/replay/url";
import type { AwardEdit } from "@/verify/tamper";
import type { Ring } from "./rings";

export type Mode = "explain" | "expert";

/** When message broadcast rings are drawn on the stage (plan §5.4): by default during bidding (requests, bid
 *  sets, endorsements and the commit), or for every message, the execution's status reports too. */
export type RingMode = "bidding" | "all";

/** The 3D stage's state, for the stage bar: why the plan is drawn from above when it is. */
export type Scene3D =
  | { state: "off" }
  | { state: "loading" }
  | { state: "ready" }
  | { state: "unavailable"; reason: string };

/** The mission view's state (plan §6.3). Time and selection are independent: selecting a task never moves the
 *  playhead, and seeking never changes the selection. `derived` is the run at the cursor seq. */
export interface MissionState {
  t: number;
  seq: number;
  derived: Derived;
  playing: boolean;
  speed: number;
  task?: string;
  q?: Question;
  rec?: number;
  mode: Mode;
  /** what the stage shows: the plan, the task graph, the messages, the bids or the check */
  view: StageView;
  /** the plan view as the 3D stage or from above (the stage falls back to 2D by itself when 3D cannot draw) */
  dim: PlanDim;
  scene3d: Scene3D;
  /** a seek the user asked for, as opposed to time passing during play: the URL is written on these */
  stamp: number;
  /** the live session's run (or its world between missions): time comes from the stream */
  live: boolean;
  /** live and at the live edge: the playhead follows the newest frames (§3.4); a seek leaves it */
  follow: boolean;
  /** the stage takes the inspector's room as well (F, for a projector: §5.3) */
  stageOnly: boolean;
  /** the Export figure dialog is open (E: plan §8.3) */
  exporting: boolean;
  /** the runs drawer is open (plan §6.4) */
  runsDrawer: boolean;
  ringMode: RingMode;
  /** broadcast rings in flight on the stage (transient: nothing of them stays at rest) */
  rings: Ring[];
  /** the tamper demonstration (§9.3): an award edited in an in-memory copy of the ledger; the mode chip says
   *  "Edited copy" while it is set. The run itself and its files are never changed. */
  copy?: AwardEdit;

  seekTime(t: number): void;
  seekSeq(seq: number): void;
  play(): void;
  pause(): void;
  setSpeed(s: number): void;
  select(task?: string): void;
  ask(q?: Question): void;
  openRecord(seq?: number): void;
  setMode(m: Mode): void;
  setView(v: StageView): void;
  setDim(d: PlanDim): void;
  setScene3d(s: Scene3D): void;
  setStageOnly(on: boolean): void;
  setExporting(on: boolean): void;
  setRunsDrawer(on: boolean): void;
  setRingMode(m: RingMode): void;
  setCopy(e?: AwardEdit): void;
  /** advance by `dt` seconds of mission time during play */
  tick(dt: number): void;
  /** live: the run grew (new records, a newer view); the cursor keeps its place, or the live edge */
  setRun(run: Run): void;
  /** live, following: the render clock's time; every record received so far is shown */
  followTo(t: number): void;
  /** back to the live edge */
  followLive(): void;
}

export const SPEEDS = [0.25, 0.5, 1, 2, 4] as const;

export function createMission(first: Run, initial: ViewState, live = false): StoreApi<MissionState> {
  let run = first;
  let replayer = new Replayer(run.log);
  const clampT = (t: number) => Math.min(Math.max(0, t), run.duration);
  const at = (seq: number): Derived => (run.legacy ? run.settled() : replayer.moveTo(seq));

  // the cursor from the URL; with none, the end of the run (the outcome is what a reader opens a run for)
  let seq = initial.seq ?? (initial.t !== undefined ? run.log.seqAt(initial.t) : run.log.lastSeq);
  seq = Math.min(Math.max(0, seq), run.log.lastSeq);
  const t = clampT(initial.t ?? (initial.seq !== undefined ? run.log.timeOf(seq) : run.duration));
  const task = initial.task && run.task(initial.task) ? initial.task : undefined;

  let resumeAfterExport: "play" | "follow" | undefined;

  return createStore<MissionState>()((set, get) => ({
    t,
    seq,
    derived: at(seq),
    playing: false,
    speed: 1,
    task,
    q: initial.q,
    rec: initial.rec !== undefined && run.record(initial.rec) ? initial.rec : undefined,
    mode: "explain",
    view: initial.view ?? "plan",
    dim: initial.dim ?? "3d",
    scene3d: { state: "off" },
    stamp: 0,
    live,
    follow: live,
    stageOnly: false,
    exporting: false,
    runsDrawer: false,
    ringMode: "bidding",
    rings: [],
    copy: undefined,

    seekTime(t) {
      if (run.legacy) return;
      const nt = clampT(t);
      const ns = run.log.seqAt(nt);
      set((s) => ({ t: nt, seq: ns, derived: at(ns), stamp: s.stamp + 1, follow: false }));
    },
    seekSeq(seq) {
      if (run.legacy) return;
      const ns = Math.min(Math.max(0, seq), run.log.lastSeq);
      set((s) => ({
        t: clampT(run.log.timeOf(ns)),
        seq: ns,
        derived: at(ns),
        stamp: s.stamp + 1,
        follow: false,
      }));
    },
    play() {
      if (run.legacy) return;
      if (get().follow) return; // already moving with the stream
      // at the end, play starts the replay again from the first moment (live: it rejoins the stream)
      if (get().t >= run.duration - 1e-6) {
        if (get().live) return get().followLive();
        get().seekSeq(0);
      }
      set({ playing: true });
    },
    pause() {
      set((s) => ({ playing: false, follow: false, stamp: s.stamp + 1 }));
    },
    setSpeed(speed) {
      set({ speed });
    },
    select(task) {
      set((s) => ({ task, q: task ? s.q : undefined, stamp: s.stamp + 1 }));
    },
    ask(q) {
      set((s) => ({ q, stamp: s.stamp + 1 }));
    },
    openRecord(rec) {
      set((s) => ({ rec, stamp: s.stamp + 1 }));
    },
    setMode(mode) {
      set({ mode });
    },
    setView(view) {
      set((s) => ({ view, stamp: s.stamp + 1 }));
    },
    setDim(dim) {
      set((s) => ({ dim, stamp: s.stamp + 1 }));
    },
    setScene3d(scene3d) {
      set({ scene3d });
    },
    setExporting(exporting) {
      const s = get();
      if (exporting === s.exporting) return;
      if (exporting) {
        // the figure is built at one instant: hold the playhead still while the dialog is open (a moving
        // playhead would rebuild it every frame), and pick up where it was on closing
        resumeAfterExport = s.follow ? "follow" : s.playing ? "play" : undefined;
        set({ exporting, playing: false, follow: false, stamp: s.stamp + 1 });
        return;
      }
      set({ exporting });
      const resume = resumeAfterExport;
      resumeAfterExport = undefined;
      if (resume === "follow") get().followLive();
      else if (resume === "play") get().play();
    },
    setRunsDrawer(runsDrawer) {
      set({ runsDrawer });
    },
    setStageOnly(stageOnly) {
      set({ stageOnly });
    },
    setRingMode(ringMode) {
      set({ ringMode });
    },
    setCopy(copy) {
      set({ copy });
    },
    tick(dt) {
      const s = get();
      if (!s.playing) return;
      const nt = clampT(s.t + dt * s.speed);
      // never step back below a seq the user sought to inside the same instant
      const ns = Math.max(s.seq, run.log.seqAt(nt));
      const done = nt >= run.duration;
      if (done && s.live) return get().followLive(); // caught up with the stream: follow it again
      set({
        t: nt,
        seq: ns,
        derived: ns === s.seq ? s.derived : at(ns),
        playing: !done,
        ...(done ? { stamp: s.stamp + 1 } : {}),
      });
    },
    setRun(next) {
      if (next === run) return;
      run = next;
      replayer = new Replayer(run.log);
      const s = get();
      const ns = s.follow ? run.log.lastSeq : Math.min(s.seq, run.log.lastSeq);
      set({ seq: ns, derived: at(ns), task: s.task && run.task(s.task) ? s.task : undefined });
    },
    followTo(t) {
      const s = get();
      if (!s.follow) return;
      const ns = run.log.lastSeq;
      if (t === s.t && ns === s.seq) return;
      set({ t: Math.max(0, t), seq: ns, derived: ns === s.seq ? s.derived : at(ns) });
    },
    followLive() {
      const ns = run.log.lastSeq;
      set((s) => ({ follow: true, playing: false, seq: ns, derived: at(ns), stamp: s.stamp + 1 }));
    },
  }));
}

export const MissionContext = createContext<{ run: Run; store: StoreApi<MissionState> } | null>(null);

/** What the live session adds to the mission view: its render clock (the time the stage draws while it
 *  follows the stream), whether the run has ended, and the bits of chrome only a live page has. */
export interface LiveSlots {
  clock(): number | null;
  ended: boolean;
  /** the connection's state, in the top bar where a replay says "Replay" */
  badge: ReactNode;
  /** over the stage: disconnected, or the stream paused */
  banner?: ReactNode;
  /** in the top bar, after the outcome: "New instruction" once the run has ended */
  actions?: ReactNode;
  /** in the top bar, before the view controls: the session's speed and pause, changeable mid-mission */
  pacing?: ReactNode;
  /** what each robot is doing now, in words, while the page follows the session (not kept in recordings) */
  robots?: {
    subscribe(onChange: () => void): () => void;
    get(): Record<string, { task: string | null; doing: string | null }> | null;
  };
}

export const LiveContext = createContext<LiveSlots | null>(null);
export const useLive = () => useContext(LiveContext);

function useMissionContext() {
  const ctx = useContext(MissionContext);
  if (!ctx) throw new Error("mission components need a <MissionContext.Provider>");
  return ctx;
}

export const useRun = () => useMissionContext().run;

/** Read one slice of the mission state; the component re-renders only when that slice changes. */
export function useMission<T>(pick: (s: MissionState) => T): T {
  return useStore(useMissionContext().store, pick);
}

export const useMissionStore = () => useMissionContext().store;

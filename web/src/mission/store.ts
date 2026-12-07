import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { type Derived, Replayer } from "@/replay/log";
import type { Run } from "@/replay/run";
import type { PlanDim, Question, StageView, ViewState } from "@/replay/url";

export type Mode = "explain" | "expert";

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
  /** advance by `dt` seconds of mission time during play */
  tick(dt: number): void;
}

export const SPEEDS = [0.25, 0.5, 1, 2, 4] as const;

export function createMission(run: Run, initial: ViewState): StoreApi<MissionState> {
  const replayer = new Replayer(run.log);
  const clampT = (t: number) => Math.min(Math.max(0, t), run.duration);
  const at = (seq: number): Derived => (run.legacy ? run.settled() : replayer.moveTo(seq));

  // the cursor from the URL; with none, the end of the run (the outcome is what a reader opens a run for)
  let seq = initial.seq ?? (initial.t !== undefined ? run.log.seqAt(initial.t) : run.log.lastSeq);
  seq = Math.min(Math.max(0, seq), run.log.lastSeq);
  const t = clampT(initial.t ?? (initial.seq !== undefined ? run.log.timeOf(seq) : run.duration));
  const task = initial.task && run.task(initial.task) ? initial.task : undefined;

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

    seekTime(t) {
      if (run.legacy) return;
      const nt = clampT(t);
      const ns = run.log.seqAt(nt);
      set((s) => ({ t: nt, seq: ns, derived: at(ns), stamp: s.stamp + 1 }));
    },
    seekSeq(seq) {
      if (run.legacy) return;
      const ns = Math.min(Math.max(0, seq), run.log.lastSeq);
      set((s) => ({ t: clampT(run.log.timeOf(ns)), seq: ns, derived: at(ns), stamp: s.stamp + 1 }));
    },
    play() {
      if (run.legacy) return;
      // at the end, play starts the replay again from the first moment
      if (get().t >= run.duration - 1e-6) get().seekSeq(0);
      set({ playing: true });
    },
    pause() {
      set((s) => ({ playing: false, stamp: s.stamp + 1 }));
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
    tick(dt) {
      const s = get();
      if (!s.playing) return;
      const nt = clampT(s.t + dt * s.speed);
      // never step back below a seq the user sought to inside the same instant
      const ns = Math.max(s.seq, run.log.seqAt(nt));
      const done = nt >= run.duration;
      set({
        t: nt,
        seq: ns,
        derived: ns === s.seq ? s.derived : at(ns),
        playing: !done,
        ...(done ? { stamp: s.stamp + 1 } : {}),
      });
    },
  }));
}

export const MissionContext = createContext<{ run: Run; store: StoreApi<MissionState> } | null>(null);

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

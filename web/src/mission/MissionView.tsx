import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { usePresent } from "@/lib/present";
import { modalOpen } from "@/palette/commands";
import { STAGES } from "@/replay/log";
import type { Run } from "@/replay/run";
import { formatView, parseView } from "@/replay/url";
import { replaceSearch } from "@/router";
import { AppBar, Pipeline } from "./AppBar";
import { BidsView } from "./BidsView";
import { Kbd } from "./bits";
import { CheckView } from "./CheckView";
import { useMissionCommands } from "./commands";
import { GoalView } from "./GoalView";
import { Inspector } from "./Inspector";
import { MessagesView } from "./MessagesView";
import { PlanStage } from "./PlanStage";
import { PEEK_W, placePeek, RecordPeek } from "./RecordPeek";
import { RobotsView } from "./RobotsView";
import { useRingEmitter } from "./rings";
import { INSPECTOR, Splitter, storedInspectorWidth } from "./Splitter";
import { BAR, StageBar, VIEWS } from "./StageBar";
import {
  createMission,
  LiveContext,
  type LiveSlots,
  MissionContext,
  type MissionState,
  useLive,
  useMission,
  useMissionStore,
  useRun,
} from "./store";
import { TasksView } from "./TasksView";
import { Timeline, timelineHeight } from "./Timeline";

const TOP = 88; // top bar 48 + pipeline bar 40

type Box = { l: number; t: number; r: number; b: number };

const editable = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
const pressable = (el: EventTarget | null) =>
  el instanceof HTMLElement && ["BUTTON", "A", "SUMMARY"].includes(el.tagName);

/** The keyboard map (plan §5.5). Single keys act only when focus is not in an editable field. */
function useShortcuts(run: Run, onHelp: (open?: boolean) => void, helpOpen: boolean) {
  const store = useMissionStore();
  useEffect(() => {
    const markers = run.log.markers().map((r) => r.seq);
    const commits = run.log.records.filter((r) => r.kind === "commit").map((r) => r.seq);
    const starts = run.log.stageStarts();
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const s: MissionState = store.getState();
      // a modal (the palette, the figure dialog, the runs drawer, this list) has the keys: its own only
      if (s.exporting || modalOpen()) return;
      if (e.key === "Escape") {
        if (helpOpen) onHelp(false);
        else if (s.rec !== undefined) s.openRecord(undefined);
        else if (s.task && !editable(e.target)) s.select(undefined);
        else if (s.stageOnly && !editable(e.target)) s.setStageOnly(false);
        else return;
        e.preventDefault();
        return;
      }
      if (editable(e.target)) return;
      if (e.key === "?") {
        onHelp(true);
        e.preventDefault();
        return;
      }
      if (e.key.toLowerCase() === "e" && !e.shiftKey) {
        s.setExporting(true);
        e.preventDefault();
        return;
      }
      if (e.key.toLowerCase() === "f" && !e.shiftKey) {
        s.setStageOnly(!s.stageOnly);
        e.preventDefault();
        return;
      }
      const view = VIEWS.find((v) => v.key === e.key.toLowerCase());
      if (view && !e.shiftKey) {
        s.setView(view.id);
        e.preventDefault();
        return;
      }
      if (run.legacy) return;
      if (e.key === " " && !pressable(e.target)) {
        if (s.playing || s.follow) s.pause();
        else s.play();
        e.preventDefault();
      } else if (e.key.toLowerCase() === "l" && s.live) {
        s.followLive();
        e.preventDefault();
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const list = e.shiftKey ? commits : markers;
        const target = e.key === "ArrowRight" ? list.find((q) => q > s.seq) : list.findLast((q) => q < s.seq);
        if (target !== undefined) {
          s.pause();
          s.seekSeq(target);
        }
        e.preventDefault();
      } else if (/^[1-8]$/.test(e.key)) {
        const seq = starts[STAGES[Number(e.key) - 1] as (typeof STAGES)[number]];
        if (seq !== undefined) {
          s.pause();
          s.seekSeq(seq);
        }
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [run, store, onHelp, helpOpen]);
}

/** Mission time advances with the display clock while playing; live, while following, it is the render
 *  clock's (a fixed delay behind the newest frame, never ahead of it: §3.4). */
function usePlayLoop() {
  const store = useMissionStore();
  const playing = useMission((s) => s.playing);
  const follow = useMission((s) => s.follow);
  const live = useLive();
  useEffect(() => {
    if (!follow || !live) return;
    let id = requestAnimationFrame(function frame() {
      const t = live.clock();
      if (t !== null) store.getState().followTo(t);
      id = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(id);
  }, [follow, live, store]);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let id = requestAnimationFrame(function frame(now) {
      store.getState().tick(Math.min(0.1, (now - last) / 1000));
      last = now;
      id = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(id);
  }, [playing, store]);
}

/** The URL follows the view: written after every seek or selection, not on every frame of play (§5.5). A live
 *  page has no URL to return to: /mission shows whatever the session is doing. */
function useUrlSync(enabled: boolean) {
  const store = useMissionStore();
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (!enabled || s.stamp === prev.stamp || s.playing) return;
        replaceSearch(
          formatView({ seq: s.seq, t: s.t, task: s.task, q: s.q, rec: s.rec, view: s.view, dim: s.dim }),
        );
      }),
    [store, enabled],
  );
}

function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    // opened once; unmounting removes it (a close() in a cleanup would fire onClose under StrictMode)
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const rows: [React.ReactNode, string][] = [
    [<Kbd key="s">Space</Kbd>, "Play or pause"],
    [
      <>
        <Kbd>←</Kbd> <Kbd>→</Kbd>
      </>,
      "Previous or next event",
    ],
    [
      <>
        <Kbd>⇧</Kbd> <Kbd>←</Kbd> <Kbd>→</Kbd>
      </>,
      "Previous or next round",
    ],
    [
      <>
        <Kbd>1</Kbd> – <Kbd>8</Kbd>
      </>,
      "Go to a pipeline stage",
    ],
    [
      <>
        <Kbd>P</Kbd> <Kbd>G</Kbd> <Kbd>T</Kbd> <Kbd>M</Kbd> <Kbd>B</Kbd> <Kbd>R</Kbd> <Kbd>C</Kbd>
      </>,
      "Plan, Goal, Tasks, Messages, Bids, Robots or Check on the stage",
    ],
    [<Kbd key="f">F</Kbd>, "The stage alone, for a projector (again, or Esc, to bring the inspector back)"],
    [<Kbd key="x">E</Kbd>, "Export the stage's view as a figure for a report"],
    [<Kbd key="l">L</Kbd>, "Back to live, after seeking in a live mission"],
    [<Kbd key="e">Esc</Kbd>, "Close the record, then release the task"],
    [<Kbd key="q">?</Kbd>, "This list"],
  ];
  return (
    <dialog
      ref={ref}
      aria-labelledby="shortcut-title"
      onClose={onClose}
      className="m-auto w-[460px] rounded-[10px] border border-rule bg-raised p-5 text-sm text-ink backdrop:bg-black/50"
    >
      <h2 id="shortcut-title" className="text-md font-semibold">
        Keyboard shortcuts
      </h2>
      <p className="mt-1 text-xs text-muted">Single keys work whenever you are not typing in a field.</p>
      <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2">
        {rows.map(([k, v]) => (
          <div key={v} className="contents">
            <dt className="flex items-center gap-1">{k}</dt>
            <dd className="text-muted">{v}</dd>
          </div>
        ))}
      </dl>
      <form method="dialog" className="mt-4 text-right">
        <button type="submit" className="rounded-[6px] border border-rule px-3 py-1 text-xs hover:bg-panel">
          Close
        </button>
      </form>
    </dialog>
  );
}

function Frame() {
  const run = useRun();
  const rec = useMission((s) => s.rec);
  const mode = useMission((s) => s.mode);
  const task = useMission((s) => s.task);
  const derivedSeq = useMission((s) => s.derived.seq);
  const view = useMission((s) => s.view);
  const scene3d = useMission((s) => s.scene3d.state);
  const stageOnly = useMission((s) => s.stageOnly);
  const present = usePresent();
  const live = useLive();
  const [help, setHelp] = useState(false);
  const onHelp = useCallback((open = true) => setHelp(open), []);
  useShortcuts(run, onHelp, help);
  useMissionCommands(run, onHelp);
  usePlayLoop();
  useRingEmitter();
  useUrlSync(!live);

  const root = useRef<HTMLDivElement>(null);
  const stageCell = useRef<HTMLDivElement>(null);
  const peekEl = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 960, h: 560 });
  const [place, setPlace] = useState<{ box: Box; path: string | null } | null>(null);
  // the inspector's width, when the reader chose one (the splitter); otherwise the layout's own
  const [inspector, setInspector] = useState<number | null>(storedInspectorWidth);
  const [total, setTotal] = useState(1440);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setTotal(Math.floor(e.contentRect.width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = stageCell.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout = useCallback(() => {
    const el = root.current;
    const pk = peekEl.current;
    if (!el || !pk || rec == null) return;
    const F = el.getBoundingClientRect();
    const rel = (r: DOMRect): Box => ({
      l: r.left - F.left,
      t: r.top - F.top,
      r: r.right - F.left,
      b: r.bottom - F.top,
    });
    const link = el.querySelector(`[aria-label="Inspector"] [data-ref="${rec}"][aria-expanded="true"]`);
    const avoid = [...el.querySelectorAll('[aria-label="Stage"] [data-avoid]')].map((a) =>
      rel(a.getBoundingClientRect()),
    );
    const box = placePeek({
      stage: { w: size.w, h: size.h },
      link: link ? rel(link.getBoundingClientRect()) : { t: TOP },
      height: pk.offsetHeight,
      avoid,
      top: TOP,
    });
    // connector: from the peek's right edge to the step's dot, with an elbow; it never crosses heading text,
    // and it is hidden when the dot is scrolled out of the inspector or the record has no link there
    const dotEl = link?.closest("li")?.querySelector("[data-dot]");
    const dot = dotEl ? rel(dotEl.getBoundingClientRect()) : null;
    let path: string | null = null;
    if (dot && dot.t >= TOP && dot.b <= TOP + size.h) {
      const y1 = (dot.t + dot.b) / 2;
      const y0 = Math.min(Math.max(y1, box.t + 18), box.b - 18);
      path = `M${box.r} ${y0} H${size.w + 10} V${y1} H${dot.l - 3}`;
    }
    setPlace({ box, path });
  }, [rec, size]);

  // the peek moves with what it may not cover: the inspector's content, and the scene at the playhead
  useLayoutEffect(() => {
    void mode;
    void task;
    void derivedSeq;
    void view;
    void scene3d;
    void stageOnly;
    layout();
  }, [layout, mode, task, derivedSeq, view, scene3d, stageOnly]);

  const TL = timelineHeight(run.view.team.length, present);
  // projector mode gives the inspector room for its larger type; F gives the stage the inspector's room
  const chosen = inspector !== null ? Math.min(inspector, Math.max(INSPECTOR.min, total - 640)) : null;
  const cols = stageOnly
    ? "minmax(0,1fr) 0px"
    : chosen !== null
      ? `minmax(0,1fr) ${chosen}px`
      : present
        ? "minmax(0,1fr) clamp(440px, 28vw, 560px)"
        : undefined;
  return (
    <div
      ref={root}
      data-mode={mode}
      className="relative grid h-screen min-h-[800px] min-w-[1280px] grid-cols-[minmax(0,1fr)_400px] overflow-hidden bg-page font-sans text-ink min-[1366px]:grid-cols-[minmax(0,1fr)_440px]"
      style={{
        gridTemplateRows: `48px 40px minmax(0,1fr) ${TL}px`,
        gridTemplateColumns: cols,
      }}
    >
      <AppBar />
      <Pipeline />
      <section
        ref={stageCell}
        aria-label="Stage"
        className={cn(
          "relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-page ring-1 ring-rule ring-inset",
          stageOnly && "col-span-2",
        )}
      >
        <StageBar floating={view === "plan"} />
        <div className="flex min-h-0 flex-1 flex-col">
          {view === "goal" ? (
            <GoalView />
          ) : view === "tasks" ? (
            <TasksView width={size.w} height={size.h - BAR} />
          ) : view === "messages" ? (
            <MessagesView width={size.w} />
          ) : view === "bids" ? (
            <BidsView />
          ) : view === "robots" ? (
            <RobotsView />
          ) : view === "check" ? (
            <CheckView />
          ) : (
            <PlanStage width={size.w} height={size.h} />
          )}
        </div>
        {live?.banner}
      </section>
      {stageOnly ? null : <Inspector onScroll={layout} />}
      {stageOnly ? null : (
        <Splitter
          at={chosen !== null ? total - chosen : size.w}
          width={chosen ?? total - size.w}
          total={total}
          onWidth={setInspector}
        />
      )}
      <Timeline width={size.w} className={stageOnly ? "col-span-2" : undefined} />

      {rec != null && run.record(rec) ? (
        <>
          <div
            ref={peekEl}
            role="dialog"
            aria-label={`Record ${rec}`}
            className="absolute z-[2] rounded-[10px] border border-rule bg-raised px-4 py-3.5 text-sm"
            style={{
              width: PEEK_W,
              left: place?.box.l ?? size.w - PEEK_W - 14,
              top: place?.box.t ?? TOP + 12,
              visibility: place ? "visible" : "hidden",
            }}
          >
            <RecordPeek key={rec} seq={rec} />
          </div>
          {place?.path ? (
            <svg aria-hidden="true" className="pointer-events-none absolute inset-0 z-[3] size-full">
              <path
                d={place.path}
                fill="none"
                stroke="var(--ink)"
                strokeOpacity="0.55"
                strokeDasharray="2 3"
              />
            </svg>
          ) : null}
        </>
      ) : null}
      {help ? <ShortcutHelp onClose={() => setHelp(false)} /> : null}
    </div>
  );
}

/** The mission view on a recorded run (plan §5.3, direction C), or on the live session's run as it records
 *  (`live`): the same frame, with time from the stream until the user seeks away. */
export function MissionView({ run, search, live }: { run: Run; search: string; live?: LiveSlots }) {
  const [store] = useState(() => createMission(run, live ? {} : parseView(search), !!live));
  useEffect(() => store.getState().setRun(run), [store, run]);
  // the run has ended: nothing more will stream, so it is replayed like any recording from here on
  const ended = live?.ended ?? false;
  useEffect(() => {
    if (ended) store.setState({ live: false, follow: false, playing: false });
  }, [store, ended]);
  return (
    <MissionContext.Provider value={{ run, store }}>
      <LiveContext.Provider value={live ?? null}>
        <Frame />
      </LiveContext.Provider>
    </MissionContext.Provider>
  );
}

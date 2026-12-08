import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { api } from "@/api/client";
import { PresentToggle } from "@/components/PresentToggle";
import { ThemeToggle } from "@/components/ThemeToggle";
import { cn } from "@/lib/cn";
import { usePresent } from "@/lib/present";
import { MissionView } from "@/mission/MissionView";
import { PlanStage, SESSION_SCENE } from "@/mission/PlanStage";
import { createMission, LiveContext, type LiveSlots, MissionContext, useMission } from "@/mission/store";
import { PaletteButton } from "@/palette/PaletteHost";
import { Run } from "@/replay/run";
import { linkClick } from "@/router";
import { TopBar, Unreachable } from "@/runs/RunsPage";
import { Composer } from "./Composer";
import { LiveBadge, StreamBanner } from "./chrome";
import { RenderClock } from "./clock";
import { Pacing } from "./Pacing";
import { Setup } from "./Setup";
import { LiveSource, type SessionInfo } from "./source";
import { useLiveRun } from "./useLiveRun";

function Waiting({ what }: { what: string }) {
  return (
    <div className="min-h-screen bg-page text-ink" aria-busy="true">
      <TopBar>
        <span aria-current="page" className="text-muted">
          Mission
        </span>
      </TopBar>
      <p className="mt-24 text-center text-sm text-faint">{what}</p>
    </div>
  );
}

/** The plan view's 2D/3D switch, floating on the idle stage's margin as on a run's. */
function DimSwitch() {
  const dim = useMission((s) => s.dim);
  const setDim = useMission((s) => s.setDim);
  const scene3d = useMission((s) => s.scene3d);
  return (
    <div className="absolute top-0 left-0 z-[1] flex h-[38px] items-center gap-2.5 px-3">
      <fieldset className="flex rounded-[7px] border border-rule bg-panel p-0.5 text-xs">
        <legend className="sr-only">Stage drawn as</legend>
        {(["3d", "2d"] as const).map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={dim === d}
            onClick={() => setDim(d)}
            className={cn(
              "h-6 rounded-[5px] px-2 transition-colors duration-[120ms]",
              dim === d ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink",
            )}
          >
            {d.toUpperCase()}
          </button>
        ))}
      </fieldset>
      <span className="rounded-md bg-panel px-2 py-1 text-xs text-muted">
        {scene3d.state === "unavailable" && dim === "3d"
          ? `From above: ${scene3d.reason}`
          : "The workspace now, live"}
      </span>
    </div>
  );
}

/** The stage between missions: the session's world as it is, every body following the live frames. */
function IdleStage({ run, clock }: { run: Run; clock: () => number | null }) {
  const [store] = useState(() => createMission(run, { view: "plan" }, true));
  useEffect(() => store.getState().setRun(run), [store, run]);
  useEffect(() => {
    let id = requestAnimationFrame(function frame() {
      const t = clock();
      if (t !== null) store.getState().followTo(t);
      id = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(id);
  }, [store, clock]);
  const cell = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 960, h: 640 });
  useLayoutEffect(() => {
    const el = cell.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const slots = useMemo<LiveSlots>(() => ({ clock, ended: false, badge: null }), [clock]);
  return (
    <MissionContext.Provider value={{ run, store }}>
      <LiveContext.Provider value={slots}>
        <section ref={cell} aria-label="Stage" className="relative min-h-0 min-w-0 overflow-hidden bg-page">
          <DimSwitch />
          <PlanStage width={size.w} height={size.h} />
        </section>
      </LiveContext.Provider>
    </MissionContext.Provider>
  );
}

/** Between missions (plan §7.2): the world as it is on the stage, and the instruction panel beside it. */
function LiveIdle({
  source,
  session,
  pending,
  onAccepted,
  onSetup,
}: {
  source: LiveSource;
  session: SessionInfo;
  pending: boolean;
  onAccepted(runId: string | null): void;
  onSetup(): void;
}) {
  const view = useQuery({
    queryKey: ["session-view", session.session_epoch, session.history.length],
    placeholderData: (prev) => prev,
    queryFn: async () => (await api.GET("/api/session/view")).data ?? null,
  });
  // the world buffer is the session's: it changes only with a new session
  const world = source.world;
  const run = useMemo(
    () => (view.data ? new Run(view.data, [], world, null, false, true) : null),
    [view.data, world],
  );
  const clock = useMemo(() => {
    const rc = new RenderClock();
    return () => (source.world ? rc.at(source.world, performance.now()) : null);
  }, [source]);
  const present = usePresent();
  return (
    <div
      style={present ? { gridTemplateColumns: "minmax(0,1fr) clamp(440px, 28vw, 560px)" } : undefined}
      className="grid h-screen min-h-[720px] min-w-[1280px] grid-cols-[minmax(0,1fr)_400px] grid-rows-[48px_minmax(0,1fr)] overflow-hidden bg-page font-sans text-ink min-[1366px]:grid-cols-[minmax(0,1fr)_440px]"
    >
      <header className="col-span-2 flex h-12 min-w-0 items-center gap-[18px] border-b border-hair bg-panel px-5">
        <a href="/runs" onClick={linkClick} className="text-lead font-semibold">
          Synergia
        </a>
        <nav aria-label="Breadcrumb" className="flex items-center text-sm whitespace-nowrap text-faint">
          <span aria-current="page" className="text-muted">
            Mission
          </span>
        </nav>
        <LiveBadge source={source} />
        <p className="min-w-0 flex-1 truncate text-base text-ink">{session.title}</p>
        <Pacing source={source} />
        <a href="/runs" onClick={linkClick} className="text-sm text-muted hover:text-ink">
          Recorded runs
        </a>
        <button
          type="button"
          onClick={onSetup}
          className="h-7 rounded-[6px] border border-rule px-2.5 text-sm text-ink hover:bg-raised"
        >
          Change set-up
        </button>
        <PaletteButton />
        <ThemeToggle />
        <PresentToggle />
      </header>
      {run ? (
        <div className="relative min-h-0 min-w-0">
          <div className="absolute inset-0 grid">
            <IdleStage run={run} clock={clock} />
          </div>
          <StreamBanner source={source} running={false} />
        </div>
      ) : (
        <p className="grid place-items-center text-sm text-faint">Reading the workspace…</p>
      )}
      <Composer session={session} pending={pending} onAccepted={onAccepted} />
    </div>
  );
}

/** A mission of the session as it runs: the mission view, its time from the stream. */
function LiveRun({ source, runId, onNew }: { source: LiveSource; runId: string; onNew(): void }) {
  const ended = useStore(source.store, (s) => s.runId === runId && s.ended);
  const run = useLiveRun(source, runId, ended);
  const clock = useMemo(() => {
    const rc = new RenderClock();
    return () => {
      const f = source.framesFor(runId);
      return f ? rc.at(f, performance.now()) : null;
    };
  }, [source, runId]);
  const slots = useMemo<LiveSlots>(
    () => ({
      clock,
      ended,
      badge: <LiveBadge source={source} />,
      pacing: <Pacing source={source} />,
      robots: {
        subscribe: (onChange: () => void) => source.store.subscribe(onChange),
        get: () => source.store.getState().robots,
      },
      banner: <StreamBanner source={source} running={!ended} />,
      actions: ended ? (
        <button
          type="button"
          onClick={onNew}
          className="h-7 shrink-0 rounded-[6px] bg-ink px-2.5 text-sm font-semibold text-page"
        >
          New instruction
        </button>
      ) : null,
    }),
    [clock, ended, source, onNew],
  );
  if (!run) return <Waiting what="Starting the mission…" />;
  return <MissionView key={runId} run={run} search="" live={slots} />;
}

/** /mission (plan §7.1, §7.2): set up a live session, send it instructions, and watch each mission as it runs.
 *  A run that has ended stays on screen until "New instruction"; one that stopped to ask for confirmation goes
 *  straight back to the instruction panel, where its card asks. */
export function MissionPage() {
  const [source] = useState(() => new LiveSource());
  useEffect(() => {
    source.start();
    return () => source.stop();
  }, [source]);
  const qc = useQueryClient();
  const session = useStore(source.store, (s) => s.session);
  const conn = useStore(source.store, (s) => s.conn);
  const epoch = useStore(source.store, (s) => s.epoch);
  const runId = useStore(source.store, (s) => s.runId);
  const ended = useStore(source.store, (s) => s.ended);
  const [shown, setShown] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [setup, setSetup] = useState(false);
  // a server started with --replay-only has no simulator: the set-up says so before anyone fills it in
  const health = useQuery({
    queryKey: ["health"],
    queryFn: async () => (await api.GET("/api/health")).data ?? null,
    staleTime: 60_000,
    retry: false,
  });
  const onNew = useCallback(() => setShown(null), []);

  // another session, another model: its 3D scene is not the last one's
  useEffect(() => {
    void epoch;
    qc.removeQueries({ queryKey: SESSION_SCENE });
    setShown(null);
  }, [epoch, qc]);

  // a mission that starts while this page is open is shown as it runs (whoever sent it)
  useEffect(() => {
    if (runId && !ended) setShown(runId);
  }, [runId, ended]);

  // the mission this page sent has reached the stream (or the session's history): no longer pending
  const last = session?.history.at(-1);
  useEffect(() => {
    if (pending !== null && (runId === pending || last?.run_id === pending)) setPending(null);
  }, [pending, runId, last]);

  // one that stopped to ask goes back to the instruction, where the card asks
  useEffect(() => {
    if (shown && ended && runId === shown && last?.run_id === shown && last.status === "NEEDS_CONFIRMATION")
      setShown(null);
  }, [shown, ended, runId, last]);

  if (session === undefined)
    return conn === "closed" ? (
      <div className="min-h-screen bg-page text-ink">
        <TopBar>
          <span className="text-muted">Mission</span>
        </TopBar>
        <Unreachable />
      </div>
    ) : (
      <Waiting what="Connecting to the live session…" />
    );
  if (session === null || setup)
    return (
      <Setup
        current={session}
        replayOnly={health.data?.replay_only === true}
        onBack={() => setSetup(false)}
        onStarted={() => {
          setSetup(false);
          setShown(null);
          void source.refreshSession();
        }}
      />
    );
  if (shown) return <LiveRun source={source} runId={shown} onNew={onNew} />;
  return (
    <LiveIdle
      source={source}
      session={session}
      pending={pending !== null}
      onAccepted={(id) => {
        setPending(id ?? "");
        if (id) setShown(id);
      }}
      onSetup={() => setSetup(true)}
    />
  );
}

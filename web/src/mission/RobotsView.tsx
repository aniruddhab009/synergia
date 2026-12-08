import { useSyncExternalStore } from "react";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { joules, kg, seconds } from "@/lib/format";
import type { LogRecord } from "@/replay/log";
import { assignmentPairs, PHASE_WORDS, type Robot, type Run } from "@/replay/run";
import { Ref, Who } from "./bits";
import { ViewBody } from "./StageBar";
import { useLive, useMission, useRun } from "./store";

// The execution (plan §7.7): a card per robot with what it is doing at the cursor, its tasks and its energy,
// then the run's event log, latest first. Nothing past the cursor is shown, only how many records are ahead.
// The simulation records measured energy once, for the whole run, so a card shows it from the end of the run
// on; traffic waits are not recorded in this build, and the card says so rather than guess.

const LOGGED = new Set(["start", "understood", "plan", "bidding", "commit", "event", "result", "end"]);
const str = (v: unknown) => (typeof v === "string" ? v : "");

interface Entry {
  seq: number | null;
  t: number | null;
  robot?: string;
  task?: string;
  text: string;
}

function sentence(run: Run, r: LogRecord): Entry {
  const d = r.data;
  const base = { seq: r.seq, t: r.t };
  switch (r.kind) {
    case "start":
      return { ...base, text: `Instruction received: “${str(d.text)}”` };
    case "understood": {
      const goal = (d.goal as { goal?: unknown[] } | null)?.goal ?? [];
      return {
        ...base,
        text: d.ok
          ? `Understood as ${goal.length} goal${goal.length === 1 ? "" : "s"}`
          : "The instruction was not understood",
      };
    }
    case "plan": {
      const n = ((d.graph as { tasks?: unknown[] } | null)?.tasks ?? []).length;
      return {
        ...base,
        text: d.ok ? `Decomposed into ${n} task${n === 1 ? "" : "s"}` : "No plan could be made",
      };
    }
    case "bidding":
      return { ...base, text: "Bidding opens" };
    case "commit":
      return {
        ...base,
        text: `Round ${d.round} committed: ${assignmentPairs((d.award ?? {}) as Record<string, string>)
          .map(([a, b]) => `${a} → ${b}`)
          .join(", ")}`,
      };
    case "event":
      return eventEntry(run, {
        ...base,
        robot: str(d.robot),
        task: str(d.task),
        event: str(d.event),
        reason: str(d.reason),
      });
    case "result":
      return { ...base, text: `The evaluator's verdict: ${run.view.outcome.title}` };
    default:
      return { ...base, text: "The recording ends" };
  }
}

function eventEntry(
  run: Run,
  e: { seq: number | null; t: number | null; robot: string; task: string; event: string; reason: string },
): Entry {
  const t = run.task(e.task);
  const what = t ? `${e.task}, ${t.title.charAt(0).toLowerCase()}${t.title.slice(1)}` : e.task;
  const text =
    e.event === "start"
      ? `starts ${what}`
      : e.event === "done"
        ? `finishes ${e.task}`
        : e.event === "failed"
          ? `fails ${e.task}${e.reason ? `: ${e.reason}` : ""}`
          : `${e.event} ${e.task}`;
  return { seq: e.seq, t: e.t, robot: e.robot || undefined, task: e.task || undefined, text };
}

const noRobots = () => () => {};
const noneNow = () => null;

/** What the robot is doing now, in words, from the live session; only while the page follows the session and
 *  only for the task the records say it is on (a scrubbed-back page shows the recorded moment, not now). */
function useDoingNow(robot: string, active: string | undefined): string | null {
  const live = useLive();
  const follow = useMission((s) => s.follow);
  const now = useSyncExternalStore(live?.robots?.subscribe ?? noRobots, live?.robots?.get ?? noneNow);
  const r = now?.[robot];
  return follow && active && r?.task === active ? r.doing : null;
}

function Card({ robot }: { robot: Robot }) {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const focus = useMission((s) => s.task);
  const select = useMission((s) => s.select);
  const color = robotColor(robot.n);
  const mine = Object.entries(d.tasks)
    .filter(([, s]) => s.robot === robot.id)
    .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
  const active = mine.find(([, s]) => s.phase === "active")?.[0];
  const waiting = mine.filter(([, s]) => s.phase === "allocated").map(([id]) => id);
  const finished = mine.filter(([, s]) => s.phase === "done").length;
  const task = active ? run.task(active) : undefined;
  const since = active ? run.startEvent(active)?.t : undefined;
  const doing = useDoingNow(robot.id, active);
  const now = task
    ? `Moving ${run.objectLabel(task.object)} from ${run.placeLabel(task.src)} to ${run.placeLabel(task.dst)}`
    : waiting.length
      ? `Allocated ${waiting.join(", ")}, not started yet`
      : mine.length
        ? `Idle, ${finished} of ${mine.length} done`
        : "Idle, no task";

  // predicted: the awarded bids of the rounds committed so far; measured: once, for the whole run
  let predicted = 0;
  for (const r of run.view.rounds)
    if (d.committed.includes(r.round) || run.legacy)
      for (const [t, who] of Object.entries(r.assignment))
        if (who === robot.id) predicted += r.bids.find((b) => b.task === t && b.robot === who)?.energy_J ?? 0;
  const measured = (run.view.metrics?.measured_energy_J as Record<string, number> | undefined)?.[robot.id];
  const linked = !!focus && mine.some(([id]) => id === focus);

  return (
    <article
      aria-label={robot.id}
      data-robot={robot.id}
      data-linked={linked || undefined}
      className="rounded-[9px] border border-rule bg-panel px-4 py-3.5"
      style={linked ? { boxShadow: `inset 0 0 0 1.5px ${color}` } : undefined}
    >
      <header className="flex items-baseline gap-2">
        <span className="text-md font-semibold">
          <Who id={robot.id} size={11} />
        </span>
        <span className="min-w-0 truncate text-xs text-muted" title={robot.arm || robot.profile}>
          {robot.arm || robot.profile}
        </span>
      </header>
      <p className="mt-0.5 text-xs text-faint">
        {[
          robot.role || null,
          robot.payload_kg != null ? `carries ${kg(robot.payload_kg)}` : null,
          robot.grippers.length ? `${robot.grippers.join(", ")} gripper` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>

      <p className="mt-3 flex items-start gap-2 text-sm text-ink">
        <span
          aria-hidden="true"
          className={cn("mt-[5px] size-2 shrink-0 rounded-full", !task && "border border-faint")}
          style={task ? { background: color } : undefined}
        />
        <span>
          {now}
          {since != null ? <span className="text-muted">, since {seconds(since)}</span> : null}
          {doing ? (
            <span data-doing className="block text-xs text-muted">
              Now: {doing}
            </span>
          ) : null}
        </span>
      </p>

      {mine.length ? (
        <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label={`${robot.id}'s tasks`}>
          {mine.map(([id, s]) => {
            const on = focus === id;
            return (
              <li key={id}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => select(on ? undefined : id)}
                  title={run.task(id)?.title}
                  className={cn(
                    "rounded-[5px] border px-1.5 py-px text-xs transition-colors duration-[120ms]",
                    on
                      ? "border-ink bg-raised font-semibold text-ink"
                      : "border-rule text-ink hover:bg-raised",
                  )}
                >
                  {id} <span className={on ? "text-ink" : "text-muted"}>{PHASE_WORDS[s.phase]}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      <dl className="mt-3 border-t border-hair pt-2 text-xs">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-faint">Predicted, uncalibrated</dt>
          <dd className="text-ink tnum">{predicted ? joules(predicted) : "no awarded bid"}</dd>
        </div>
        <div className="mt-1 flex items-baseline justify-between gap-3">
          <dt className="text-faint">Measured motor work</dt>
          <dd className="text-right tnum">
            {measured == null ? (
              <span className="text-muted">not recorded</span>
            ) : d.checked ? (
              <span className="text-ink">{joules(measured)}</span>
            ) : (
              <span className="text-muted">at the end of the run</span>
            )}
          </dd>
        </div>
      </dl>
    </article>
  );
}

export function RobotsView() {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const focus = useMission((s) => s.task);
  const seekSeq = useMission((s) => s.seekSeq);
  const pause = useMission((s) => s.pause);
  const t = useMission((s) => s.t);

  const all: Entry[] = run.legacy
    ? run.view.task_events.map((e) =>
        eventEntry(run, {
          seq: null,
          t: e.t,
          robot: e.robot ?? "",
          task: e.task ?? "",
          event: e.event ?? "",
          reason: e.reason ?? "",
        }),
      )
    : run.log.records.filter((r) => LOGGED.has(r.kind)).map((r) => sentence(run, r));
  const past = run.legacy ? all : all.filter((e) => (e.seq ?? 0) <= d.seq);
  const ahead = all.length - past.length;

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-hair px-5 text-xs text-muted">
        <span>
          {run.view.team.length} robots at {run.legacy ? "the end of the run" : seconds(t)}
        </span>
        <span className="ml-auto">Traffic waits are not recorded in this build</span>
      </div>
      <ViewBody label="Robots" className="px-6 py-5">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
          {run.view.team.map((r) => (
            <Card key={r.id} robot={r} />
          ))}
        </div>

        <section aria-label="Event log" className="mt-7">
          <h3 className="text-xs font-medium tracking-[0.02em] text-faint">
            Event log{run.legacy ? "" : ", latest first"}
          </h3>
          {ahead ? (
            <p className="mt-2 text-xs text-muted">
              {ahead} more {ahead === 1 ? "event is" : "events are"} ahead of the playhead.
            </p>
          ) : null}
          <ol className="mt-2">
            {(run.legacy ? past : [...past].reverse()).map((e, i) => {
              const linked = !!focus && e.task === focus;
              return (
                <li
                  key={e.seq ?? `legacy-${i}`}
                  data-linked={linked || undefined}
                  className={cn(
                    "grid grid-cols-[76px_1fr_auto] items-baseline gap-x-3 border-t border-hair py-1.5 text-sm [contain-intrinsic-size:auto_33px] [content-visibility:auto]",
                    linked && "bg-raised",
                  )}
                >
                  {e.seq != null && e.t != null ? (
                    <button
                      type="button"
                      title={`Go to ${seconds(e.t)}`}
                      onClick={() => {
                        pause();
                        seekSeq(e.seq as number);
                      }}
                      className="text-left text-xs text-muted tnum underline decoration-rule underline-offset-2 hover:text-ink hover:decoration-ink"
                    >
                      {seconds(e.t)}
                    </button>
                  ) : (
                    <span className="text-xs text-muted tnum">{e.t != null ? seconds(e.t) : ""}</span>
                  )}
                  <span className="min-w-0 text-ink">
                    {e.robot ? (
                      <>
                        <span
                          className="inline-flex items-center gap-1 font-medium"
                          style={{ color: robotColor(run.n(e.robot)) }}
                        >
                          <RobotShape n={run.n(e.robot)} size={8} />
                          {e.robot}
                        </span>{" "}
                      </>
                    ) : null}
                    {e.text}
                  </span>
                  <Ref seq={e.seq} />
                </li>
              );
            })}
          </ol>
          {!past.length && !ahead ? <p className="mt-2 text-sm text-muted">Nothing was logged.</p> : null}
        </section>
      </ViewBody>
    </div>
  );
}

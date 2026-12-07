import { ChevronDown } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { OutcomeMark, recordingNote } from "@/components/OutcomeMark";
import { PresentToggle } from "@/components/PresentToggle";
import { robotColor } from "@/components/RobotMark";
import { ThemeToggle } from "@/components/ThemeToggle";
import { cn } from "@/lib/cn";
import { seconds } from "@/lib/format";
import { PaletteButton } from "@/palette/PaletteHost";
import { STAGES, type StageName } from "@/replay/log";
import type { Run } from "@/replay/run";
import { linkClick } from "@/router";
import { RunsDrawer } from "@/runs/RunsDrawer";
import { type Mode, useLive, useMission, useRun } from "./store";

const ELLIPSIS_PX = 16;

/** The tasks whose phrases the line's ellipsis cuts: those are plain text, not buttons, so that nothing hidden
 *  can be pressed or reached with Tab (they would sit invisibly under the bar's controls). */
function useClipped(text: string) {
  const line = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState<ReadonlySet<string>>(() => new Set());
  useLayoutEffect(() => {
    void text;
    const p = line.current;
    if (!p) return;
    const measure = () => {
      const edge = p.getBoundingClientRect().right - ELLIPSIS_PX;
      const out = new Set<string>();
      for (const el of p.querySelectorAll<HTMLElement>("[data-task]"))
        if (el.getBoundingClientRect().right > edge && el.dataset.task) out.add(el.dataset.task);
      setClipped((prev) => (prev.size === out.size && [...out].every((t) => prev.has(t)) ? prev : out));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(p);
    return () => ro.disconnect();
  }, [text]);
  return { line, clipped };
}

/** The instruction with each goal phrase linked to its task: pressing a phrase selects the task, which then
 *  lights up on the stage, in the timeline and in the inspector. */
function Instruction() {
  const run = useRun();
  const focus = useMission((s) => s.task);
  const select = useMission((s) => s.select);
  const derived = useMission((s) => s.derived);
  const text = run.view.text;
  const { line, clipped } = useClipped(text);
  const phrases = (run.view.understanding?.goal ?? [])
    .map((g) => ({ sentence: g.sentence, task: run.tasks().find((t) => t.object === g.args[0])?.id }))
    .filter((p): p is { sentence: string; task: string } => !!p.task && !!p.sentence)
    .map((p) => ({ ...p, at: text.indexOf(p.sentence) }))
    .filter((p) => p.at >= 0)
    .sort((a, b) => a.at - b.at);
  const parts: ReactNode[] = [];
  let i = 0;
  for (const p of phrases) {
    if (p.at < i) continue;
    parts.push(text.slice(i, p.at));
    const on = p.task === focus;
    const robot = derived.tasks[p.task]?.robot;
    const color = robot ? robotColor(run.n(robot)) : "var(--ink)";
    if (clipped.has(p.task)) {
      parts.push(
        <span key={p.task} data-task={p.task} data-clipped className="px-0.5 py-px">
          {p.sentence}
        </span>,
      );
      i = p.at + p.sentence.length;
      continue;
    }
    parts.push(
      <button
        key={p.task}
        type="button"
        data-task={p.task}
        data-linked={on || undefined}
        aria-pressed={on}
        title={`${on ? "Release" : "Inspect"} task ${p.task}`}
        onClick={() => select(on ? undefined : p.task)}
        className={cn(
          "rounded px-0.5 py-px underline underline-offset-4 hover:decoration-ink",
          on ? "decoration-2" : "decoration-rule decoration-1",
        )}
        style={
          on
            ? { background: `color-mix(in oklch, ${color} 22%, transparent)`, textDecorationColor: color }
            : undefined
        }
      >
        {p.sentence}
      </button>,
    );
    i = p.at + p.sentence.length;
  }
  parts.push(text.slice(i));
  return (
    <p ref={line} className="min-w-0 flex-1 truncate text-base text-muted" title={text}>
      <span className="text-faint">Instruction&nbsp;&nbsp;</span>
      {text ? <q className="text-ink">{parts}</q> : <span className="text-faint">none recorded</span>}
    </p>
  );
}

export function ModeSwitch() {
  const mode = useMission((s) => s.mode);
  const setMode = useMission((s) => s.setMode);
  return (
    <fieldset className="flex rounded-[7px] border border-rule p-0.5 text-xs">
      <legend className="sr-only">Detail</legend>
      {(["explain", "expert"] as Mode[]).map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={mode === m}
          onClick={() => setMode(m)}
          className={cn(
            "h-6 rounded-[5px] px-2.5 capitalize transition-colors duration-[120ms]",
            mode === m ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink",
          )}
        >
          {m}
        </button>
      ))}
    </fieldset>
  );
}

export function AppBar() {
  const run = useRun();
  const live = useLive();
  const copy = useMission((s) => s.copy);
  const drawer = useMission((s) => s.runsDrawer);
  const setDrawer = useMission((s) => s.setRunsDrawer);
  // live, the recording is incomplete because it is still being written: not an interruption to report
  const unsigned = run.verification?.records === "not_verified" ? "Signed records: not verified" : null;
  const note = live && !live.ended ? null : (recordingNote(run.view.recording.state) ?? unsigned);
  const outcome = live && !live.ended ? { kind: "unknown" as const, title: "In progress" } : run.view.outcome;
  return (
    <header className="col-span-2 flex h-12 min-w-0 items-center gap-[18px] border-b border-hair bg-panel px-5">
      <a href="/runs" onClick={linkClick} className="text-lead font-semibold">
        Synergia
      </a>
      <nav aria-label="Breadcrumb" className="flex items-center text-sm whitespace-nowrap text-faint">
        <a href={live ? "/mission" : "/runs"} onClick={linkClick} className="hover:text-ink">
          {live ? "Mission" : "Runs"}
        </a>
        <span aria-hidden="true">&nbsp;&nbsp;/&nbsp;&nbsp;</span>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-current="page"
          aria-label={`${run.id}, switch run`}
          onClick={() => setDrawer(true)}
          title="Switch to another recorded run"
          className="flex items-center gap-1 rounded px-1 text-muted hover:bg-raised hover:text-ink"
        >
          {run.id}
          <ChevronDown size={13} aria-hidden="true" />
        </button>
      </nav>
      {drawer ? <RunsDrawer current={live ? undefined : run.id} onClose={() => setDrawer(false)} /> : null}
      {/* the mode is always visible (§5.3): a recording replayed, or the live session */}
      {live ? (
        live.badge
      ) : copy ? (
        <span
          className="rounded-[5px] border border-dashed border-ink px-1.5 py-px text-2xs font-semibold tracking-[0.06em] text-ink uppercase"
          title="An award edited in an in-memory copy of the ledger; the run's files are unchanged"
        >
          Edited copy
        </span>
      ) : (
        <span
          className="rounded-[5px] border border-rule px-1.5 py-px text-2xs font-semibold tracking-[0.06em] text-muted uppercase"
          title={note ?? "A recorded run, replayed from its files"}
        >
          Replay
        </span>
      )}
      <Instruction />
      {/* the controls keep their size; only the instruction gives way when the bar is short of room */}
      <div className="flex shrink-0 items-center gap-[18px]">
        {live?.pacing}
        <ModeSwitch />
        <PaletteButton compact />
        <ThemeToggle />
        <PresentToggle />
      </div>
      <span className="flex shrink-0 flex-col items-end leading-tight">
        <OutcomeMark kind={outcome.kind} title={outcome.title} className="text-sm" />
        {note ? <span className="text-2xs text-faint">{note}</span> : null}
      </span>
      {live?.actions}
    </header>
  );
}

/** One line per stage from the run's records. A tooltip only: nothing extra at rest (C3). */
function summaries(run: Run): Record<StageName, string> {
  const v = run.view;
  const bids = v.rounds.reduce((n, r) => n + r.bids.length, 0);
  const atoms = Object.values(v.verdict?.atoms ?? {});
  const goals = v.understanding?.goal.length ?? 0;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return {
    "Set-up": `${plural(v.team.length, "robot")}, ${plural(Object.keys(v.objects).length, "object")}`,
    Instruction: v.text ? "1 sentence" : "none",
    Understanding: v.understanding ? plural(goals, "goal") : "not recorded",
    Decomposition: plural(Object.keys(v.tasks).length, "task"),
    Bidding: `${plural(bids, "bid")} in ${plural(v.rounds.length, "round")}`,
    Allocation: plural(v.rounds.filter((r) => r.commit).length, "signed block"),
    Execution: v.task_events.length ? seconds(run.duration) : "nothing moved",
    Check: atoms.length
      ? `${atoms.filter(Boolean).length} of ${plural(atoms.length, "goal")} met`
      : "no verdict",
  };
}

/** The pipeline as a thin progress bar under the top bar (C3). The stage at the cursor is ink; each stage
 *  seeks to its first record (keys 1 to 8). */
export function Pipeline() {
  const run = useRun();
  const stage = useMission((s) => s.derived.stage);
  const seekSeq = useMission((s) => s.seekSeq);
  const sum = summaries(run);
  const starts = run.log.stageStarts();
  const at = STAGES.indexOf(stage);
  return (
    <nav aria-label="Pipeline stages" className="col-span-2 border-b border-hair bg-panel px-5 pt-2">
      <ol className="grid h-[31px] grid-cols-8 gap-1">
        {STAGES.map((s, i) => {
          const on = i === at;
          const seq = starts[s];
          const can = !run.legacy && seq !== undefined;
          return (
            <li key={s}>
              <button
                type="button"
                disabled={!can}
                onClick={() => seq !== undefined && seekSeq(seq)}
                title={`${s}: ${sum[s]}${can ? `. Press ${i + 1} to go there.` : ""}`}
                aria-current={on ? "step" : undefined}
                className={cn(
                  "flex w-full flex-col gap-[5px] text-left text-xs transition-colors duration-[120ms] enabled:hover:text-ink",
                  on ? "font-medium text-ink" : "text-faint",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn("h-[3px] rounded-sm", on ? "bg-ink" : i < at ? "bg-muted" : "bg-rule")}
                />
                {s}
                <span className="sr-only">, {sum[s]}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

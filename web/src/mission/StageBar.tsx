import { FileDown, Maximize2, Minimize2, Radio } from "lucide-react";
import { lazy, type ReactNode, Suspense } from "react";
import { cn } from "@/lib/cn";
import { seconds } from "@/lib/format";
import type { StageView } from "@/replay/url";
import { useMission, useRun } from "./store";

export const BAR = 38;

const ExportDialog = lazy(() => import("@/figures/ExportDialog"));

/** The stage's views, with the key that opens each (plan §7.3 to §7.9), in pipeline order. */
export const VIEWS: { id: StageView; label: string; key: string; hint: string }[] = [
  { id: "plan", label: "Plan", key: "p", hint: "Where everything is, from above" },
  { id: "goal", label: "Goal", key: "g", hint: "What the instruction was understood as" },
  { id: "tasks", label: "Tasks", key: "t", hint: "The task graph: what must finish before what" },
  { id: "messages", label: "Messages", key: "m", hint: "What the robots said to each other, per round" },
  { id: "bids", label: "Bids", key: "b", hint: "What each robot bid on each task, per round" },
  { id: "robots", label: "Robots", key: "r", hint: "What each robot is doing, and the event log" },
  { id: "check", label: "Check", key: "c", hint: "The evaluator's verdict, energy and the ledger" },
];

/** A quiet switch at the stage's top-left. The inspector and the timeline never move; the selected task
 *  stays selected in every view. Over the plan it floats on the scene's margin, with the plan's note beside it,
 *  so the scene keeps its full height; over the other views it is a ruled bar. */
export function StageBar({ floating = false }: { floating?: boolean }) {
  const run = useRun();
  const view = useMission((s) => s.view);
  const t = useMission((s) => s.t);
  const setView = useMission((s) => s.setView);
  const dim = useMission((s) => s.dim);
  const setDim = useMission((s) => s.setDim);
  const scene3d = useMission((s) => s.scene3d);
  const stageOnly = useMission((s) => s.stageOnly);
  const setStageOnly = useMission((s) => s.setStageOnly);
  const rings = useMission((s) => s.ringMode);
  const setRings = useMission((s) => s.setRingMode);
  const flat = dim === "2d" || scene3d.state !== "ready";
  const exporting = useMission((s) => s.exporting);
  const setExporting = useMission((s) => s.setExporting);
  const icon =
    "grid size-[30px] place-items-center rounded-[7px] border border-rule bg-panel transition-colors duration-[120ms]";
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-2.5 px-3",
        floating ? "absolute top-0 left-0 z-[1]" : "border-b border-hair",
      )}
      style={{ height: BAR }}
    >
      <fieldset data-avoid className="flex rounded-[7px] border border-rule bg-panel p-0.5 text-xs">
        <legend className="sr-only">Stage view</legend>
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-pressed={view === v.id}
            aria-keyshortcuts={v.key}
            title={`${v.hint} (${v.key.toUpperCase()})`}
            onClick={() => setView(v.id)}
            className={cn(
              "h-6 rounded-[5px] px-2.5 transition-colors duration-[120ms]",
              view === v.id ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink",
            )}
          >
            {v.label}
          </button>
        ))}
      </fieldset>
      <button
        type="button"
        data-avoid
        aria-pressed={stageOnly}
        aria-keyshortcuts="f"
        aria-label="The stage alone"
        title={stageOnly ? "Bring the inspector back (F)" : "The stage alone, for a projector (F)"}
        onClick={() => setStageOnly(!stageOnly)}
        className={cn(icon, stageOnly ? "text-ink" : "text-muted hover:text-ink")}
      >
        {stageOnly ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
      </button>
      <button
        type="button"
        data-avoid
        aria-haspopup="dialog"
        aria-keyshortcuts="e"
        aria-label="Export figure"
        title="Export figure: this view at the playhead, for a report (E)"
        onClick={() => setExporting(true)}
        className={cn(icon, "text-muted hover:text-ink")}
      >
        <FileDown size={14} aria-hidden="true" />
      </button>
      {exporting ? (
        <Suspense fallback={null}>
          <ExportDialog onClose={() => setExporting(false)} />
        </Suspense>
      ) : null}
      {view === "plan" ? (
        <>
          <button
            type="button"
            data-avoid
            aria-pressed={rings === "all"}
            aria-label="Message rings during execution too"
            title={
              rings === "all"
                ? "Message rings for every message, status reports during execution too"
                : "Message rings during bidding only (press for execution's status reports too)"
            }
            onClick={() => setRings(rings === "all" ? "bidding" : "all")}
            className={cn(icon, rings === "all" ? "bg-raised text-ink" : "text-muted hover:text-ink")}
          >
            <Radio size={14} aria-hidden="true" />
          </button>
          <fieldset data-avoid className="flex rounded-[7px] border border-rule bg-panel p-0.5 text-xs">
            <legend className="sr-only">Plan view drawn as</legend>
            {(["3d", "2d"] as const).map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={dim === d}
                title={d === "3d" ? "The recorded run in 3D" : "The plan from above, with distances"}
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
          <span data-avoid className="rounded-md bg-panel px-2 py-1 text-xs text-muted tnum">
            {!run.frames
              ? "Set-up positions: motion was not recorded"
              : flat
                ? `Plan view at ${seconds(t)}`
                : `3D at ${seconds(t)}`}
          </span>
          {dim === "3d" && scene3d.state === "unavailable" ? (
            <span
              data-avoid
              className="rounded-md bg-panel px-2 py-1 text-xs text-faint"
              title={scene3d.reason}
            >
              3D unavailable: {scene3d.reason}
            </span>
          ) : dim === "3d" && scene3d.state === "loading" ? (
            <span data-avoid className="rounded-md bg-panel px-2 py-1 text-xs text-faint">
              Loading the 3D model…
            </span>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** Rounds to choose between in the Messages and Bids views. */
export function RoundPicker({ round, onPick }: { round: number; onPick: (r: number) => void }) {
  const run = useRun();
  const rounds = run.view.rounds.map((r) => r.round);
  if (rounds.length < 2) return rounds.length ? <span>Round {rounds[0]}</span> : null;
  return (
    <fieldset className="flex items-center gap-0.5">
      <legend className="sr-only">Round</legend>
      {rounds.map((r) => (
        <button
          key={r}
          type="button"
          aria-pressed={round === r}
          onClick={() => onPick(r)}
          className={cn(
            "h-6 rounded-[5px] px-2 transition-colors duration-[120ms]",
            round === r ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink",
          )}
        >
          Round {r}
        </button>
      ))}
    </fieldset>
  );
}

/** The round a view opens on: the selected task's round, else the latest round reached at the cursor. */
export function useDefaultRound(): number {
  const run = useRun();
  const task = useMission((s) => s.task);
  const d = useMission((s) => s.derived);
  const award = task ? run.awardOf(task) : null;
  if (award) return award.round.round;
  const rounds = run.view.rounds;
  if (run.legacy) return rounds.at(-1)?.round ?? 1;
  const seen = run
    .messages()
    .filter((m) => m.seq <= d.seq)
    .map((m) => m.round);
  return seen.at(-1) ?? rounds[0]?.round ?? 1;
}

/** A scrollable view body (the browser lets the keyboard focus and scroll it). */
export function ViewBody({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={label} className={cn("min-h-0 flex-1 overflow-auto", className)}>
      {children}
    </section>
  );
}

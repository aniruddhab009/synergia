import { CircleCheck, CircleX } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { seconds } from "@/lib/format";
import { data, objectLabel, placeLabel } from "../data";

export type Mode = "explain" | "expert";

/** The instruction with each goal phrase linked to its task. The linked phrase (`focus`) is lit in its robot's
 *  colour; the same task lights up on the stage and in the timeline. */
function Instruction({ focus, color }: { focus: string; color: string }) {
  const text = data.source.text;
  const phrases = Object.values(data.tasks)
    .map((t) => ({ id: t.id, phrase: `${objectLabel(t.object)} on ${placeLabel(t.dst)}` }))
    .map((p) => ({ ...p, at: text.indexOf(p.phrase) }))
    .filter((p) => p.at >= 0)
    .sort((a, b) => a.at - b.at);
  const parts: ReactNode[] = [];
  let i = 0;
  for (const p of phrases) {
    parts.push(text.slice(i, p.at));
    const on = p.id === focus;
    parts.push(
      <span
        key={p.id}
        data-task={p.id}
        data-linked={on || undefined}
        className={cn(
          "rounded px-0.5 py-px underline underline-offset-4",
          on ? "decoration-2" : "decoration-rule decoration-1",
        )}
        style={
          on
            ? { background: `color-mix(in oklch, ${color} 22%, transparent)`, textDecorationColor: color }
            : undefined
        }
      >
        {p.phrase}
      </span>,
    );
    i = p.at + p.phrase.length;
  }
  parts.push(text.slice(i));
  return (
    <p className="min-w-0 flex-1 truncate text-base text-muted" title={text}>
      <span className="text-faint">Instruction&nbsp;&nbsp;</span>
      <q className="text-ink">{parts}</q>
    </p>
  );
}

export function AppBar({
  mode,
  onMode,
  focus,
  focusColor,
}: {
  mode: Mode;
  onMode: (m: Mode) => void;
  focus: string;
  focusColor: string;
}) {
  const ok = data.verdict.success;
  return (
    <header className="col-span-2 flex h-12 items-center gap-[18px] border-b border-hair bg-panel px-5">
      <span className="text-[15px] font-semibold">Synergia</span>
      <nav aria-label="Breadcrumb" className="text-sm whitespace-nowrap text-faint">
        <a href="/runs" onClick={(e) => e.preventDefault()} className="hover:text-ink">
          Runs
        </a>
        <span aria-hidden="true">&nbsp;&nbsp;/&nbsp;&nbsp;</span>
        <span aria-current="page" className="text-muted">
          {data.source.fixture}
        </span>
      </nav>
      <Instruction focus={focus} color={focusColor} />
      <fieldset className="flex rounded-[7px] border border-rule p-0.5 text-xs">
        <legend className="sr-only">Detail</legend>
        {(["explain", "expert"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => onMode(m)}
            className={cn(
              "h-6 rounded-[5px] px-2.5 capitalize transition-colors duration-[120ms]",
              mode === m ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink",
            )}
          >
            {m}
          </button>
        ))}
      </fieldset>
      <span
        className={cn(
          "inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap",
          ok ? "text-ok" : "text-fail",
        )}
      >
        {ok ? <CircleCheck size={15} aria-hidden="true" /> : <CircleX size={15} aria-hidden="true" />}
        {ok ? "Goal reached" : "Goal not reached"}
      </span>
    </header>
  );
}

export const STAGES = [
  "Set-up",
  "Instruction",
  "Understanding",
  "Decomposition",
  "Bidding",
  "Allocation",
  "Execution",
  "Check",
] as const;

/** One line per stage, from the run's records. Shown as a tooltip only: nothing extra at rest. */
function summaries(): Record<(typeof STAGES)[number], string> {
  const bids = data.rounds.reduce((n, r) => n + r.bids.length, 0);
  const atoms = Object.values(data.verdict.atoms);
  return {
    "Set-up": `${data.robots.length} robots, ${Object.keys(data.objects).length} objects`,
    Instruction: "1 sentence, accepted",
    Understanding: `${atoms.length} goals`,
    Decomposition: `${Object.keys(data.tasks).length} tasks`,
    Bidding: `${bids} bids in ${data.rounds.length} rounds`,
    Allocation: `${data.rounds.length} signed blocks`,
    Execution: seconds(data.duration_s),
    Check: `${atoms.filter(Boolean).length} of ${atoms.length} goals met`,
  };
}

/** The pipeline as a thin progress bar under the top bar (direction C; amends plan §5.3's left column). */
export function Pipeline({ active }: { active: (typeof STAGES)[number] }) {
  const sum = summaries();
  const at = STAGES.indexOf(active);
  return (
    <nav aria-label="Pipeline stages" className="col-span-2 border-b border-hair bg-panel px-5 pt-2">
      <ol className="grid h-[31px] grid-cols-8 gap-1">
        {STAGES.map((s, i) => {
          const on = i === at;
          return (
            <li key={s}>
              <a
                href={`#${s.toLowerCase()}`}
                onClick={(e) => e.preventDefault()}
                title={`${s}: ${sum[s]}`}
                aria-current={on ? "step" : undefined}
                className={cn(
                  "flex flex-col gap-[5px] text-xs transition-colors duration-[120ms] hover:text-ink",
                  on ? "font-medium text-ink" : "text-faint",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn("h-[3px] rounded-sm", on ? "bg-ink" : i < at ? "bg-muted" : "bg-rule")}
                />
                {s}
                <span className="sr-only">, {sum[s]}</span>
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

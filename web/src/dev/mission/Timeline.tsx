import { Play, StepBack, StepForward } from "lucide-react";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { seconds } from "@/lib/format";
import { data, task } from "../data";

// A trace view of the mission: one lane per robot with its task spans, message counts per instant (equal-t
// bursts read as counts, plan §5.4), round boundaries, and a playhead. Typed time and previous/next event
// keep it operable without dragging (WCAG 2.5.7).
const T = data.duration_s;
const pct = (t: number) => `${(t / T) * 100}%`;
const TICKS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45];
const MERGE_S = 0.5;

export function Timeline({ cursor, selected }: { cursor: number; selected: string }) {
  const spans = data.events
    .filter((e) => e.event === "start")
    .map((s) => {
      const end = data.events.find((e) => e.task === s.task && (e.event === "done" || e.event === "failed"));
      return { robot: s.robot, task: s.task, t0: s.t, t1: end?.t ?? T, ok: end?.event !== "failed" };
    });
  // one marker per recorded t; instants closer than MERGE_S share a marker that keeps every count ("1+7")
  const instants = Object.entries(data.message_ticks)
    .map(([t, byType]) => ({
      t: Number(t),
      n: Object.values(byType).reduce((a, b) => a + b, 0),
      label: `${seconds(Number(t))}: ${Object.entries(byType)
        .map(([k, v]) => `${v} ${k}`)
        .join(", ")}`,
    }))
    .sort((a, b) => a.t - b.t);
  const bursts: { t: number; ns: number[]; labels: string[] }[] = [];
  for (const i of instants) {
    const last = bursts.at(-1);
    if (last && i.t - last.t < MERGE_S) {
      last.ns.push(i.n);
      last.labels.push(i.label);
    } else bursts.push({ t: i.t, ns: [i.n], labels: [i.label] });
  }
  const shortTitle = (id: string) => {
    const t = task(id);
    return `${data.objects[t.object]?.label} to ${data.places[t.dst]?.label}`;
  };
  return (
    <section aria-label="Timeline" className="flex h-[192px] shrink-0 flex-col border-t border-rule bg-panel">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-rule px-4">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous event"
            className="grid size-7 place-items-center rounded-md text-muted hover:bg-raised hover:text-ink"
          >
            <StepBack size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Play"
            className="grid size-7 place-items-center rounded-md bg-raised text-ink"
          >
            <Play size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Next event"
            className="grid size-7 place-items-center rounded-md text-muted hover:bg-raised hover:text-ink"
          >
            <StepForward size={15} aria-hidden="true" />
          </button>
        </div>
        <label className="ml-2 flex items-center gap-1.5 text-sm">
          <span className="sr-only">Time in seconds</span>
          <input
            defaultValue={cursor.toFixed(2)}
            inputMode="decimal"
            className="h-7 w-16 rounded-md border border-rule bg-page px-2 text-right tnum"
          />
          <span className="text-muted tnum">of {seconds(T)}</span>
        </label>
        <button
          type="button"
          className="ml-1 h-7 rounded-md px-2 text-sm text-muted hover:bg-raised hover:text-ink"
        >
          1× speed
        </button>
        <p className="ml-auto text-sm text-muted tnum">
          {data.metrics.rounds} rounds, {data.metrics.messages} messages
        </p>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[120px_1fr] pr-6">
        {/* lane labels */}
        <div className="flex flex-col border-r border-rule pt-6 text-sm">
          <div className="flex h-5 items-center px-4 text-xs text-muted">Messages</div>
          {data.robots.map((r) => (
            <div key={r.id} className="flex h-7 items-center gap-2 px-4">
              <RobotShape n={r.n} size={10} />
              <span className="font-semibold" style={{ color: robotColor(r.n) }}>
                {r.id}
              </span>
            </div>
          ))}
        </div>

        {/* track */}
        <div className="relative ml-4">
          {/* rounds and axis */}
          <div className="relative h-6">
            {data.rounds.map((rd) => (
              <span
                key={rd.round}
                className="absolute top-1 text-xs font-medium whitespace-nowrap"
                style={{ left: pct(rd.t), transform: rd.t === 0 ? undefined : "translateX(-100%)" }}
              >
                <span className={rd.t === 0 ? "pl-1.5" : "pr-1.5"}>Round {rd.round}</span>
              </span>
            ))}
          </div>
          {data.rounds.map((rd) => (
            <span
              key={rd.round}
              aria-hidden="true"
              className="absolute top-1 bottom-5 w-px bg-muted/50"
              style={{ left: pct(rd.t) }}
            />
          ))}
          {/* message bursts */}
          <div className="relative h-5">
            {bursts.map((b) => (
              <span
                key={b.t}
                title={b.labels.join("\n")}
                className="absolute top-0.5 flex h-4 -translate-x-1/2 items-center rounded-sm bg-raised px-1 text-xs leading-none text-muted tnum"
                style={{ left: pct(b.t) }}
              >
                {b.ns.join("+")}
              </span>
            ))}
          </div>
          {/* robot lanes */}
          {data.robots.map((r) => (
            <div key={r.id} className="relative h-7">
              {spans
                .filter((s) => s.robot === r.id)
                .map((s) => (
                  <div
                    key={s.task}
                    title={`${s.task}: ${seconds(s.t0)} to ${seconds(s.t1)}`}
                    className={cn(
                      "absolute top-0.5 flex h-6 items-center overflow-hidden rounded px-2 text-xs font-medium whitespace-nowrap",
                      s.task === selected && "outline-2 outline-offset-1 outline-ink",
                    )}
                    style={{
                      left: pct(s.t0),
                      width: `calc(${pct(s.t1 - s.t0)} - 2px)`,
                      background: robotColor(r.n),
                      color: "var(--surface-page)",
                    }}
                  >
                    {s.task} <span className="ml-1.5 truncate font-normal">{shortTitle(s.task)}</span>
                  </div>
                ))}
            </div>
          ))}
          {/* axis */}
          <div className="relative mt-0.5 h-5 border-t border-rule">
            {TICKS.map((t) => (
              <span
                key={t}
                className="absolute top-0.5 -translate-x-1/2 text-xs text-faint tnum"
                style={{ left: pct(t) }}
              >
                {t === 0 ? "" : `${t} s`}
              </span>
            ))}
          </div>
          {/* playhead */}
          <span
            aria-hidden="true"
            className="absolute top-0 bottom-5 w-0.5 -translate-x-1/2 bg-ink"
            style={{ left: pct(cursor) }}
          >
            <span className="absolute -top-px left-1/2 size-2.5 -translate-x-1/2 rounded-full bg-ink" />
          </span>
        </div>
      </div>
    </section>
  );
}

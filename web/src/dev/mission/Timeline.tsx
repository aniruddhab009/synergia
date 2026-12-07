import { RobotShape, robotColor } from "@/components/RobotMark";
import { seconds } from "@/lib/format";
import { data, messageInstants, objectLabel, placeLabel, spans, task } from "../data";
import { Kbd } from "./bits";

const T = data.duration_s;
const TICKS = [5, 10, 15, 20, 25, 30, 35, 40, 45];
/** Instants closer than this share one message tick, which keeps every count ("1+7"). */
const MERGE_S = 0.5;
const num2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** One lane per robot with its task spans, round markers, message ticks and the playhead. The linked task's span
 *  is filled in its robot's colour; the rest are a 12% tint with ink-faint text (ink-muted in the light theme),
 *  which keeps 4.5:1. */
export function Timeline({ width, focus, now }: { width: number; focus: string; now: number }) {
  const X0 = 92;
  const x = (t: number) => X0 + (t / T) * (width - X0 - 28);
  const bursts: { t: number; ns: number[]; lines: string[] }[] = [];
  for (const i of messageInstants()) {
    const line = `${seconds(i.t)}: ${Object.entries(i.byType)
      .map(([k, v]) => `${v} ${k}`)
      .join(", ")}`;
    const last = bursts.at(-1);
    if (last && i.t - last.t < MERGE_S) {
      last.ns.push(i.n);
      last.lines.push(line);
    } else bursts.push({ t: i.t, ns: [i.n], lines: [line] });
  }
  const total = bursts.flatMap((b) => b.ns).reduce((a, b) => a + b, 0);
  return (
    <section aria-label="Timeline" className="relative h-[176px] border-t border-hair bg-panel">
      <button
        type="button"
        aria-label="Pause"
        className="absolute top-[9px] left-5 grid size-[26px] place-items-center rounded-full bg-ink text-page"
      >
        <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true">
          <path d="M1.5 0v12M8.5 0v12" stroke="currentColor" strokeWidth="2.4" />
        </svg>
      </button>
      <svg width={width} height={146} aria-hidden="true" className="block">
        <text x="52" y="27" fontSize="16" fontWeight="500" fill="var(--ink)" className="tnum">
          {num2.format(now)}
        </text>
        <text x="100" y="27" fontSize="13" fill="var(--ink-faint)">
          / {seconds(T)}
        </text>
        <text x={width - 20} y="27" fontSize="12" fill="var(--ink-faint)" textAnchor="end">
          {data.metrics.rounds} rounds, {total} messages
        </text>
        {data.rounds.map((rd) => (
          <g key={rd.round}>
            <line x1={x(rd.t)} y1="44" x2={x(rd.t)} y2="126" stroke="var(--ink-muted)" strokeOpacity="0.4" />
            <text
              x={x(rd.t) + (rd.t ? -6 : 6)}
              y="56"
              fontSize="12"
              fill="var(--ink-muted)"
              textAnchor={rd.t ? "end" : "start"}
            >
              Round {rd.round}
            </text>
          </g>
        ))}
        {data.robots.map((r, i) => {
          const y = 66 + i * 20;
          const lane = spans().filter((s) => s.robot === r.id);
          const on = lane.some((s) => s.task === focus);
          return (
            <g key={r.id}>
              <g transform={`translate(20,${y + 4})`}>
                <g opacity={on ? 1 : 0.45}>
                  <RobotShape n={r.n} size={9} />
                </g>
                <text
                  x="14"
                  y="9"
                  fontSize="12"
                  fontWeight="600"
                  fill={on ? robotColor(r.n) : "var(--ink-faint)"}
                >
                  {r.id}
                </text>
              </g>
              {lane.map((s) => {
                const sel = s.task === focus;
                const tk = task(s.task);
                return (
                  <g key={s.task} data-span={s.task} data-linked={sel || undefined}>
                    <rect
                      x={x(s.t0)}
                      y={y}
                      width={x(s.t1) - x(s.t0) - 2}
                      height="17"
                      rx="4"
                      fill={
                        sel
                          ? robotColor(r.n)
                          : `color-mix(in oklch, ${robotColor(r.n)} 12%, var(--surface-panel))`
                      }
                      stroke={sel ? "var(--ink)" : undefined}
                      strokeWidth={sel ? 1.5 : undefined}
                    />
                    <text
                      x={x(s.t0) + 8}
                      y={y + 12.5}
                      fontSize="12"
                      fontWeight="500"
                      // light theme: muted, since faint on the darker light-theme tint is 4.4:1 (measured)
                      className={sel ? "fill-page" : "fill-faint light:fill-muted"}
                    >
                      {s.task}
                      <tspan dx="6" fontWeight="400">
                        {objectLabel(tk.object)} to {placeLabel(tk.dst)}
                      </tspan>
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
        {/* message ticks: one per recorded instant, the count in its tooltip (plan §5.4) */}
        {bursts.map((b) => (
          <g key={b.t} data-messages={b.ns.join("+")}>
            <title>{b.lines.join("\n")}</title>
            <rect
              x={x(b.t) - 1}
              y="125"
              width="2"
              height={b.ns.length > 1 || (b.ns[0] ?? 0) > 1 ? 6 : 4}
              fill="var(--ink-faint)"
            />
          </g>
        ))}
        {TICKS.map((v) => (
          <text key={v} x={x(v)} y="140" fontSize="12" fill="var(--ink-faint)" textAnchor="middle">
            {v} s
          </text>
        ))}
        <line x1={x(now)} y1="40" x2={x(now)} y2="128" stroke="var(--ink)" strokeWidth="2" />
        <circle cx={x(now)} cy="40" r="4" fill="var(--ink)" />
      </svg>
      <p className="sr-only">
        Playhead at {seconds(now)} of {seconds(T)}. Messages: {bursts.flatMap((b) => b.lines).join("; ")}.
      </p>
      <div className="absolute inset-x-0 bottom-0 flex h-[30px] items-center gap-4 overflow-hidden border-t border-hair px-5 text-xs whitespace-nowrap text-faint">
        <span className="inline-flex items-center gap-1.5">
          <Kbd>Space</Kbd>play
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd>←</Kbd>
          <Kbd>→</Kbd>event
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd>⇧</Kbd>
          <Kbd>←</Kbd>
          <Kbd>→</Kbd>round
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd>1</Kbd>–<Kbd>8</Kbd>stage
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd>⌘K</Kbd>jump to anything
        </span>
        <span className="ml-auto inline-flex items-center gap-1.5">
          <Kbd>?</Kbd>all shortcuts
        </span>
      </div>
    </section>
  );
}

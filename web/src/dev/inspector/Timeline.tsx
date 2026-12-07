import { Play, StepBack, StepForward } from "lucide-react";
import { robotColor, SHAPES } from "@/components/RobotMark";
import { seconds } from "@/lib/format";
import { data } from "../data";

// Robot lanes, message-count ticks per t (equal-t bursts read as counts, plan §5.4), round and commit markers,
// previous/next event, typed time and play (plan §5.3). Static in the mock.
const TRACK_W = 1004;
const GUTTER = 36;
const LANE_H = 14;

export function Timeline({ cursor, selected }: { cursor: number; selected: string }) {
  const T = data.duration_s;
  const x = (t: number) => (t / T) * TRACK_W;
  const bars = data.robots.flatMap((r) =>
    data.events
      .filter((e) => e.robot === r.id && e.event === "start")
      .map((s) => {
        const end = data.events.find(
          (e) => e.task === s.task && (e.event === "done" || e.event === "failed"),
        );
        return { robot: r, task: s.task, t0: s.t, t1: end?.t ?? T };
      }),
  );
  const raw = Object.entries(data.message_ticks).map(([t, byType]) => ({
    t: Number(t),
    n: Object.values(byType).reduce((a, b) => a + b, 0),
    label: Object.entries(byType)
      .map(([k, v]) => `${v} ${k}`)
      .join(", "),
  }));
  raw.sort((a, b) => a.t - b.t);
  let right = -Infinity;
  const ticks = raw.map((k) => {
    const bx = Math.max(x(k.t) - 8, right + 2, 0);
    right = bx + 16;
    return { ...k, bx };
  });
  const axis = [0, 10, 20, 30, 40];
  return (
    <section aria-label="Timeline" className="flex h-22 shrink-0 border-t border-rule bg-panel">
      <div className="flex w-46 shrink-0 flex-col justify-center gap-2 border-r border-rule px-3">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous event"
            className="grid size-7 place-items-center rounded-[var(--radius-control)] border border-rule bg-raised"
          >
            <StepBack size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Play"
            className="grid size-7 place-items-center rounded-[var(--radius-control)] border border-rule bg-raised"
          >
            <Play size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Next event"
            className="grid size-7 place-items-center rounded-[var(--radius-control)] border border-rule bg-raised"
          >
            <StepForward size={14} aria-hidden="true" />
          </button>
        </div>
        <label className="flex items-center gap-2 text-xs text-faint">
          Time
          <input
            defaultValue={cursor.toFixed(2)}
            inputMode="decimal"
            className="h-6 w-16 rounded-[var(--radius-control)] border border-rule bg-raised px-1.5 text-right text-sm text-ink tnum"
          />
          s
        </label>
      </div>
      <div className="relative flex-1 px-4 py-1.5">
        <svg
          width={GUTTER + TRACK_W + 8}
          height={76}
          role="img"
          aria-label="Robot lanes with task bars, rounds and messages"
        >
          <g transform={`translate(${GUTTER},0)`}>
            {/* message-count ticks: one badge per recorded t; badges that would overlap slide right and keep a
                stem at their true time, so equal-t bursts and near-equal times both stay readable */}
            {ticks.map((k) => (
              <g key={k.t}>
                <title>{`${seconds(k.t)}: ${k.label}`}</title>
                <line x1={x(k.t)} x2={x(k.t)} y1={13} y2={17} stroke="var(--ink-faint)" />
                <rect
                  x={k.bx}
                  y={0}
                  width={16}
                  height={13}
                  rx={3}
                  fill="var(--surface-raised)"
                  stroke="var(--line-rule)"
                />
                <text x={k.bx + 8} y={10} textAnchor="middle" fontSize={11} fill="var(--ink-muted)">
                  {k.n}
                </text>
              </g>
            ))}
            {/* lanes */}
            {data.robots.map((r, i) => (
              <g key={r.id} transform={`translate(0,${18 + i * (LANE_H + 2)})`}>
                <path d={SHAPES[r.n]?.path} fill={robotColor(r.n)} transform={`translate(${-GUTTER},1)`} />
                <text x={-GUTTER + 14} y={11} fontSize={11} fontWeight={600} fill={robotColor(r.n)}>
                  {r.id}
                </text>
                <rect width={TRACK_W} height={LANE_H} fill="var(--surface-page)" />
                {bars
                  .filter((b) => b.robot.id === r.id)
                  .map((b) => (
                    <g key={b.task} opacity={b.task === selected ? 1 : 0.55}>
                      <rect
                        x={x(b.t0)}
                        width={Math.max(2, x(b.t1) - x(b.t0))}
                        height={LANE_H}
                        rx={3}
                        fill={robotColor(r.n)}
                        stroke={b.task === selected ? "var(--ring)" : "none"}
                        strokeWidth={1.5}
                      />
                      <text x={x(b.t0) + 6} y={11} fontSize={11} fontWeight={600} fill="var(--surface-page)">
                        {b.task}
                      </text>
                    </g>
                  ))}
              </g>
            ))}
            {/* round markers at each commit */}
            {data.rounds.map((rd) => (
              <g key={rd.round} transform={`translate(${x(rd.t)},0)`}>
                <line y1={16} y2={68} stroke="var(--ink-muted)" strokeWidth={1} strokeDasharray="2 2" />
                <text
                  x={rd.t === 0 ? 3 : -3}
                  y={75}
                  fontSize={11}
                  fill="var(--ink-muted)"
                  textAnchor={rd.t === 0 ? "start" : "end"}
                >
                  Round {rd.round}
                </text>
              </g>
            ))}
            {/* axis */}
            {axis.map((t) => (
              <text
                key={t}
                x={x(t) + (t === 0 ? 48 : 0)}
                y={75}
                fontSize={11}
                fill="var(--ink-faint)"
                textAnchor="middle"
              >
                {t === 0 ? "" : `${t} s`}
              </text>
            ))}
            {/* cursor */}
            <line x1={x(cursor)} x2={x(cursor)} y1={14} y2={68} stroke="var(--ring)" strokeWidth={2} />
          </g>
        </svg>
      </div>
    </section>
  );
}

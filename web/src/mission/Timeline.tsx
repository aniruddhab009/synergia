import { Pause, Play } from "lucide-react";
import { useRef, useState } from "react";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { seconds } from "@/lib/format";
import { usePresent, useStroke } from "@/lib/present";
import { Kbd } from "./bits";
import { SPEEDS, useMission, useRun } from "./store";

/** Instants closer than this share one message tick, which keeps every count ("1+7"). */
const MERGE_S = 0.5;
const X0 = 92;
const num2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The timeline's rows: a lane per robot under the controls, the axis and the key below. Projector mode makes
 *  the lanes taller for its larger type (§5.2). */
const geometry = (present: boolean) =>
  present ? { lane: 26, top: 76, foot: 58, k: 5 } : { lane: 20, top: 66, foot: 50, k: 4 };

export const timelineHeight = (robots: number, present = false) => {
  const g = geometry(present);
  return g.top + g.foot + Math.max(2, robots) * g.lane;
};

/** Axis labels every 1, 2, 5, 10, … seconds: at most about ten across the run. */
function tickStep(duration: number) {
  for (const s of [1, 2, 5, 10, 15, 20, 30, 60, 120, 300]) if (duration / s <= 10) return s;
  return 600;
}

/** The playhead's time, typed (WCAG 2.5.7: the scrubber accepts a typed time). */
function TimeField({ disabled }: { disabled: boolean }) {
  const now = useMission((s) => s.t);
  const seekTime = useMission((s) => s.seekTime);
  const [draft, setDraft] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label="Playhead time, in seconds"
      aria-invalid={bad || undefined}
      disabled={disabled}
      value={draft ?? num2.format(now)}
      onFocus={(e) => {
        setDraft(String(Math.round(now * 100) / 100));
        requestAnimationFrame(() => e.target.select());
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        setBad(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          const v = Number((draft ?? "").replace(",", ".").replace(/\s*s$/, ""));
          if (!Number.isFinite(v) || v < 0) {
            setBad(true);
            return;
          }
          seekTime(v);
          setDraft(null);
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          setDraft(null);
          setBad(false);
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        setDraft(null);
        setBad(false);
      }}
      className={cn(
        "h-7 w-[calc(6ch+10px)] rounded-[5px] border border-transparent bg-transparent px-1 text-right text-md font-medium text-ink tnum hover:border-rule focus:border-rule focus:bg-page",
        bad && "border-fail",
      )}
    />
  );
}

/** One lane per robot with its task spans, round markers, message ticks and the playhead. The selected task's
 *  span is filled in its robot's colour; the rest are a 12% tint with ink-faint text (ink-muted in the light
 *  theme), which keeps 4.5:1. Drag or click to seek; click a span to select its task (time does not move). */
export function Timeline({ width, className }: { width: number; className?: string }) {
  const run = useRun();
  const now = useMission((s) => s.t);
  const focus = useMission((s) => s.task);
  const playing = useMission((s) => s.playing);
  const speed = useMission((s) => s.speed);
  const { play, pause, seekTime, seekSeq, select, setSpeed, followLive } = useMission((s) => s);
  const live = useMission((s) => s.live);
  const follow = useMission((s) => s.follow);
  const svg = useRef<SVGSVGElement>(null);
  // live: the run grows while it is drawn, and the playhead never runs past the end of the axis
  const T = Math.max(run.duration, live ? now : 0, 0.01);
  const moving = playing || follow;
  const x = (t: number) => X0 + (t / T) * (width - X0 - 28);
  const tOf = (px: number) => ((px - X0) / (width - X0 - 28)) * T;
  const team = run.view.team;
  const present = usePresent();
  const k = useStroke();
  const { lane: LANE, top: laneTop, k: baseline } = geometry(present);
  const H = timelineHeight(team.length, present);
  const axisY = laneTop + team.length * LANE;
  const bar = LANE - 3;
  const seekable = !run.legacy;

  const bursts: { t: number; ns: number[]; lines: string[] }[] = [];
  for (const i of run.messageInstants()) {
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
  const step = tickStep(T);
  const ticks: number[] = [];
  for (let v = step; v < T - step * 0.3; v += step) ticks.push(v);
  const spans = run.spans();
  const rounds = run.view.rounds;

  const scrub = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = svg.current?.getBoundingClientRect();
    if (!box || !seekable) return;
    seekTime(tOf(e.clientX - box.left));
  };

  return (
    <section
      aria-label="Timeline"
      className={cn("relative border-t border-hair bg-panel", className)}
      style={{ height: H }}
    >
      <div className="absolute top-[7px] left-5 flex items-center gap-2">
        <button
          type="button"
          aria-label={moving ? "Pause" : "Play"}
          disabled={!seekable}
          onClick={() => (moving ? pause() : play())}
          className="grid size-[26px] place-items-center rounded-full bg-ink text-page disabled:opacity-40"
        >
          {moving ? (
            <Pause size={12} aria-hidden="true" fill="currentColor" />
          ) : (
            <Play size={12} aria-hidden="true" fill="currentColor" />
          )}
        </button>
        <TimeField disabled={!seekable} />
        <span className="text-sm text-faint tnum">/ {seconds(T)}</span>
        <select
          aria-label="Speed"
          value={speed}
          disabled={!seekable || follow}
          onChange={(e) => setSpeed(Number(e.target.value))}
          className="ml-2 h-6 rounded-[5px] border border-rule bg-panel px-1 text-xs text-muted"
        >
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
        {live && !follow ? (
          <button
            type="button"
            onClick={followLive}
            title="Back to what is happening now (L)"
            aria-keyshortcuts="l"
            className="ml-1 flex h-6 items-center gap-1.5 rounded-[5px] border border-rule px-2 text-xs font-medium text-ink hover:bg-raised"
          >
            <span aria-hidden="true" className="size-1.5 rounded-full bg-ok" />
            Follow live
          </button>
        ) : null}
      </div>
      <p className="absolute top-[11px] right-5 text-xs text-faint">
        {run.legacy
          ? "Legacy recording: no event log to seek through"
          : `${rounds.length} round${rounds.length === 1 ? "" : "s"}, ${total} message${total === 1 ? "" : "s"}`}
      </p>
      <svg
        ref={svg}
        width={width}
        height={H - 30}
        aria-hidden="true"
        className={cn("block touch-none select-none", seekable && "cursor-ew-resize")}
        onPointerDown={(e) => {
          if (!seekable || (e.target as Element).closest("[data-span]")) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          scrub(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e);
        }}
      >
        <rect
          x={X0}
          y={laneTop - 30}
          width={Math.max(0, width - X0 - 28)}
          height={axisY - laneTop + 36}
          fill="transparent"
        />
        {rounds.map((rd) => {
          const t = rd.commit?.t ?? rd.t;
          if (t == null) return null; // a legacy round has no recorded time: no marker rather than a guess
          const right = x(t) > width - 120;
          return (
            <g
              key={rd.round}
              className={seekable ? "cursor-pointer" : undefined}
              onPointerDown={(e) => {
                if (!seekable || rd.commit?.seq == null) return;
                e.stopPropagation();
                seekSeq(rd.commit.seq);
              }}
            >
              <line
                x1={x(t)}
                y1={laneTop - 22}
                x2={x(t)}
                y2={axisY}
                stroke="var(--ink-muted)"
                strokeOpacity="0.4"
                strokeWidth={k}
              />
              <text
                x={x(t) + (t > 0 && !right ? -6 : right ? -6 : 6)}
                y={laneTop - 10}
                className="text-xs"
                fill="var(--ink-muted)"
                textAnchor={t > 0 || right ? "end" : "start"}
              >
                Round {rd.round}
              </text>
            </g>
          );
        })}
        {team.map((r, i) => {
          const y = laneTop + i * LANE;
          const lane = spans.filter((s) => s.robot === r.id);
          const on = lane.some((s) => s.task === focus);
          const quiet = !!focus && !on;
          return (
            <g key={r.id}>
              <g transform={`translate(20,${y})`}>
                <g opacity={quiet ? 0.45 : 1} transform={`translate(0,${bar / 2 - (present ? 6 : 4.5)})`}>
                  <RobotShape n={r.n} size={present ? 12 : 9} />
                </g>
                <text
                  x={present ? 18 : 14}
                  y={bar / 2 + baseline}
                  className="text-xs"
                  fontWeight="600"
                  fill={quiet ? "var(--ink-faint)" : robotColor(r.n)}
                >
                  {r.id}
                </text>
              </g>
              {lane.map((s) => {
                const sel = s.task === focus;
                const tk = run.task(s.task);
                const w = Math.max(4, x(s.t1) - x(s.t0) - 2);
                return (
                  // biome-ignore lint/a11y/noStaticElementInteractions: a mouse shortcut; tasks are selectable from the inspector and the instruction
                  <g
                    key={s.task}
                    data-span={s.task}
                    data-linked={sel || undefined}
                    className="cursor-pointer"
                    onClick={() => select(sel ? undefined : s.task)}
                  >
                    <title>
                      {s.task}: {tk?.title ?? ""}, {seconds(s.t0)} to {seconds(s.t1)}
                      {s.failed ? " (failed)" : ""}
                    </title>
                    <rect
                      x={x(s.t0)}
                      y={y}
                      width={w}
                      height={bar}
                      rx="4"
                      fill={
                        sel
                          ? robotColor(r.n)
                          : `color-mix(in oklch, ${robotColor(r.n)} 12%, var(--surface-panel))`
                      }
                      stroke={sel ? "var(--ink)" : s.failed ? "var(--outcome-failed)" : undefined}
                      strokeWidth={sel || s.failed ? 1.5 * k : undefined}
                    />
                    <clipPath id={`clip-${r.id}-${s.task}`}>
                      <rect x={x(s.t0)} y={y} width={w - 4} height={bar} />
                    </clipPath>
                    <text
                      x={x(s.t0) + 8}
                      y={y + bar / 2 + baseline}
                      fontWeight="500"
                      clipPath={`url(#clip-${r.id}-${s.task})`}
                      // light theme: muted, since faint on the darker light-theme tint is 4.4:1 (measured)
                      className={cn("text-xs", sel ? "fill-page" : "fill-faint light:fill-muted")}
                    >
                      {s.task}
                      {tk ? (
                        <tspan dx="6" fontWeight="400">
                          {run.objectLabel(tk.object)} to {run.placeLabel(tk.dst)}
                        </tspan>
                      ) : null}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
        {/* message ticks: one per recorded instant, the counts in its tooltip (plan §5.4, C6) */}
        {bursts.map((b) => (
          <g key={b.t} data-messages={b.ns.join("+")}>
            <title>{b.lines.join("\n")}</title>
            <rect
              x={x(b.t) - k}
              y={axisY - 1}
              width={2 * k}
              height={b.ns.length > 1 || (b.ns[0] ?? 0) > 1 ? 6 : 4}
              fill="var(--ink-faint)"
            />
          </g>
        ))}
        {ticks.map((v) => (
          <text
            key={v}
            x={x(v)}
            y={axisY + (present ? 17 : 14)}
            className="text-xs"
            fill="var(--ink-faint)"
            textAnchor="middle"
          >
            {v} s
          </text>
        ))}
        <line
          x1={x(now)}
          y1={laneTop - 26}
          x2={x(now)}
          y2={axisY + 2}
          stroke="var(--ink)"
          strokeWidth={2 * k}
        />
        <circle cx={x(now)} cy={laneTop - 26} r={4 * k} fill="var(--ink)" />
      </svg>
      {seekable ? (
        <input
          type="range"
          aria-label="Playhead"
          aria-valuetext={`${seconds(now)} of ${seconds(T)}`}
          min={0}
          max={T}
          step={0.1}
          value={now}
          onChange={(e) => seekTime(Number(e.target.value))}
          className="sr-only focus:not-sr-only focus:absolute focus:right-5 focus:bottom-[34px] focus:w-[200px]"
        />
      ) : null}
      <p className="sr-only">
        Playhead at {seconds(now)} of {seconds(T)}. Messages:{" "}
        {bursts.length ? bursts.flatMap((b) => b.lines).join("; ") : "none"}.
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
          <Kbd>Esc</Kbd>close
        </span>
        <span className="ml-auto inline-flex items-center gap-1.5">
          <Kbd>?</Kbd>all shortcuts
        </span>
      </div>
    </section>
  );
}

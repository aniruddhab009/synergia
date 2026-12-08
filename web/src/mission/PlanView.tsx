import { type RefObject, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { kg, seconds } from "@/lib/format";
import { useStroke } from "@/lib/present";
import { poseAt, trail } from "@/replay/frames";
import type { Run } from "@/replay/run";
import { Rings2D } from "./Rings2D";
import { RobotTag } from "./RobotTag";
import { useMission, useRun } from "./store";

type P = [number, number];

const num2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Room around the workspace, in metres, for labels at the edges. */
const PAD_M = 0.55;
/** A robot's drawn footprint, in metres: a marker, not the robot's real outline. */
const FOOT_M = 0.2;
/** A place label moves beside its pad when a robot stands this close (metres). */
const NEAR_M = 0.5;

/** A robot's tag sits this far from its marker's edge (px), above it or, when that would cover a place's label,
 *  below it. */
const TAG_GAP = 6;

type Box = { l: number; r: number; t: number; b: number };
const cover = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));

/** The robots whose tags go below their markers: those whose tag, above, would cover more of the places'
 *  labels than below (larger type in projector mode makes this common). Decided from each tag's measured size
 *  and the two positions it could take, never from where it is now, so it cannot flip back and forth. */
function useTagsBelow(
  host: RefObject<HTMLDivElement | null>,
  tags: { id: string; x: number; y: number }[],
  foot: number,
) {
  const [below, setBelow] = useState<ReadonlySet<string>>(() => new Set());
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const base = el.getBoundingClientRect();
    const labels = [...el.querySelectorAll<HTMLElement>("[data-place-label]")].map((n) => {
      const r = n.getBoundingClientRect();
      return { l: r.left - base.left, r: r.right - base.left, t: r.top - base.top, b: r.bottom - base.top };
    });
    const next = new Set<string>();
    for (const { id, x, y } of tags) {
      const tag = el.querySelector<HTMLElement>(`[data-tag="${id}"]`);
      if (!tag) continue;
      const { width: w, height: h } = tag.getBoundingClientRect();
      const up = { l: x - w / 2, r: x + w / 2, t: y - foot - TAG_GAP - h, b: y - foot - TAG_GAP };
      const down = { l: x - w / 2, r: x + w / 2, t: y + foot + TAG_GAP, b: y + foot + TAG_GAP + h };
      const sum = (a: Box) => labels.reduce((n, l) => n + cover(a, l), 0);
      if (sum(up) > sum(down)) next.add(id);
    }
    setBelow((prev) => (prev.size === next.size && [...next].every((t) => prev.has(t)) ? prev : next));
  });
  return below;
}

/** Labels over the scene sit on an opaque backing (plan §5.2). Quieted ones fade their graphics, never their
 *  text: text stays at ink-faint, which keeps 4.5:1 on every backing (C4). */
const chip = "absolute rounded px-1.5 py-px text-xs whitespace-nowrap";

/** Every point the scene can occupy over the whole recording, so the view never rescales while it plays. */
function extent(run: Run): { x0: number; y0: number; x1: number; y1: number } {
  const xs: number[] = [];
  const ys: number[] = [];
  const add = (x: number, y: number, r = 0) => {
    xs.push(x - r, x + r);
    ys.push(y - r, y + r);
  };
  for (const p of Object.values(run.view.places)) add(p.x, p.y, p.radius);
  for (const r of run.view.team)
    if (r.start.length >= 2) add(r.start[0] as number, r.start[1] as number, FOOT_M);
  const f = run.frames;
  if (f)
    for (const r of run.view.team) {
      const b = run.body(`${r.id}/base_link`);
      for (let t = 0; t <= run.duration; t += 0.5) {
        const p = poseAt(f, b, t);
        if (p) add(p.x, p.y, FOOT_M);
      }
    }
  if (!xs.length) return { x0: -1, y0: -1, x1: 1, y1: 1 };
  return {
    x0: Math.min(...xs) - PAD_M,
    y0: Math.min(...ys) - PAD_M,
    x1: Math.max(...xs) + PAD_M,
    y1: Math.max(...ys) + PAD_M,
  };
}

/** The top-down plan of the workspace at the playhead (plan §7.9, C9): places, objects and robots at their
 *  recorded poses, in metres. The selected task (`focus`) stays at full strength with its planned route
 *  dashed, its observed path solid and its carry distance measured; the rest is quieted. Routes of tasks not
 *  yet allocated at the playhead are never drawn (no future leaks). */
export function PlanView({ width, height }: { width: number; height: number }) {
  const run = useRun();
  const now = useMission((s) => s.t);
  const derived = useMission((s) => s.derived);
  const focus = useMission((s) => s.task);
  const select = useMission((s) => s.select);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const k = useStroke();
  const box = useMemo(() => extent(run), [run]);

  const s = Math.max(1, Math.min(width / (box.x1 - box.x0), height / (box.y1 - box.y0)));
  const ox = (width - (box.x1 - box.x0) * s) / 2;
  const oy = (height - (box.y1 - box.y0) * s) / 2;
  const at = (x: number, y: number): P => [ox + (x - box.x0) * s, oy + (box.y1 - y) * s];
  const pts = (a: P[]) => a.map((p) => at(...p).join(",")).join(" ");

  const f = run.frames;
  const v = run.view;
  // with no recorded motion, the set-up is what is known: the objects on their starting places, the robots
  // at their starts. Said in the stage bar.
  const robotAt = (id: string, t = now): { x: number; y: number; yaw: number } | null => {
    const p = f ? poseAt(f, run.body(`${id}/base_link`), t) : null;
    if (p) return p;
    const r = run.robot(id);
    return r && r.start.length >= 2
      ? { x: r.start[0] as number, y: r.start[1] as number, yaw: Math.PI / 2 }
      : null;
  };
  const objectAt = (id: string): P | null => {
    const p = f ? poseAt(f, run.body(id), now) : null;
    if (p) return [p.x, p.y];
    const start = v.objects[id]?.start;
    const pl = start ? v.places[start] : undefined;
    return pl ? [pl.x, pl.y] : null;
  };

  const ft = focus ? run.task(focus) : undefined;
  const fState = focus ? derived.tasks[focus] : undefined;
  const winner = fState?.robot;
  const end = focus ? run.outcomeEvent(focus) : undefined;
  const start = focus ? run.startEvent(focus) : undefined;
  const live = (id: string) => {
    const p = derived.tasks[id]?.phase;
    return p === "allocated" || p === "active";
  };
  const related = {
    robots: new Set(winner ? [winner] : []),
    places: new Set(ft ? [ft.src, ft.dst] : []),
    objects: new Set(ft ? [ft.object] : []),
  };
  const quiet = (kind: keyof typeof related, id: string) => !!focus && !related[kind].has(id);
  const robots = v.team.map((r) => ({ r, p: robotAt(r.id) }));
  const host = useRef<HTMLDivElement>(null);
  const below = useTagsBelow(
    host,
    robots.flatMap(({ r, p }) => {
      if (!p) return [];
      const [x, y] = at(p.x, p.y);
      return [{ id: r.id, x, y }];
    }),
    FOOT_M * s,
  );
  const near = (x: number, y: number) => robots.some(({ p }) => p && Math.hypot(p.x - x, p.y - y) < NEAR_M);
  const marker = (id: string) => `head-${uid}-${id}`;
  const taskOf = (robot: string) =>
    Object.entries(derived.tasks)
      .filter(([, st]) => st.robot === robot)
      .sort(([, a], [, b]) => (a.phase === "active" ? -1 : b.phase === "active" ? 1 : 0))[0]?.[0];

  // the linked task's carry, measured between the pad centres (C9)
  const carry = (() => {
    // while the task is allocated or running: once it is done, its distance is history, not a plan
    if (!ft || !live(ft.id)) return null;
    const a = v.places[ft.src];
    const b = v.places[ft.dst];
    if (!a || !b) return null;
    const [ax, ay] = at(a.x, a.y);
    const [bx, by] = at(b.x, b.y);
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1) return null;
    const nx = -(by - ay) / len;
    const ny = (bx - ax) / len;
    const off = 22;
    const m = Math.hypot(b.x - a.x, b.y - a.y);
    return {
      a: [ax + nx * off, ay + ny * off] as P,
      b: [bx + nx * off, by + ny * off] as P,
      n: [nx, ny] as P,
      label: `${num2.format(m)} m, carry`,
      mid: [(ax + bx) / 2 + nx * (off + 2), (ay + by) / 2 + ny * (off + 2)] as P,
    };
  })();

  // the linked object and its target label face away from each other when they sit side by side, so the two
  // chips never meet on the line between them
  const sides = (() => {
    const o = ft ? objectAt(ft.object) : null;
    const d = ft ? v.places[ft.dst] : undefined;
    if (!o || !d) return { object: "right", target: "left" } as const;
    const dx = at(d.x, d.y)[0] - at(...o)[0];
    if (Math.abs(dx) < 40) return { object: "right", target: "left" } as const;
    return dx > 0
      ? ({ object: "left", target: "right" } as const)
      : ({ object: "right", target: "left" } as const);
  })();

  const grid: P[] = [];
  for (let x = Math.ceil(box.x0 * 2) / 2; x <= box.x1; x += 0.5)
    for (let y = Math.ceil(box.y0 * 2) / 2; y <= box.y1; y += 0.5) grid.push(at(x, y));

  const describe = [
    `Plan view at ${seconds(now)}.`,
    ...robots.map(({ r }) => {
      const tk = taskOf(r.id);
      const st = tk ? derived.tasks[tk] : undefined;
      return `${r.id}: ${st ? `${tk} ${st.phase}` : "no task"}.`;
    }),
  ].join(" ");

  return (
    <div ref={host} className="relative overflow-hidden bg-page" style={{ width, height }}>
      <p className="sr-only">{describe}</p>
      <svg aria-hidden="true" width={width} height={height} className="absolute inset-0">
        <defs>
          {v.team.map((r) => (
            <marker
              key={r.id}
              id={marker(r.id)}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path d="M0 0L10 5L0 10z" fill={robotColor(r.n)} />
            </marker>
          ))}
        </defs>
        {grid.map(([x, y]) => (
          <circle key={`${x},${y}`} cx={x} cy={y} r={1} fill="var(--line-rule)" />
        ))}

        {/* places: pads drawn at their real size (half-side 0.8 × radius), bins as circles */}
        {Object.values(v.places).map((p) => {
          const [x, y] = at(p.x, p.y);
          const h = 0.8 * p.radius * s;
          const target = ft?.dst === p.id;
          const common = {
            fill: target ? "color-mix(in oklch, var(--ink) 8%, transparent)" : "var(--surface-panel)",
            stroke: target ? "var(--ink)" : "var(--line-rule)",
            strokeWidth: (target ? 1.5 : 1) * k,
            strokeDasharray: target ? "5 4" : undefined,
            opacity: quiet("places", p.id) ? 0.45 : 1,
          };
          return p.kind === "bin" ? (
            <circle key={p.id} data-place={p.id} cx={x} cy={y} r={p.radius * s} {...common} />
          ) : (
            <rect
              key={p.id}
              data-place={p.id}
              x={x - h}
              y={y - h}
              width={2 * h}
              height={2 * h}
              rx={2}
              {...common}
            />
          );
        })}

        {/* routes of tasks allocated and not finished at the playhead; never one allocated later */}
        {Object.keys(derived.tasks)
          .filter((id) => id !== focus && live(id))
          .map((id) => {
            const tk = run.task(id);
            const robot = derived.tasks[id]?.robot ?? "";
            const a = tk ? v.places[tk.src] : undefined;
            const b = tk ? v.places[tk.dst] : undefined;
            if (!a || !b) return null;
            return (
              <polyline
                key={id}
                data-route={id}
                points={pts([
                  [a.x, a.y],
                  [b.x, b.y],
                ])}
                fill="none"
                stroke={robotColor(run.n(robot))}
                strokeWidth={1.5 * k}
                strokeDasharray="7 6"
                opacity={focus ? 0.3 : 0.55}
                markerEnd={`url(#${marker(robot)})`}
              />
            );
          })}
        {ft && winner && live(ft.id)
          ? (() => {
              const from = robotAt(winner, start && (start.t ?? 0) <= now ? (start.t ?? 0) : now);
              const a = v.places[ft.src];
              const b = v.places[ft.dst];
              if (!from || !a || !b) return null;
              return (
                <polyline
                  data-route={ft.id}
                  points={pts([
                    [from.x, from.y],
                    [a.x, a.y],
                    [b.x, b.y],
                  ])}
                  fill="none"
                  stroke={robotColor(run.n(winner))}
                  strokeWidth={1.5 * k}
                  strokeDasharray="7 6"
                  opacity={0.6}
                  markerEnd={`url(#${marker(winner)})`}
                />
              );
            })()
          : null}
        {/* observed path of the linked task's robot, from its start to the playhead */}
        {f && ft && winner && start && (start.t ?? 0) < now ? (
          <polyline
            data-observed={winner}
            points={pts(
              trail(f, run.body(`${winner}/base_link`), start.t ?? 0, Math.min(now, end?.t ?? now)),
            )}
            fill="none"
            stroke={robotColor(run.n(winner))}
            strokeWidth={2.5 * k}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}
        {carry ? (
          <g stroke="var(--ink-faint)" strokeWidth={k}>
            <line x1={carry.a[0]} y1={carry.a[1]} x2={carry.b[0]} y2={carry.b[1]} />
            {[carry.a, carry.b].map(([x, y], i) => (
              <line
                key={i === 0 ? "from" : "to"}
                x1={x - carry.n[0] * 5}
                y1={y - carry.n[1] * 5}
                x2={x + carry.n[0] * 5}
                y2={y + carry.n[1] * 5}
              />
            ))}
          </g>
        ) : null}

        {/* objects at their recorded poses, at their real footprint (never smaller than 8 px) */}
        {Object.values(v.objects).map((o) => {
          const p = objectAt(o.id);
          if (!p) return null;
          const [x, y] = at(...p);
          const r = Math.max(4, (o.size?.[0] ?? 0.03) * s);
          const on = related.objects.has(o.id);
          const fill = on ? "var(--ink)" : "var(--ink-muted)";
          const op = quiet("objects", o.id) ? 0.45 : 1;
          return o.shape === "cylinder" || o.shape === "sphere" ? (
            <circle key={o.id} data-object={o.id} cx={x} cy={y} r={r} fill={fill} opacity={op} />
          ) : (
            <rect
              key={o.id}
              data-object={o.id}
              x={x - r}
              y={y - r}
              width={2 * r}
              height={2 * r}
              rx={1}
              fill={fill}
              opacity={op}
            />
          );
        })}

        {/* robots: a footprint marker in the robot's colour, its shape, and a heading tick */}
        {robots.map(({ r, p }) => {
          if (!p) return null;
          const [x, y] = at(p.x, p.y);
          const fr = FOOT_M * s;
          const op = quiet("robots", r.id) ? 0.45 : 1;
          const hx = x + Math.cos(p.yaw) * fr;
          const hy = y - Math.sin(p.yaw) * fr;
          return (
            <g key={r.id} data-robot={r.id} opacity={op}>
              <circle
                cx={x}
                cy={y}
                r={fr}
                fill={`color-mix(in oklch, ${robotColor(r.n)} 16%, transparent)`}
                stroke={robotColor(r.n)}
                strokeWidth={(related.robots.has(r.id) ? 2 : 1) * k}
              />
              <line
                x1={x}
                y1={y}
                x2={hx}
                y2={hy}
                stroke={robotColor(r.n)}
                strokeWidth={2 * k}
                strokeLinecap="round"
              />
              <g transform={`translate(${x - 8},${y - 8})`}>
                <RobotShape n={r.n} size={16} />
              </g>
            </g>
          );
        })}
        <Rings2D
          centre={(id, t) => {
            const p = robotAt(id, t);
            return p ? at(p.x, p.y) : null;
          }}
          foot={FOOT_M * s}
          meter={s}
          k={k}
        />
      </svg>

      {carry ? (
        <span
          data-avoid
          className={cn(chip, "-translate-x-1/2 -translate-y-1/2 bg-page text-faint tnum")}
          style={{ left: carry.mid[0] + carry.n[0] * 12, top: carry.mid[1] + carry.n[1] * 12 }}
        >
          {carry.label}
        </span>
      ) : null}

      {Object.values(v.places).map((p) => {
        const [x, y] = at(p.x, p.y);
        const h = (p.kind === "bin" ? p.radius : 0.8 * p.radius) * s;
        if (ft?.dst === p.id)
          return (
            <span
              key={p.id}
              data-avoid
              data-place-label
              data-linked
              className={cn(
                chip,
                "-translate-y-1/2 bg-ink font-medium text-page",
                sides.target === "left" && "-translate-x-full",
              )}
              style={{ left: sides.target === "left" ? x - h - 8 : x + h + 8, top: y }}
            >
              Target: {p.label}
            </span>
          );
        const tone = ft?.src === p.id ? "text-muted" : "text-faint";
        return near(p.x, p.y) ? (
          <span
            key={p.id}
            data-avoid
            data-place-label
            className={cn(chip, "-translate-y-1/2 bg-page", tone)}
            style={{ left: x + h + 8, top: y }}
          >
            {p.label}
          </span>
        ) : (
          <span
            key={p.id}
            data-avoid
            data-place-label
            className={cn(chip, "-translate-x-1/2 bg-page", tone)}
            style={{ left: x, top: y + h + 4 }}
          >
            {p.label}
          </span>
        );
      })}

      {ft
        ? (() => {
            const p = objectAt(ft.object);
            if (!p) return null;
            const [x, y] = at(...p);
            return (
              <span
                data-avoid
                data-linked
                className={cn(
                  chip,
                  "-translate-y-1/2 bg-page font-medium text-ink",
                  sides.object === "left" && "-translate-x-full",
                )}
                style={{ left: sides.object === "left" ? x - 12 : x + 12, top: y }}
              >
                {run.objectLabel(ft.object)}{" "}
                <span className="font-normal text-faint">{kg(v.objects[ft.object]?.mass_kg ?? 0)}</span>
              </span>
            );
          })()
        : null}

      {robots.map(({ r, p }) => {
        if (!p) return null;
        const [x, y] = at(p.x, p.y);
        const on = related.robots.has(r.id);
        const active = on && focus && fState?.phase === "active";
        return (
          <RobotTag
            key={r.id}
            robot={r}
            linked={on}
            quiet={!!focus}
            own={taskOf(r.id)}
            focus={focus}
            progress={active && end ? { now, end: end.t ?? 0 } : undefined}
            onSelect={select}
            className={cn("absolute -translate-x-1/2", !below.has(r.id) && "-translate-y-full")}
            style={{
              left: x,
              top: below.has(r.id) ? y + FOOT_M * s + TAG_GAP : y - FOOT_M * s - TAG_GAP,
            }}
          />
        );
      })}

      <div data-avoid className="absolute bottom-3 left-4 flex items-end gap-2 text-xs text-faint">
        <svg width={s} height={8} aria-hidden="true" className="overflow-visible">
          <path d={`M0.5 0V7.5H${s - 0.5}V0`} fill="none" stroke="var(--ink-faint)" strokeWidth={k} />
        </svg>
        <span className="bg-page leading-none">1 m</span>
      </div>
    </div>
  );
}

import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { kg, seconds } from "@/lib/format";
import {
  awardOf,
  data,
  objectLabel,
  outcomeEvent,
  type Pt,
  placeLabel,
  robotById,
  task,
  taskPhase,
} from "../data";
import stageDark from "../stage-dark.jpg";
import stageLight from "../stage-light.jpg";

const ST = data.stage;
/** A place label moves beside its ring when a robot stands on the ring's near side (image pixels). */
const OCCUPIED_PX = 80;

const num2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pts = (a: Pt[]) => a.map((p) => p.join(",")).join(" ");

/** Shorten a segment by `d` pixels at each end, so it starts and stops clear of the markers. */
function inset(a: Pt, b: Pt, d: number): [Pt, Pt] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const ux = (b[0] - a[0]) / len;
  const uy = (b[1] - a[1]) / len;
  return [
    [a[0] + ux * d, a[1] + uy * d],
    [b[0] - ux * d, b[1] - uy * d],
  ];
}

/** Labels over the scene sit on an opaque backing (plan §5.2). Dimmed ones fade their graphics, never their
 *  text: text stays at ink-faint, which keeps 4.5:1 on every backing. */
const chip = "absolute rounded px-1.5 py-px text-xs whitespace-nowrap";

/** The recorded scene at the playhead, cover-fitted to the stage, with the overlays projected onto it.
 *  `focus` is the linked task: it, its object, its places and its robot stay at full strength. */
export function Stage({
  theme,
  width,
  height,
  focus,
  now,
}: {
  theme: "dark" | "light";
  width: number;
  height: number;
  focus: string;
  now: number;
}) {
  const s = Math.max(width / ST.width, height / ST.height);
  const ox = (width - ST.width * s) / 2;
  const oy = (height - ST.height * s) / 2;
  const at = ([x, y]: Pt): Pt => [x * s + ox, y * s + oy];

  const t = task(focus);
  const winner = awardOf(focus).robot;
  const wn = robotById(winner).n;
  const end = outcomeEvent(focus);
  // planned routes of the other tasks allocated by now and not yet finished; never the future (no leaks)
  const others = Object.values(data.tasks).filter((x) => x.id !== focus && taskPhase(x.id, now) === "active");
  const box = ST.objects[t.object] as Pt;
  const target = ST.places[t.dst] as Pt;
  const onTarget = Math.hypot(box[0] - target[0], box[1] - target[1]) <= 30;
  const ring = (ST.rings[t.dst] ?? []).map(at);
  const occupied = (p: Pt) =>
    Object.values(ST.robots).some((r) => Math.hypot(r[0] - p[0], r[1] - p[1]) < OCCUPIED_PX);
  const marker = (id: string) => `head-${theme}-${width}-${id}`;

  return (
    <section aria-label="Stage" className="relative overflow-hidden bg-page" style={{ width, height }}>
      <img
        src={theme === "dark" ? stageDark : stageLight}
        alt={`The ${data.source.workspace_title} workspace at ${seconds(ST.t)}: ${winner} at ${placeLabel(t.dst)} with ${objectLabel(t.object)}.`}
        className="absolute max-w-none"
        style={{ left: ox, top: oy, width: ST.width * s, height: ST.height * s }}
      />
      <svg aria-hidden="true" width={width} height={height} className="pointer-events-none absolute inset-0">
        <defs>
          {data.robots.map((r) => (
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
        {others.map((x) => {
          const robot = awardOf(x.id).robot;
          const [a, b] = inset(at(ST.places[x.src] as Pt), at(ST.places[x.dst] as Pt), 20);
          return (
            <line
              key={x.id}
              data-route={x.id}
              x1={a[0]}
              y1={a[1]}
              x2={b[0]}
              y2={b[1]}
              stroke={robotColor(robotById(robot).n)}
              strokeWidth={1.5}
              strokeDasharray="7 6"
              opacity={0.3}
              markerEnd={`url(#${marker(robot)})`}
            />
          );
        })}
        {/* the linked task: planned route dashed (start, pickup, target), observed path solid (plan §5.2) */}
        <polyline
          data-route={focus}
          points={pts([ST.starts[winner] as Pt, ST.places[t.src] as Pt, target].map(at))}
          fill="none"
          stroke={robotColor(wn)}
          strokeWidth={1.5}
          strokeDasharray="7 6"
          opacity={0.6}
        />
        <polyline
          data-observed={winner}
          points={pts((ST.trails[winner] ?? []).map(at))}
          fill="none"
          stroke={robotColor(wn)}
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polygon
          points={pts(ring)}
          fill="color-mix(in oklch, var(--ink) 8%, transparent)"
          stroke="var(--ink)"
          strokeWidth={1.5}
          strokeDasharray="5 4"
        />
        {/* on the target, the target ring is enough */}
        {onTarget ? null : (
          <circle
            cx={at(box)[0]}
            cy={at(box)[1]}
            r={Math.max(12, 22 * s)}
            fill="none"
            stroke="var(--ink)"
            strokeWidth={1.5}
          />
        )}
      </svg>

      {Object.entries(ST.places).map(([name, p]) => {
        if (name === t.dst) {
          const lx = Math.min(...ring.map((v) => v[0]));
          return (
            <span
              key={name}
              data-avoid
              data-linked
              className={cn(chip, "-translate-x-full -translate-y-1/2 bg-ink font-medium text-page")}
              style={{ left: lx - 8, top: at(p)[1] }}
            >
              Target: {placeLabel(name)}
            </span>
          );
        }
        const tone = name === t.src ? "text-muted" : "text-faint";
        if (occupied(p)) {
          const rx = Math.max(...(ST.rings[name] ?? [p]).map((v) => at(v)[0]));
          return (
            <span
              key={name}
              data-avoid
              className={cn(chip, "-translate-y-1/2 bg-page", tone)}
              style={{ left: rx + 8, top: at(p)[1] }}
            >
              {placeLabel(name)}
            </span>
          );
        }
        return (
          <span
            key={name}
            data-avoid
            className={cn(chip, "-translate-x-1/2 bg-page", tone)}
            style={{ left: at(p)[0], top: at(p)[1] + 16 }}
          >
            {placeLabel(name)}
          </span>
        );
      })}

      <span
        data-avoid
        data-linked
        className={cn(chip, "-translate-y-1/2 bg-page font-medium text-ink")}
        style={{ left: at(box)[0] + Math.max(14, 26 * s), top: at(box)[1] }}
      >
        {objectLabel(t.object)}{" "}
        <span className="font-normal text-faint">{kg(data.objects[t.object]?.mass_kg ?? 0)}</span>
      </span>

      {data.robots.map((r) => {
        const p = ST.robot_labels[r.id];
        if (!p) return null;
        const on = r.id === winner;
        const [x, y] = at(p);
        return (
          <span
            key={r.id}
            data-avoid
            data-linked={on || undefined}
            className={cn(
              "absolute flex -translate-x-1/2 -translate-y-full items-center gap-1.5 rounded-md border bg-panel px-2 py-[3px] text-xs whitespace-nowrap",
              on ? "text-ink" : "border-hair text-faint",
            )}
            style={{ left: x, top: y, borderColor: on ? robotColor(r.n) : undefined }}
          >
            <span className={on ? undefined : "opacity-45"}>
              <RobotShape n={r.n} size={10} />
            </span>
            <b className="text-sm font-semibold" style={{ color: on ? robotColor(r.n) : undefined }}>
              {r.id}
            </b>
            <span className={on ? "text-muted" : undefined}>{r.arm.split(" + ")[0]}</span>
            {on && end ? (
              <span className="border-l border-rule pl-2 font-medium tnum">
                On {focus}, {num2.format(now)} of {seconds(end.t)}
              </span>
            ) : null}
          </span>
        );
      })}

      <div
        data-avoid
        className="absolute top-3.5 left-4 rounded-md bg-panel px-2 py-1 text-xs text-muted tnum"
      >
        Scene at {seconds(ST.t)}
      </div>
    </section>
  );
}

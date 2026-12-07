import { useLayoutEffect, useRef, useState } from "react";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { seconds } from "@/lib/format";
import { awardOf, data, type Pt, robotById, task } from "../data";
import stageDark from "../stage-dark.jpg";
import stageLight from "../stage-light.jpg";

const ST = data.stage;
const MODEL: Record<string, string> = { vx300s: "ViperX 300 S", ur5e: "UR5e", gen3: "Kinova Gen3" };

/** The CSS object-fit: cover transform, so HTML labels land on the projected pixels of the still. */
function useCover() {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ s: 1, ox: 0, oy: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const { width: cw, height: ch } = el.getBoundingClientRect();
      const s = Math.max(cw / ST.width, ch / ST.height);
      setBox({ s, ox: (cw - ST.width * s) / 2, oy: (ch - ST.height * s) / 2 });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, at: ([x, y]: Pt) => ({ left: x * box.s + box.ox, top: y * box.s + box.oy }) };
}

/** Shorten a segment by `d` image pixels at each end, so it starts and stops clear of the markers. */
function inset(a: Pt, b: Pt, d: number): [Pt, Pt] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const ux = (b[0] - a[0]) / len;
  const uy = (b[1] - a[1]) / len;
  return [
    [a[0] + ux * d, a[1] + uy * d],
    [b[0] - ux * d, b[1] - uy * d],
  ];
}

export function Stage({
  theme,
  selected,
  cursor,
}: {
  theme: "dark" | "light";
  selected: string;
  cursor: number;
}) {
  const { ref, at } = useCover();
  const sel = task(selected);
  const winner = awardOf(selected).robot;
  const routes = data.rounds.flatMap((r) => Object.entries(r.assignment).map(([t, robot]) => ({ t, robot })));
  const ring = ST.rings[sel.dst] ?? [];
  return (
    <section aria-label="Stage" ref={ref} className="relative min-w-0 flex-1 overflow-hidden bg-page">
      <img
        src={theme === "dark" ? stageDark : stageLight}
        alt={`The ${data.source.workspace_title} workspace at ${seconds(cursor)}: three mobile manipulators in front of three pickups and three stations.`}
        className="absolute inset-0 size-full object-cover"
      />
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${ST.width} ${ST.height}`}
        preserveAspectRatio="xMidYMid slice"
        className="pointer-events-none absolute inset-0 size-full"
      >
        <defs>
          {data.robots.map((r) => (
            <marker
              key={r.id}
              id={`head-${r.id}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="4"
              markerHeight="4"
              orient="auto"
            >
              <path d="M0,0L10,5L0,10z" fill={robotColor(r.n)} />
            </marker>
          ))}
        </defs>
        {/* planned routes, dashed: the selected task at full strength, the others quiet */}
        {routes.map(({ t, robot }) => {
          const tk = task(t);
          const from = ST.places[tk.src];
          const to = ST.places[tk.dst];
          if (!from || !to) return null;
          const [a, b] = inset(from, to, 34);
          const on = t === selected;
          return (
            <line
              key={t}
              x1={a[0]}
              y1={a[1]}
              x2={b[0]}
              y2={b[1]}
              stroke={robotColor(robotById(robot).n)}
              strokeWidth={on ? 3 : 2}
              strokeDasharray={on ? "9 7" : "6 6"}
              strokeLinecap="round"
              opacity={on ? 1 : 0.55}
              markerEnd={`url(#head-${robot})`}
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
        {/* the winner's approach to the pickup, dotted */}
        {(() => {
          const r = ST.robots[winner];
          const p = ST.places[sel.src];
          if (!r || !p) return null;
          const [a, b] = inset(r, p, 70);
          return (
            <line
              x1={a[0]}
              y1={a[1]}
              x2={b[0]}
              y2={b[1]}
              stroke={robotColor(robotById(winner).n)}
              strokeWidth={2}
              strokeDasharray="1 6"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          );
        })()}
        {/* the target, as a dashed ring on the floor */}
        <polygon
          points={ring.map((p) => p.join(",")).join(" ")}
          fill="none"
          stroke="var(--ink)"
          strokeWidth={1.5}
          strokeDasharray="5 4"
          vectorEffect="non-scaling-stroke"
        />
      </svg>

      {/* labels: opaque backing over the scene (plan §5.2) */}
      {Object.entries(ST.places).map(([name, p]) => {
        const target = name === sel.dst;
        return (
          <span
            key={name}
            style={at([p[0], p[1] + 34])}
            className={cn(
              "absolute -translate-x-1/2 rounded px-1.5 py-px text-xs whitespace-nowrap",
              target ? "bg-ink font-medium text-page" : "bg-page/85 text-muted",
            )}
          >
            {target ? `Target: ${data.places[name]?.label}` : data.places[name]?.label}
          </span>
        );
      })}
      {Object.entries(ST.objects).map(([name, p]) => {
        const on = name === sel.object;
        return (
          <span
            key={name}
            style={at([p[0], p[1] - 26])}
            className={cn(
              "absolute -translate-x-1/2 -translate-y-full rounded-md border px-1.5 py-0.5 text-xs whitespace-nowrap",
              on ? "border-ink bg-panel font-medium text-ink" : "border-rule bg-panel text-muted",
            )}
          >
            {data.objects[name]?.label}
            {on ? <span className="text-muted"> {data.objects[name]?.mass_kg} kg</span> : null}
          </span>
        );
      })}
      {data.robots.map((r) => {
        const p = ST.robot_labels[r.id];
        if (!p) return null;
        const on = r.id === winner;
        return (
          <span
            key={r.id}
            style={at(p)}
            className={cn(
              "absolute flex -translate-x-1/2 -translate-y-full items-center gap-1.5 rounded-md border bg-panel px-2 py-1 text-sm whitespace-nowrap",
              on ? "border-ink" : "border-rule",
            )}
          >
            <RobotShape n={r.n} size={11} />
            <span className="font-semibold" style={{ color: robotColor(r.n) }}>
              {r.id}
            </span>
            <span className="text-muted">{MODEL[r.profile] ?? r.profile}</span>
            {on ? <span className="ml-1 border-l border-rule pl-2 font-medium">Won {selected}</span> : null}
          </span>
        );
      })}

      {/* stage controls and key */}
      <div className="absolute top-3 left-3 rounded-md bg-panel px-2 py-1 text-xs text-muted tnum">
        Scene at {seconds(cursor)}
      </div>
      <fieldset className="absolute top-3 right-3 flex rounded-md border border-rule bg-panel p-0.5 text-xs">
        <legend className="sr-only">Stage view</legend>
        <button
          type="button"
          aria-pressed="true"
          className="h-6 rounded px-2.5 font-medium bg-raised text-ink"
        >
          3D
        </button>
        <button type="button" aria-pressed="false" className="h-6 rounded px-2.5 text-muted hover:text-ink">
          Plan
        </button>
      </fieldset>
      <div className="absolute bottom-3 left-3 flex items-center gap-4 rounded-md bg-panel px-2.5 py-1.5 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          <svg width="22" height="6" aria-hidden="true">
            <line x1="1" y1="3" x2="21" y2="3" stroke="currentColor" strokeWidth="2" strokeDasharray="5 3" />
          </svg>
          Planned route
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width="22" height="6" aria-hidden="true">
            <line
              x1="1"
              y1="3"
              x2="21"
              y2="3"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray="0.5 4"
            />
          </svg>
          Approach
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width="14" height="10" aria-hidden="true">
            <ellipse cx="7" cy="5" rx="6" ry="4" fill="none" stroke="currentColor" strokeDasharray="2.5 2" />
          </svg>
          Target
        </span>
      </div>
    </section>
  );
}

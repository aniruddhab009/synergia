import { useLayoutEffect, useRef, useState } from "react";
import { robotColor, SHAPES } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { useStroke } from "@/lib/present";
import { type Layout, projector, robotN, round, spread } from "./setupDraft";

// The workspace from above, for the set-up screen (plan §7.1): a card's thumbnail, and the plan an object is
// moved on (select it, then choose a free place). Pads at their real size, as on the mission plan; objects and
// docks as markers. Colour belongs to the robots: places and objects are ink.

const CIRCLE = SHAPES[1] as { path: string };

function Dock({ x, y, n, size }: { x: number; y: number; n: number; size: number }) {
  return (
    <path
      d={(SHAPES[n] ?? CIRCLE).path}
      transform={`translate(${x - size / 2} ${y - size / 2}) scale(${size / 12})`}
      fill={robotColor(n)}
    />
  );
}

/** A workspace card's picture: its places, the objects on them and where its team docks. Decorative: the card
 *  says the same in words. */
export function PlanThumb({ layout, width, height }: { layout: Layout; width: number; height: number }) {
  const { s, at } = projector(layout, width, height, 0.3);
  const on = new Map<string, number>();
  for (const o of layout.objects) on.set(o.at, (on.get(o.at) ?? 0) + 1);
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} className="block h-auto w-full">
      {layout.places.map((p) => {
        const [x, y] = at(p.x, p.y);
        const h = Math.max(6, 0.8 * p.radius * s);
        return p.kind === "bin" ? (
          <circle
            key={p.id}
            cx={x}
            cy={y}
            r={Math.max(8, p.radius * s)}
            fill="var(--surface-raised)"
            stroke="var(--line-rule)"
          />
        ) : (
          <rect
            key={p.id}
            x={x - h}
            y={y - h}
            width={2 * h}
            height={2 * h}
            rx={1}
            fill="var(--surface-raised)"
            stroke="var(--line-rule)"
          />
        );
      })}
      {layout.places.flatMap((p) => {
        const n = on.get(p.id) ?? 0;
        const [x, y] = at(p.x, p.y);
        return spread(n, 5).map(([dx, dy], i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: identical markers; only how many there are matters
          <circle key={`${p.id}-${i}`} cx={x + dx} cy={y + dy} r={2.25} fill="var(--ink-muted)" />
        ));
      })}
      {layout.robots.map((r, i) => {
        const [x, y] = at(r.x, r.y);
        return <Dock key={r.id} x={x} y={y} n={i + 1} size={8} />;
      })}
    </svg>
  );
}

export interface PlanObject {
  id: string;
  label: string;
  kind: string;
  at: string;
}

/** The plan objects are moved on. With an object selected, the places it can go to are outlined and become
 *  buttons; choosing one moves it. Esc, or a click on the floor, puts the object down where it was. */
export function SetupPlan({
  layout,
  objects,
  selected,
  busy,
  height = 300,
  onSelect,
  onMove,
}: {
  layout: Layout;
  objects: PlanObject[];
  selected: string | null;
  busy: boolean;
  height?: number;
  onSelect(id: string | null): void;
  onMove(id: string, place: string): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const k = useStroke();
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setWidth(Math.floor(e.contentRect.width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { s, at } = projector(layout, width, height);
  const sel = objects.find((o) => o.id === selected) ?? null;
  const held = new Map<string, PlanObject[]>();
  for (const o of objects) held.set(o.at, [...(held.get(o.at) ?? []), o]);
  const targets = new Set(sel ? layout.places.filter((p) => p.id !== sel.at && p.free).map((p) => p.id) : []);
  const label = (id: string) => layout.places.find((p) => p.id === id)?.label ?? id;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a click on the floor only clears the selection; Esc does the same from the keyboard
    // biome-ignore lint/a11y/useKeyWithClickEvents: as above
    <div
      ref={box}
      className="relative overflow-hidden rounded-[8px] border border-hair bg-page"
      style={{ height }}
      onClick={(e) => {
        if (e.target === e.currentTarget || (e.target as Element).tagName === "svg") onSelect(null);
      }}
    >
      <svg aria-hidden="true" width={width} height={height} className="absolute inset-0">
        {layout.places.map((p) => {
          const [x, y] = at(p.x, p.y);
          const h = Math.max(11, 0.8 * p.radius * s);
          const target = targets.has(p.id);
          const common = {
            fill: target
              ? "color-mix(in oklch, var(--ink) 8%, var(--surface-panel))"
              : "var(--surface-panel)",
            stroke: target ? "var(--ink)" : "var(--line-rule)",
            strokeWidth: (target ? 1.5 : 1) * k,
            strokeDasharray: target ? "4 3" : undefined,
          };
          return p.kind === "bin" ? (
            <circle key={p.id} cx={x} cy={y} r={Math.max(16, p.radius * s)} {...common} />
          ) : (
            <rect key={p.id} x={x - h} y={y - h} width={2 * h} height={2 * h} rx={2} {...common} />
          );
        })}
        {layout.robots.map((r) => {
          const [x, y] = at(r.x, r.y);
          return <Dock key={r.id} x={x} y={y} n={robotN(layout.robots, r.id)} size={14} />;
        })}
      </svg>

      {/* place names under their pads, and the robots' ids beside their docks */}
      {layout.places.map((p) => {
        const [x, y] = at(p.x, p.y);
        const r = p.kind === "bin" ? Math.max(16, p.radius * s) : Math.max(11, 0.8 * p.radius * s);
        return (
          <span
            key={p.id}
            className={cn(
              "pointer-events-none absolute -translate-x-1/2 text-2xs whitespace-nowrap",
              targets.has(p.id) ? "font-medium text-ink" : "text-faint",
            )}
            style={{ left: x, top: y + r + 3 }}
          >
            {p.label}
          </span>
        );
      })}
      {layout.robots.map((r) => {
        const [x, y] = at(r.x, r.y);
        const n = robotN(layout.robots, r.id);
        return (
          <span
            key={r.id}
            className="pointer-events-none absolute -translate-y-1/2 text-2xs font-semibold"
            style={{ left: x + 11, top: y, color: robotColor(n) }}
          >
            {r.id}
          </span>
        );
      })}

      {/* where the selected object can go: each free place is a button */}
      {sel
        ? layout.places
            .filter((p) => targets.has(p.id))
            .map((p) => {
              const [x, y] = at(p.x, p.y);
              const r = Math.max(16, (p.kind === "bin" ? 1 : 0.8) * p.radius * s);
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={busy}
                  data-target={p.id}
                  aria-label={`Move ${sel.label} to ${p.label}`}
                  onClick={() => onMove(sel.id, p.id)}
                  className="absolute rounded-[6px] outline-offset-2 hover:bg-[color-mix(in_oklch,var(--ink)_10%,transparent)]"
                  style={{ left: x - r, top: y - r, width: 2 * r, height: 2 * r }}
                />
              );
            })
        : null}

      {/* the objects: each a button that picks it up */}
      {[...held].flatMap(([place, os]) => {
        const p = layout.places.find((q) => q.id === place);
        if (!p) return [];
        const [cx, cy] = at(p.x, p.y);
        const offs = spread(os.length, 18);
        return os.map((o, i) => {
          const [dx, dy] = offs[i] ?? [0, 0];
          const on = o.id === selected;
          return (
            <button
              key={o.id}
              type="button"
              data-object={o.id}
              aria-pressed={on}
              disabled={busy}
              aria-label={`${o.label}, on ${label(o.at)}`}
              title={on ? `${o.label}: choose a free place, or press Esc` : `Move ${o.label}`}
              onClick={() => onSelect(on ? null : o.id)}
              className="absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full"
              style={{ left: cx + dx, top: cy + dy }}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "block size-3 transition-transform duration-[120ms]",
                  round(o.kind) ? "rounded-full" : "rounded-[2px]",
                  on ? "scale-125 bg-ink ring-2 ring-ink ring-offset-2 ring-offset-page" : "bg-muted",
                )}
              />
            </button>
          );
        });
      })}

      <p aria-live="polite" className="sr-only">
        {sel
          ? `${sel.label} selected. ${targets.size ? `Choose one of ${targets.size} free places, or press Esc.` : "There is no free place to move it to."}`
          : ""}
      </p>
    </div>
  );
}

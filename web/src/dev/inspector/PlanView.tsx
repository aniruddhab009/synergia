import { robotColor } from "@/components/RobotMark";
import { seconds } from "@/lib/format";
import { awardOf, data, robotById, task } from "../data";

// Top-down 2D plan (plan §7.9): places, objects and robots, planned routes dashed, observed positions solid.
// Phase 2 drives it from the pose buffer; the mock shows the recorded start positions at the cursor (0.00 s).
const W = 632;
const H = 486;
const S = 118; // px per metre
const X0 = W / 2;
const Y0 = H / 2 + 0.8 * S; // world y = 0.8 sits at the vertical centre
const px = (x: number) => X0 + x * S;
const py = (y: number) => Y0 - y * S;

const SHAPES: Record<number, string> = {
  1: "M0,-7a7,7 0 1,1 0,14a7,7 0 1,1 0,-14z",
  2: "M0,-8L8,6H-8z",
  3: "M-6.5,-6.5h13v13h-13z",
  4: "M0,-8.5L8.5,0L0,8.5L-8.5,0z",
  5: "M0,-8L7.6,-2.5L4.7,6.5H-4.7L-7.6,-2.5z",
  6: "M-2.5,-8h5v5.5h5.5v5h-5.5v5.5h-5v-5.5h-5.5v-5h5.5z",
};

function ObjectGlyph({ kind, x, y, ghost = false }: { kind: string; x: number; y: number; ghost?: boolean }) {
  const common = ghost
    ? { fill: "none", stroke: "var(--ink)", strokeWidth: 1.5, strokeDasharray: "3 3" }
    : { fill: "var(--ink-muted)", stroke: "var(--surface-page)", strokeWidth: 1.5 };
  if (kind === "cylinder") return <circle cx={x} cy={y} r={9} {...common} />;
  const r = kind === "block" ? 6 : 10;
  return <rect x={x - r} y={y - r} width={2 * r} height={2 * r} rx={2} {...common} />;
}

export function PlanView({ selected, cursor }: { selected: string; cursor: number }) {
  const sel = task(selected);
  const selAward = awardOf(selected);
  const routes = data.rounds.flatMap((r) => Object.entries(r.assignment).map(([t, robot]) => ({ t, robot })));
  return (
    <section aria-label="Plan view" className="relative flex min-w-0 flex-1 flex-col bg-page p-4">
      {/* REPLAY adds a thin frame around the stage (plan §5.3) */}
      <div className="pointer-events-none absolute inset-2 rounded-[var(--radius-panel)] border border-rule" />
      <div className="relative flex items-baseline justify-between px-1">
        <h2 className="text-sm font-medium">Plan view</h2>
        <span className="text-xs text-faint tnum">Positions at {seconds(cursor)}</span>
      </div>
      <svg
        role="img"
        aria-label={`Top-down plan. ${sel.title}, awarded to ${selAward.robot}, is highlighted; other routes are dimmed.`}
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        className="relative mx-auto mt-1"
      >
        <defs>
          {data.robots.map((r) => (
            <marker
              key={r.id}
              id={`arrow-${r.id}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0,0L10,5L0,10z" fill={robotColor(r.n)} />
            </marker>
          ))}
        </defs>

        {/* places */}
        {Object.entries(data.places).map(([name, p]) => (
          <g key={name}>
            <rect
              x={px(p.x) - 24}
              y={py(p.y) - 24}
              width={48}
              height={48}
              rx={6}
              fill="var(--surface-panel)"
              stroke="var(--line-rule)"
            />
            <text x={px(p.x)} y={py(p.y) + 40} textAnchor="middle" fontSize={12} fill="var(--ink-muted)">
              {p.label}
            </text>
          </g>
        ))}

        {/* planned routes, dashed; the selected task's route is full strength, the rest dim to 40% */}
        {routes.map(({ t, robot }) => {
          const tk = task(t);
          const a = data.places[tk.src];
          const b = data.places[tk.dst];
          const r = robotById(robot);
          if (!a || !b) return null;
          const on = t === selected;
          const dx = px(b.x) - px(a.x);
          const dy = py(b.y) - py(a.y);
          const len = Math.hypot(dx, dy);
          const ux = dx / len;
          const uy = dy / len;
          return (
            <g key={t} opacity={on ? 1 : 0.4}>
              {on ? (
                <line
                  x1={px(r.x)}
                  y1={py(r.y) - 12}
                  x2={px(a.x)}
                  y2={py(a.y) + 26}
                  stroke={robotColor(r.n)}
                  strokeWidth={1.5}
                  strokeDasharray="2 4"
                />
              ) : null}
              <line
                x1={px(a.x) + ux * 28}
                y1={py(a.y) + uy * 28}
                x2={px(b.x) - ux * 28}
                y2={py(b.y) - uy * 28}
                stroke={robotColor(r.n)}
                strokeWidth={on ? 3 : 2}
                strokeDasharray="7 5"
                markerEnd={`url(#arrow-${r.id})`}
              />
              <text
                x={px((a.x + b.x) / 2) + (uy === 0 ? 0 : 10)}
                y={py((a.y + b.y) / 2) + (uy === 0 ? -9 : 4)}
                fontSize={12}
                fontWeight={on ? 600 : 400}
                fill={robotColor(r.n)}
              >
                {t}
              </text>
            </g>
          );
        })}

        {/* the selected task's target, as a dashed ghost */}
        {(() => {
          const d = data.places[sel.dst];
          const o = data.objects[sel.object];
          return d && o ? <ObjectGlyph kind={o.kind} x={px(d.x)} y={py(d.y)} ghost /> : null;
        })()}

        {/* objects at their recorded positions, solid */}
        {Object.entries(data.objects).map(([name, o]) => {
          const p = data.places[o.start];
          if (!p) return null;
          const on = name === sel.object;
          return (
            <g key={name}>
              <ObjectGlyph kind={o.kind} x={px(p.x)} y={py(p.y)} />
              {on ? (
                <rect
                  x={px(p.x) - 16}
                  y={py(p.y) - 16}
                  width={32}
                  height={32}
                  rx={6}
                  fill="none"
                  stroke="var(--ring)"
                  strokeWidth={2}
                />
              ) : null}
              <rect
                x={px(p.x) - o.label.length * 3.6 - 4}
                y={py(p.y) - 42}
                width={o.label.length * 7.2 + 8}
                height={16}
                rx={3}
                fill="var(--surface-page)"
              />
              <text
                x={px(p.x)}
                y={py(p.y) - 30}
                textAnchor="middle"
                fontSize={12}
                fill={on ? "var(--ink)" : "var(--ink-muted)"}
                fontWeight={on ? 600 : 400}
              >
                {o.label}
              </text>
            </g>
          );
        })}

        {/* robots: identity triplet (shape + colour + ID) on an opaque label backing */}
        {data.robots.map((r) => {
          const on = r.id === selAward.robot;
          return (
            <g key={r.id} transform={`translate(${px(r.x)},${py(r.y)})`} opacity={on ? 1 : 0.4}>
              <path d={SHAPES[r.n]} fill={robotColor(r.n)} transform="scale(1.3)" />
              <rect x={-44} y={16} width={88} height={34} rx={6} fill="var(--surface-panel)" />
              <text y={31} textAnchor="middle" fontSize={13} fontWeight={600} fill={robotColor(r.n)}>
                {r.id}
              </text>
              <text y={45} textAnchor="middle" fontSize={12} fill="var(--ink-muted)">
                {r.profile}
              </text>
            </g>
          );
        })}

        {/* scale bar */}
        <g transform="translate(16,24)">
          <line x1={0} x2={S} y1={0} y2={0} stroke="var(--ink-faint)" strokeWidth={1.5} />
          <line x1={0} x2={0} y1={-4} y2={4} stroke="var(--ink-faint)" strokeWidth={1.5} />
          <line x1={S} x2={S} y1={-4} y2={4} stroke="var(--ink-faint)" strokeWidth={1.5} />
          <text x={S / 2} y={-7} textAnchor="middle" fontSize={12} fill="var(--ink-faint)">
            1 m
          </text>
        </g>
      </svg>
      <div className="relative flex items-center gap-5 px-1 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          <svg width="26" height="6" aria-hidden="true">
            <line x1="0" y1="3" x2="26" y2="3" stroke="currentColor" strokeWidth="2" strokeDasharray="6 4" />
          </svg>
          Planned
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width="26" height="6" aria-hidden="true">
            <line x1="0" y1="3" x2="26" y2="3" stroke="currentColor" strokeWidth="2" />
          </svg>
          Observed
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width="14" height="14" aria-hidden="true">
            <rect
              x="1"
              y="1"
              width="12"
              height="12"
              rx="2"
              fill="none"
              stroke="currentColor"
              strokeDasharray="3 2"
            />
          </svg>
          Target
        </span>
        <span className="ml-auto">
          Routes are drawn place to place; Phase 2 replaces them with the planner's paths.
        </span>
      </div>
    </section>
  );
}

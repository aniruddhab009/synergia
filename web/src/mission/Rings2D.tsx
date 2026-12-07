import { useEffect, useMemo, useState } from "react";
import { robotColor } from "@/components/RobotMark";
import { dashOf, reducedMotion, ringAt, ringEnd } from "./rings";
import { useMission, useRun } from "./store";

type P = [number, number];

/** How far a message ring spreads past the sender's footprint, in metres. */
const SPREAD_M = 0.9;
/** A commit's ring keeps this far outside its signers, in metres. */
const MARGIN_M = 0.3;

/** The broadcast rings on the plan from above (plan §5.4): drawn in the plan's SVG, in pixels. `centre` is a
 *  robot's position on screen at a time (a ring stays where its message was sent, at the record's time, while
 *  the robot drives on), `foot` its footprint's radius and `meter` the scale. */
export function Rings2D({
  centre,
  foot,
  meter,
  k,
}: {
  centre: (robot: string, t: number) => P | null;
  foot: number;
  meter: number;
  k: number;
}) {
  const run = useRun();
  const rings = useMission((s) => s.rings);
  const reduced = useMemo(reducedMotion, []);
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!rings.length) return;
    const end = Math.max(...rings.map(ringEnd));
    let id = requestAnimationFrame(function frame(t) {
      setNow(t);
      if (t < end) id = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(id);
  }, [rings]);

  return (
    <g data-rings="" fill="none" strokeLinecap="round">
      {rings.map((r) => {
        const st = ringAt(r, now, reduced);
        if (!st) return null;
        if (r.kind === "commit") {
          const ps = r.robots.map((id) => centre(id, r.t)).filter((p): p is P => p !== null);
          if (!ps.length) return null;
          const cx = ps.reduce((a, p) => a + p[0], 0) / ps.length;
          const cy = ps.reduce((a, p) => a + p[1], 0) / ps.length;
          const R = Math.max(...ps.map(([x, y]) => Math.hypot(x - cx, y - cy))) + foot + MARGIN_M * meter;
          return (
            <circle
              key={r.id}
              data-ring="COMMIT"
              cx={cx}
              cy={cy}
              r={R * st.grow}
              stroke="var(--ink)"
              strokeWidth={2.5 * k}
              opacity={st.alpha}
            />
          );
        }
        const sender = r.robots[0] ?? "";
        const c = centre(sender, r.t);
        if (!c) return null;
        const w = 2 * k;
        return (
          <circle
            key={r.id}
            data-ring={r.type}
            cx={c[0]}
            cy={c[1]}
            r={foot + st.grow * SPREAD_M * meter}
            stroke={robotColor(run.n(sender))}
            strokeWidth={w}
            strokeDasharray={dashOf(r.type)
              ?.map((d) => d * w)
              .join(" ")}
            opacity={st.alpha}
          />
        );
      })}
    </g>
  );
}

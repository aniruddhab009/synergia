import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { seconds } from "@/lib/format";
import { useStroke } from "@/lib/present";
import { burstAt } from "@/replay/bursts";
import { dashOf, ringEnd } from "./rings";
import { useMission, useRun } from "./store";

/** A message type's ring, as a short sample line (its dash pattern is the type's mark on the stage). */
function DashSample({ type }: { type: string }) {
  const k = useStroke();
  const w = 2 * k;
  return (
    <svg aria-hidden="true" width={22 * k} height={8 * k} className="shrink-0">
      <line
        x1={w}
        x2={22 * k - w}
        y1={4 * k}
        y2={4 * k}
        stroke="var(--ink-muted)"
        strokeWidth={w}
        strokeLinecap="round"
        strokeDasharray={dashOf(type)
          ?.map((d) => d * w)
          .join(" ")}
      />
    </svg>
  );
}

/** The messages of the instant beside the broadcast rings, counted (plan §5.4, C6: visible per-instant numerals
 *  belong to the bidding stage, next to the rings). Shown while the playhead rests on an instant with messages,
 *  or while a burst's rings are in flight; counts never include a record after the cursor, so stepping through
 *  a burst counts up and its last record shows the instant's full counts, equal to the records'. Bidding only
 *  by default: an instant of status reports alone shows with the "all" ring setting. */
export function RingBadge({ className }: { className?: string }) {
  const run = useRun();
  const t = useMission((s) => s.t);
  const seq = useMission((s) => s.seq);
  const rings = useMission((s) => s.rings);
  const mode = useMission((s) => s.ringMode);
  const msgs = useMemo(() => run.messages(), [run]);
  // wake when the last ring lands, to let the badge go with it
  const end = rings.length ? Math.max(...rings.map(ringEnd)) : 0;
  const [, wake] = useState(0);
  useEffect(() => {
    const ms = end - performance.now();
    if (ms <= 0) return;
    const id = window.setTimeout(() => wake((n) => n + 1), ms + 20);
    return () => window.clearTimeout(id);
  }, [end]);

  if (run.legacy) return null;
  const flying = end > performance.now() ? rings.at(-1) : undefined;
  const b = burstAt(msgs, t, seq) ?? (flying ? burstAt(msgs, flying.t, seq) : null);
  if (!b) return null;
  if (mode === "bidding" && Object.keys(b.byType).every((k) => k === "STATUS")) return null;
  return (
    <div
      data-avoid
      data-instant={b.key}
      className={cn(
        "flex items-center gap-4 rounded-[8px] border border-rule bg-panel px-3 py-1.5 text-xs whitespace-nowrap",
        className,
      )}
    >
      <span className="text-muted tnum">
        <span className="font-medium text-ink">{b.n}</span> message{b.n === 1 ? "" : "s"} at {seconds(b.t)}
      </span>
      {Object.entries(b.byType).map(([type, n]) => (
        <span key={type} data-type={type} className="inline-flex items-center gap-1.5">
          <DashSample type={type} />
          <span className="text-muted">{type}</span>
          <span data-n className="font-medium text-ink tnum">
            {n}
          </span>
        </span>
      ))}
    </div>
  );
}

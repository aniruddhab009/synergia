import { WifiOff } from "lucide-react";
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { cn } from "@/lib/cn";
import type { LiveSource } from "./source";

/** Re-render every `ms` (for "3 s ago" and the stream's health, which no event announces). */
function useNow(ms: number) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** The mode chip of a live page (§5.3): "Live" while connected, "Reconnecting" while not. Words and dot
 *  together, never colour alone. */
export function LiveBadge({ source }: { source: LiveSource }) {
  const conn = useStore(source.store, (s) => s.conn);
  useNow(1000);
  const open = conn === "open";
  const rtt = source.clock.rtt;
  const lat = source.latencyMs;
  const detail = open
    ? [
        "Connected to the live session",
        rtt !== null ? `round trip ${rtt.toFixed(1)} ms` : null,
        lat !== null ? `last pose ${Math.max(0, lat).toFixed(1)} ms after it was taken` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "The connection to the server dropped; reconnecting";
  return (
    <span
      data-live={open ? "open" : "down"}
      title={detail}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-[5px] border border-rule px-1.5 py-px text-2xs font-semibold tracking-[0.06em] text-ink uppercase"
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", open ? "bg-ok" : "bg-cancelled")} />
      {open ? "Live" : "Reconnecting"}
    </span>
  );
}

const STALL_MS = 1500;

/** "4 s", whole seconds: a wait, not a measurement. */
const ago = (ms: number) => `${Math.max(1, Math.floor(ms / 1000))} s`;

/** Over the stage, only when something is wrong: the connection is down (the scene holds its last pose), or
 *  nothing has arrived for a while during a mission (a planning step or a demo pause also does this). */
export function StreamBanner({ source, running }: { source: LiveSource; running: boolean }) {
  const conn = useStore(source.store, (s) => s.conn);
  const downSince = useStore(source.store, (s) => s.downSince);
  const now = useNow(250);
  const last = Math.max(source.lastFrameAt ?? 0, source.lastRecordAt ?? 0);
  if (conn !== "open" && downSince !== null) {
    return (
      <div
        role="status"
        className="absolute bottom-4 left-1/2 z-[2] flex -translate-x-1/2 items-center gap-2.5 rounded-[8px] border border-rule bg-raised px-3.5 py-2 text-sm whitespace-nowrap"
      >
        <WifiOff size={15} aria-hidden="true" className="text-muted" />
        <span>
          Connection lost <span aria-hidden="true">{ago(now - downSince)} ago</span>. Reconnecting…
          <span className="ml-2 text-muted">The stage holds the last pose it received.</span>
        </span>
      </div>
    );
  }
  if (running && last > 0 && now - last > STALL_MS) {
    return (
      <div
        role="status"
        className="absolute bottom-4 left-1/2 z-[2] -translate-x-1/2 rounded-[8px] border border-rule bg-raised px-3 py-1.5 text-xs text-muted"
      >
        Nothing new from the simulation <span aria-hidden="true">for {ago(now - last)}</span>: the robots wait
        while a step is decided.
      </div>
    );
  }
  return null;
}

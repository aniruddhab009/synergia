import { useEffect, useRef } from "react";
import { instantKey } from "@/replay/bursts";
import type { LogRecord } from "@/replay/log";
import { type MissionState, useMissionStore, useRun } from "./store";

// Message broadcast rings (plan §5.4). The bus is a synchronous broadcast with no per-receiver timing, so a
// message is one ring expanding from its sender, never an arc to each receiver. A COMMIT is one paper-white ring
// that closes around the signers, then fades (C5). Rings are transient: nothing of them stays at rest.
//
// A burst's messages share one `t`, so rings are started by the cursor's seq crossing records, not by time.
// They follow each other in seq order a short beat apart, which shows the order of decisions without implying
// a delivery time. Colour is the sender's (as in the Messages view): colour belongs to robots and outcomes,
// so the type is in the dash pattern and in words, in the count badge.

export interface Ring {
  id: number;
  kind: "message" | "commit";
  /** the message type, or COMMIT */
  type: string;
  /** the sender of a message; the signers of a commit */
  robots: string[];
  seq: number;
  t: number;
  /** when it starts, on the performance.now() clock (ms) */
  at: number;
}

export const RING_MS = 900;
export const COMMIT_MS = 1200;
/** the beat between the rings of one burst, in seq order */
const STAGGER_MS = 110;
/** the lock-in waits this much longer after the endorsements */
const COMMIT_PAUSE_MS = 160;
const MAX_RINGS = 24;
/** a play tick or a live update that crosses messages further apart than this skips their rings */
const SPAN_S = 1;

export const ringEnd = (r: Ring) => r.at + (r.kind === "commit" ? COMMIT_MS : RING_MS);

/** A message type's dash pattern, in units of the stroke width: the type is told by shape and word, never by
 *  colour. A request is solid, bid sets dashed, endorsements dotted, status reports dash-dot. */
export function dashOf(type: string): number[] | null {
  switch (type) {
    case "REQUEST":
    case "COMMIT":
      return null;
    case "BID_SET":
      return [3.5, 2.5];
    case "ENDORSE":
      return [0.01, 2.5];
    case "STATUS":
      return [6, 2, 0.01, 2];
    default:
      return [2, 2];
  }
}

const backOut = (x: number, c = 1.3) => 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2;

/** A ring at `now`: `grow` is 0 at the sender and 1 at full size (a commit's ring is 1 around the signers and
 *  starts wider), `alpha` its opacity; null before it starts and after it ends. Under reduced motion a ring
 *  fades in and out at a fixed size instead of moving. */
export function ringAt(r: Ring, now: number, reduced: boolean): { grow: number; alpha: number } | null {
  const p = (now - r.at) / (ringEnd(r) - r.at);
  if (p < 0 || p >= 1) return null;
  if (r.kind === "commit") {
    const close = Math.min(1, p / 0.4);
    const alpha = p < 0.4 ? Math.min(1, close * 2) : p < 0.6 ? 1 : 1 - (p - 0.6) / 0.4;
    return { grow: reduced ? 1 : 1 + 0.5 * (1 - backOut(close)), alpha: 0.95 * alpha };
  }
  if (reduced) return { grow: 0.6, alpha: 0.85 * Math.sin(Math.PI * p) };
  return { grow: 1 - (1 - p) ** 3, alpha: 0.9 * (1 - p) ** 1.4 };
}

export const reducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let uid = 0;

/** The rings a change of the cursor starts, if it has a cause (plan §5.4: nothing animates without one):
 *  play or the live stream moving through messages, or a step that lands on a burst's instant. A seek across
 *  the run starts none; a seek back ends the rings in flight, which may belong to what has not happened. */
export function ringsFor(
  records: readonly LogRecord[],
  s: Pick<MissionState, "seq" | "playing" | "follow" | "stamp" | "ringMode" | "rings">,
  prev: Pick<MissionState, "seq" | "stamp">,
  timeOf: (seq: number) => number,
  now: number,
): Ring[] | null {
  if (s.seq < prev.seq) return s.rings.length ? [] : null;
  if (s.seq === prev.seq) return null;
  const crossed = records.filter(
    (r) => r.seq > prev.seq && r.seq <= s.seq && (r.kind === "message" || r.kind === "commit"),
  );
  const first = crossed[0];
  const last = crossed.at(-1);
  if (!first || !last) return null;
  const moving = s.playing || s.follow;
  const caused = moving
    ? last.t - first.t <= SPAN_S
    : s.stamp !== prev.stamp &&
      instantKey(first.t) === instantKey(last.t) &&
      instantKey(timeOf(s.seq)) === instantKey(last.t);
  if (!caused) return null;
  const show = crossed
    .filter((r) => r.kind === "commit" || s.ringMode === "all" || r.data.type !== "STATUS")
    .slice(-MAX_RINGS);
  if (!show.length) return null;
  const alive = s.rings.filter((r) => ringEnd(r) > now);
  let at = Math.max(now, ...alive.map((r) => r.at + STAGGER_MS));
  const made = show.map((r): Ring => {
    const commit = r.kind === "commit";
    if (commit) at += COMMIT_PAUSE_MS;
    const ring: Ring = {
      id: ++uid,
      kind: commit ? "commit" : "message",
      type: commit ? "COMMIT" : String(r.data.type ?? "?"),
      robots: commit
        ? ((r.data.participants as string[] | undefined) ?? []).map(String)
        : [String(r.data.sender ?? "")],
      seq: r.seq,
      t: r.t,
      at,
    };
    at += STAGGER_MS;
    return ring;
  });
  return [...alive, ...made];
}

/** Starts the rings as the cursor moves (one per mission view; the stage's 2D and 3D views draw them). */
export function useRingEmitter() {
  const store = useMissionStore();
  const run = useRun();
  const current = useRef(run);
  current.current = run;
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        const r = current.current;
        if (r.legacy) return;
        const rings = ringsFor(r.log.records, s, prev, (q) => r.log.timeOf(q), performance.now());
        if (rings) store.setState({ rings });
      }),
    [store],
  );
}

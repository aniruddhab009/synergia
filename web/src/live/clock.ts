// The live clocks (plan §3.4): the server's clock as this page sees it, and the time the stage draws.

/** The server's monotonic clock on this page's clock, from `ping`/`echo` round trips: of the last `keep`
 *  samples, the one with the shortest round trip wins (its midpoint is the tightest bound). */
export class ServerClock {
  private samples: { rtt: number; offset: number }[] = [];
  constructor(private readonly keep = 20) {}

  /** An echo: the ping left at `sentMs` (this page's clock), came back at `nowMs`, stamped `serverMs`. */
  sample(sentMs: number, serverMs: number, nowMs: number) {
    const rtt = nowMs - sentMs;
    if (!(rtt >= 0)) return;
    this.samples.push({ rtt, offset: serverMs - (sentMs + rtt / 2) });
    if (this.samples.length > this.keep) this.samples.shift();
  }

  private best() {
    let b: { rtt: number; offset: number } | undefined;
    for (const s of this.samples) if (!b || s.rtt < b.rtt) b = s;
    return b;
  }

  /** The shortest recent round trip, ms; null before the first echo. */
  get rtt(): number | null {
    return this.best()?.rtt ?? null;
  }

  /** A server time (ms) on this page's clock; null before the first echo. */
  toLocal(serverMs: number): number | null {
    const b = this.best();
    return b ? serverMs - b.offset : null;
  }

  reset() {
    this.samples = [];
  }
}

/** What the render clock reads from a frame buffer: frame times, when each arrived, and where motion breaks. */
export interface Arrivals {
  t: ArrayLike<number>;
  arrived: ArrayLike<number>;
  cut: ArrayLike<number>;
}

/** The time the stage draws (§3.4): a fixed delay `delayMs` behind the newest frame, advancing between frames
 *  at the rate frames have been arriving, so motion is smooth without ever extrapolating past the newest pose.
 *  It never steps backwards unless the buffer starts over (a new mission's clock). */
export class RenderClock {
  private shown: number | null = null;
  constructor(
    readonly delayMs = 50,
    readonly windowMs = 1000,
  ) {}

  /** Mission (or world) time per ms of this page's clock, over the last `windowMs` of frames since the last
   *  break; null with fewer than two such frames. */
  rate(f: Arrivals): number | null {
    const n = f.t.length;
    if (n < 2) return null;
    const last = n - 1;
    const aEnd = f.arrived[last] as number;
    let k = last;
    while (k > 0 && !f.cut[k] && aEnd - (f.arrived[k - 1] as number) <= this.windowMs) k--;
    const dt = aEnd - (f.arrived[k] as number);
    if (k === last || !(dt > 0)) return null;
    return ((f.t[last] as number) - (f.t[k] as number)) / dt;
  }

  /** The time to draw at `nowMs`, or null when there are no frames. */
  at(f: Arrivals, nowMs: number): number | null {
    const n = f.t.length;
    if (n === 0) {
      this.shown = null;
      return null;
    }
    const lastT = f.t[n - 1] as number;
    const firstT = f.t[0] as number;
    const rate = this.rate(f);
    const since = nowMs - (f.arrived[n - 1] as number);
    let t = rate == null ? lastT : Math.min(lastT, lastT + (since - this.delayMs) * rate);
    t = Math.max(firstT, t);
    if (this.shown !== null && this.shown <= lastT && t < this.shown) t = this.shown; // never backwards
    this.shown = t;
    return t;
  }

  reset() {
    this.shown = null;
  }
}

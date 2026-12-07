// Live pose frames (plan §3.3, §3.4). The server sends one SYNP frame per binary /ws message, latest-only: a
// client that falls behind gets the newest frame, so frame numbers can skip. Each frame lands in two buffers:
// the world (every frame, by world time, the scene between missions) and the mission (frames with a mission
// time, by that time, the current run's).

import type { Frames } from "@/replay/frames";

const MAGIC = 0x504e5953; // "SYNP" read as a little-endian u32
export const HEADER_BYTES = 42;
export const POSE_BYTES = 28;
export const FLAG_RESET = 1;

export interface LiveFrame {
  flags: number;
  epoch: number;
  no: number;
  /** mission time; NaN between missions */
  tSim: number;
  worldTime: number;
  /** the server's monotonic clock when the frame was taken, in ms (the clock `echo` answers with) */
  serverMs: number;
  /** n × 7: x, y, z, qx, qy, qz, qw */
  poses: Float32Array;
}

/** One SYNP frame, or null when the bytes are not one (a wrong magic or a short buffer). */
export function parseFrame(buf: ArrayBuffer): LiveFrame | null {
  if (buf.byteLength < HEADER_BYTES) return null;
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== MAGIC) return null;
  const n = v.getUint16(HEADER_BYTES - 2, true);
  if (buf.byteLength < HEADER_BYTES + n * POSE_BYTES) return null;
  const poses = new Float32Array(n * 7);
  for (let k = 0; k < n * 7; k++) poses[k] = v.getFloat32(HEADER_BYTES + k * 4, true);
  return {
    flags: v.getUint16(6, true),
    epoch: v.getUint32(8, true),
    no: v.getUint32(12, true),
    tSim: v.getFloat64(16, true),
    worldTime: v.getFloat64(24, true),
    serverMs: Number(v.getBigUint64(32, true)) / 1e6,
    poses,
  };
}

/** A growing `Frames`, read in place by the stages: every append reassigns `t`, `cut` and `poses` to views
 *  of the (doubling) storage, so a reader that holds the object always sees the newest frames. `limit` keeps
 *  only the most recent frames (the world buffer); a mission's buffer keeps all of its frames.
 *
 *  A break (`cut`) before a frame: its reset flag, a session epoch change, or a jump in time of more than
 *  `gapTicks` control ticks. Unlike a recording, a skipped frame number alone is not a break here: it is a
 *  frame the server dropped for a slow client, and the motion around it is continuous (§3.3, §3.4). */
export class LiveFrames implements Frames {
  t: Float64Array = new Float64Array(0);
  cut: Uint8Array = new Uint8Array(0);
  poses: Float32Array = new Float32Array(0);
  /** when each frame arrived, on this page's clock (performance.now, ms) */
  arrived: Float64Array = new Float64Array(0);
  private T = new Float64Array(256);
  private C = new Uint8Array(256);
  private P: Float32Array;
  private A = new Float64Array(256);
  private count = 0;
  private start = 0;
  private prevEpoch = -1;

  constructor(
    public bodies: readonly string[],
    private readonly tick: number,
    private readonly limit = Number.POSITIVE_INFINITY,
    private readonly gapTicks = 10,
  ) {
    this.P = new Float32Array(256 * bodies.length * 7);
  }

  get length() {
    return this.count - this.start;
  }

  get lastT(): number | undefined {
    return this.length ? (this.T[this.count - 1] as number) : undefined;
  }

  clear() {
    this.count = 0;
    this.start = 0;
    this.prevEpoch = -1;
    this.publish();
  }

  /** Add a frame at time `t`. A time that goes backwards starts over (a new mission's clock). */
  append(t: number, epoch: number, reset: boolean, poses: Float32Array, arrivedMs: number) {
    const w = this.bodies.length * 7;
    if (poses.length !== w || !Number.isFinite(t)) return;
    const last = this.lastT;
    if (last !== undefined && t < last) this.clear();
    if (last !== undefined && t === last && this.length) {
      // the same instant again (the clock held still): keep the newest pose
      this.P.set(poses, (this.count - 1) * w);
      this.A[this.count - 1] = arrivedMs;
      return;
    }
    this.grow();
    const i = this.count;
    const prev = this.lastT;
    this.T[i] = t;
    this.C[i] =
      reset ||
      (this.length > 0 && epoch !== this.prevEpoch) ||
      (prev !== undefined && t - prev > this.gapTicks * this.tick)
        ? 1
        : 0;
    this.P.set(poses, i * w);
    this.A[i] = arrivedMs;
    this.prevEpoch = epoch;
    this.count++;
    if (this.length > this.limit) this.start = this.count - this.limit;
    this.publish();
  }

  /** Recorded frames from before the first live one (joining a run that is already moving). */
  prepend(f: Frames) {
    const first = this.length ? (this.T[this.start] as number) : Number.POSITIVE_INFINITY;
    let k = 0;
    while (k < f.t.length && (f.t[k] as number) < first) k++;
    if (k === 0 || f.bodies.length !== this.bodies.length) return;
    const w = this.bodies.length * 7;
    const n = this.length;
    const T = new Float64Array(Math.max(256, (k + n) * 2));
    const C = new Uint8Array(T.length);
    const P = new Float32Array(T.length * w);
    const A = new Float64Array(T.length);
    T.set(f.t.subarray(0, k));
    C.set(f.cut.subarray(0, k));
    P.set(f.poses.subarray(0, k * w));
    A.fill(Number.NEGATIVE_INFINITY, 0, k);
    T.set(this.T.subarray(this.start, this.count), k);
    C.set(this.C.subarray(this.start, this.count), k);
    P.set(this.P.subarray(this.start * w, this.count * w), k * w);
    A.set(this.A.subarray(this.start, this.count), k);
    if (n) C[k] = 1; // never interpolate from the recording into the first live frame
    this.T = T;
    this.C = C;
    this.P = P;
    this.A = A;
    this.start = 0;
    this.count = k + n;
    this.publish();
  }

  private grow() {
    if (this.count < this.T.length) return;
    const w = this.bodies.length * 7;
    const n = this.length;
    // drop what the limit no longer keeps before doubling
    const size = n * 2 > this.T.length ? this.T.length * 2 : this.T.length;
    const T = new Float64Array(size);
    const C = new Uint8Array(size);
    const P = new Float32Array(size * w);
    const A = new Float64Array(size);
    T.set(this.T.subarray(this.start, this.count));
    C.set(this.C.subarray(this.start, this.count));
    P.set(this.P.subarray(this.start * w, this.count * w));
    A.set(this.A.subarray(this.start, this.count));
    this.T = T;
    this.C = C;
    this.P = P;
    this.A = A;
    this.start = 0;
    this.count = n;
  }

  private publish() {
    const w = this.bodies.length * 7;
    this.t = this.T.subarray(this.start, this.count);
    this.cut = this.C.subarray(this.start, this.count);
    this.poses = this.P.subarray(this.start * w, this.count * w);
    this.arrived = this.A.subarray(this.start, this.count);
    if (this.cut.length) this.cut[0] = 0; // nothing before the first kept frame to break from
  }
}

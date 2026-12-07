// Recorded poses (plan §3.3): `frames.bin(.gz)` is a run of SYNP frames, one per control tick. Each holds the
// world pose of every moving body, in the manifest's body order, in MuJoCo's frame (z up, metres).

export interface Manifest {
  format: string;
  version: number;
  header_bytes: number;
  pose_bytes: number;
  bodies: string[];
  rate_hz: number;
}

export interface Frames {
  bodies: readonly string[];
  /** mission time of each frame, ascending */
  t: Float64Array;
  /** 1 where motion breaks before this frame: a reset flag (bit 0), a session epoch change, or a gap (a frame
   *  number skipped, or more than two ticks of time). Poses are never interpolated across a break (§3.3). */
  cut: Uint8Array;
  /** poses[frame * n * 7 + body * 7 + (x, y, z, qx, qy, qz, qw)] */
  poses: Float32Array;
}

export interface Pose2D {
  x: number;
  y: number;
  /** heading about z, radians, counter-clockwise from +x */
  yaw: number;
}

const MAGIC = 0x504e5953; // "SYNP" read as a little-endian u32

/** Every whole frame in `buf`. A torn last frame (an interrupted recording) is dropped, never misread. */
export function decodeFrames(buf: ArrayBuffer, manifest: Manifest): Frames {
  const view = new DataView(buf);
  const n = manifest.bodies.length;
  const head = manifest.header_bytes;
  const size = head + n * manifest.pose_bytes;
  const count = Math.floor(buf.byteLength / size);
  const t = new Float64Array(count);
  const cut = new Uint8Array(count);
  const poses = new Float32Array(count * n * 7);
  const tick = manifest.rate_hz > 0 ? 1 / manifest.rate_hz : Number.POSITIVE_INFINITY;
  let kept = 0;
  let prevEpoch = -1;
  let prevNo = -1;
  for (let i = 0; i < count; i++) {
    const o = i * size;
    if (view.getUint32(o, true) !== MAGIC || view.getUint16(o + head - 2, true) !== n) break;
    const ts = view.getFloat64(o + 16, true);
    const epoch = view.getUint32(o + 8, true);
    const no = view.getUint32(o + 12, true);
    if (Number.isNaN(ts)) {
      prevNo = -1; // between missions: no mission time to place it at, and a break before the next frame
      continue;
    }
    t[kept] = ts;
    const gap = kept > 0 && (no !== prevNo + 1 || ts - (t[kept - 1] as number) > 2.5 * tick);
    cut[kept] = view.getUint16(o + 6, true) & 1 || (kept > 0 && epoch !== prevEpoch) || gap ? 1 : 0;
    prevEpoch = epoch;
    prevNo = no;
    for (let k = 0; k < n * 7; k++) poses[kept * n * 7 + k] = view.getFloat32(o + head + k * 4, true);
    kept++;
  }
  return {
    bodies: manifest.bodies,
    t: t.subarray(0, kept),
    cut: cut.subarray(0, kept),
    poses: poses.subarray(0, kept * n * 7),
  };
}

/** gunzip in the browser (and in Node 18+), with no dependency. */
export async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

/** Yaw (about z) of a unit quaternion (x, y, z, w). */
export const yawOf = (qx: number, qy: number, qz: number, qw: number) =>
  Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy * qy + qz * qz));

/** The frame at or just before time `t`, by binary search (-1 before the first). */
export function frameAt(f: Frames, t: number): number {
  let lo = 0;
  let hi = f.t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((f.t[mid] as number) <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

const angleLerp = (a: number, b: number, u: number) => {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * u;
};

/** Top-down pose of body `b` at time `t`: linear between neighbouring frames, held at either end, and never
 *  blended across a break (reset, epoch change or gap). Deterministic: the same `t` gives the same pose on every machine (§9.1). */
export function poseAt(f: Frames, b: number, t: number): Pose2D | null {
  const count = f.t.length;
  if (count === 0 || b < 0) return null;
  const n = f.bodies.length;
  const i = Math.max(0, frameAt(f, t));
  const at = (k: number): Pose2D => {
    const o = k * n * 7 + b * 7;
    const p = f.poses;
    return {
      x: p[o] as number,
      y: p[o + 1] as number,
      yaw: yawOf(p[o + 3] as number, p[o + 4] as number, p[o + 5] as number, p[o + 6] as number),
    };
  };
  const a = at(i);
  const j = i + 1;
  if (j >= count || t <= (f.t[i] as number) || f.cut[j]) return a;
  const t0 = f.t[i] as number;
  const t1 = f.t[j] as number;
  const u = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  const c = at(j);
  return { x: a.x + (c.x - a.x) * u, y: a.y + (c.y - a.y) * u, yaw: angleLerp(a.yaw, c.yaw, u) };
}

/** Positions of body `b` from `t0` to `t1`, every `dt` seconds: an observed path. */
export function trail(f: Frames, b: number, t0: number, t1: number, dt = 0.2): [number, number][] {
  const out: [number, number][] = [];
  if (t1 <= t0) return out;
  for (let t = t0; t < t1; t += dt) {
    const p = poseAt(f, b, t);
    if (p) out.push([p.x, p.y]);
  }
  const last = poseAt(f, b, t1);
  if (last) out.push([last.x, last.y]);
  return out;
}

/** Where the frames around `t` are and how far between them `t` lies: frame `i`, and `u` in [0, 1] toward
 *  frame `i + 1`. `u` is 0 when `t` is at or before the first frame, after the last, or when a break separates
 *  the two (hold the earlier pose: never interpolate across a reset, an epoch change or a gap). */
export function bracket(f: Frames, t: number): { i: number; u: number } {
  const count = f.t.length;
  const i = Math.max(0, frameAt(f, t));
  const j = i + 1;
  if (count === 0 || j >= count || t <= (f.t[i] as number) || f.cut[j]) return { i, u: 0 };
  const t0 = f.t[i] as number;
  const t1 = f.t[j] as number;
  return { i, u: Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) };
}

/** Every body's full pose at time `t` into `out` (n × 7: x, y, z, qx, qy, qz, qw, MuJoCo's world frame):
 *  position linear, rotation spherical-linear (shortest arc), between the two frames around `t` (§3.4). The
 *  same `t` gives the same poses on every machine. Returns false when there are no frames. */
export function sampleInto(f: Frames, t: number, out: Float32Array): boolean {
  const count = f.t.length;
  if (count === 0) return false;
  const n = f.bodies.length;
  const { i, u } = bracket(f, t);
  const p = f.poses;
  const a = i * n * 7;
  if (u === 0) {
    out.set(p.subarray(a, a + n * 7));
    return true;
  }
  const b = (i + 1) * n * 7;
  for (let k = 0; k < n; k++) {
    const o = k * 7;
    for (let c = 0; c < 3; c++) {
      const x0 = p[a + o + c] as number;
      out[o + c] = x0 + ((p[b + o + c] as number) - x0) * u;
    }
    slerpInto(p, a + o + 3, p, b + o + 3, u, out, o + 3);
  }
  return true;
}

/** Spherical-linear interpolation of unit quaternions (x, y, z, w) read from `a` at `ai` and `b` at `bi`,
 *  written to `out` at `oi`. Takes the shorter arc; nearly equal rotations fall back to a normalised lerp. */
export function slerpInto(
  a: ArrayLike<number>,
  ai: number,
  b: ArrayLike<number>,
  bi: number,
  u: number,
  out: Float32Array | number[],
  oi: number,
): void {
  const ax = a[ai] as number;
  const ay = a[ai + 1] as number;
  const az = a[ai + 2] as number;
  const aw = a[ai + 3] as number;
  let bx = b[bi] as number;
  let by = b[bi + 1] as number;
  let bz = b[bi + 2] as number;
  let bw = b[bi + 3] as number;
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let s0 = 1 - u;
  let s1 = u;
  if (dot < 0.9995) {
    const theta = Math.acos(Math.min(1, dot));
    const sin = Math.sin(theta);
    s0 = Math.sin((1 - u) * theta) / sin;
    s1 = Math.sin(u * theta) / sin;
  }
  const x = s0 * ax + s1 * bx;
  const y = s0 * ay + s1 * by;
  const z = s0 * az + s1 * bz;
  const w = s0 * aw + s1 * bw;
  const len = Math.hypot(x, y, z, w) || 1;
  out[oi] = x / len;
  out[oi + 1] = y / len;
  out[oi + 2] = z / len;
  out[oi + 3] = w / len;
}

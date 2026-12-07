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
  /** frame flags (bit 0 = reset: never interpolate across it) */
  reset: Uint8Array;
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
  const reset = new Uint8Array(count);
  const poses = new Float32Array(count * n * 7);
  let kept = 0;
  for (let i = 0; i < count; i++) {
    const o = i * size;
    if (view.getUint32(o, true) !== MAGIC || view.getUint16(o + head - 2, true) !== n) break;
    const ts = view.getFloat64(o + 16, true);
    if (Number.isNaN(ts)) continue; // between missions: no mission time to place it at
    t[kept] = ts;
    reset[kept] = view.getUint16(o + 6, true) & 1;
    for (let k = 0; k < n * 7; k++) poses[kept * n * 7 + k] = view.getFloat32(o + head + k * 4, true);
    kept++;
  }
  return {
    bodies: manifest.bodies,
    t: t.subarray(0, kept),
    reset: reset.subarray(0, kept),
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
 *  blended across a reset. Deterministic: the same `t` gives the same pose on every machine (§9.1). */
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
  if (j >= count || t <= (f.t[i] as number) || f.reset[j]) return a;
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

import { describe, expect, it } from "vitest";
import { bracket, decodeFrames, type Manifest, sampleInto, slerpInto } from "./frames";

// Synthetic SYNP frames (plan §3.3): one body, chosen poses, flags, epochs and frame numbers.
const MANIFEST: Manifest = {
  format: "SYNP",
  version: 1,
  header_bytes: 42,
  pose_bytes: 28,
  bodies: ["b"],
  rate_hz: 50,
};

type F = { t: number; no: number; epoch?: number; reset?: boolean; pose: number[] };

function encode(frames: F[]): ArrayBuffer {
  const size = 42 + 28;
  const buf = new ArrayBuffer(frames.length * size);
  const v = new DataView(buf);
  frames.forEach((f, i) => {
    const o = i * size;
    [0x53, 0x59, 0x4e, 0x50].forEach((c, k) => {
      v.setUint8(o + k, c);
    });
    v.setUint16(o + 4, 1, true);
    v.setUint16(o + 6, f.reset ? 1 : 0, true);
    v.setUint32(o + 8, f.epoch ?? 0, true);
    v.setUint32(o + 12, f.no, true);
    v.setFloat64(o + 16, f.t, true);
    v.setFloat64(o + 24, f.t, true);
    v.setBigUint64(o + 32, 0n, true);
    v.setUint16(o + 40, 1, true);
    f.pose.forEach((x, k) => {
      v.setFloat32(o + 42 + k * 4, x, true);
    });
  });
  return buf;
}

const ID = [0, 0, 0, 1];
const Z90 = [0, 0, Math.SQRT1_2, Math.SQRT1_2]; // 90° about z, as (x, y, z, w)

describe("pose interpolation (plan §3.4)", () => {
  const f = decodeFrames(
    encode([
      { t: 0, no: 0, pose: [0, 0, 0, ...ID] },
      { t: 0.02, no: 1, pose: [1, 2, 3, ...Z90] },
    ]),
    MANIFEST,
  );
  const out = new Float32Array(7);

  it("lerps position and slerps rotation between frames", () => {
    sampleInto(f, 0.01, out);
    expect([...out.slice(0, 3)].map((x) => +x.toFixed(5))).toEqual([0.5, 1, 1.5]);
    // halfway between identity and 90° about z is 45° about z
    expect(out[5]).toBeCloseTo(Math.sin(Math.PI / 8), 6);
    expect(out[6]).toBeCloseTo(Math.cos(Math.PI / 8), 6);
  });

  it("returns the stored pose at a frame time and holds at either end", () => {
    sampleInto(f, 0.02, out);
    expect([...out]).toEqual([1, 2, 3, ...Z90].map((x) => Math.fround(x)));
    sampleInto(f, 5, out);
    expect(out[0]).toBe(1);
    sampleInto(f, -1, out);
    expect(out[0]).toBe(0);
  });

  it("takes the shorter arc when the next quaternion has the other sign", () => {
    const q = new Float32Array(4);
    slerpInto(ID, 0, [-0, -0, -Math.SQRT1_2, -Math.SQRT1_2], 0, 0.5, q, 0);
    expect(q[2]).toBeCloseTo(Math.sin(Math.PI / 8), 6);
    expect(q[3]).toBeCloseTo(Math.cos(Math.PI / 8), 6);
  });

  it.each([
    ["a reset", { reset: true }],
    ["an epoch change", { epoch: 1 }],
    ["a skipped frame number", { no: 5 }],
  ])("never interpolates across %s", (_what, change) => {
    const g = decodeFrames(
      encode([
        { t: 0, no: 0, pose: [0, 0, 0, ...ID] },
        { t: 0.02, no: 1, pose: [10, 0, 0, ...Z90], ...change },
      ]),
      MANIFEST,
    );
    expect(g.cut[1]).toBe(1);
    expect(bracket(g, 0.01)).toEqual({ i: 0, u: 0 });
    sampleInto(g, 0.01, out);
    expect(out[0]).toBe(0);
    expect(out[6]).toBe(1);
  });

  it("never interpolates across a gap in time", () => {
    const g = decodeFrames(
      encode([
        { t: 0, no: 0, pose: [0, 0, 0, ...ID] },
        { t: 1, no: 1, pose: [10, 0, 0, ...ID] },
      ]),
      MANIFEST,
    );
    expect(g.cut[1]).toBe(1);
    sampleInto(g, 0.5, out);
    expect(out[0]).toBe(0);
  });
});

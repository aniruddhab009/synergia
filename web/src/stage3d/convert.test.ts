import { readFileSync } from "node:fs";
import { Object3D, Quaternion, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { mjQuat, ROOT_ROTATION, yUpToZUp, zUpToYUp } from "./convert";

// Cases written by tests/test_scene_export.py from MuJoCo's own rotation (mju_rotVecQuat): a body pose in
// MuJoCo's frame and a point in that body, and where three.js must draw the point.
const FIX = JSON.parse(
  readFileSync(new URL("../../../tests/fixtures/scene/transform_cases.json", import.meta.url), "utf8"),
) as {
  root_rotation: number[];
  cases: { pos: number[]; quat_wxyz: number[]; point: number[]; world_yup: number[] }[];
};

describe("MuJoCo to three.js", () => {
  it("uses the same root rotation as the exporter", () => {
    expect([...ROOT_ROTATION]).toEqual(FIX.root_rotation.map((v) => expect.closeTo(v, 12)));
  });

  it("places a point in a posed body where MuJoCo has it, through three.js's own scene graph", () => {
    for (const c of FIX.cases) {
      const root = new Object3D();
      root.quaternion.set(...ROOT_ROTATION);
      const body = new Object3D();
      root.add(body);
      body.position.set(c.pos[0] as number, c.pos[1] as number, c.pos[2] as number);
      const [w, x, y, z] = c.quat_wxyz as [number, number, number, number];
      body.quaternion.copy(new Quaternion(...mjQuat(w, x, y, z)).normalize());
      root.updateMatrixWorld(true);
      const p = body.localToWorld(new Vector3(...(c.point as [number, number, number])));
      expect(p.x).toBeCloseTo(c.world_yup[0] as number, 5);
      expect(p.y).toBeCloseTo(c.world_yup[1] as number, 5);
      expect(p.z).toBeCloseTo(c.world_yup[2] as number, 5);
    }
  });

  it("converts points both ways", () => {
    expect(zUpToYUp(1, 2, 3)).toEqual([1, 3, -2]);
    expect(yUpToZUp(...zUpToYUp(1, 2, 3))).toEqual([1, 2, 3]);
    const v = new Vector3(1, 2, 3).applyQuaternion(new Quaternion(...ROOT_ROTATION));
    expect([v.x, v.y, v.z].map((n) => Math.round(n * 1e9) / 1e9)).toEqual(zUpToYUp(1, 2, 3));
  });
});

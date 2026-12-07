import { describe, expect, it } from "vitest";
import { counts, gripperWords, type Layout, mass, members, projector, robotN, spread } from "./setupDraft";

const place = (id: string, x: number, y: number, kind: "slot" | "bin" = "slot") => ({
  id,
  label: id,
  kind,
  x,
  y,
  radius: 0.12,
  free: true,
});

describe("the set-up screen's model", () => {
  it("sends the team as profiles in catalogue order, or null while it is the workspace's own", () => {
    const order = ["vx300s", "panda", "gen3", "ur5e", "ur10e"];
    const own = counts([{ profile: "ur10e" }, { profile: "gen3" }]);
    expect(own).toEqual({ ur10e: 1, gen3: 1 });
    expect(members(order, { gen3: 1, ur10e: 1 }, own)).toBeNull();
    expect(members(order, { gen3: 1, ur10e: 1, panda: 0 }, own)).toBeNull();
    // R1 is the first in catalogue order, whatever order the steppers were pressed in
    expect(members(order, { ur10e: 1, gen3: 1, vx300s: 2 }, own)).toEqual([
      "vx300s",
      "vx300s",
      "gen3",
      "ur10e",
    ]);
  });

  it("numbers robots by their place in the team, as the mission view colours them", () => {
    const robots = [
      { id: "H", profile: "ur10e", x: 0, y: 0 },
      { id: "L", profile: "gen3", x: 1, y: 0 },
    ];
    expect(robotN(robots, "H")).toBe(1);
    expect(robotN(robots, "L")).toBe(2);
    expect(robotN(robots, "nobody")).toBe(1);
  });

  it("draws north up, centred, and keeps every place inside the plan", () => {
    const l: Layout = { places: [place("a", -1, 0), place("b", 1, 2)], objects: [], robots: [] };
    const { at } = projector(l, 400, 200);
    const [ax, ay] = at(-1, 0);
    const [bx, by] = at(1, 2);
    expect(bx).toBeGreaterThan(ax);
    expect(by).toBeLessThan(ay); // north is up
    for (const [x, y] of [at(-1, 0), at(1, 2)]) {
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(400);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(200);
    }
    expect((ax + bx) / 2).toBeCloseTo(200);
    expect((ay + by) / 2).toBeCloseTo(100);
  });

  it("spreads a bin's objects so none hides another", () => {
    expect(spread(1, 18)).toEqual([[0, 0]]);
    for (const n of [2, 3, 5]) {
      const pts = spread(n, 18);
      expect(pts).toHaveLength(n);
      for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
          const [a, b] = [pts[i] as number[], pts[j] as number[]];
          expect(Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0))).toBeGreaterThanOrEqual(
            17.99,
          );
        }
    }
  });

  it("says masses and grippers as people do", () => {
    expect([0.75, 0.6, 12.5, 2, 3.2].map(mass)).toEqual(["0.75 kg", "0.6 kg", "12.5 kg", "2 kg", "3.2 kg"]);
    expect(gripperWords(["parallel"])).toBe("two-finger gripper");
    expect(gripperWords(["wide", "parallel"])).toBe("wide gripper, two-finger gripper");
    expect(gripperWords(["magnetic"])).toBe("magnetic gripper");
  });
});

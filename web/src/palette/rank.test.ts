import { describe, expect, it } from "vitest";
import { rank } from "./rank";

// The palette's ranking (plan §5.5): names first, fuzzy last.

const order = (search: string, rows: [string, string[]?][]) =>
  [...rows]
    .map(([v, k]) => [v, rank(v, search, k)] as const)
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([v]) => v);

describe("rank", () => {
  it("puts the typed phrase above a scattered fuzzy match", () => {
    expect(
      order("stage alone", [
        ["Pipeline stage Allocation", ["pipeline", "stage", "seek", "go to"]],
        ["Actions The stage alone", ["full", "focus", "projector"]],
      ])[0],
    ).toBe("Actions The stage alone");
  });

  it("ranks a word start above the same letters inside a word", () => {
    expect(rank("Tasks t2 · move box b", "t2")).toBe(1);
    expect(rank("Stage view Bids", "ids")).toBe(0.9);
  });

  it("finds a run by every word of its instruction, in any order", () => {
    const s = rank("run failed_timeout", "station 2 box", ["put box b on station 2", "", "Execution failed"]);
    expect(s).toBeGreaterThanOrEqual(0.6);
    expect(s).toBeLessThan(0.9);
  });

  it("keeps fuzzy matches below every whole-word match, and an empty search shows everything", () => {
    expect(rank("Pipeline stage Allocation", "pln")).toBeLessThanOrEqual(0.5);
    expect(rank("anything", "  ")).toBe(1);
    expect(rank("Stage view Plan", "zzz")).toBe(0);
  });
});

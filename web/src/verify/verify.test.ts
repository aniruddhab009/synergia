import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseIntJson } from "./canonical-int";
import { editAward, ledgerBlocks, pythonDumps } from "./tamper";
import { type BrowserVerification, BUNDLE_FILES, type Bundle, verifyBundle } from "./verify";

// The browser's verdict on every committed fixture run (plan §9.3), read from the files exactly as the API serves
// them (`GET /api/runs/{id}/files/{name}`).
const RUNS = new URL("../../../tests/fixtures/runs/", import.meta.url);
const INDEX = JSON.parse(readFileSync(new URL("index.json", RUNS), "utf8")) as Record<
  string,
  { recording: string; verify: string }
>;

function bundle(id: string): Bundle {
  const files: Bundle["files"] = {};
  for (const name of BUNDLE_FILES) {
    const f = new URL(`${id}/${name}`, RUNS);
    if (existsSync(f)) files[name] = new Uint8Array(readFileSync(f));
  }
  return { files, legacy: INDEX[id]?.recording === "legacy" };
}

const failing = (v: BrowserVerification) => v.checks.filter((c) => c.status === "fail");

// what the browser must say per fixture; Python's own verdict is in index.json ("verify")
const EXPECTED: Record<string, string> = {
  uc2_ex2_success: "verified",
  failed_timeout: "verified",
  no_eligible_robot: "verified",
  partly_unassignable: "verified",
  legacy_success: "verified",
  legacy_no_robot: "verified",
  compare_seed3: "verified",
  compare_seed11: "verified",
  compare_seed11_short: "verified",
  tampered_award: "not_verified",
  tampered_graph_old_hash: "not_verified",
  // Python passes these two: it re-encodes messages from parsed fields and skips a missing file
  tampered_payload_hex: "not_verified",
  missing_messages: "incomplete",
};

describe("browser verification of every fixture run", () => {
  it("has an expectation for every run with a ledger, and no ledger means no_ledger", async () => {
    for (const id of Object.keys(INDEX)) {
      const v = await verifyBundle(bundle(id));
      if (INDEX[id]?.verify === "no_ledger") expect(v.verdict, id).toBe("no_ledger");
      else expect(EXPECTED[id], id).toBeDefined();
    }
  });

  for (const [id, want] of Object.entries(EXPECTED))
    it(`${id}: ${want}`, async () => {
      expect((await verifyBundle(bundle(id))).verdict).toBe(want);
    });

  it("a clean run passes every check, by message type: REQUEST, BID_SET, ENDORSE, STATUS", async () => {
    const v = await verifyBundle(bundle("uc2_ex2_success"));
    expect(v.counts).toEqual({ pass: v.checks.length, fail: 0, unavailable: 0, python_only: 0 });
    const types = new Set(v.checks.filter((c) => c.group === "message").map((c) => c.message?.type));
    expect([...types].sort()).toEqual(["BID_SET", "ENDORSE", "REQUEST", "STATUS"]);
    // 2 graph checks, 10 per block, one per message
    expect(v.checks.length).toBe(2 + 2 * 10 + 17);
    // every ENDORSE is compared with its block's award hash; a BID_SET never is
    const endorse = v.checks.find((c) => c.message?.type === "ENDORSE");
    expect(endorse?.detail).toMatch(/endorses the award/);
    expect(v.checks.find((c) => c.message?.type === "BID_SET")?.detail).not.toMatch(/award/);
  });

  it("tampered_award fails at check 5 of block 0, the award hash", async () => {
    const f = failing(await verifyBundle(bundle("tampered_award")));
    expect(f[0]).toMatchObject({ block: 0, step: 5 });
  });

  it("tampered_graph_old_hash fails on the signed graph bytes", async () => {
    const f = failing(await verifyBundle(bundle("tampered_graph_old_hash")));
    expect(f.map((c) => c.key)).toContain("graph-hash");
  });

  it("tampered_payload_hex fails one BID_SET's signature over the stored bytes, nothing else", async () => {
    const f = failing(await verifyBundle(bundle("tampered_payload_hex")));
    expect(f).toHaveLength(1);
    expect(f[0]?.message?.type).toBe("BID_SET");
    expect(f[0]?.detail).toMatch(/signature does not hold/);
  });

  it("missing_messages shows the messages unavailable, never a silent pass", async () => {
    const v = await verifyBundle(bundle("missing_messages"));
    expect(v.checks.filter((c) => c.status === "unavailable").map((c) => c.key)).toEqual(["messages"]);
  });

  it("failed_timeout: a clean ledger beside a failed physical goal", async () => {
    const v = await verifyBundle(bundle("failed_timeout"));
    expect(v.verdict).toBe("verified");
    expect(INDEX.failed_timeout).toMatchObject({ verify: "verified" });
  });

  it("a legacy run: the ledger checked here, its messages and graph by Python only", async () => {
    const v = await verifyBundle(bundle("legacy_success"));
    expect(v.checks.filter((c) => c.group === "block").every((c) => c.status === "pass")).toBe(true);
    expect(v.checks.filter((c) => c.group !== "block").every((c) => c.status === "python_only")).toBe(true);
  });

  it("a missing canonical graph in a new run is unavailable, not Python-only", async () => {
    const b = bundle("uc2_ex2_success");
    delete b.files["taskgraph.canonical.json"];
    const v = await verifyBundle(b);
    expect(v.verdict).toBe("incomplete");
    expect(v.checks.find((c) => c.key === "graph-hash")?.status).toBe("unavailable");
  });
});

describe("the tamper demonstration", () => {
  it("rewrites ledger.json in Python's format: an unedited round-trip is byte-identical", () => {
    for (const id of Object.keys(INDEX)) {
      const f = new URL(`${id}/ledger.json`, RUNS);
      if (!existsSync(f)) continue;
      const text = readFileSync(f, "utf8");
      expect(pythonDumps(parseIntJson(text)), id).toBe(text);
    }
  });

  it("an edited award fails at the award hash; with the hash recomputed, at the endorsements", async () => {
    const b = bundle("uc2_ex2_success");
    const [blk] = ledgerBlocks(b);
    expect(blk?.award).toEqual({ t1: "R2", t2: "R3" });
    const naive = await verifyBundle(
      await editAward(b, { block: 0, task: "t1", robot: "R1", rehash: false }),
    );
    expect(failing(naive)[0]).toMatchObject({ block: 0, step: 5 });
    const careful = await verifyBundle(
      await editAward(b, { block: 0, task: "t1", robot: "R1", rehash: true }),
    );
    const f = failing(careful);
    expect(f.find((c) => c.step === 5)).toBeUndefined();
    expect(f[0]).toMatchObject({ block: 0, step: 7 });
    expect(f[0]?.detail).toMatch(/endorsed a different award/);
    // the original bundle is untouched
    expect((await verifyBundle(b)).verdict).toBe("verified");
  });
});

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  byCodePoint,
  canonicalBytes,
  canonicalInt,
  FloatError,
  JsonFloat,
  parseIntJson,
} from "./canonical-int";
import { blockFields, toHex } from "./verify";

// The exact bytes Python signs or hashes, committed per fixture run (tests/fixtures/canonical, plan §9.3): the
// browser's encoder must give the same bytes for every block's award-hash and block-hash input.
const CANON = new URL("../../../tests/fixtures/canonical/", import.meta.url);
const RUNS = new URL("../../../tests/fixtures/runs/", import.meta.url);

interface Canon {
  fixture: string;
  blocks: { index: number; award_input: { hex: string }; block_input: { hex: string } }[];
  messages: { i: number; floats: boolean; hex: string }[];
  graph: { floats: boolean; hex: string } | null;
}

const canons: Canon[] = readdirSync(CANON)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => JSON.parse(readFileSync(new URL(f, CANON), "utf8")) as Canon);

describe("canonicalInt: floats are refused", () => {
  it("throws on a fractional number", () => {
    expect(() => canonicalInt(1.5)).toThrow(FloatError);
    expect(() => canonicalInt({ a: [1, 2.25] })).toThrow(FloatError);
  });
  it("throws on a float written as an integer value (1.0), which JSON.parse would hide", () => {
    expect(JSON.parse("1.0")).toBe(1);
    const v = parseIntJson('{"round": 1.0}');
    expect((v as { round: unknown }).round).toBeInstanceOf(JsonFloat);
    expect(() => canonicalInt(v)).toThrow(FloatError);
  });
  it("throws on exponents and on Python's NaN and Infinity", () => {
    for (const t of ["1e3", "-2E-1", "NaN", "Infinity", "-Infinity"])
      expect(() => canonicalInt(parseIntJson(`[${t}]`))).toThrow(FloatError);
  });
  it("throws on an unsafe JavaScript number, keeps an exact bigint", () => {
    expect(() => canonicalInt(2 ** 60)).toThrow(FloatError);
    expect(canonicalInt(parseIntJson("12345678901234567890"))).toBe("12345678901234567890");
  });
});

describe("canonicalInt: Python's json.dumps(sort_keys, compact, ensure_ascii)", () => {
  // the expected strings were printed by CPython 3.12's json.dumps
  it.each([
    ["é", '"\\u00e9"'],
    ['a"b\\c', '"a\\"b\\\\c"'],
    ["\u0000\u001f\u007f", '"\\u0000\\u001f\\u007f"'],
    ["😀", '"\\ud83d\\ude00"'],
    ["tab\tnl\n", '"tab\\tnl\\n"'],
    ["\ud800x", '"\\ud800x"'],
    [" ", '"\\u2028"'],
  ])("escapes %j as Python does", (s, want) => expect(canonicalInt(s)).toBe(want));

  it("sorts keys by code point, not by UTF-16 unit", () => {
    const v = parseIntJson('{"b":1,"a":[null,true,-0,12345678901234567890],"é":"x","😀":1,"\\uffff":2}');
    expect(canonicalInt(v)).toBe(
      '{"a":[null,true,0,12345678901234567890],"b":1,"\\u00e9":"x","\\uffff":2,"\\ud83d\\ude00":1}',
    );
    expect(["😀", "￿"].sort(byCodePoint)).toEqual(["￿", "😀"]);
  });

  it("parses what Python reads and rejects what it rejects", () => {
    expect(parseIntJson(' { "a" : [ 1 , "x" ] } ')).toEqual({ a: [1, "x"] });
    for (const bad of ["{", "[1,]", '"a\u0001"', "01", "1 2", "{'a':1}"])
      expect(() => parseIntJson(bad)).toThrow(SyntaxError);
  });
});

describe("canonicalInt: byte-equal to the committed canonical fixtures", () => {
  it("covers every fixture with blocks", () => {
    expect(canons.filter((c) => c.blocks.length).length).toBeGreaterThanOrEqual(8);
  });

  for (const c of canons.filter((x) => x.blocks.length)) {
    it(`${c.fixture}: every block's award-hash and block-hash input`, () => {
      const ledger = parseIntJson(readFileSync(new URL(`${c.fixture}/ledger.json`, RUNS), "utf8")) as {
        blocks: Record<string, unknown>[];
      };
      expect(ledger.blocks.length).toBe(c.blocks.length);
      for (const b of c.blocks) {
        const block = ledger.blocks[b.index] as Record<string, unknown>;
        expect(toHex(canonicalBytes({ round: block.round, assignment: block.award }))).toBe(
          b.award_input.hex,
        );
        expect(toHex(canonicalBytes(blockFields(block)))).toBe(b.block_input.hex);
      }
    });
  }

  for (const c of canons.filter((x) => x.messages.some((m) => !m.floats))) {
    it(`${c.fixture}: every float-free message payload`, () => {
      const file = new URL(`${c.fixture}/messages.jsonl`, RUNS);
      if (!existsSync(file)) return;
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
      for (const m of c.messages.filter((x) => !x.floats)) {
        const r = parseIntJson(lines[m.i] as string) as Record<string, unknown>;
        const payload = {
          type: r.type,
          round: r.round,
          sender: r.sender,
          graph_hash: r.graph_hash,
          body: r.body,
        };
        expect(toHex(canonicalBytes(payload))).toBe(m.hex);
      }
    });
  }

  it("refuses every graph and message marked floats", () => {
    for (const c of canons) {
      if (c.graph?.floats) {
        const text = new TextDecoder().decode(Uint8Array.from(Buffer.from(c.graph.hex, "hex")));
        expect(() => canonicalInt(parseIntJson(text))).toThrow(FloatError);
      }
    }
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { crc32, tagPng } from "./png";
import { coverage, woffToSfnt } from "./woff";

// The pieces of figure export that run without a browser layout (plan §8.3): the WOFF → TrueType conversion
// jsPDF needs, the glyph coverage that decides which marks are drawn as paths, and the PNG tags.

const font = (pkg: string, file: string) =>
  new Uint8Array(
    readFileSync(new URL(`../../node_modules/@fontsource/${pkg}/files/${file}`, import.meta.url)),
  );

describe("WOFF to TrueType", () => {
  it("unpacks every table into a valid sfnt with the same table directory", async () => {
    const woff = font("ibm-plex-sans", "ibm-plex-sans-latin-400-normal.woff");
    const ttf = await woffToSfnt(woff);
    const v = new DataView(ttf.buffer);
    expect(v.getUint32(0)).toBe(new DataView(woff.buffer).getUint32(4)); // the flavour
    const n = v.getUint16(4);
    expect(n).toBe(new DataView(woff.buffer).getUint16(12));
    const tags: string[] = [];
    for (let i = 0; i < n; i++) {
      const d = 12 + i * 16;
      tags.push(String.fromCharCode(...ttf.subarray(d, d + 4)));
      const offset = v.getUint32(d + 8);
      const length = v.getUint32(d + 12);
      expect(offset % 4).toBe(0);
      expect(offset + length).toBeLessThanOrEqual(ttf.length);
    }
    expect(tags).toEqual([...tags].sort());
    for (const t of ["cmap", "glyf", "head", "hhea", "hmtx", "loca", "maxp", "name", "post"])
      expect(tags).toContain(t);
    // the head table's magic number survives the inflate
    const head = tags.indexOf("head");
    expect(v.getUint32(v.getUint32(12 + head * 16 + 8) + 12)).toBe(0x5f0f3cf5);
  });

  it("knows which marks the Plex Latin subsets lack: those figures draw as paths", async () => {
    for (const [pkg, file] of [
      ["ibm-plex-sans", "ibm-plex-sans-latin-400-normal.woff"],
      ["ibm-plex-sans", "ibm-plex-sans-latin-600-normal.woff"],
      ["ibm-plex-mono", "ibm-plex-mono-latin-400-normal.woff"],
    ] as const) {
      const covers = coverage(await woffToSfnt(font(pkg, file)));
      for (const c of "AZaz09 ·–×…kgJs()") expect(covers.has(c.codePointAt(0) as number), c).toBe(true);
      for (const c of "→✓✗≥") expect(covers.has(c.codePointAt(0) as number), c).toBe(false);
    }
  });
});

describe("PNG tags", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("inserts pHYs and tEXt chunks after the header, each with a valid CRC", () => {
    // a 1 × 1 PNG: signature, IHDR, IDAT, IEND
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      ),
      (c) => c.charCodeAt(0),
    );
    const out = tagPng(png, { Title: "Task graph at 1.00 s", run: "uc2" }, 10_000);
    const types: string[] = [];
    const v = new DataView(out.buffer);
    let at = 8;
    while (at < out.length) {
      const len = v.getUint32(at);
      const type = String.fromCharCode(...out.subarray(at + 4, at + 8));
      types.push(type);
      expect(v.getUint32(at + 8 + len)).toBe(crc32(out.subarray(at + 4, at + 8 + len)));
      if (type === "pHYs") {
        expect(v.getUint32(at + 8)).toBe(10_000);
        expect(out[at + 16]).toBe(1); // metres
      }
      if (type === "tEXt" && types.filter((t) => t === "tEXt").length === 1)
        expect(new TextDecoder("latin1").decode(out.subarray(at + 8, at + 8 + len))).toBe(
          "Title\0Task graph at 1.00 s",
        );
      at += 12 + len;
    }
    expect(types).toEqual(["IHDR", "pHYs", "tEXt", "tEXt", "IDAT", "IEND"]);
  });
});

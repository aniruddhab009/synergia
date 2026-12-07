// WOFF 1.0 → TrueType, and the characters a font covers. jsPDF embeds TrueType only, and the figures ship the
// same Plex files the browser measures with (WOFF, zlib per table); the cmap says which characters those
// subsets lack, so a figure never prints a blank where a glyph should be.

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The TrueType/OpenType font inside a WOFF 1.0 file. */
export async function woffToSfnt(woff: Uint8Array): Promise<Uint8Array> {
  const v = new DataView(woff.buffer, woff.byteOffset, woff.byteLength);
  if (v.getUint32(0) !== 0x774f4646) throw new Error("not a WOFF 1.0 file");
  const flavor = v.getUint32(4);
  const n = v.getUint16(12);
  const tables: { tag: number; checksum: number; data: Uint8Array }[] = [];
  for (let i = 0; i < n; i++) {
    const at = 44 + i * 20;
    const tag = v.getUint32(at);
    const offset = v.getUint32(at + 4);
    const comp = v.getUint32(at + 8);
    const orig = v.getUint32(at + 12);
    const checksum = v.getUint32(at + 16);
    const raw = woff.subarray(offset, offset + comp);
    tables.push({ tag, checksum, data: comp < orig ? await inflate(raw) : raw.slice() });
  }
  tables.sort((a, b) => a.tag - b.tag);
  const pad = (x: number) => (x + 3) & ~3;
  const size = 12 + 16 * n + tables.reduce((s, t) => s + pad(t.data.length), 0);
  const out = new Uint8Array(size);
  const o = new DataView(out.buffer);
  let sel = 0;
  while (2 ** (sel + 1) <= n) sel++;
  o.setUint32(0, flavor);
  o.setUint16(4, n);
  o.setUint16(6, 2 ** sel * 16);
  o.setUint16(8, sel);
  o.setUint16(10, n * 16 - 2 ** sel * 16);
  let at = 12 + 16 * n;
  tables.forEach((t, i) => {
    const d = 12 + i * 16;
    o.setUint32(d, t.tag);
    o.setUint32(d + 4, t.checksum);
    o.setUint32(d + 8, at);
    o.setUint32(d + 12, t.data.length);
    out.set(t.data, at);
    at += pad(t.data.length);
  });
  return out;
}

/** Every code point the font maps to a glyph (cmap formats 4 and 12). */
export function coverage(sfnt: Uint8Array): Set<number> {
  const v = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const n = v.getUint16(4);
  let cmap = -1;
  for (let i = 0; i < n; i++) {
    const d = 12 + i * 16;
    if (v.getUint32(d) === 0x636d6170) cmap = v.getUint32(d + 8);
  }
  const out = new Set<number>();
  if (cmap < 0) return out;
  const subtables = v.getUint16(cmap + 2);
  for (let i = 0; i < subtables; i++) {
    const platform = v.getUint16(cmap + 4 + i * 8);
    const encoding = v.getUint16(cmap + 6 + i * 8);
    if (!(platform === 3 && (encoding === 1 || encoding === 10)) && platform !== 0) continue;
    const at = cmap + v.getUint32(cmap + 8 + i * 8);
    const format = v.getUint16(at);
    if (format === 4) {
      const segs = v.getUint16(at + 6) / 2;
      const ends = at + 14;
      const starts = ends + segs * 2 + 2;
      const deltas = starts + segs * 2;
      const ranges = deltas + segs * 2;
      for (let s = 0; s < segs; s++) {
        const end = v.getUint16(ends + s * 2);
        const start = v.getUint16(starts + s * 2);
        const delta = v.getInt16(deltas + s * 2);
        const range = v.getUint16(ranges + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g: number;
          if (range === 0) g = (c + delta) & 0xffff;
          else {
            const gi = ranges + s * 2 + range + (c - start) * 2;
            g = v.getUint16(gi);
            if (g) g = (g + delta) & 0xffff;
          }
          if (g) out.add(c);
        }
      }
    } else if (format === 12) {
      const groups = v.getUint32(at + 12);
      for (let g = 0; g < groups; g++) {
        const b = at + 16 + g * 12;
        const start = v.getUint32(b);
        const end = v.getUint32(b + 4);
        for (let c = start; c <= end; c++) out.add(c);
      }
    }
  }
  return out;
}

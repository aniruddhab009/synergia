// PNG stills (plan §8.3): an SVG figure drawn onto a canvas at the chosen pixel size, then tagged with its
// caption (tEXt) and its print resolution (pHYs), so it is placed at its intended width.

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Latin-1 text, as tEXt requires; anything else becomes "?". */
const latin1 = (s: string) => Uint8Array.from(s, (c) => (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 63));

/** The PNG with tEXt entries (keyword → text) and a pHYs resolution, inserted after the header. */
export function tagPng(png: Uint8Array, text: Record<string, string>, pixelsPerMetre: number): Uint8Array {
  const ihdrEnd = 8 + 12 + new DataView(png.buffer, png.byteOffset).getUint32(8);
  const phys = new Uint8Array(9);
  const pv = new DataView(phys.buffer);
  pv.setUint32(0, Math.round(pixelsPerMetre));
  pv.setUint32(4, Math.round(pixelsPerMetre));
  phys[8] = 1;
  const extra = [
    chunk("pHYs", phys),
    ...Object.entries(text).map(([k, v]) => {
      const key = latin1(k);
      const val = latin1(v);
      const d = new Uint8Array(key.length + 1 + val.length);
      d.set(key);
      d.set(val, key.length + 1);
      return chunk("tEXt", d);
    }),
  ];
  const size = png.length + extra.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(size);
  out.set(png.subarray(0, ihdrEnd));
  let at = ihdrEnd;
  for (const c of extra) {
    out.set(c, at);
    at += c.length;
  }
  out.set(png.subarray(ihdrEnd), at);
  return out;
}

/** An SVG file (fonts embedded) drawn at `width` × `height` pixels. */
export async function rasterise(svgText: string, width: number, height: number): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.decoding = "sync";
    img.src = url;
    await img.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    const c = canvas.getContext("2d");
    if (!c) throw new Error("This browser cannot draw a PNG.");
    c.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
    if (!blob) throw new Error("The PNG could not be encoded.");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

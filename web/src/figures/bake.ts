import { type FigureFont, figureFamily, figureWeight, fontFaceCss, MONO, SANS } from "./fonts";

// A figure is a plain SVG (plan §8.3): every colour, width and font written as an attribute in sRGB, no
// classes, no CSS variables, no HTML. These functions turn what the app draws (themed SVG, and HTML labels
// over it) into that form, check it (smallest label in points, nothing outside the frame, no glyph the
// embedded fonts lack) and serialise it with the fonts embedded.

export const SVGNS = "http://www.w3.org/2000/svg";
const PT_PER_MM = 72 / 25.4;

// ------------------------------------------------------------------------------------------ colours
let ctx: CanvasRenderingContext2D | null = null;
const seen = new Map<string, [number, number, number, number]>();

/** Any CSS colour (OKLCH, color-mix, named) as sRGB 0–255 and alpha 0–1, read back from a canvas pixel. */
export function rgba(css: string): [number, number, number, number] | null {
  if (!css || css === "none" || css.startsWith("url(")) return null;
  const hit = seen.get(css);
  if (hit) return hit;
  ctx ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", {
    willReadFrequently: true,
  });
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "#000";
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
  const out: [number, number, number, number] = [r, g, b, a / 255];
  seen.set(css, out);
  return out;
}

const hex = ([r, g, b]: [number, number, number, number]) =>
  `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;

/** Set `name` (fill or stroke) and its opacity from a computed colour. */
function paint(el: Element, name: "fill" | "stroke", css: string, opacity: string) {
  if (css.startsWith("url(")) {
    el.setAttribute(name, css.replace(/url\("?([^")]*)"?\)/, "url($1)"));
    return;
  }
  const c = rgba(css);
  if (!c || c[3] === 0) {
    el.setAttribute(name, "none");
    return;
  }
  el.setAttribute(name, hex(c));
  const a = c[3] * Number(opacity || 1);
  if (a < 0.999) el.setAttribute(`${name}-opacity`, a.toFixed(3));
  else el.removeAttribute(`${name}-opacity`);
}

// ------------------------------------------------------------------------------------------ SVG
const DROP = new Set(["title", "desc", "style", "script", "foreignObject", "metadata"]);
const TEXTY = new Set(["text", "tspan", "textPath"]);
const STROKE_PROPS = [
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dashoffset",
] as const;

/** Write one element's computed presentation as attributes. Returns false if it draws nothing. */
function bakeElement(src: Element, dst: Element): boolean {
  const cs = getComputedStyle(src);
  if (cs.display === "none" || cs.visibility === "hidden") return false;
  const tag = src.localName;
  if (tag === "svg" || tag === "g" || tag === "defs" || tag === "marker" || tag === "clipPath") {
    if (Number(cs.opacity) < 1) dst.setAttribute("opacity", cs.opacity);
    return true;
  }
  paint(dst, "fill", cs.fill, cs.fillOpacity);
  paint(dst, "stroke", cs.stroke, cs.strokeOpacity);
  if (cs.fillRule === "evenodd") dst.setAttribute("fill-rule", "evenodd");
  if (cs.stroke !== "none") {
    for (const p of STROKE_PROPS) dst.setAttribute(p, cs.getPropertyValue(p));
    const dash = cs.strokeDasharray;
    if (dash && dash !== "none") dst.setAttribute("stroke-dasharray", dash.replace(/px/g, ""));
    else dst.removeAttribute("stroke-dasharray");
  }
  for (const m of ["marker-start", "marker-mid", "marker-end"]) {
    const v = cs.getPropertyValue(m);
    if (v && v !== "none") dst.setAttribute(m, v.replace(/url\("?([^")]*)"?\)/, "url($1)"));
  }
  if (Number(cs.opacity) < 1) dst.setAttribute("opacity", cs.opacity);
  if (TEXTY.has(tag)) {
    dst.setAttribute("font-family", figureFamily(cs.fontFamily));
    dst.setAttribute("font-size", String(Number.parseFloat(cs.fontSize)));
    dst.setAttribute("font-weight", figureWeight(cs.fontWeight));
    if (tag === "text") dst.setAttribute("text-anchor", cs.textAnchor || "start");
  }
  return true;
}

/** A copy of a live, laid-out SVG element with every computed style written as attributes. A shape painted
 *  stroke-first (`paint-order: stroke`, the halo behind a marker) becomes two shapes: PDF has no paint order. */
export function bakeSvg(src: SVGElement): SVGElement {
  const dst = src.cloneNode(true) as SVGElement;
  const drop: Element[] = [];
  const split: Element[] = [];
  const walk = (s: Element, d: Element) => {
    if (DROP.has(s.localName) || !bakeElement(s, d)) {
      drop.push(d);
      return;
    }
    if (getComputedStyle(s).paintOrder.startsWith("stroke") && d.getAttribute("stroke") !== "none")
      split.push(d);
    const sc = s.children;
    const dc = d.children;
    for (let i = 0; i < sc.length; i++) walk(sc[i] as Element, dc[i] as Element);
  };
  walk(src, dst);
  for (const d of drop) d.remove();
  // a nested <svg> (an inline mark) becomes a group: PDF converters handle groups, not nested viewports
  for (const inner of [...dst.querySelectorAll("svg")]) {
    const n = (a: string, d = 0) => Number.parseFloat(inner.getAttribute(a) ?? "") || d;
    const vb = (inner.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
    const g = document.createElementNS(SVGNS, "g");
    let tf = `translate(${n("x")} ${n("y")})`;
    if (vb.length === 4 && vb[2] && vb[3])
      tf += ` scale(${n("width", vb[2]) / (vb[2] as number)} ${n("height", vb[3]) / (vb[3] as number)}) translate(${-(vb[0] as number)} ${-(vb[1] as number)})`;
    g.setAttribute("transform", tf);
    const op = inner.getAttribute("opacity");
    if (op) g.setAttribute("opacity", op);
    g.append(...inner.childNodes);
    inner.replaceWith(g);
  }
  for (const d of split) {
    const under = d.cloneNode(true) as Element;
    under.setAttribute("fill", "none");
    under.removeAttribute("fill-opacity");
    d.setAttribute("stroke", "none");
    d.before(under);
  }
  return dst;
}

// ------------------------------------------------------------------------------------------ HTML
/** The height of Plex's content area above the baseline, as a share of the whole (hhea 1025 / 1300). */
const ASCENT = 1025 / 1300;

function textRuns(node: Text, cs: CSSStyleDeclaration, ox: number, oy: number, out: Element) {
  const raw = node.data;
  const first = raw.search(/\S/);
  if (first < 0) return;
  const last = raw.length - (raw.match(/\s*$/)?.[0].length ?? 0);
  const range = document.createRange();
  // one run per line box (labels are single-line; a wrapped one is split where it wraps)
  const lines: { s: number; e: number; r: DOMRect }[] = [];
  range.setStart(node, first);
  range.setEnd(node, last);
  const rects = range.getClientRects();
  if (rects.length <= 1) {
    const r = range.getBoundingClientRect();
    if (r.width) lines.push({ s: first, e: last, r });
  } else {
    let s = first;
    let top: number | null = null;
    for (let i = first; i < last; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getBoundingClientRect();
      if (top !== null && Math.abs(r.top - top) > 2) {
        range.setStart(node, s);
        range.setEnd(node, i);
        lines.push({ s, e: i, r: range.getBoundingClientRect() });
        s = i;
      }
      top = r.top;
    }
    range.setStart(node, s);
    range.setEnd(node, last);
    lines.push({ s, e: last, r: range.getBoundingClientRect() });
  }
  const fill = rgba(cs.color);
  if (!fill || fill[3] === 0) return;
  for (const { s, e, r } of lines) {
    const str = raw.slice(s, e).replace(/\s+/g, " ").trim();
    if (!str) continue;
    const t = document.createElementNS(SVGNS, "text");
    t.setAttribute("x", (r.left - ox).toFixed(2));
    t.setAttribute("y", (r.top - oy + r.height * ASCENT).toFixed(2));
    t.setAttribute("font-family", figureFamily(cs.fontFamily));
    t.setAttribute("font-size", String(Number.parseFloat(cs.fontSize)));
    t.setAttribute("font-weight", figureWeight(cs.fontWeight));
    t.setAttribute("fill", hex(fill));
    if (fill[3] < 0.999) t.setAttribute("fill-opacity", fill[3].toFixed(3));
    t.textContent = str;
    out.append(t);
  }
}

function box(x: number, y: number, w: number, h: number, rx: number): SVGRectElement {
  const r = document.createElementNS(SVGNS, "rect");
  r.setAttribute("x", x.toFixed(2));
  r.setAttribute("y", y.toFixed(2));
  r.setAttribute("width", Math.max(0, w).toFixed(2));
  r.setAttribute("height", Math.max(0, h).toFixed(2));
  if (rx > 0) r.setAttribute("rx", rx.toFixed(2));
  return r;
}

/** HTML (labels over a scene: backgrounds, borders, inline SVG marks, text) as SVG in coordinates relative to
 *  (ox, oy) in CSS pixels. Hidden, screen-reader-only and `data-figure-skip` elements are left out. */
export function htmlToSvg(el: Element, ox: number, oy: number, out: Element) {
  if (el instanceof SVGSVGElement) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const baked = bakeSvg(el);
    const g = document.createElementNS(SVGNS, "g");
    const vb = el.viewBox.baseVal;
    const sx = vb?.width ? r.width / vb.width : 1;
    const sy = vb?.height ? r.height / vb.height : 1;
    g.setAttribute(
      "transform",
      `translate(${(r.left - ox).toFixed(2)} ${(r.top - oy).toFixed(2)}) scale(${sx.toFixed(4)} ${sy.toFixed(4)})` +
        (vb?.width ? ` translate(${-vb.x} ${-vb.y})` : ""),
    );
    const op = baked.getAttribute("opacity");
    if (op) g.setAttribute("opacity", op);
    g.append(...baked.childNodes);
    out.append(g);
    return;
  }
  if (!(el instanceof HTMLElement)) return;
  if (el.hidden || el.classList.contains("sr-only") || el.hasAttribute("data-figure-skip")) return;
  if (el.localName === "canvas") return;
  const cs = getComputedStyle(el);
  if (cs.display === "none" || cs.visibility === "hidden") return;
  let g: Element = out;
  if (Number(cs.opacity) < 1) {
    g = document.createElementNS(SVGNS, "g");
    g.setAttribute("opacity", cs.opacity);
    out.append(g);
  }
  const r = el.getBoundingClientRect();
  const x = r.left - ox;
  const y = r.top - oy;
  const rx = Number.parseFloat(cs.borderTopLeftRadius) || 0;
  const bg = rgba(cs.backgroundColor);
  if (bg && bg[3] > 0 && r.width && r.height) {
    const b = box(x, y, r.width, r.height, rx);
    b.setAttribute("fill", hex(bg));
    if (bg[3] < 0.999) b.setAttribute("fill-opacity", bg[3].toFixed(3));
    g.append(b);
  }
  const side = (w: string, c: string) => {
    const width = Number.parseFloat(w) || 0;
    const col = rgba(c);
    return width > 0 && col && col[3] > 0 ? { width, col } : null;
  };
  const t = side(cs.borderTopWidth, cs.borderTopColor);
  const rt = side(cs.borderRightWidth, cs.borderRightColor);
  const bt = side(cs.borderBottomWidth, cs.borderBottomColor);
  const l = side(cs.borderLeftWidth, cs.borderLeftColor);
  const same =
    t && rt && bt && l && [rt, bt, l].every((s) => s.width === t.width && hex(s.col) === hex(t.col));
  if (same && t) {
    const b = box(x + t.width / 2, y + t.width / 2, r.width - t.width, r.height - t.width, rx);
    b.setAttribute("fill", "none");
    b.setAttribute("stroke", hex(t.col));
    b.setAttribute("stroke-width", String(t.width));
    if (t.col[3] < 0.999) b.setAttribute("stroke-opacity", t.col[3].toFixed(3));
    g.append(b);
  } else
    for (const [s, bx] of [
      [t, () => box(x, y, r.width, t?.width ?? 0, 0)],
      [rt, () => box(x + r.width - (rt?.width ?? 0), y, rt?.width ?? 0, r.height, 0)],
      [bt, () => box(x, y + r.height - (bt?.width ?? 0), r.width, bt?.width ?? 0, 0)],
      [l, () => box(x, y, l?.width ?? 0, r.height, 0)],
    ] as const) {
      if (!s) continue;
      const b = bx();
      b.setAttribute("fill", hex(s.col));
      if (s.col[3] < 0.999) b.setAttribute("fill-opacity", s.col[3].toFixed(3));
      g.append(b);
    }
  for (const c of el.childNodes) {
    if (c.nodeType === Node.TEXT_NODE) textRuns(c as Text, cs, ox, oy, g);
    else if (c.nodeType === Node.ELEMENT_NODE) htmlToSvg(c as Element, ox, oy, g);
  }
}

// ------------------------------------------------------------------------------------------ glyphs
/** Marks the Plex Latin subsets do not have, drawn as strokes inside the advance the browser gave them:
 *  x across the advance (0–1), y in em above the baseline; the stroke width in em. */
const GLYPHS: Record<string, { d: [number, number][][]; w: number }> = {
  "→": {
    d: [
      [
        [0.1, -0.32],
        [0.9, -0.32],
      ],
      [
        [0.64, -0.53],
        [0.9, -0.32],
        [0.64, -0.11],
      ],
    ],
    w: 0.075,
  },
  "✓": {
    d: [
      [
        [0.14, -0.36],
        [0.4, -0.1],
        [0.88, -0.66],
      ],
    ],
    w: 0.09,
  },
  "✗": {
    d: [
      [
        [0.2, -0.64],
        [0.8, -0.06],
      ],
      [
        [0.8, -0.64],
        [0.2, -0.06],
      ],
    ],
    w: 0.085,
  },
  "≥": {
    d: [
      [
        [0.18, -0.68],
        [0.82, -0.48],
        [0.18, -0.28],
      ],
      [
        [0.18, -0.1],
        [0.82, -0.1],
      ],
    ],
    w: 0.065,
  },
};

const fontFor = (fonts: FigureFont[], t: Element) => {
  const fam = t.getAttribute("font-family") === MONO ? MONO : SANS;
  const w = t.getAttribute("font-weight") === "bold" ? "bold" : "normal";
  return (
    fonts.find((f) => f.family === fam && f.weight === w) ?? fonts.find((f) => f.family === fam) ?? fonts[0]
  );
};

/** Draw the marks the embedded fonts lack as paths, so the PDF and the SVG show them wherever they are opened.
 *  The text must be laid out in the document. Returns the characters no font and no drawn mark covers. */
export function drawMissingGlyphs(svg: SVGSVGElement, fonts: FigureFont[]): string[] {
  const missing = new Set<string>();
  for (const t of [...svg.querySelectorAll("text")]) {
    const font = fontFor(fonts, t);
    const s = t.textContent ?? "";
    const lacks = [...s].filter((c) => c.trim() && !font?.covers.has(c.codePointAt(0) ?? 0));
    if (!lacks.length) continue;
    if (t.children.length || lacks.some((c) => !GLYPHS[c] || c.length !== 1)) {
      for (const c of lacks) if (!GLYPHS[c] || t.children.length) missing.add(c);
      continue;
    }
    const tt = t as SVGTextElement;
    const size = Number(t.getAttribute("font-size") ?? 12);
    const colour = t.getAttribute("fill") ?? "#000";
    const alpha = t.getAttribute("fill-opacity");
    const parts: Element[] = [];
    let i = 0;
    while (i < s.length) {
      const g = GLYPHS[s[i] as string];
      if (g && lacks.includes(s[i] as string)) {
        const ext = tt.getExtentOfChar(i);
        const base = tt.getStartPositionOfChar(i).y;
        const p = document.createElementNS(SVGNS, "path");
        p.setAttribute(
          "d",
          g.d
            .map((line) =>
              line
                .map(
                  ([u, v], k) =>
                    `${k ? "L" : "M"}${(ext.x + u * ext.width).toFixed(2)} ${(base + v * size).toFixed(2)}`,
                )
                .join(""),
            )
            .join(""),
        );
        p.setAttribute("fill", "none");
        p.setAttribute("stroke", colour);
        if (alpha) p.setAttribute("stroke-opacity", alpha);
        p.setAttribute("stroke-width", (g.w * size).toFixed(2));
        p.setAttribute("stroke-linecap", "round");
        p.setAttribute("stroke-linejoin", "round");
        parts.push(p);
        i += 1;
        continue;
      }
      let j = i;
      while (j < s.length && !(GLYPHS[s[j] as string] && lacks.includes(s[j] as string))) j++;
      const run = s.slice(i, j);
      if (run.trim()) {
        const lead = run.length - run.trimStart().length;
        const at = tt.getStartPositionOfChar(i + lead);
        const piece = t.cloneNode(false) as Element;
        piece.setAttribute("x", at.x.toFixed(2));
        piece.setAttribute("y", at.y.toFixed(2));
        piece.setAttribute("text-anchor", "start");
        piece.textContent = run.trim();
        parts.push(piece);
      }
      i = j;
    }
    t.replaceWith(...parts);
  }
  return [...missing];
}

// ------------------------------------------------------------------------------------------ checks
export interface Inspection {
  /** the smallest label in the figure, in points at its printed size */
  minPt: number;
  /** labels outside the frame */
  clipped: number;
  /** pairs of labels drawn over each other */
  overlaps: number;
  /** robot markers drawn (identity in greyscale) */
  markers: number;
  missing: string[];
}

/** What the figure looks like printed: `ptPerUnit` is points per user unit of the root. */
export function inspect(svg: SVGSVGElement, ptPerUnit: number, missing: string[]): Inspection {
  const vb = svg.viewBox.baseVal;
  const root = svg.getCTM()?.inverse();
  let minPt = Number.POSITIVE_INFINITY;
  let clipped = 0;
  const boxes: DOMRect[] = [];
  for (const t of svg.querySelectorAll<SVGTextElement>("text")) {
    const m = t.getCTM();
    const k = m && root ? root.multiply(m) : null;
    const scale = k ? Math.sqrt(Math.abs(k.a * k.d - k.b * k.c)) : 1;
    minPt = Math.min(minPt, Number(t.getAttribute("font-size") ?? 0) * scale * ptPerUnit);
    const b = t.getBBox();
    const p = (x: number, y: number) => new DOMPoint(x, y).matrixTransform(k ?? new DOMMatrix());
    const a = p(b.x, b.y);
    const c = p(b.x + b.width, b.y + b.height);
    const r = new DOMRect(Math.min(a.x, c.x), Math.min(a.y, c.y), Math.abs(c.x - a.x), Math.abs(c.y - a.y));
    if (r.width === 0) continue;
    if (
      r.left < vb.x - 0.5 ||
      r.top < vb.y - 0.5 ||
      r.right > vb.x + vb.width + 0.5 ||
      r.bottom > vb.y + vb.height + 0.5
    )
      clipped++;
    // overlaps are judged on the ink, not the em box: the lines of one label sit closer than their em boxes
    boxes.push(new DOMRect(r.x + r.width * 0.02, r.y + r.height * 0.22, r.width * 0.96, r.height * 0.62));
  }
  let overlaps = 0;
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i] as DOMRect;
      const b = boxes[j] as DOMRect;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 0 && h > 0 && w * h > 0.15 * Math.min(a.width * a.height, b.width * b.height)) overlaps++;
    }
  return {
    minPt: Number.isFinite(minPt) ? minPt : 0,
    clipped,
    overlaps,
    markers: svg.querySelectorAll("[data-marker]").length,
    missing,
  };
}

// ------------------------------------------------------------------------------------------ the file
/** Give every kept id a short, XML-safe name (React's ids are not), and drop the ones nothing refers to. */
function renameIds(svg: Element) {
  const refs = new Map<string, string>();
  const all = [svg, ...svg.querySelectorAll("*")];
  const used = new Set<string>();
  for (const el of all)
    for (const a of el.attributes) {
      for (const m of a.value.matchAll(/url\(#([^)]+)\)/g)) used.add(m[1] as string);
      if (a.name.endsWith("href") && a.value.startsWith("#")) used.add(a.value.slice(1));
    }
  let n = 0;
  for (const el of all) {
    if (!el.id) continue;
    if (used.has(el.id)) {
      const id = `f${n++}`;
      refs.set(el.id, id);
      el.id = id;
    } else el.removeAttribute("id");
  }
  for (const el of all)
    for (const a of [...el.attributes]) {
      if (a.value.includes("url(#"))
        el.setAttribute(
          a.name,
          a.value.replace(/url\(#([^)]+)\)/g, (_, id) => `url(#${refs.get(id) ?? id})`),
        );
      if (a.name.endsWith("href") && a.value.startsWith("#"))
        el.setAttribute(a.name, `#${refs.get(a.value.slice(1)) ?? a.value.slice(1)}`);
    }
}

const KEEP = new Set(
  "viewBox preserveAspectRatio width height x y x1 x2 y1 y2 cx cy r rx ry d points transform href xlink:href offset opacity text-anchor dominant-baseline letter-spacing refX refY markerWidth markerHeight markerUnits orient id patternUnits gradientUnits".split(
    " ",
  ),
);
const KEEP_PREFIX = /^(xmlns|xml:|fill|stroke|font-|marker-|clip-|stop-)/;

/** Drop everything that is not drawing: classes, styles, data and ARIA attributes, unreferenced ids. */
export function clean(svg: Element) {
  for (const el of [svg, ...svg.querySelectorAll("*")])
    for (const a of [...el.attributes])
      if (!KEEP.has(a.name) && !KEEP_PREFIX.test(a.name)) el.removeAttribute(a.name);
  renameIds(svg);
}

export interface Caption {
  title: string;
  caption: string;
  /** the run, round and time the figure shows: metadata, never in the artwork */
  meta: Record<string, string>;
}

/** The figure as an SVG file: physical size, title and caption, metadata, and the fonts embedded. */
export function serialise(svg: SVGSVGElement, widthMm: number, fonts: FigureFont[], cap: Caption): string {
  const out = svg.cloneNode(true) as SVGSVGElement;
  clean(out);
  const vb = svg.viewBox.baseVal;
  out.setAttribute("xmlns", SVGNS);
  out.setAttribute("width", `${widthMm.toFixed(1)}mm`);
  out.setAttribute("height", `${((widthMm * vb.height) / vb.width).toFixed(1)}mm`);
  const title = document.createElementNS(SVGNS, "title");
  title.textContent = cap.title;
  const desc = document.createElementNS(SVGNS, "desc");
  desc.textContent = cap.caption;
  const meta = document.createElementNS(SVGNS, "metadata");
  const fig = document.createElementNS("urn:synergia:figure", "synergia:figure");
  for (const [k, v] of Object.entries(cap.meta)) fig.setAttribute(k, v);
  meta.append(fig);
  const defs = document.createElementNS(SVGNS, "defs");
  const style = document.createElementNS(SVGNS, "style");
  style.textContent = fontFaceCss(fonts);
  defs.append(style);
  out.prepend(title, desc, meta, defs);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(out)}\n`;
}

export const mmToPt = (mm: number) => mm * PT_PER_MM;

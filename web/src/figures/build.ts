import { SHAPES } from "@/components/RobotMark";
import { loadViz, paintDag, prepareAlloc, prepareDag } from "@/mission/dag";
import type { Derived } from "@/replay/log";
import type { Run } from "@/replay/run";
import type { StillParts } from "@/stage3d/still";
import {
  bakeSvg,
  type Caption,
  clean,
  drawMissingGlyphs,
  htmlToSvg,
  type Inspection,
  inspect,
  mmToPt,
  rgba,
  SVGNS,
} from "./bake";
import { type FigureFont, SANS } from "./fonts";

// The four figure types (plan §8.3): the task graph and a round's allocation (Graphviz, laid out in the
// direction that prints larger), the 2D plan, and a 3D still. Each is built in the light theme inside an
// off-screen host, checked as it will print, and kept attached so it can be measured and drawn into a PDF.

export type Kind = "tasks" | "allocation" | "plan" | "still";

export const WIDTHS = { column: 85, full: 175 } as const;
export type Width = keyof typeof WIDTHS;
/** The smallest label a figure may print (points). */
export const MIN_PT = 7;
/** Labels added for print (the legend, a still's labels) are set at this size. */
const LABEL_PT = 7.5;
/** The tallest a figure may be: an A4 text block. */
const MAX_H_MM = 230;
/** Graphviz figures never print larger than their natural size (11 pt labels). */
const MAX_SCALE = 1;

export interface Built {
  svg: SVGSVGElement;
  widthMm: number;
  heightMm: number;
  /** points per user unit, as printed */
  ptPerUnit: number;
  check: Inspection;
  cap: Caption;
  /** a still's picture size, in pixels */
  pixels?: { width: number; height: number };
}

const hexOf = (css: string) => {
  const c = rgba(css);
  return c
    ? `#${c
        .slice(0, 3)
        .map((x) => x.toString(16).padStart(2, "0"))
        .join("")}`
    : "#000000";
};

/** A theme token as the off-screen host resolves it. */
export function token(host: HTMLElement, name: string): string {
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  host.append(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  return hexOf(c);
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/** "Robots: ● R1  ▲ R2": marker and ID together, at `size` user units. */
function legend(host: HTMLElement, run: Run, ids: string[], x: number, y: number, size: number) {
  const g = el("g", {});
  const ink = token(host, "--ink");
  let at = x;
  const label = el("text", {
    x: at,
    y: y + size,
    "font-family": SANS,
    "font-size": size,
    "font-weight": "normal",
    fill: token(host, "--ink-muted"),
  });
  label.textContent = "Robots:";
  g.append(label);
  at += size * 3.6;
  for (const id of ids) {
    const n = run.n(id);
    const m = el("path", {
      d: (SHAPES[n] ?? SHAPES[1])?.path ?? "",
      fill: token(host, `--robot-${n}`),
      transform: `translate(${at} ${y + size * 0.12}) scale(${size / 12})`,
      "data-marker": id,
    });
    const t = el("text", {
      x: at + size * 1.25,
      y: y + size,
      "font-family": SANS,
      "font-size": size,
      "font-weight": "bold",
      fill: ink,
    });
    t.textContent = id;
    g.append(m, t);
    at += size * (1.25 + 0.62 * id.length + 1.1);
  }
  return g;
}

/** Tag the robot markers (RobotShape's paths) so the check can count them. */
function markShapes(content: Element) {
  for (const p of content.querySelectorAll("path")) {
    const shape = Object.entries(SHAPES).find(([, s]) => s.path === p.getAttribute("d"));
    if (shape) p.setAttribute("data-marker", `shape-${shape[0]}`);
  }
}

/** Wrap content in a figure root inside `host`, draw the marks the fonts lack, frame it and check it. */
function finish(
  host: HTMLElement,
  content: SVGGElement,
  fonts: FigureFont[],
  frame: (bbox: DOMRect) => { vb: [number, number, number, number]; ptPerUnit: number; widthMm: number },
  cap: Caption,
): Built {
  const svg = el("svg", { xmlns: SVGNS }) as SVGSVGElement;
  svg.append(content);
  host.append(svg);
  const missing = drawMissingGlyphs(svg, fonts);
  const b = content.getBBox();
  const { vb, ptPerUnit, widthMm } = frame(new DOMRect(b.x, b.y, b.width, b.height));
  svg.setAttribute("viewBox", vb.map((v) => v.toFixed(2)).join(" "));
  svg.setAttribute("width", String(vb[2]));
  svg.setAttribute("height", String(vb[3]));
  const check = inspect(svg, ptPerUnit, missing);
  return { svg, widthMm, heightMm: (widthMm * vb[3]) / vb[2], ptPerUnit, check, cap };
}

/** Lay out a Graphviz graph in both directions and keep the one that prints larger. */
async function graphviz(
  host: HTMLElement,
  dot: string,
  widthMm: number,
  mark: (svg: SVGSVGElement) => void,
): Promise<{ content: SVGGElement; scale: number; width: number }> {
  const viz = await loadViz();
  const target = mmToPt(widthMm);
  const maxH = mmToPt(MAX_H_MM);
  let best: { content: SVGGElement; scale: number; width: number; height: number } | null = null;
  // the server's direction first: it wins a tie
  const own = /rankdir=(\w+)/.exec(dot)?.[1] ?? "LR";
  for (const dir of [own, own === "LR" ? "TB" : "LR"]) {
    const svg = viz.renderSVGElement(dot.replace(/rankdir=\w+/, `rankdir=${dir}`));
    host.append(svg);
    mark(svg);
    const vb = svg.viewBox.baseVal;
    const scale = Math.min(target / vb.width, maxH / vb.height, MAX_SCALE);
    const baked = bakeSvg(svg);
    svg.remove();
    const content = el("g", {}) as SVGGElement;
    content.append(...baked.childNodes);
    // the larger print wins; at the same size (both natural), the shorter figure
    const height = vb.height * scale;
    if (
      !best ||
      scale > best.scale + 1e-6 ||
      (Math.abs(scale - best.scale) <= 1e-6 && height < best.height - 1)
    )
      best = { content, scale, width: vb.width, height };
  }
  return best as { content: SVGGElement; scale: number; width: number };
}

/** The frame for a Graphviz figure: the figure's full width, the graph centred, a small margin. */
const graphFrame = (widthMm: number, scale: number) => (b: DOMRect) => {
  const w = mmToPt(widthMm) / scale;
  const pad = 4 / scale;
  const h = b.height + 2 * pad;
  return {
    vb: [b.x + b.width / 2 - w / 2, b.y - pad, w, h] as [number, number, number, number],
    ptPerUnit: scale,
    widthMm,
  };
};

export interface Ctx {
  host: HTMLElement;
  run: Run;
  d: Derived;
  t: number;
  fonts: FigureFont[];
  widthMm: number;
}

const at = (t: number) => `${t.toFixed(2)} s`;

export async function buildTasks({ host, run, d, t, fonts, widthMm }: Ctx): Promise<Built> {
  const dot = run.view.dag_dot;
  if (!dot) throw new Error("This run has no task graph.");
  const markers = (svg: SVGSVGElement) => {
    prepareDag(svg, false);
    paintDag(svg, run, d, undefined);
    for (const p of svg.querySelectorAll(".dag-robot")) {
      const id = d.tasks[(p.closest("[data-task]") as SVGGElement | null)?.dataset.task ?? ""]?.robot;
      if (id && p.getAttribute("d")) p.setAttribute("data-marker", id);
    }
  };
  const { content, scale } = await graphviz(host, dot, widthMm, markers);
  const robots = [...new Set(Object.values(d.tasks).map((s) => s.robot))].sort();
  const tmp = el("svg", {});
  tmp.append(content);
  host.append(tmp);
  const b = content.getBBox();
  tmp.remove();
  if (robots.length)
    content.append(legend(host, run, robots, b.x, b.y + b.height + 8 / scale, LABEL_PT / scale));
  const n = run.tasks().length;
  return finish(host, content, fonts, graphFrame(widthMm, scale), {
    title: `Task graph at ${at(t)}`,
    caption:
      `The task graph of run ${run.id} at ${at(t)}: ${n} task${n === 1 ? "" : "s"}, an arrow where one task ` +
      "must finish before another. A task's outline and corner marker are the robot's colour and shape; a " +
      "check marks a task done, a cross a failure; a dashed outline is still waiting.",
    meta: { run: run.id, kind: "task graph", time_s: t.toFixed(2), seq: String(d.seq) },
  });
}

export async function buildAllocation(ctx: Ctx, round: number): Promise<Built> {
  const { host, run, t, fonts, widthMm, d } = ctx;
  const rd = run.view.rounds.find((r) => r.round === round);
  if (!rd?.allocation_dot) throw new Error(`Round ${round} has no bids to draw.`);
  const markers = (svg: SVGSVGElement) => {
    prepareAlloc(svg, run);
    for (const p of svg.querySelectorAll(".alloc-mark")) {
      const g = p.closest("g.node") as SVGGElement | null;
      const id = g?.classList.contains("robot")
        ? g.id.replace(/^robot-/, "")
        : [...(g?.classList ?? [])].at(-1);
      if (id) p.setAttribute("data-marker", id);
    }
  };
  const { content, scale } = await graphviz(host, rd.allocation_dot, widthMm, markers);
  const won = Object.keys(rd.assignment ?? {}).length;
  return finish(host, content, fonts, graphFrame(widthMm, scale), {
    title: `Allocation, round ${round}`,
    caption:
      `Round ${round} of run ${run.id}: each robot's feasible bids, labelled with the predicted energy. The ` +
      `${won} award${won === 1 ? "" : "s"} (a heavy line in the winner's colour, with a check) are the ` +
      "allocator's result for the signed bids; a dashed line is a bid that lost.",
    meta: { run: run.id, kind: "allocation", round: String(round), time_s: t.toFixed(2), seq: String(d.seq) },
  });
}

/** The 2D plan is rendered by the dialog into `container` at the figure's pixel size; this converts it. */
export function buildPlan(ctx: Ctx, container: HTMLElement): Built {
  const { host, run, t, fonts, widthMm, d } = ctx;
  const root = container.firstElementChild as HTMLElement | null;
  if (!root) throw new Error("The plan is not drawn yet.");
  const r = root.getBoundingClientRect();
  const content = el("g", {}) as SVGGElement;
  htmlToSvg(root, r.left, r.top, content);
  markShapes(content);
  return finish(
    host,
    content,
    fonts,
    () => ({ vb: [0, 0, r.width, r.height], ptPerUnit: mmToPt(widthMm) / r.width, widthMm }),
    {
      title: `Plan view at ${at(t)}`,
      caption:
        `The workspace of run ${run.id} from above at ${at(t)}, in metres (scale bar 1 m): places, objects and ` +
        "robots at their recorded poses; each robot by its colour, shape and ID. Dashed lines are the routes " +
        "of tasks allocated and not yet finished.",
      meta: { run: run.id, kind: "plan", time_s: t.toFixed(2), seq: String(d.seq) },
    },
  );
}

/** Pixels across the 2D plan is rendered at, so its 12 px labels print at 7.5 pt. */
export const planPixels = (widthMm: number) => Math.round((12 * mmToPt(widthMm)) / LABEL_PT);

/** A 3D still: the stage's picture with each robot's tag re-set for print (marker, colour and ID at 7.5 pt),
 *  its bottom centre where the stage put it. The places are left to the caption and the plan figure: at a
 *  report's width their labels would cover the scene. */
export function buildStill(ctx: Ctx, parts: StillParts, scale: number): Built {
  const { host, run, t, fonts, widthMm, d } = ctx;
  const { width: W, height: H, origin, labels } = parts;
  const ptPerUnit = mmToPt(widthMm) / W;
  const size = LABEL_PT / ptPerUnit;
  const content = el("g", {}) as SVGGElement;
  content.append(
    el("rect", { x: 0, y: 0, width: W, height: H, fill: token(host, "--surface-page") }),
    el("image", { x: 0, y: 0, width: W, height: H, href: parts.image, preserveAspectRatio: "none" }),
  );
  const panel = token(host, "--surface-panel");
  const rule = token(host, "--line-rule");
  // a text element in the figure font, to measure each ID
  const probe = el("svg", {});
  host.append(probe);
  const chips: DOMRect[] = [];
  for (const w of labels) {
    const id = w.querySelector("button b")?.textContent?.trim();
    if (!id || !/^R\d+$/.test(id)) continue;
    const n = run.n(id);
    const a = w.getBoundingClientRect();
    const ax = a.left - origin.left;
    const ay = a.top - origin.top - size * 0.4;
    const text = el("text", {
      "font-family": SANS,
      "font-size": size,
      "font-weight": "bold",
      fill: token(host, `--robot-${n}`),
    });
    text.textContent = id;
    probe.append(text);
    const tw = (text as SVGTextElement).getComputedTextLength();
    const pad = size * 0.45;
    const mark = size * 0.85;
    const cw = pad + mark + size * 0.35 + tw + pad;
    const ch = size * 1.6;
    const x = ax - cw / 2;
    const y = ay - ch;
    const g = el("g", {});
    g.append(
      el("rect", {
        x,
        y,
        width: cw,
        height: ch,
        rx: size * 0.3,
        fill: panel,
        stroke: rule,
        "stroke-width": size * 0.08,
      }),
      el("path", {
        d: (SHAPES[n] ?? SHAPES[1])?.path ?? "",
        fill: token(host, `--robot-${n}`),
        transform: `translate(${x + pad} ${y + (ch - mark) / 2}) scale(${mark / 12})`,
        "data-marker": id,
      }),
    );
    text.setAttribute("x", String(x + pad + mark + size * 0.35));
    text.setAttribute("y", String(y + ch / 2 + size * 0.36));
    g.append(text);
    content.append(g);
    chips.push(new DOMRect(x, y, cw, ch));
  }
  probe.remove();
  const built = finish(host, content, fonts, () => ({ vb: [0, 0, W, H], ptPerUnit, widthMm }), {
    title: `3D still at ${at(t)}`,
    caption:
      `The recorded run ${run.id} in 3D at ${at(t)}, drawn from the recorded poses; each robot tagged with its ` +
      "colour, shape and ID.",
    meta: { run: run.id, kind: "3d still", time_s: t.toFixed(2), seq: String(d.seq), scale: `${scale}x` },
  });
  let overlaps = 0;
  for (let i = 0; i < chips.length; i++)
    for (let j = i + 1; j < chips.length; j++) {
      const p = chips[i] as DOMRect;
      const q = chips[j] as DOMRect;
      if (p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom) overlaps++;
    }
  return {
    ...built,
    check: { ...built.check, overlaps: Math.max(built.check.overlaps, overlaps) },
    pixels: { width: Math.round(W * scale), height: Math.round(H * scale) },
  };
}

/** The figure, cleaned, for svg2pdf (it reads attributes only). */
export function forPdf(svg: SVGSVGElement): SVGSVGElement {
  const out = svg.cloneNode(true) as SVGSVGElement;
  clean(out);
  return out;
}

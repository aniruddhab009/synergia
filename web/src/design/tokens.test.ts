import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrast, oklchToLinearSrgb, parseOklch } from "./color";

// The tokens as written in app.css, per theme block.
const css = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");

function theme(selector: string) {
  const start = css.indexOf(selector);
  const block = css.slice(start, css.indexOf("}", start));
  const vars: Record<string, ReturnType<typeof parseOklch>> = {};
  for (const m of block.matchAll(/--([\w-]+):\s*(oklch\([^)]*\))/g))
    vars[m[1] as string] = parseOklch(m[2] as string);
  return vars;
}

const themes = {
  dark: theme('[data-theme="dark"] {'),
  light: theme('[data-theme="light"] {'),
  // projector mode lifts the dark theme's surfaces (plan §5.2): the text tokens must still pass on them
  "dark, projector": {
    ...theme('[data-theme="dark"] {'),
    ...theme('html[data-present][data-theme="dark"] {'),
  },
};
const surfaces = ["surface-page", "surface-panel", "surface-raised"];

describe.each(Object.entries(themes))("%s theme", (_name, t) => {
  it("defines every token", () => {
    for (const k of [...surfaces, "ink", "ink-muted", "ink-faint", "line-rule", "robot-1", "robot-6"]) {
      expect(t[k], k).toBeDefined();
    }
  });

  it.each(["ink", "ink-muted", "ink-faint"])("%s meets WCAG AA (4.5:1) on every surface", (text) => {
    for (const s of surfaces)
      expect(contrast(t[text]!, t[s]!), `${text} on ${s}`).toBeGreaterThanOrEqual(4.5);
  });

  it("robot and outcome colours meet 4.5:1 on panels (they label text)", () => {
    const keys = Object.keys(t).filter((k) => k.startsWith("robot-") || k.startsWith("outcome-"));
    expect(keys).toHaveLength(11);
    for (const k of keys) expect(contrast(t[k]!, t["surface-panel"]!), k).toBeGreaterThanOrEqual(4.5);
  });
});

it("projector mode lifts each dark surface by 0.03 L (plan §5.2)", () => {
  for (const k of surfaces)
    expect(themes["dark, projector"][k]!.l - themes.dark[k]!.l, k).toBeCloseTo(0.03, 5);
});

it("faint text: v2.1's 0.66 passes where v1's 0.55 failed (plan §5.2)", () => {
  const graphite = themes.dark["surface-page"]!;
  expect(contrast({ l: 0.55, c: 0.01, h: 255 }, graphite)).toBeLessThan(4.5);
  expect(contrast(themes.dark["ink-faint"]!, graphite)).toBeCloseTo(6.2, 1);
});

// R5 vs the other robots under colour-vision deficiency (Machado et al. 2009, severity 1, on linear sRGB),
// as OKLab distance × 100. The decision of 7 Dec: R5 moved from blue (244°) to reddish purple (340°).
const MACHADO: Record<string, number[][] | null> = {
  normal: null,
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
};

function oklab(rgb: [number, number, number]): [number, number, number] {
  const [r, g, b] = rgb;
  const [l, m, s] = [
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  ].map(Math.cbrt) as [number, number, number];
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function deltaE(a: ReturnType<typeof parseOklch>, b: ReturnType<typeof parseOklch>, mode: string): number {
  const sim = (c: ReturnType<typeof parseOklch>) => {
    const lin = oklchToLinearSrgb(c);
    const M = MACHADO[mode];
    if (!M) return lin;
    return M.map((row) =>
      Math.min(
        1,
        Math.max(
          0,
          row.reduce((acc, k, j) => acc + k * (lin[j] as number), 0),
        ),
      ),
    ) as [number, number, number];
  };
  const [p, q] = [oklab(sim(a)), oklab(sim(b))];
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

describe.each(Object.entries(themes))("R5 in the %s theme", (_name, t) => {
  const others = ["robot-1", "robot-2", "robot-3", "robot-4", "robot-6"];
  it.each(Object.keys(MACHADO))("stays apart from every other robot (%s)", (mode) => {
    const nearest = Math.min(...others.map((k) => deltaE(t["robot-5"]!, t[k]!, mode)));
    // on these tokens: dark 17.3 / 8.1 / 6.2, light 15.0 / 7.6 / 5.5 (normal / protanopia / deuteranopia)
    expect(nearest).toBeGreaterThan(5);
  });
});

it("the old R5 blue was all but identical to R2 under deuteranopia", () => {
  expect(deltaE({ l: 0.74, c: 0.131, h: 244 }, themes.dark["robot-2"]!, "deuteranopia")).toBeLessThan(3); // 2.1
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrast, parseOklch } from "./color";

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

const themes = { dark: theme('[data-theme="dark"] {'), light: theme('[data-theme="light"] {') };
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

it("faint text: v2.1's 0.66 passes where v1's 0.55 failed (plan §5.2)", () => {
  const graphite = themes.dark["surface-page"]!;
  expect(contrast({ l: 0.55, c: 0.01, h: 255 }, graphite)).toBeLessThan(4.5);
  expect(contrast(themes.dark["ink-faint"]!, graphite)).toBeCloseTo(6.2, 1);
});

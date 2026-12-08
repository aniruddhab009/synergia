import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";

// Flow 8 (plan §11.4): report figures (§8.3), on the committed fixtures through the real API. The owner's
// report template is not in the repository, so the acceptance stands in for it: every figure type is exported
// at both report widths and checked as it prints (labels at least 7 pt, nothing clipped, robot markers for
// greyscale, no glyph the embedded fonts lack), and the figures are set into an A4 proof page at their final
// widths (test-results/figures/proof.pdf) for a person to read at 100%.

const OUT = "test-results/figures";
const MIN_PT = 7;
const placed: { name: string; mm: number; svg?: string; png?: string; caption: string }[] = [];

test.describe.configure({ mode: "serial" });
test.setTimeout(180_000);

const dialog = (page: Page) => page.getByRole("dialog", { name: "Export figure" });

async function axe(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
}

async function settle(dlg: Locator) {
  await expect(dlg.getByRole("region", { name: "Preview at print size" })).toHaveAttribute(
    "aria-busy",
    "false",
    {
      timeout: 60_000,
    },
  );
  await expect(dlg.getByRole("list", { name: "Print check" })).toBeVisible();
}

/** The dialog's print check, as numbers. */
async function check(dlg: Locator) {
  const list = dlg.getByRole("list", { name: "Print check" });
  const value = async (k: string) =>
    Number(await list.locator(`[data-check=${k}]`).getAttribute("data-value"));
  return {
    minPt: await value("size"),
    clipped: await value("clipped"),
    markers: await value("markers"),
    missing: await list.locator("[data-check=missing]").count(),
  };
}

async function download(page: Page, dlg: Locator, format: string) {
  const dl = page.waitForEvent("download");
  await dlg.getByRole("button", { name: `Download ${format}` }).click();
  const d = await dl;
  const path = `${OUT}/${d.suggestedFilename()}`;
  await d.saveAs(path);
  return { name: d.suggestedFilename(), bytes: readFileSync(path) };
}

function expectCleanSvg(svg: string, widthMm: number, run: string) {
  expect(svg).toContain(`width="${widthMm.toFixed(1)}mm"`);
  expect(svg).toMatch(
    /@font-face\{font-family:"IBM Plex Sans";font-weight:400;src:url\(data:font\/woff;base64,/,
  );
  expect(svg).toContain(`run="${run}"`); // the reference is metadata, never in the artwork
  expect(svg).toMatch(/<desc>[^<]+<\/desc>/);
  // nothing that depends on the app: no classes, CSS variables, OKLCH, HTML or script
  for (const bad of ["class=", "var(--", "oklch", "<div", "<span", "<script", "data-", "aria-"])
    expect(svg, bad).not.toContain(bad);
}

function expectPdf(pdf: Buffer, title: string) {
  const text = pdf.toString("latin1");
  expect(text.startsWith("%PDF-")).toBe(true);
  expect(text).toMatch(/\/FontFile2 /); // TrueType embedded
  expect(text).toContain("/BaseFont /IBM#20Plex#20Sans");
  expect(text).toContain(`/Title (${title})`);
}

test.beforeAll(() => {
  mkdirSync(OUT, { recursive: true });
});

test("flow 8: task graph, allocation and plan at column and full width, as SVG and PDF", async ({ page }) => {
  await page.goto("/runs/uc2_ex2_success?view=tasks");
  await page.getByRole("button", { name: "Export figure" }).click();
  const dlg = dialog(page);
  await expect(dlg).toBeVisible();
  // it opens on the stage's view, at the playhead
  await expect(dlg.getByRole("radio", { name: /Task graph/ })).toBeChecked();
  await settle(dlg);
  await axe(page);

  for (const [kind, label] of [
    ["tasks", "Task graph"],
    ["allocation", "Allocation"],
    ["plan", "Plan from above"],
  ] as const)
    for (const [width, mm] of [
      ["One column", 85],
      ["Full width", 175],
    ] as const) {
      await dlg.getByRole("radio", { name: new RegExp(label) }).check();
      await dlg.getByRole("radio", { name: new RegExp(width) }).check();
      await settle(dlg);
      await expect(dlg.locator(`img[data-figure=${kind}]`)).toBeVisible();
      const c = await check(dlg);
      expect(c.minPt, `${kind} at ${mm} mm`).toBeGreaterThanOrEqual(MIN_PT);
      expect(c.clipped, `${kind} at ${mm} mm`).toBe(0);
      expect(c.missing, `${kind} at ${mm} mm`).toBe(0);
      expect(c.markers, `${kind} at ${mm} mm`).toBeGreaterThanOrEqual(3); // three robots, each by shape
      await expect(dlg.getByText("Ready to print.")).toBeVisible();
      const svg = await download(page, dlg, "SVG");
      expectCleanSvg(svg.bytes.toString("utf8"), mm, "uc2_ex2_success");
      const pdf = await download(page, dlg, "PDF");
      const title =
        (await dlg.locator("[data-caption] .font-medium").textContent())?.replace(/\.$/, "") ?? "";
      expectPdf(pdf.bytes, title);
      placed.push({
        name: svg.name,
        mm,
        svg: svg.bytes.toString("utf8"),
        caption: (await dlg.locator("[data-caption]").textContent()) ?? "",
      });
    }

  // greyscale preview: the markers carry identity
  await dlg.getByLabel("Preview in greyscale").check();
  await expect(dlg.locator("img[data-figure]")).toHaveClass(/grayscale/);
  // the dialog is modal: the stage's keys wait, Escape closes it
  await page.keyboard.press("t");
  await expect(dlg).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
});

test("flow 8: every fixture's graphs print at column width", async ({ page }) => {
  for (const id of ["partly_unassignable", "no_eligible_robot", "failed_timeout", "legacy_success"]) {
    await page.goto(`/runs/${id}?view=tasks`);
    await page.getByRole("button", { name: "Export figure" }).click();
    const dlg = dialog(page);
    for (const label of ["Task graph", "Allocation"]) {
      const radio = dlg.getByRole("radio", { name: new RegExp(label) });
      if (await radio.isDisabled()) continue;
      await radio.check();
      await settle(dlg);
      const c = await check(dlg);
      expect(c.minPt, `${id} ${label}`).toBeGreaterThanOrEqual(MIN_PT);
      expect(c.clipped, `${id} ${label}`).toBe(0);
      expect(c.missing, `${id} ${label}`).toBe(0);
    }
    await dlg.getByRole("button", { name: "Close" }).click();
  }
});

test("flow 8: no figure from the future", async ({ page }) => {
  // before the first commit there is no allocation to draw, and before decomposition no task graph
  await page.goto("/runs/uc2_ex2_success?seq=0&t=0&view=bids");
  await page.getByRole("button", { name: "Export figure" }).click();
  const dlg = dialog(page);
  await expect(dlg.getByRole("radio", { name: /Allocation/ })).toBeDisabled();
  await expect(dlg.getByText("No round has committed at this moment.")).toBeVisible();
  await expect(dlg.getByRole("radio", { name: /Task graph/ })).toBeDisabled();
  await expect(dlg.getByRole("radio", { name: /Plan from above/ })).toBeChecked();
});

test("flow 8: export holds a playing replay at one instant, and it plays on after", async ({ page }) => {
  await page.goto("/runs/uc2_ex2_success?view=plan&t=5&plan=2d");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.keyboard.press("e");
  const dlg = dialog(page);
  await settle(dlg);
  const caption = dlg.locator("[data-caption]");
  const first = await caption.textContent();
  expect(first).toMatch(/at \d+\.\d\d s/);
  await page.waitForTimeout(800);
  await expect(caption).toHaveText(first ?? "");
  await expect(dlg.getByRole("button", { name: "Download SVG" })).toBeEnabled();
  await dlg.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
});

test("flow 8: a 3D still as PNG at 2× and 4×, in the light theme, then the stage as it was", async ({
  page,
}) => {
  await page.goto("/runs/uc2_ex2_success?view=plan&t=20");
  const host = page.locator("[data-stage3d=ready]");
  await expect(host).toBeVisible({ timeout: 120_000 });
  const stage = await host.boundingBox();
  await page.keyboard.press("e");
  const dlg = dialog(page);
  await expect(dlg.getByRole("radio", { name: /3D still/ })).toBeChecked();
  for (const scale of [2, 4] as const) {
    await dlg.getByRole("radio", { name: `${scale}× the stage` }).check();
    await settle(dlg);
    const c = await check(dlg);
    expect(c.minPt).toBeGreaterThanOrEqual(MIN_PT);
    expect(c.clipped).toBe(0);
    expect(c.markers).toBe(3);
    const png = await download(page, dlg, "PNG");
    const b = png.bytes;
    expect(b.subarray(1, 4).toString("latin1")).toBe("PNG");
    expect(b.readUInt32BE(16)).toBe(Math.round((stage?.width ?? 0) * scale));
    expect(b.readUInt32BE(20)).toBe(Math.round((stage?.height ?? 0) * scale));
    const text = b.toString("latin1");
    expect(text).toContain("Title\u00003D still at 20.00 s");
    expect(text).toContain("run\u0000uc2_ex2_success");
    expect(text).toContain("pHYs");
    if (scale === 2)
      placed.push({
        name: png.name,
        mm: 85,
        png: b.toString("base64"),
        caption: (await dlg.locator("[data-caption]").textContent()) ?? "",
      });
  }
  await dlg.getByRole("button", { name: "Close" }).click();
  // the capture's light theme is gone again
  await expect(host).not.toHaveAttribute("data-theme", "light");
});

test("flow 8: the A4 proof, every figure at its final width", async ({ page }) => {
  expect(placed.length).toBeGreaterThanOrEqual(7);
  const para =
    "Body text set at 10 pt for scale: the figure labels must read as easily as this at 100%, and nothing may " +
    "be cut off at a figure's edge. Print this page in greyscale too: every robot keeps its shape.";
  const fig = (f: (typeof placed)[number]) =>
    `<figure style="width:${f.mm}mm;margin:0 0 6mm;break-inside:avoid;${f.mm > 100 ? "column-span:all" : ""}">` +
    `<img style="width:${f.mm}mm;display:block" src="data:${f.png ? `image/png;base64,${f.png}` : `image/svg+xml;base64,${Buffer.from(f.svg ?? "").toString("base64")}`}">` +
    `<figcaption>${f.caption.replace(/&/g, "&amp;").replace(/</g, "&lt;")}<br><code>${f.name}</code></figcaption></figure>`;
  await page.setContent(
    `<!doctype html><html><head><style>
      @page { size: A4; margin: 15mm 17.5mm; }
      body { font: 10pt/1.35 Georgia, serif; margin: 0; columns: 2 85mm; column-gap: 5mm; }
      h1 { column-span: all; font: 600 14pt sans-serif; margin: 0 0 4mm; }
      figcaption { font: 8pt/1.3 sans-serif; color: #333; margin-top: 1.5mm; }
      code { font-size: 7pt; color: #666; }
    </style></head><body>
      <h1>SYNERGIA report figures: proof at final width (stand-in for the report template)</h1>
      <p>${para}</p>
      ${placed.map((f) => `${fig(f)}<p>${para}</p>`).join("")}
    </body></html>`,
  );
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  const pdf = await page.pdf({ format: "A4", printBackground: true });
  writeFileSync(`${OUT}/proof.pdf`, pdf);
  expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
});

test("the light theme: switch, saved, and accessible", async ({ page }) => {
  // the switch fades colours over 120 ms; axe must read the settled ones (the app honours reduced motion)
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/runs/uc2_ex2_success?view=check");
  const toggle = page.getByRole("button", { name: "Light" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await toggle.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await axe(page);
  for (const view of ["tasks", "bids", "messages", "robots", "goal"]) {
    await page.goto(`/runs/uc2_ex2_success?view=${view}`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light"); // saved in this browser
    await axe(page);
  }
  await page.goto("/runs");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await axe(page);
  await page.goto("/runs/uc2_ex2_success?theme=dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

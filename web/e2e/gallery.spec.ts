import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import fixture from "../src/dev/uc2_ex2.inspector.json" with { type: "json" };

// The Phase 0 design slice: the mission view in direction C at the Allocation stage, in /dev/gallery (plan §13).
// Fixture data only.
const FRAMES = [
  { id: "dark-1440", width: 1440, height: 900, expert: false },
  { id: "light-1440", width: 1440, height: 900, expert: false },
  { id: "dark-1280", width: 1280, height: 800, expert: false },
  { id: "dark-1440-expert", width: 1440, height: 900, expert: true },
] as const;

async function open(page: Page, f: (typeof FRAMES)[number]) {
  await page.setViewportSize({ width: f.width, height: f.height });
  await page.goto(`/dev/gallery?frame=${f.id}`);
  await expect(page.getByRole("dialog", { name: /Record \d+/ })).toBeVisible();
}

test("the gallery renders every frame at its exact size", async ({ page }) => {
  await page.goto("/dev/gallery");
  await expect(page.getByRole("heading", { name: "Design gallery" })).toBeVisible();
  for (const f of FRAMES) {
    const box = await page.getByTestId(`mission-${f.id}`).boundingBox();
    expect([box?.width, box?.height]).toEqual([f.width, f.height]);
  }
});

for (const f of FRAMES) {
  test(`${f.id}: the inspector answers the gate's three questions, and axe passes`, async ({ page }) => {
    await open(page, f);
    const inspector = page.getByRole("complementary", { name: "Inspector" });
    await expect(inspector).toBeVisible();
    if (!f.expert) {
      // Explain fits with nothing below the fold, down to 1280 × 800
      const [client, scroll] = await inspector.evaluate((el) => [el.clientHeight, el.scrollHeight]);
      expect(scroll).toBeLessThanOrEqual(client);
    }

    // who got it and why: the winner, the deciding criterion, the excluded robot's reason
    await expect(inspector.getByRole("heading", { name: /Awarded to .*R2/ })).toBeVisible();
    if (f.expert) {
      await expect(inspector.getByText(/^Total predicted energy/)).toBeVisible();
      await expect(inspector.getByText(/payload 0\.75 kg < required 3\.125 kg/)).toBeVisible();
    } else {
      await expect(inspector.getByText(/total predicted energy decides/)).toBeVisible();
      await expect(inspector.getByText(/could not bid: carries 0\.75\s?kg, needs 3\.125\s?kg/)).toBeVisible();
    }
    // what the peers agreed to
    await expect(inspector.getByRole("heading", { name: /Signed by all 3 robots/ })).toBeVisible();
    // where the outcome evidence is: ahead of the playhead, one action away
    await expect(inspector.getByRole("heading", { name: "Goal check, ahead" })).toBeVisible();
    await expect(inspector.getByRole("button", { name: /Jump to 18\.58\s?s/ })).toBeVisible();

    // the stage labels the winner at the playhead; the timeline's message counts equal the record's
    await expect(
      page.getByRole("region", { name: "Stage" }).getByText(/On t1, 10\.42 of 18\.58/),
    ).toBeVisible();
    const timeline = page.getByRole("region", { name: "Timeline" });
    const counts = await timeline
      .locator("[data-messages]")
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-messages") ?? ""));
    const total = counts.flatMap((c) => c.split("+").map(Number)).reduce((a, b) => a + b, 0);
    expect(total).toBe(fixture.metrics.messages);
    await expect(timeline.getByText(`${fixture.metrics.messages} messages`)).toBeAttached();

    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(
      axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
    ).toEqual([]);
  });

  test(`${f.id}: the record peek never covers a scene label or the HUD`, async ({ page }) => {
    await open(page, f);
    const overlaps = await page.evaluate(() => {
      const M = 12;
      const peek = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
      if (!peek) return ["no peek"];
      return [...document.querySelectorAll('[aria-label="Stage"] [data-avoid]')]
        .filter((el) => {
          const a = el.getBoundingClientRect();
          return !(
            peek.right + M <= a.left ||
            peek.left - M >= a.right ||
            peek.bottom + M <= a.top ||
            peek.top - M >= a.bottom
          );
        })
        .map((el) => el.textContent);
    });
    expect(overlaps).toEqual([]);
  });
}

test("linked hover: the selected task lights up in every view, and nothing else does", async ({ page }) => {
  await open(page, FRAMES[0]);
  const linked = page.locator("[data-linked]");
  await expect(page.locator("header [data-linked]")).toHaveText("box b on station 2");
  const stage = page.getByRole("region", { name: "Stage" });
  await expect(stage.locator("[data-linked]")).toHaveText([/Target: station 2/, /box b/, /R2.*On t1/]);
  await expect(page.getByRole("region", { name: "Timeline" }).locator("[data-linked]")).toHaveAttribute(
    "data-span",
    "t1",
  );
  await expect(linked).toHaveCount(5);
});

test("dimmed text keeps 4.5:1: graphics fade, text never does (computed, axe cannot read OKLCH)", async ({
  page,
}) => {
  for (const f of FRAMES.filter((x) => !x.expert)) {
    await open(page, f);
    const pairs = await page.evaluate(() => {
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("no canvas");
      const rgb = (css: string) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = "#000";
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((v) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
      };
      const lum = (css: string) => {
        const [r = 0, g = 0, b = 0] = rgb(css);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (fg: string, bg: string) => {
        const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x) as [number, number];
        return (hi + 0.05) / (lo + 0.05);
      };
      const out: { what: string; ratio: number }[] = [];
      // scene labels that are not linked: text on their own opaque backing
      for (const el of document.querySelectorAll('[aria-label="Stage"] [data-avoid]:not([data-linked])')) {
        const s = getComputedStyle(el);
        out.push({ what: el.textContent ?? "", ratio: ratio(s.color, s.backgroundColor) });
      }
      // timeline spans that are not linked: faint text on a 12% tint of the robot colour
      for (const g of document.querySelectorAll('[aria-label="Timeline"] [data-span]:not([data-linked])')) {
        const rect = g.querySelector("rect");
        const text = g.querySelector("text");
        if (rect && text)
          out.push({
            what: g.getAttribute("data-span") ?? "",
            ratio: ratio(getComputedStyle(text).fill, getComputedStyle(rect).fill),
          });
      }
      return out;
    });
    expect(pairs.length).toBeGreaterThan(6);
    for (const p of pairs) expect(p.ratio, `${f.id}: ${p.what}`).toBeGreaterThanOrEqual(4.5);
  }
});

test("no future leaks: t3 is allocated at 18.60 s, so its route is not drawn at the 10.42 s playhead", async ({
  page,
}) => {
  expect(fixture.stage.t).toBeLessThan(fixture.rounds[1]?.t ?? 0);
  await open(page, FRAMES[0]);
  const stage = page.getByRole("region", { name: "Stage" });
  await expect(stage.locator('[data-route="t3"]')).toHaveCount(0);
  await expect(stage.locator('[data-route="t2"]')).toHaveCount(1); // running: allocated at 0, done at 13.36
  await expect(stage.locator('[data-route="t1"]')).toHaveCount(1);
  await expect(stage.locator('[data-observed="R2"]')).toHaveCount(1);
});

test("Explain/Expert switches in place, and the peek closes with Esc", async ({ page }) => {
  await open(page, FRAMES[0]);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await page.getByRole("button", { name: "Expert" }).click();
  await expect(page.getByRole("button", { name: "Expert" })).toHaveAttribute("aria-pressed", "true");
  await expect(inspector.getByText("Margin")).toBeVisible();
  await page.getByRole("button", { name: "Explain" }).click();
  await expect(inspector.getByText("Margin")).toHaveCount(0);

  // the inspector's links are reachable in reading order, then Esc closes the peek and the link reopens it
  const award = inspector.getByRole("link", { name: "Record 54" }).first();
  await award.focus();
  await page.keyboard.press("Tab");
  await expect(inspector.getByRole("link", { name: "Record 43" })).toBeFocused();
  await page.keyboard.press("Tab");
  const signed = inspector.locator('[aria-expanded="true"]');
  await expect(signed).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(signed).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Record 54" })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(inspector.getByRole("button", { name: /Jump to 18\.58\s?s/ })).toBeFocused();
});

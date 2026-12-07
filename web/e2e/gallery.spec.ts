import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import fixture from "../src/dev/uc2_ex2.inspector.json" with { type: "json" };

// The Phase 0 design slice: the mission view at the Allocation stage in /dev/gallery (plan §13). Fixture data only.
const FRAMES = [
  { id: "dark-1440", width: 1440, height: 900 },
  { id: "light-1440", width: 1440, height: 900 },
  { id: "dark-1280", width: 1280, height: 800 },
] as const;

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
    await page.setViewportSize({ width: f.width, height: f.height });
    await page.goto(`/dev/gallery?frame=${f.id}`);
    const inspector = page.getByRole("complementary", { name: "Inspector" });
    await expect(inspector).toBeVisible();
    if (f.width >= 1440) {
      // at laptop size nothing in the inspector is below the fold
      const [client, scroll] = await inspector.evaluate((el) => [el.clientHeight, el.scrollHeight]);
      expect(scroll).toBeLessThanOrEqual(client);
    }

    // who got it and why: the winner, the deciding criterion, the excluded robot's reason
    await expect(inspector.getByRole("heading", { name: /Awarded to .*R2/ })).toBeVisible();
    await expect(inspector.getByTitle("Total predicted energy: decides")).toBeVisible();
    await expect(inspector.getByText(/could not bid: carries 0\.75\s?kg, needs 3\.125\s?kg/)).toBeVisible();
    // what the peers agreed to
    await expect(inspector.getByRole("heading", { name: "Signed by all 3 robots" })).toBeVisible();
    // where the outcome evidence is
    await expect(inspector.getByRole("button", { name: /Jump to 18\.58\s?s/ })).toBeVisible();

    // the stage labels the winner, and the timeline's message counts equal the record's
    await expect(page.getByRole("region", { name: "Stage" }).getByText("Won t1")).toBeVisible();
    const counts = await page
      .getByRole("region", { name: "Timeline" })
      .locator("[title*='REQUEST'], [title*='STATUS'], [title*='BID_SET']")
      .allTextContents();
    const total = counts.flatMap((c) => c.split("+").map(Number)).reduce((a, b) => a + b, 0);
    expect(total).toBe(fixture.metrics.messages);

    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(
      axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
    ).toEqual([]);
  });
}

test("the inspector's actions are reachable from the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/dev/gallery?frame=dark-1440");
  const compare = page.getByRole("button", { name: "Compare all bids" });
  await compare.focus();
  await expect(compare).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Record 43" })).toBeFocused();
});

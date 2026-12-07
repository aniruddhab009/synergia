import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// The Phase 0 design slice: the award-inspector mock in /dev/gallery (plan §13). Fixture data only.
const FRAMES = ["dark-why", "light-why", "dark-signed", "light-outcome"] as const;

test("the gallery renders every mock frame at exactly 1280×720", async ({ page }) => {
  await page.goto("/dev/gallery");
  await expect(page.getByRole("heading", { name: "Design gallery" })).toBeVisible();
  for (const f of FRAMES) {
    const frame = page.getByTestId(`inspector-${f}`);
    const box = await frame.boundingBox();
    expect(box?.width).toBe(1280);
    expect(box?.height).toBe(720);
  }
});

for (const f of FRAMES) {
  test(`frame ${f}: the inspector fits, answers the gate's three questions, and passes axe`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`/dev/gallery?frame=${f}`);
    const inspector = page.getByRole("complementary", { name: "Inspector" });
    await expect(inspector).toBeVisible();
    // nothing in the inspector is hidden below the fold at 1280×720
    const [client, scroll] = await inspector.evaluate((el) => [el.clientHeight, el.scrollHeight]);
    expect(scroll).toBeLessThanOrEqual(client);

    // the design gate: the agreeing peers, the deciding criterion, where the outcome evidence is
    await expect(inspector.getByText(/signed the same award/)).toBeVisible();
    for (const r of ["R1", "R2", "R3"])
      await expect(inspector.getByText(r, { exact: true }).first()).toBeVisible();
    if (f.endsWith("why")) {
      await expect(inspector.getByRole("row", { name: /Total predicted energy .* decides/ })).toBeVisible();
      await expect(inspector.getByText("predicted, uncalibrated")).toBeVisible();
      await expect(inspector.getByText(/R1.*could not bid for t1: payload 0\.75 kg/)).toBeVisible();
    } else {
      await expect(inspector.getByText(/decided by total predicted energy/)).toBeVisible();
    }
    await expect(
      inspector.getByRole("button", { name: "Jump to outcome: t1 done at 18.58 s" }),
    ).toBeVisible();

    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(
      axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
    ).toEqual([]);
  });
}

test("the questions open one at a time from the keyboard", async ({ page }) => {
  await page.goto("/dev/gallery?frame=dark-why");
  const signed = page.getByRole("button", { name: "What did the peers agree to?" });
  await signed.focus();
  await page.keyboard.press("Enter");
  await expect(signed).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "Who got it, and why?" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(page.getByText("Block hash")).toBeVisible();
});

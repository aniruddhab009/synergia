import { expect, type Page, test } from "@playwright/test";

// Offline (plan §12): no screen fetches anything from another host. The fonts, the 3D lighting (a procedural
// room), Graphviz's WebAssembly and the PDF writer are all part of the app; every other request goes to the
// app's own server. Each request that leaves 127.0.0.1 or localhost is recorded and the test fails on any.

test.setTimeout(180_000);

function watch(page: Page) {
  const away: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.protocol === "data:" || u.protocol === "blob:") return;
    if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) away.push(r.url());
  });
  return away;
}

test("every screen works without reaching another host: runs, a mission in 3D, figures, comparison, set-up", async ({
  page,
}) => {
  const away = watch(page);

  await page.goto("/runs");
  await expect(page.getByRole("link", { name: /uc2_ex2_success/ }).first()).toBeVisible();

  await page.goto("/runs/uc2_ex2_success?view=plan&t=20");
  await expect(page.locator("[data-stage3d=ready]")).toBeVisible({ timeout: 120_000 });
  // the type is the app's own: IBM Plex, loaded from the build
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('16px "IBM Plex Sans Variable"'))).toBe(true);

  // Graphviz (WebAssembly) lays out the task graph; the PDF writer is loaded on the first PDF
  await page.keyboard.press("e");
  const dlg = page.getByRole("dialog", { name: "Export figure" });
  await dlg.getByRole("radio", { name: /Task graph/ }).check();
  await expect(dlg.getByRole("region", { name: "Preview at print size" })).toHaveAttribute(
    "aria-busy",
    "false",
    { timeout: 60_000 },
  );
  const pdf = page.waitForEvent("download");
  await dlg.getByRole("button", { name: "Download PDF" }).click();
  expect((await pdf).suggestedFilename()).toMatch(/\.pdf$/);
  await dlg.getByRole("button", { name: "Close" }).click();

  await page.goto("/compare?a=compare_seed3&b=compare_seed11&intervention=shuffle_seed");
  await expect(page.locator("section[data-kind]")).toHaveAttribute("data-kind", "controlled");

  await page.goto("/mission");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();

  expect(away).toEqual([]);
});

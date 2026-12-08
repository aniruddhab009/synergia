import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import landmarks from "../../tests/fixtures/scene/uc2_ex2_landmarks.json" with { type: "json" };

// The 3D stage (plan v2.1, Phase 2) on the committed fixture, through the real API and a real WebGL context
// (SwiftShader in CI). The geometry check reads node matrices from the page (plan §3.3).

// A first 3D open exports the scene on the server and draws in software on CI: open3d allows it 60 s,
// so the tests here get 90 s rather than the default 30 (which cut that allowance short on CI)
test.describe.configure({ timeout: 90_000 });

const inspector = (page: Page) => page.getByRole("complementary", { name: "Inspector" });
const stage = (page: Page) => page.getByRole("region", { name: "Stage" });

async function open3d(page: Page, path: string) {
  await page.goto(path);
  await expect(inspector(page)).toBeVisible();
  // the first open exports the model on the server: allow for it
  await expect(page.locator('[data-stage3d="ready"]')).toBeVisible({ timeout: 60_000 });
  await expect(stage(page).getByText(/^3D at /)).toBeVisible();
}

test("3D: every gripper site is within 1 mm of MuJoCo's, read from the page's node matrices", async ({
  page,
}) => {
  await open3d(page, `/runs/${landmarks.run}?t=${landmarks.t}`);
  await page.waitForFunction(() => window.__stage3d !== undefined);
  const got = await page.evaluate(() => window.__stage3d?.sites() ?? {});
  const errors = Object.entries(landmarks.sites).map(([name, want]) => {
    const p = got[name];
    if (!p) return { name, mm: Number.POSITIVE_INFINITY };
    const [wx = 0, wy = 0, wz = 0] = want;
    return { name, mm: Math.hypot(p[0] - wx, p[1] - wy, p[2] - wz) * 1000 };
  });
  expect(errors.length).toBeGreaterThanOrEqual(3);
  for (const e of errors) expect(e.mm, e.name).toBeLessThan(1);

  const manifest = await (await page.request.get(`/api/runs/${landmarks.run}/scene`)).json();
  expect(await page.evaluate(() => window.__stage3d?.bodies)).toBe(manifest.bodies.length);
  const info = await page.evaluate(() => window.__stage3d?.info());
  expect(info?.triangles).toBeGreaterThan(0);
  test.info().annotations.push({
    type: "scene",
    description: `GLB ${(manifest.stats.glb_bytes / 1e6).toFixed(2)} MB, ${manifest.stats.triangles_drawn} mesh triangles drawn, ${info?.calls} draw calls`,
  });
});

test("3D: the linked task, no future leaks, the camera presets, and axe", async ({ page }) => {
  await open3d(page, "/runs/uc2_ex2_success?seq=58&t=10.42&task=t1");
  // t3 is allocated at 18.60 s, so at 10.42 s it has no route; t1's is drawn
  await expect(stage(page).locator('[data-route="t3"]')).toHaveCount(0);
  await expect(stage(page).locator('[data-route="t1"]')).toHaveCount(1);
  await expect(stage(page).getByText(/On t1, 10\.42 of 18\.58/)).toBeVisible();
  await expect(stage(page).getByText(/1\.50 m, carry/)).toBeVisible();
  await expect(stage(page).getByText("Target: station 2")).toBeVisible();

  const camera = stage(page).getByRole("group", { name: "Camera" });
  await camera.getByRole("button", { name: "Follow R2" }).click();
  await expect(camera.getByRole("button", { name: "Follow R2" })).toHaveAttribute("aria-pressed", "true");
  await camera.getByRole("button", { name: "Top" }).click();
  await expect(camera.getByRole("button", { name: "Top" })).toHaveAttribute("aria-pressed", "true");

  // a robot's label selects its task, as in the 2D plan
  await stage(page).getByTitle("Inspect task t2").click();
  await expect(page).toHaveURL(/task=t2/);
  await expect(inspector(page).getByRole("heading", { name: /Awarded to .*R3/ })).toBeVisible();

  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
});

test("2D on request: the toggle is in the URL and survives a reload", async ({ page }) => {
  await open3d(page, "/runs/uc2_ex2_success?seq=58&t=10.42");
  await stage(page).getByRole("button", { name: "2D", exact: true }).click();
  await expect(page).toHaveURL(/plan=2d/);
  await expect(stage(page).locator("[data-stage3d]")).toHaveCount(0);
  await expect(stage(page).locator("svg [data-place]").first()).toBeVisible();
  await page.reload();
  await expect(stage(page).getByRole("button", { name: "2D", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(stage(page).locator("svg [data-place]").first()).toBeVisible();
});

test("WebGL off: the plan falls back to 2D, says why, and the award inspection still works", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    // @ts-expect-error: narrowing the overloads is beside the point here
    HTMLCanvasElement.prototype.getContext = function (kind: string, ...rest: unknown[]) {
      if (kind === "webgl2" || kind === "webgl") return null;
      return get.call(this, kind as "2d", ...(rest as []));
    };
  });
  await page.goto("/runs/uc2_ex2_success?seq=58&t=10.42");
  await expect(inspector(page)).toBeVisible();
  await expect(stage(page).getByText(/3D unavailable: This browser cannot draw 3D/)).toBeVisible();
  await expect(stage(page).locator("svg [data-place]").first()).toBeVisible();

  // the award inspection, end to end, on the 2D plan
  await stage(page).getByTitle("Inspect task t1").click();
  await expect(page).toHaveURL(/task=t1/);
  await expect(inspector(page).getByRole("heading", { name: /Awarded to .*R2/ })).toBeVisible();
  await expect(inspector(page).getByText(/total predicted energy decides/)).toBeVisible();
  await inspector(page)
    .getByRole("button", { name: /Jump to 18\.58\s?s/ })
    .click();
  await expect(inspector(page).getByRole("heading", { name: /t1 done/ })).toBeVisible();
});

test("a legacy run has no 3D model: the plan says so and stays 2D", async ({ page }) => {
  await page.goto("/runs/legacy_success");
  await expect(inspector(page)).toBeVisible();
  await expect(stage(page).getByText(/3D unavailable: This run recorded no 3D model/)).toBeVisible();
  await expect(stage(page).locator("[data-stage3d]")).toHaveCount(0);
});

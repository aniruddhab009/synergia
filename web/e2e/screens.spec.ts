import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { axe, mockLive } from "./liveMock";

// Every screen, in both themes (plan §11.4): an axe scan on each, and 14 screenshot baselines (seven screens,
// dark and light) on the committed fixtures. The stage is drawn in 2D for the baselines: the 3D stage runs on
// a software renderer here, whose anti-aliasing is not stable from one machine to the next.
//
// Baselines are per platform (the type rasterises differently on macOS and Linux). Where this platform has
// none yet, the screenshot is written to test-results/screens/<platform>/ instead, for a person to look at and
// commit (CI uploads them as the "screens" artifact); the comparison then starts on the next run.

const THEMES = ["dark", "light"] as const;

interface Screen {
  name: string;
  /** a screenshot baseline, or an axe scan only */
  baseline: boolean;
  open(page: Page): Promise<void>;
}

const inspector = (page: Page) => page.getByRole("complementary", { name: "Inspector" });
const replay = (q: string) => async (page: Page) => {
  await page.goto(`/runs/uc2_ex2_success?plan=2d&${q}`);
  await expect(inspector(page)).toBeVisible();
};

const SCREENS: Screen[] = [
  {
    name: "runs",
    baseline: true,
    open: async (page) => {
      await page.goto("/runs");
      await expect(page.getByRole("link", { name: /uc2_ex2_success/ }).first()).toBeVisible();
    },
  },
  {
    name: "plan",
    baseline: true,
    open: async (page) => {
      await replay("view=plan&seq=60")(page);
      await expect(page.locator("[data-route]").first()).toBeAttached();
    },
  },
  {
    name: "bids-expert",
    baseline: true,
    open: async (page) => {
      await replay("view=bids&seq=60")(page);
      await page.getByRole("button", { name: "Expert" }).click();
      await expect(page.getByRole("table", { name: "Every assignment of round 1, ranked" })).toBeVisible();
    },
  },
  {
    name: "messages",
    baseline: true,
    open: async (page) => {
      await replay("view=messages&seq=60")(page);
      await expect(page.locator("details[data-how]")).toBeVisible();
    },
  },
  {
    name: "check",
    baseline: true,
    open: async (page) => {
      await replay("view=check")(page);
      const signed = page.getByRole("row", { name: /Signed records/ });
      await expect(signed).toContainText("Verified");
    },
  },
  {
    name: "compare",
    baseline: true,
    open: async (page) => {
      await page.goto("/compare?a=compare_seed3&b=compare_seed11&intervention=shuffle_seed");
      await expect(page.locator("section[data-kind]")).toHaveAttribute("data-kind", "controlled");
    },
  },
  {
    name: "setup",
    baseline: true,
    open: async (page) => {
      await page.goto("/mission");
      await page.getByRole("button", { name: /Mixed team: block, box and cylinder/ }).click();
      await expect(
        page
          .getByRole("complementary", { name: "Team and start" })
          .getByRole("heading", { name: /Mixed team/ }),
      ).toBeVisible();
    },
  },
  // axe only: the other views, the live page between missions, and the overlays
  { name: "goal", baseline: false, open: replay("view=goal") },
  { name: "tasks", baseline: false, open: replay("view=tasks&seq=60") },
  { name: "robots", baseline: false, open: replay("view=robots&t=20") },
  {
    name: "live-idle",
    baseline: false,
    open: async (page) => {
      await mockLive(page);
      await page.goto("/mission");
      await expect(page.getByLabel("What should the robots do?")).toBeVisible();
    },
  },
  {
    name: "palette",
    baseline: false,
    open: async (page) => {
      await replay("view=plan")(page);
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByRole("dialog", { name: "Search and commands" })).toBeVisible();
    },
  },
  {
    name: "shortcuts",
    baseline: false,
    open: async (page) => {
      await replay("view=plan")(page);
      await page.keyboard.press("?");
      await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    },
  },
  {
    name: "runs-drawer",
    baseline: false,
    open: async (page) => {
      await replay("view=plan")(page);
      await page.getByRole("button", { name: /switch run$/ }).click();
      await expect(page.getByRole("dialog", { name: "Recorded runs" })).toBeVisible();
    },
  },
  {
    name: "export",
    baseline: false,
    open: async (page) => {
      await replay("view=plan&seq=60")(page);
      await page.keyboard.press("e");
      await expect(page.getByRole("dialog", { name: "Export figure" })).toBeVisible();
    },
  },
];

for (const theme of THEMES) {
  for (const s of SCREENS) {
    test(`${s.name} (${theme}): axe passes${s.baseline ? ", and it matches its baseline" : ""}`, async ({
      page,
    }, info) => {
      await page.addInitScript((t) => window.localStorage.setItem("synergia.theme", t), theme);
      await page.setViewportSize({ width: 1440, height: 900 });
      await s.open(page);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await axe(page);
      if (!s.baseline) return;

      await page.evaluate(() => document.fonts.ready);
      const name = `${s.name}-${theme}.png`;
      const own = info.snapshotPath(name, { kind: "screenshot" });
      if (existsSync(own)) {
        await expect(page).toHaveScreenshot(name, { animations: "disabled", caret: "hide" });
      } else {
        const dir = `test-results/screens/${process.platform}`;
        mkdirSync(dir, { recursive: true });
        writeFileSync(`${dir}/${name}`, await page.screenshot({ animations: "disabled", caret: "hide" }));
        info.annotations.push({
          type: "baseline",
          description: `none for ${process.platform}: written to ${dir}`,
        });
      }
    });
  }
}

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// Finding things (plan §5.5, §6.4, Phase 4C) on the committed fixtures: the ⌘K palette opens anywhere, "Open
// run…" reaches every recorded run, and in a mission every view, stage, task and round is a few keys away; the
// runs drawer switches runs from inside a mission. While either has the keyboard, the page's single keys wait.

const inspector = (page: Page) => page.getByRole("complementary", { name: "Inspector" });
const palette = (page: Page) => page.getByRole("dialog", { name: "Search and commands" });
const field = (page: Page) => palette(page).getByRole("combobox");

async function axe(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
}

async function choose(page: Page, text: string, row: RegExp | string) {
  await field(page).fill(text);
  const option = palette(page).getByRole("option", { name: row }).first();
  await expect(option).toBeVisible();
  await expect(palette(page).getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await option.click();
  await expect(palette(page)).toBeHidden();
}

test("⌘K opens the palette on the runs page; Open run… finds a run by its instruction and opens it", async ({
  page,
}) => {
  await page.goto("/runs");
  await expect(page.getByRole("table")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette(page)).toBeVisible();
  await expect(field(page)).toBeFocused();
  await axe(page);

  // Esc closes, and the visible button opens it again
  await page.keyboard.press("Escape");
  await expect(palette(page)).toBeHidden();
  await page.getByRole("button", { name: /^Search/ }).click();
  await expect(palette(page)).toBeVisible();

  await field(page).fill("open run");
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveAttribute("placeholder", /Open run…/);
  await expect(palette(page).getByRole("option", { name: /uc2_ex2_success/ })).toBeVisible();
  await axe(page);
  // Backspace in the empty field goes back to every command
  await page.keyboard.press("Backspace");
  await expect(palette(page).getByRole("option", { name: /Open run…/ })).toBeVisible();
  await field(page).fill("open run");
  await page.keyboard.press("Enter");

  // found by what it was asked, or by its ID
  await field(page).fill("put box b on station 2");
  await expect(palette(page).getByRole("option", { name: /failed_timeout/ })).toBeVisible();
  await field(page).fill("nothing is called this");
  await expect(palette(page).getByText("Nothing matches")).toBeVisible();
  await field(page).fill("failed_timeout");
  await page.keyboard.press("Enter");
  await expect(palette(page)).toBeHidden();
  await expect(page).toHaveURL(/\/runs\/failed_timeout$/);
  await expect(inspector(page)).toBeVisible();
});

test("in a mission: views, stages, tasks and rounds by name; single keys wait while the palette is open", async ({
  page,
}) => {
  await page.goto("/runs/uc2_ex2_success?seq=58&t=10.42");
  await expect(inspector(page)).toBeVisible();
  await page.getByRole("button", { name: "Search and commands" }).click();
  await expect(palette(page)).toBeVisible();

  // a single key is typed into the field, never acted on by the page behind
  await page.keyboard.press("t");
  await expect(field(page)).toHaveValue("t");
  expect(page.url()).not.toContain("view=tasks");

  await choose(page, "bids", /^Bids/);
  await expect(page).toHaveURL(/view=bids/);

  await page.keyboard.press("ControlOrMeta+k");
  await choose(page, "allocation", /^Allocation/);
  await expect(page.getByRole("button", { name: /^Allocation/ })).toHaveAttribute("aria-current", "step");
  await expect(page).not.toHaveURL(/seq=58&/);

  await page.keyboard.press("ControlOrMeta+k");
  await choose(page, "t2", /^t2 ·/);
  await expect(page).toHaveURL(/task=t2/);
  // selection is not time: the cursor stays at the Allocation stage, before t2's award (no future leak)
  await expect(inspector(page)).toContainText("t2");
  await expect(inspector(page).getByRole("heading", { name: /Awarded to .*R3/ })).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+k");
  await field(page).fill("round");
  await expect(palette(page).getByRole("option", { name: /^Round 1 committed/ })).toContainText("t1 →");
  await page.keyboard.press("Escape");

  // the actions say the key that does the same
  await page.keyboard.press("ControlOrMeta+k");
  await field(page).fill("stage alone");
  await expect(palette(page).getByRole("option", { name: /The stage alone/ })).toContainText("F");
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toBeHidden();
  await page.keyboard.press("f");
  await expect(inspector(page)).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  await choose(page, "keyboard shortcuts", /Keyboard shortcuts/);
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeHidden();
});

test("the runs drawer: from the run ID, every run filtered by typing, the open one marked; Esc keeps the task", async ({
  page,
}) => {
  // in 2D: on a loaded runner the drawer's list was still waiting behind the 3D stage's loading after 5 s
  await page.goto("/runs/uc2_ex2_success?plan=2d&seq=58&t=10.42&task=t1");
  await expect(inspector(page)).toBeVisible();
  await page.getByRole("button", { name: /uc2_ex2_success, switch run/ }).click();
  const drawer = page.getByRole("dialog", { name: "Recorded runs" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("link", { name: /uc2_ex2_success/ })).toHaveAttribute("aria-current", "page");
  await axe(page);

  // single keys wait while the drawer is open; Esc closes it, and only it
  await drawer.getByRole("button", { name: "Close" }).focus();
  await page.keyboard.press("t");
  expect(page.url()).not.toContain("view=tasks");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/task=t1/);

  await page.getByRole("button", { name: /switch run/ }).click();
  const links = drawer.getByRole("navigation").getByRole("link");
  const all = await links.count();
  await drawer.getByRole("searchbox").fill("timeout");
  await expect(links).not.toHaveCount(all);
  await expect(drawer).toContainText(/\d+ of \d+/);
  await drawer.getByRole("searchbox").fill("failed_timeout");
  await drawer.getByRole("link", { name: /failed_timeout/ }).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/runs\/failed_timeout$/);
  await expect(inspector(page)).toBeVisible();
});

test("a replay-only server says so on the set-up, before anyone fills it in", async ({ page }) => {
  await page.goto("/mission");
  await expect(page.getByRole("heading", { name: "Set up a live session" })).toBeVisible();
  await expect(page.getByText("This server only replays recorded runs")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the recorded runs" })).toHaveAttribute("href", "/runs");
});

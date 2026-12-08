import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// Parity with the Streamlit dashboard (plan §13 Phase 5), on the committed fixtures: what it showed and the
// mission view now shows too. The bids' arithmetic and the full ranking (Expert), each task's requirements, how
// a round works, whether every robot holds the same ledger, and the objects a mission could not use.

async function axe(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
}

test("Expert bids: each bid's distances, the energy's arithmetic, and every assignment ranked", async ({
  page,
}) => {
  await page.goto("/runs/uc2_ex2_success?view=bids&seq=60");
  await expect(page.getByRole("table", { name: "Bids in round 1" })).toBeVisible();
  // Explain mode keeps to the numbers
  await expect(page.getByRole("region", { name: "Where the bids come from" })).toHaveCount(0);
  await page.getByRole("button", { name: "Expert" }).click();

  await expect(page.locator('[data-cell="R2-t1"]')).toContainText("drive 1.50 m · carry 1.50 m");
  const how = page.getByRole("region", { name: "Where the bids come from" });
  await expect(how).toContainText(
    "For R2 on t1: 0.196 × (81 kg × 1.50 m + 83.5 kg × 1.50 m) + 4 J = 52.363 J.",
  );

  const ranked = page.getByRole("table", { name: "Every assignment of round 1, ranked" });
  await expect(ranked.locator("tbody tr").first()).toContainText("t1 → R2, t2 → R3");
  await expect(ranked.locator("tbody tr[data-chosen]")).toHaveCount(1);
  await expect(ranked.locator("tbody tr[data-chosen]")).toContainText("committed");
  await axe(page);
});

test("before a round's bids are all in, Expert shows no arithmetic and no ranking (nothing from the future)", async ({
  page,
}) => {
  await page.goto("/runs/uc2_ex2_success?view=bids&seq=38");
  await page.getByRole("button", { name: "Expert" }).click();
  await expect(page.getByRole("table", { name: "Bids in round 1" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Where the bids come from" })).toHaveCount(0);
  await expect(page.getByRole("table", { name: /ranked$/ })).toHaveCount(0);
});

test("a task says what it needs; a round says how it works; the ledger says every robot holds the same", async ({
  page,
}) => {
  await page.goto("/runs/uc2_ex2_success?view=messages&task=t1");
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.locator("[data-task-facts]")).toHaveText(
    "weighs 2.5 kg · needs a robot that lifts 3.125 kg · gripper: wide or adaptive",
  );
  const how = page.locator("details[data-how]");
  await expect(how).not.toHaveAttribute("open", "");
  await how.locator("summary").click();
  await expect(how).toContainText("Commit.");
  await expect(how).toContainText("It is an exact search over every combination");

  await inspector.getByRole("button", { name: "All tasks" }).click();
  await expect(inspector.locator("[data-ledger-copies]")).toHaveText(
    "Every robot holds an identical copy of it.",
  );
});

test("objects the mission could not use are named in the goal view, with why", async ({ page }) => {
  // no fixture lost an object, so one is given its recorded reason on the way to the page
  await page.route("**/api/runs/uc2_ex2_success", async (route) => {
    const res = await route.fetch();
    const view = await res.json();
    view.unavailable_objects = [{ object: "cyl_c", label: "cylinder c", why: "still held by a robot" }];
    await route.fulfill({ response: res, json: view });
  });
  await page.goto("/runs/uc2_ex2_success?view=goal");
  await expect(page.locator("[data-unavailable]")).toHaveText("cylinder c: still held by a robot");
  await axe(page);
});

test("the inspector is resized from the keyboard or by dragging, and keeps its width", async ({ page }) => {
  // in 2D: each width redraws the stage, and the software-rendered 3D one took this test to 23 s of its 30
  await page.goto("/runs/uc2_ex2_success?plan=2d");
  const split = page.getByRole("separator", { name: "Resize the inspector" });
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(split).toHaveAttribute("aria-valuenow", "440");
  await split.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(split).toHaveAttribute("aria-valuenow", "520");
  expect(Math.round((await inspector.boundingBox())?.width ?? 0)).toBe(520);
  // the arrows resize; they do not also step the replay
  await expect(page).toHaveURL(/\/runs\/uc2_ex2_success\?plan=2d$/);
  await page.keyboard.press("End");
  await expect(split).toHaveAttribute("aria-valuenow", "320");

  const box = await split.boundingBox();
  if (!box) throw new Error("no splitter");
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 100, box.y + 200, { steps: 4 });
  await page.mouse.up();
  await expect(split).toHaveAttribute("aria-valuenow", "420");

  await page.reload();
  await expect(page.getByRole("separator", { name: "Resize the inspector" })).toHaveAttribute(
    "aria-valuenow",
    "420",
  );
  await page.getByRole("separator", { name: "Resize the inspector" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("separator", { name: "Resize the inspector" })).toHaveAttribute(
    "aria-valuenow",
    "440",
  );
  await axe(page);
});

test("the narration is in the check view, up to the playhead and never ahead of it", async ({ page }) => {
  await page.goto("/runs/uc2_ex2_success?view=check&seq=5");
  const block = page.locator("details").filter({ hasText: /lines so far/ });
  await expect(block.locator("summary")).toHaveText("4 lines so far");
  await block.locator("summary").click();
  await expect(block).toContainText("THE ROBOT TEAM");
  await expect(block).not.toContainText("ViperX 300 S on TidyBot base"); // its line is record 6

  await page.goto("/runs/uc2_ex2_success?view=check");
  await expect(page.locator("details summary").filter({ hasText: /lines so far/ })).toHaveText(
    "66 lines so far",
  );
});

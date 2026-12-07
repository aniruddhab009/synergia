import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// Run comparison (plan §10, Phase 4D) on the committed fixtures. The Phase 4 exit: the comparison shows a
// matched pair's single declared change, and names the conflicting field for a mismatched pair. Always with
// "2 runs: illustration, not evidence"; completion times only when both succeeded; the first differing award
// opens that record in each run.

async function axe(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
}

const verdict = (page: Page) => page.locator("section[data-kind]");
const field = (page: Page, f: string) => page.locator(`tr[data-field="${f}"]`);

test("the matched pair: a controlled comparison of its one declared change", async ({ page }) => {
  await page.goto("/compare?a=compare_seed3&b=compare_seed11&intervention=shuffle_seed");
  await expect(verdict(page)).toHaveAttribute("data-kind", "controlled");
  await expect(page.getByRole("heading", { name: "Controlled comparison" })).toBeVisible();
  await expect(verdict(page)).toContainText("One declared change, message shuffle seed: 3 → 11.");
  await expect(verdict(page)).toContainText("2 runs: illustration, not evidence.");

  const facts = page.getByRole("table", { name: "The two runs side by side" });
  await expect(facts.locator('tr[data-row="first-award"]')).toContainText(
    "None: all 3 awards both runs made, round by round, went to the same robots.",
  );
  await expect(facts.locator('tr[data-row="Completion time"]')).toContainText("46.16 s");
  await expect(facts.locator('tr[data-row="Predicted energy"]')).toContainText("uncalibrated");
  await expect(facts.locator('tr[data-row="Measured motor work"]')).toContainText("same");

  // the admission check is folded away when the comparison is controlled; every field but the seed matches
  const check = page.locator("details");
  await expect(check).not.toHaveAttribute("open", "");
  await check.locator("summary").click();
  await expect(field(page, "shuffle_seed")).toHaveAttribute("data-status", "intervention");
  await expect(page.locator('tr[data-field][data-status="same"]')).toHaveCount(11);
  await axe(page);
});

test("the mismatched pair names the conflicting field; without a declaration any difference is exploratory", async ({
  page,
}) => {
  await page.goto("/compare?a=compare_seed3&b=compare_seed11_short&intervention=shuffle_seed");
  await expect(verdict(page)).toHaveAttribute("data-kind", "exploratory");
  await expect(page.getByRole("heading", { name: "Exploratory comparison" })).toBeVisible();
  const blocking = page.getByRole("list", { name: "What stops a controlled comparison" });
  await expect(blocking.getByRole("listitem")).toHaveCount(1);
  await expect(blocking).toContainText("Mission deadline");
  await expect(blocking).toContainText("900 s");
  await expect(blocking).toContainText("120 s");
  await expect(field(page, "max_sim_s")).toHaveAttribute("data-status", "differs");
  await expect(page.locator("details")).toHaveAttribute("open", "");
  await axe(page);

  // nothing declared: the seed now blocks too
  await page.getByLabel("Declared intervention").selectOption("");
  await expect(page).toHaveURL(/\/compare\?a=compare_seed3&b=compare_seed11_short$/);
  await expect(verdict(page)).toContainText("No intervention declared.");
  await expect(blocking.getByRole("listitem")).toHaveCount(2);
});

test("the first differing award opens that record in each run; no completion times unless both succeeded", async ({
  page,
}) => {
  await page.goto("/compare?a=uc2_ex2_success&b=partly_unassignable");
  const row = page.locator('tr[data-row="first-award"]');
  await expect(row).toContainText("Round 1, t1 to");
  await expect(page.locator('tr[data-row="completion"]')).toContainText("Not compared");
  // a field not recorded is listed, never assumed to match
  await expect(field(page, "evaluator_version")).toHaveAttribute("data-status", "absent");

  await row.getByRole("link", { name: "Open the award in run B" }).click();
  await expect(page).toHaveURL(/\/runs\/partly_unassignable\?.*rec=\d+/);
  await expect(page.getByRole("dialog", { name: /^Record \d+/ })).toBeVisible();
  await page.goBack();
  await row.getByRole("link", { name: "Open the award in run A" }).click();
  await expect(page).toHaveURL(/\/runs\/uc2_ex2_success\?seq=54&rec=54&task=t1$/);
  await expect(page.getByRole("dialog", { name: "Record 54" })).toBeVisible();
});

test("reached from the runs list and from a mission; runs picked, swapped and kept in the URL", async ({
  page,
}) => {
  await page.goto("/runs");
  await page.getByRole("link", { name: "Compare runs" }).click();
  await expect(page).toHaveURL(/\/compare$/);
  await expect(page.getByText("Choose two runs to compare.")).toBeVisible();
  await page.getByLabel("Run A").selectOption("compare_seed11");
  await page.getByLabel("Run B").selectOption("compare_seed3");
  await page.getByRole("button", { name: "Swap runs A and B" }).click();
  await expect(page).toHaveURL(/a=compare_seed3&b=compare_seed11/);
  await page.getByLabel("Declared intervention").selectOption("shuffle_seed");
  await expect(verdict(page)).toHaveAttribute("data-kind", "controlled");
  await page.reload();
  await expect(verdict(page)).toHaveAttribute("data-kind", "controlled");

  // the palette, from a mission: this run as run A
  await page.goto("/runs/failed_timeout");
  await expect(page.getByRole("complementary", { name: "Inspector" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByRole("dialog", { name: "Search and commands" })
    .getByRole("combobox")
    .fill("compare this run");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/compare\?a=failed_timeout$/);
  await expect(page.getByLabel("Run A")).toHaveValue("failed_timeout");
});

test("light theme: the comparison stays accessible", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/compare?a=uc2_ex2_success&b=compare_seed3");
  await expect(verdict(page)).toBeVisible();
  await page.getByRole("button", { name: /light/i }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await axe(page);
});

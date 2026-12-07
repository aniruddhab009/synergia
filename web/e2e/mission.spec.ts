import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// The live mission's set-up (plan §7.1) against the replay-only API: the workspace library and the robots are
// real, and starting a session is refused in plain words (a live simulation never runs in e2e, §11.4). The
// live run itself is covered by the API's live tests and the LiveSource unit tests.

test("/ opens the set-up when no session runs; the team is edited and a start is refused plainly", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/mission$/);
  await expect(page.getByRole("heading", { name: "Set up a live session" })).toBeVisible();

  const card = page.getByRole("button", { name: /Mixed team: block, box and cylinder/ });
  await card.click();
  await expect(card).toHaveAttribute("aria-pressed", "true");
  const aside = page.getByRole("complementary", { name: "Team and start" });
  await expect(aside.getByRole("heading", { name: "Mixed team: block, box and cylinder" })).toBeVisible();
  await expect(aside).toContainText("3 of at most 6");

  // edit the team: one more Panda; the workspace's own team is one press away
  await aside.getByRole("button", { name: "One Franka Panda more" }).click();
  await expect(aside).toContainText("4 of at most 6");
  await aside.getByRole("button", { name: "the workspace's own" }).click();
  await expect(aside).toContainText("3 of at most 6");

  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );

  await aside.getByRole("button", { name: "Start the session" }).click();
  await expect(aside.getByRole("alert")).toContainText("only replays recorded runs");
});

test("the runs list links to the live mission", async ({ page }) => {
  await page.goto("/runs");
  await page.getByRole("link", { name: "Live mission" }).click();
  await expect(page).toHaveURL(/\/mission$/);
  await expect(page.getByRole("heading", { name: "Set up a live session" })).toBeVisible();
});

import { expect, test } from "@playwright/test";
import { axe, fixture, type Live, mockLive } from "./liveMock";

// The live page between missions (plan §7.2) without a simulator (§11.4): the session's routes and socket are
// scripted (liveMock.ts) and the requests the page makes are checked. Everything else is the replay-only API.

const asSent = (live: Live) => live.sent.map(({ method, body }) => ({ method, body }));

test("the session's pacing changes mid-session: speed and the demo pause, as the server now says", async ({
  page,
}) => {
  const live = await mockLive(page);
  await page.goto("/mission");
  await expect(page.getByText("Mixed team: block, box and cylinder")).toBeVisible();
  const chip = page.getByRole("button", { name: "Pacing: 1× · no pause" });
  await expect(chip).toBeVisible();

  await chip.click();
  const panel = page.getByRole("dialog", { name: "Pacing" });
  await expect(panel).toBeVisible();
  await panel.getByLabel("Simulation speed").selectOption("2");
  await expect(page.getByRole("button", { name: "Pacing: 2× · no pause" })).toBeVisible();
  await panel.getByLabel("Pause after each decision").selectOption("2");
  await expect(page.getByRole("button", { name: "Pacing: 2× · 2 s pause" })).toBeVisible();
  expect(asSent(live)).toEqual([
    { method: "PATCH", body: { speed: 2 } },
    { method: "PATCH", body: { stage_pause_s: 2 } },
  ]);
  await axe(page);

  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("stopping the session asks first, then goes back to the set-up", async ({ page }) => {
  const live = await mockLive(page);
  await page.goto("/mission");
  await page.getByRole("button", { name: /^Pacing:/ }).click();
  const panel = page.getByRole("dialog", { name: "Pacing" });
  await panel.getByRole("button", { name: "Stop session…" }).click();
  await expect(panel).toContainText("Its recorded runs stay");
  await panel.getByRole("button", { name: "Keep it running" }).click();
  expect(live.sent).toEqual([]);

  await panel.getByRole("button", { name: "Stop session…" }).click();
  await panel.getByRole("button", { name: "Stop the session" }).click();
  await expect(page.getByRole("heading", { name: "Set up a live session" })).toBeVisible();
  expect(live.sent.map((s) => s.method)).toEqual(["DELETE"]);
});

test("change set-up starts from the session's own workspace and team, even an edited one", async ({
  page,
}) => {
  // a session started from an edited copy of uc2_ex2, with a team of two
  const workspace = {
    library_name: null,
    team: ["panda", "ur5e"],
    workspace: { ...fixture.workspace.workspace, title: "Bench, my edit" },
  };
  await mockLive(page, {
    session: { ...fixture.session, workspace: null, title: "Bench, my edit" },
    workspace,
  });
  await page.goto("/mission");
  await page.getByRole("button", { name: "Change set-up" }).click();
  await expect(page.getByRole("button", { name: "Imported 1" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /Bench, my edit/ })).toHaveAttribute("aria-pressed", "true");
  const aside = page.getByRole("complementary", { name: "Team and start" });
  await expect(aside.getByRole("heading", { name: "Bench, my edit" })).toBeVisible();
  await expect(aside).toContainText("2 of at most 6");
  await axe(page);
});

test("a ready-made instruction fills the box to edit; the reader is chosen beside it; history lists past missions", async ({
  page,
}) => {
  const live = await mockLive(page, {
    onMission: () => ({ mission: 2, run_id: null, confirm: false }),
  });
  await page.route("**/api/providers", (route) =>
    route.fulfill({
      json: [
        { name: "openrouter", model: "some/model", ready: true },
        { name: "groq", model: "other/model", ready: false },
      ],
    }),
  );
  await page.goto("/mission");
  const panel = page.getByRole("complementary", { name: "Instruction" });
  // the session's earlier mission
  await expect(panel).toContainText("put box b on station 3");

  await panel.getByRole("button", { name: "Return all three objects" }).click();
  const box = page.getByLabel("What should the robots do?");
  await expect(box).toHaveValue("put block a on pickup a, box b on pickup b and cylinder c on pickup c");
  await expect(box).toBeFocused();

  const reader = panel.getByRole("combobox", { name: /Read by/ });
  await expect(reader.locator("option", { hasText: "groq" })).toBeDisabled();
  await expect(panel.locator("[data-keys]")).toContainText(".env");
  await reader.selectOption("openrouter");
  await box.press("Enter");
  await expect
    .poll(() => live.sent.at(-1)?.body)
    .toEqual({
      text: "put block a on pickup a, box b on pickup b and cylinder c on pickup c",
      provider: "openrouter",
      model: "some/model",
      confirm: false,
    });
  await axe(page);
});

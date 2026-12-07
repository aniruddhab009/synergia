import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// The live mission's set-up (plan §7.1) against the replay-only API: the workspace library and the robots are
// real, and starting a session is refused in plain words (a live simulation never runs in e2e, §11.4). The
// live run itself is covered by the API's live tests and the LiveSource unit tests.

test("/ opens the set-up when no session runs; the team is edited; a replay-only server offers no start", async ({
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

  // this server only replays: the start is not offered, and the page says why and what to do
  await expect(aside.getByRole("button", { name: "Start the session" })).toBeDisabled();
  await expect(aside).toContainText("Restart the server with synergia ui to start a session here.");
});

async function axe(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
}

const energy = async (page: Page) => {
  await page.goto("/mission");
  await page.getByRole("button", { name: /Energy-aware choice: parcel and crate/ }).click();
  return page.getByRole("region", { name: "Arrange the objects" });
};

test("set-up: an object is moved on the plan by selecting it, then a free place; the saved layout is one press away", async ({
  page,
}) => {
  const arrange = await energy(page);
  const where = arrange.getByRole("combobox", { name: "Where crate starts" });
  await expect(where).toHaveValue("pick_2");

  const crate = arrange.getByRole("button", { name: "crate, on pickup 2" });
  await crate.click();
  await expect(crate).toHaveAttribute("aria-pressed", "true");
  // only the free places are offered: pickup 1 holds the parcel
  await expect(arrange.locator("[data-target]")).toHaveCount(2);
  await expect(arrange.getByRole("button", { name: "Move crate to pickup 1" })).toHaveCount(0);
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(arrange.locator("[data-target]")).toHaveCount(0);

  await crate.click();
  await arrange.getByRole("button", { name: "Move crate to station 1" }).click();
  await expect(where).toHaveValue("station_1");
  await expect(arrange.getByRole("button", { name: "crate, on station 1" })).toBeVisible();
  await expect(arrange.getByText("Edited", { exact: true })).toBeVisible();
  // the list moves it too
  await where.selectOption("station_2");
  await expect(where).toHaveValue("station_2");

  await arrange.getByRole("button", { name: "Back to the saved layout" }).click();
  await expect(where).toHaveValue("pick_2");
  await expect(arrange.getByText("Edited", { exact: true })).toHaveCount(0);
});

test("set-up: who can move each object follows the team, and objects are added from the library and removed", async ({
  page,
}) => {
  const arrange = await energy(page);
  const aside = page.getByRole("complementary", { name: "Team and start" });
  const row = (id: string) => arrange.locator(`[data-row="${id}"]`);
  await expect(row("crate").getByRole("list", { name: "Robots that can move crate" })).toHaveText("H");
  await expect(row("parcel").getByRole("list", { name: "Robots that can move 2 kg parcel" })).toHaveText(
    "HL",
  );
  await expect(aside).toContainText("Carries up to 0.6 kg (rated 0.75 kg)");

  // a ViperX alone: it lifts 0.75 kg, so nobody can carry either, and the screen says why
  await aside.getByRole("button", { name: "One ViperX 300 S more" }).click();
  await aside.getByRole("button", { name: "One Kinova Gen3 + 2F-85 fewer" }).click();
  await aside.getByRole("button", { name: "One UR10e + 2F-85 fewer" }).click();
  await expect(aside).toContainText("1 of at most 6");
  await expect(row("crate")).toContainText("Nobody in this team");
  await expect(row("crate")).toContainText("ViperX 300 S: too heavy: needs 4.375 kg with the safety margin");
  await expect(aside).toContainText("No robot in this team can carry 2 kg parcel, crate.");

  await arrange
    .getByRole("combobox", { name: "Add from the library" })
    .selectOption({ label: "Apple (0.2 kg)" });
  await arrange.getByRole("combobox", { name: "on" }).selectOption("station_1");
  await arrange.getByRole("button", { name: "Add", exact: true }).click();
  await expect(row("apple")).toContainText("Apple");
  await expect(row("apple").getByRole("list", { name: "Robots that can move Apple" })).toHaveText("R1");
  await arrange.getByRole("button", { name: "Remove crate" }).click();
  await expect(row("crate")).toHaveCount(0);
  await expect(aside).toContainText("No robot in this team can carry 2 kg parcel.");
  await axe(page);
});

test("set-up: an imported file is checked field by field, then arranged and started like any workspace", async ({
  page,
}) => {
  // the page is told this server runs sessions, so the start is offered (the API under test only replays)
  await page.route("**/api/health", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), replay_only: false } });
  });
  await page.goto("/mission");
  const file = page.locator("input[type=file]");
  await file.setInputFiles({
    name: "bench.yaml",
    mimeType: "text/yaml",
    buffer: Buffer.from(
      "places:\n  a: {pos: [0, 1]}\n  b: {pos: [0, x]}\nobjects:\n  m: {kind: spoon, mass: 1, at: b}\n  n: {kind: box, mass: 40, at: a}\n",
    ),
  });
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("bench.yaml can't be used yet: 3 things to fix.");
  for (const f of ["places.b.pos", "objects.m.kind", "objects.n.mass"]) await expect(alert).toContainText(f);
  await expect(alert).toContainText("40 kg is outside a box's range, 1 to 4 kg");
  await file.setInputFiles({
    name: "bad.yaml",
    mimeType: "text/yaml",
    buffer: Buffer.from("places: [a\n  b"),
  });
  await expect(alert).toContainText(/not valid YAML at line 2, column/);

  await file.setInputFiles({
    name: "bench.yaml",
    mimeType: "text/yaml",
    buffer: Buffer.from(
      "title: My bench\nplaces:\n  shelf: {pos: [-1.0, 1.0]}\n  table: {pos: [0.6, 1.0]}\n  bin: {pos: [1.0, 2.2], kind: bin, radius: 0.25}\nobjects:\n  mug: {kind: cylinder, mass: 0.3, at: shelf, aliases: [mug]}\n",
    ),
  });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Imported 1" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /My bench/ })).toHaveAttribute("aria-pressed", "true");
  const arrange = page.getByRole("region", { name: "Arrange the objects" });
  await arrange.getByRole("button", { name: "mug, on shelf" }).click();
  await arrange.getByRole("button", { name: "Move mug to bin" }).click();
  await expect(arrange.getByRole("combobox", { name: "Where mug starts" })).toHaveValue("bin");
  // what an instruction may call it, as the file says
  await expect(arrange.locator("[data-aliases]")).toHaveText("Say “mug”");

  // the edited workspace goes to the server whole; the server only replays, and its refusal is shown
  const aside = page.getByRole("complementary", { name: "Team and start" });
  await expect(aside).toContainText("Starts the workspace as arranged here");
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/session") && r.method() === "POST");
  await aside.getByRole("button", { name: "Start the session" }).click();
  const body = (await sent).postDataJSON();
  expect(body.workspace.objects.mug.at).toBe("bin");
  expect(body.workspace.category).toBe("Imported");
  await expect(aside.getByRole("alert")).toContainText("only replays recorded runs");

  // the import stays with the tab: a reload still has it on its shelf
  await page.reload();
  await page.getByRole("button", { name: "Imported 1" }).click();
  await expect(page.getByRole("button", { name: /My bench/ })).toBeVisible();
});

test("the runs list links to the live mission", async ({ page }) => {
  await page.goto("/runs");
  await page.getByRole("link", { name: "Live mission" }).click();
  await expect(page).toHaveURL(/\/mission$/);
  await expect(page.getByRole("heading", { name: "Set up a live session" })).toBeVisible();
});

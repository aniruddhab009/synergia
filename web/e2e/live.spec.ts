import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// The live page between missions (plan §7.2) without a simulator (§11.4): a real session on uc2_ex2, captured
// once by scripts/make_live_fixture.py, is served in place of GET /api/session and /api/session/view, and the
// socket says hello for it. PATCH and DELETE /api/session are answered as the server answers them, and the
// requests the page makes are checked. Everything else comes from the replay-only API.

const fixture = JSON.parse(readFileSync(new URL("./fixtures/live_session.json", import.meta.url), "utf8"));

async function liveSession(
  page: Page,
  start: Record<string, unknown> = fixture.session,
  workspace = fixture.workspace,
) {
  let session: Record<string, unknown> | null = { ...start };
  const sent: { method: string; body: unknown }[] = [];
  await page.route("**/api/session", async (route) => {
    const req = route.request();
    const method = req.method();
    if (method !== "GET") sent.push({ method, body: req.postDataJSON() });
    if (method === "DELETE") {
      session = null;
      return route.fulfill({ status: 204 });
    }
    if (session === null)
      return route.fulfill({ status: 404, json: { code: "no_session", message: "No live session." } });
    if (method === "PATCH") session = { ...session, ...req.postDataJSON() };
    return route.fulfill({ json: session });
  });
  await page.route("**/api/session/view", (route) => route.fulfill({ json: fixture.view }));
  await page.route("**/api/session/workspace", (route) => route.fulfill({ json: workspace }));
  await page.route("**/api/session/scene", (route) =>
    route.fulfill({ status: 503, json: { code: "unavailable", message: "No 3D in this test." } }),
  );
  await page.routeWebSocket("**/ws", (ws) => {
    ws.send(
      JSON.stringify({
        kind: "hello",
        protocol: 1,
        session_epoch: fixture.session.session_epoch,
        run_id: null,
        last_seq: 0,
        ended: true,
        status: "idle",
        server_mono_ns: 0,
      }),
    );
    ws.onMessage(() => {});
  });
  return sent;
}

async function axe(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
}

test("the session's pacing changes mid-session: speed and the demo pause, as the server now says", async ({
  page,
}) => {
  const sent = await liveSession(page);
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
  expect(sent).toEqual([
    { method: "PATCH", body: { speed: 2 } },
    { method: "PATCH", body: { stage_pause_s: 2 } },
  ]);
  await axe(page);

  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("stopping the session asks first, then goes back to the set-up", async ({ page }) => {
  const sent = await liveSession(page);
  await page.goto("/mission");
  await page.getByRole("button", { name: /^Pacing:/ }).click();
  const panel = page.getByRole("dialog", { name: "Pacing" });
  await panel.getByRole("button", { name: "Stop session…" }).click();
  await expect(panel).toContainText("Its recorded runs stay");
  await panel.getByRole("button", { name: "Keep it running" }).click();
  expect(sent).toEqual([]);

  await panel.getByRole("button", { name: "Stop session…" }).click();
  await panel.getByRole("button", { name: "Stop the session" }).click();
  await expect(page.getByRole("heading", { name: "Set up a live session" })).toBeVisible();
  expect(sent.map((s) => s.method)).toEqual(["DELETE"]);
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
  await liveSession(page, { ...fixture.session, workspace: null, title: "Bench, my edit" }, workspace);
  await page.goto("/mission");
  await page.getByRole("button", { name: "Change set-up" }).click();
  await expect(page.getByRole("button", { name: "Imported 1" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /Bench, my edit/ })).toHaveAttribute("aria-pressed", "true");
  const aside = page.getByRole("complementary", { name: "Team and start" });
  await expect(aside.getByRole("heading", { name: "Bench, my edit" })).toBeVisible();
  await expect(aside).toContainText("2 of at most 6");
  await axe(page);
});

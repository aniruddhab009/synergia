import { expect, type Page, test } from "@playwright/test";
import { axe, fixture, type Live, mockLive, records } from "./liveMock";

// Flows 1, 2 and 7 (plan §11.4) without a simulator: the session's routes and its socket are scripted (see
// liveMock.ts), and the mission's records are those of a committed fixture run, which the replay-only API also
// serves as a run. What is checked is the page: what it sends, and what it shows as the stream arrives.

const epoch = fixture.session.session_epoch;
const RUN = "uc2_ex2_success";
const TEXT = "put box b on station 3";
const recs = records(RUN);
const LAST = recs.length;

const verdicts = (page: Page) => page.getByRole("table", { name: /Three separate verdicts/ });
const badge = (page: Page) => page.locator("[data-live]");

/** The server's side of a mission: its run starts, its records stream, it ends; the session's history then
 *  holds it. */
function stream(live: Live, from: number, to: number) {
  for (const record of recs.slice(from, to)) live.say({ kind: "event", run_id: RUN, record });
}
function finish(live: Live, status = "SUCCESS", run = RUN, text = TEXT) {
  live.session = {
    ...(live.session ?? fixture.session),
    busy: false,
    run_id: run,
    history: [
      {
        no: 1,
        text,
        status,
        message: status === "SUCCESS" ? "goal reached in 20.3 s simulated" : "asks for confirmation",
        run_id: run,
        provider: null,
        model: null,
        confirm: [],
      },
    ],
  };
  live.say({ kind: "end", run_id: run, last_seq: run === RUN ? LAST : 20, complete: true });
}

test("flow 1: set up a session, send an instruction, watch the mission, then check it", async ({ page }) => {
  const live = await mockLive(page, {
    session: null,
    onMission: () => ({ mission: 1, run_id: RUN, confirm: false }),
  });
  await page.goto("/mission");
  await expect(page.getByRole("heading", { name: "Set up a live session" })).toBeVisible();
  await page.getByRole("button", { name: /Mixed team: block, box and cylinder/ }).click();
  const aside = page.getByRole("complementary", { name: "Team and start" });
  await aside.getByRole("button", { name: "Start the session" }).click();
  // the server announces the new session on the socket once it is built
  await expect.poll(() => live.session).not.toBeNull();
  live.say({ kind: "session", session_epoch: epoch, status: "idle" });

  // between missions: the instruction panel
  const box = page.getByLabel("What should the robots do?");
  await expect(box).toBeVisible();
  expect(live.sent[0]).toMatchObject({
    method: "POST",
    body: { workspace: "uc2_ex2", replace_running: false },
  });
  await axe(page);

  await box.fill(TEXT);
  await box.press("Enter");
  await expect
    .poll(() => live.sent.at(-1)?.body)
    .toEqual({
      text: TEXT,
      provider: null,
      model: null,
      confirm: false,
    });

  // the mission, as it streams: the first round's bids, then the rest, then the end
  live.session = { ...live.session, busy: true, run_id: RUN };
  live.say({ kind: "run", run_id: RUN, session_epoch: epoch });
  stream(live, 0, 40);
  await expect(page.getByRole("banner")).toContainText("In progress");
  await expect(page.getByRole("button", { name: "New instruction" })).toHaveCount(0);
  stream(live, 40, LAST);
  finish(live);

  const next = page.getByRole("button", { name: "New instruction" });
  await expect(next).toBeVisible();
  await expect(badge(page)).toHaveAttribute("data-live", "open");

  // the check: the records are verified in the browser, the goal judged
  await page.keyboard.press("c");
  await expect(verdicts(page)).toBeVisible();
  const signed = verdicts(page).getByRole("row", { name: /Signed records/ });
  await expect(signed).not.toContainText("Checking");
  await expect(signed).toContainText("Verified");
  await expect(verdicts(page).getByRole("row", { name: /Physical goal/ })).not.toContainText(
    "Not yet checked",
  );
  // the live bar is short of room: the phrases its ellipsis cuts are text, so Tab never lands on a hidden one
  const bar = page.getByRole("banner");
  await expect(bar.locator("[data-clipped]").first()).toBeAttached();
  const line = await bar.locator("p[title]").boundingBox();
  for (const b of await bar.locator("button[data-task]").all()) {
    const r = await b.boundingBox();
    expect((r?.x ?? 0) + (r?.width ?? 0)).toBeLessThanOrEqual((line?.x ?? 0) + (line?.width ?? 0));
  }
  await axe(page);

  // and back to the instruction, the mission in the session's history
  await next.click();
  await expect(box).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Instruction" })).toContainText(TEXT);
});

test("a live mission in 3D: when it ends and the stage moves to the recording's scene, it stays 3D", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const live = await mockLive(page, {
    session: null,
    onMission: () => ({ mission: 1, run_id: RUN, confirm: false }),
  });
  // the session's scene is the recording's (the same model), so the stage draws in 3D while live too
  await page.route("**/api/session/scene", async (route) => {
    const url = route.request().url().replace("/api/session/scene", `/api/runs/${RUN}/scene`);
    await route.fulfill({ response: await route.fetch({ url }) });
  });
  await page.goto("/mission");
  await page.getByRole("button", { name: /Mixed team: block, box and cylinder/ }).click();
  await page
    .getByRole("complementary", { name: "Team and start" })
    .getByRole("button", { name: "Start the session" })
    .click();
  await expect.poll(() => live.session).not.toBeNull();
  live.say({ kind: "session", session_epoch: epoch, status: "idle" });
  const box = page.getByLabel("What should the robots do?");
  await box.fill(TEXT);
  await box.press("Enter");
  await expect.poll(() => live.sent.at(-1)?.body).toMatchObject({ text: TEXT });

  live.session = { ...live.session, busy: true, run_id: RUN };
  live.say({ kind: "run", run_id: RUN, session_epoch: epoch });
  stream(live, 0, 40);
  const stage3d = page.locator('[data-stage3d="ready"]');
  await expect(stage3d).toBeVisible({ timeout: 60_000 });
  stream(live, 40, LAST);
  finish(live);
  await expect(page.getByRole("button", { name: "New instruction" })).toBeVisible();
  // react-three-fiber forces the old canvas's context lost once it is gone: that is not a failure
  await page.waitForTimeout(1500);
  await expect(page.getByText(/3D unavailable/)).toHaveCount(0);
  await expect(stage3d).toBeVisible({ timeout: 30_000 });
});

test("flow 2: a mission that asks shows what it understood; confirming reruns exactly it", async ({
  page,
}) => {
  const asked = "put box b on station 3 and dance";
  const session = {
    ...fixture.session,
    history: [
      {
        no: 1,
        text: asked,
        status: "NEEDS_CONFIRMATION",
        message: "asks for confirmation",
        run_id: "needs_confirmation",
        provider: null,
        model: null,
        confirm: [],
      },
    ],
  };
  const live = await mockLive(page, {
    session,
    onMission: () => ({ mission: 2, run_id: null, confirm: true }),
  });
  await page.goto("/mission");
  const card = page.locator("[data-confirm=needs_confirmation]");
  await expect(card).toBeVisible();
  await expect(card).toContainText(asked);
  await expect(card.getByText("Will do exactly")).toBeVisible();
  await expect(card.getByText("Not understood, so left out")).toBeVisible();
  await axe(page);

  // editing puts the text back in the box, to change it; nothing is sent
  await card.getByRole("button", { name: "Edit instruction" }).click();
  await expect(page.getByLabel("What should the robots do?")).toHaveValue(asked);
  await expect(page.getByLabel("What should the robots do?")).toBeFocused();
  expect(live.sent).toEqual([]);

  await card.getByRole("button", { name: "Run the understood part" }).click();
  await expect
    .poll(() => live.sent.at(-1)?.body)
    .toEqual({
      text: asked,
      provider: null,
      model: null,
      confirm: true,
      confirms: "needs_confirmation",
    });
  await expect(page.getByText("Starting the mission…")).toBeVisible();
});

test("flow 7: the connection drops mid-mission, the page says so, and catches up from disk on its return", async ({
  page,
}) => {
  // once the connection has dropped, a new one is told the run is still going (and the page's `since` turns out
  // older than the server keeps)
  let dropped = false;
  const live = await mockLive(page, {
    hello: () =>
      dropped
        ? { run_id: RUN, last_seq: LAST, ended: false, status: "running" }
        : { run_id: null, last_seq: 0, ended: true, status: "idle" },
    onMission: () => ({ mission: 1, run_id: RUN, confirm: false }),
  });
  await page.goto("/mission");
  const box = page.getByLabel("What should the robots do?");
  await box.fill(TEXT);
  await box.press("Enter");
  live.session = { ...live.session, busy: true, run_id: RUN };
  live.say({ kind: "run", run_id: RUN, session_epoch: epoch });
  stream(live, 0, 30);
  await expect(badge(page)).toHaveAttribute("data-live", "open");
  await expect(page.getByRole("button", { name: "New instruction" })).toHaveCount(0);

  // the socket drops: "Reconnecting", and the banner over the stage
  const open = live.sockets.at(-1);
  if (!open) throw new Error("no socket");
  const before = live.sockets.length;
  dropped = true;
  await open.close();
  await expect(badge(page)).toHaveAttribute("data-live", "down");
  await expect(badge(page)).toHaveText("Reconnecting");
  await expect(page.getByRole("status").filter({ hasText: "Connection lost" })).toContainText(
    "The stage holds the last pose it received.",
  );

  // it comes back: the page asks for what it lacks, and is told to read the gap from disk
  await expect.poll(() => live.sockets.length, { timeout: 10_000 }).toBe(before + 1);
  await expect
    .poll(() => live.heard.filter((m) => m.kind === "since").at(-1))
    .toEqual({ kind: "since", run_id: RUN, since: 30 });
  live.say({ kind: "resync", run_id: RUN, since: 30, ring_from: 60 });
  await expect(badge(page)).toHaveText("Live");
  await expect(page.getByRole("status").filter({ hasText: "Connection lost" })).toHaveCount(0);
  // after reading the gap, it asks again from what it now holds: everything
  await expect
    .poll(() => live.heard.filter((m) => m.kind === "since").at(-1))
    .toEqual({ kind: "since", run_id: RUN, since: LAST });

  finish(live);
  await expect(page.getByRole("button", { name: "New instruction" })).toBeVisible();
  await page.keyboard.press("c");
  const signed = verdicts(page).getByRole("row", { name: /Signed records/ });
  await expect(signed).toContainText("Verified");
});

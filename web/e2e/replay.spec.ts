import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import index from "../../tests/fixtures/runs/index.json" with { type: "json" };

// The replay of recorded runs (plan v2.1, Phase 1) on the committed fixtures, through the real API.
// Phase 1 exit: from a committed task, the deciding criterion and the outcome evidence are each one explicit
// action away; forward = seek = reload; keyboard-only inspection works.

const inspector = (page: Page) => page.getByRole("complementary", { name: "Inspector" });

async function openRun(page: Page, path: string) {
  await page.goto(path);
  await expect(inspector(page)).toBeVisible();
}

async function axe(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
}

test("the runs list shows every fixture with its outcome, and axe passes", async ({ page }) => {
  await page.goto("/runs");
  const rows = page.getByRole("table").locator("tbody tr");
  await expect(rows).toHaveCount(Object.keys(index).length);
  const row = (id: string) => rows.filter({ has: page.getByRole("link", { name: id, exact: true }) });
  await expect(row("uc2_ex2_success")).toContainText("Goal reached");
  await expect(row("interrupted")).toContainText("Outcome unknown");
  await expect(row("interrupted")).toContainText("Recording interrupted");
  await expect(row("legacy_rejected_instruction")).toContainText("Rejected: cause not recorded");
  await expect(row("provider_failure")).toContainText("The language model could not be reached");
  await axe(page);
  await row("uc2_ex2_success").getByRole("link").click();
  await expect(page).toHaveURL(/\/runs\/uc2_ex2_success$/);
  await expect(inspector(page).getByRole("heading", { name: "Goal reached" })).toBeVisible();
});

test("exit: from a committed task, the deciding criterion and the outcome evidence are one action each", async ({
  page,
}) => {
  await openRun(page, "/runs/uc2_ex2_success?seq=58&t=10.42");
  // one action: select the task
  await inspector(page)
    .getByRole("button", { name: /Move box b from pickup b to station 2/ })
    .click();
  await expect(page).toHaveURL(/task=t1/);
  await expect(inspector(page).getByRole("heading", { name: /Awarded to .*R2/ })).toBeVisible();
  await expect(inspector(page).getByText(/total predicted energy decides/)).toBeVisible();
  await expect(
    inspector(page).getByText(/R1 could not bid: carries 0\.75\s?kg, needs 3\.125\s?kg/),
  ).toBeVisible();
  await expect(inspector(page).getByRole("heading", { name: /Signed by all 3 robots/ })).toBeVisible();
  await expect(inspector(page).getByRole("heading", { name: "Goal check, ahead" })).toBeVisible();

  // one action: jump to the outcome event; the label says where it goes
  await inspector(page)
    .getByRole("button", { name: /Jump to 18\.58\s?s/ })
    .click();
  await expect(page).toHaveURL(/seq=66&t=18\.58&task=t1/);
  await expect(inspector(page).getByRole("heading", { name: /t1 done/ })).toBeVisible();
  await inspector(page)
    .getByRole("button", { name: /Jump to 46\.16\s?s/ })
    .click();
  await expect(inspector(page).getByRole("heading", { name: /Goal met/ })).toBeVisible();
  await expect(inspector(page).getByText(/box b 1\.5 cm from the centre of station 2/)).toBeVisible();
});

test("forward play, backward seek and a reload give the same inspector at the same seq", async ({ page }) => {
  // in 2D: this is the inspector's state, and the software-rendered 3D stage only slows a loaded runner down
  const text = () => inspector(page).textContent();
  await openRun(page, "/runs/uc2_ex2_success?plan=2d&seq=54&t=0&task=t1");
  const reload = await text();

  // forward from the start, event by event
  await openRun(page, "/runs/uc2_ex2_success?plan=2d&seq=0&t=0&task=t1");
  await expect(inspector(page).getByRole("heading", { name: "Allocation, ahead" })).toBeVisible();
  for (let i = 0; i < 10 && !page.url().includes("seq=54&"); i++) await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/seq=54&/);
  expect(await text()).toBe(reload);

  // backward from the end
  await openRun(page, "/runs/uc2_ex2_success?plan=2d&task=t1");
  for (let i = 0; i < 20 && !page.url().includes("seq=54&"); i++) await page.keyboard.press("ArrowLeft");
  await expect(page).toHaveURL(/seq=54&/);
  expect(await text()).toBe(reload);
});

test("keyboard only: choose a task, open its record, close it, and jump to the outcome", async ({ page }) => {
  await openRun(page, "/runs/uc2_ex2_success?seq=58&t=10.42");
  // the focused control's text (the scrollable inspector itself is focusable too, and holds every word)
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      return el && ["BUTTON", "A", "INPUT"].includes(el.tagName) ? (el.textContent ?? "") : "";
    });
  for (let i = 0; i < 60 && !(await focused()).includes("Move box b"); i++) await page.keyboard.press("Tab");
  expect(await focused()).toContain("Move box b");
  await page.keyboard.press("Enter");
  await expect(inspector(page).getByRole("heading", { name: /Awarded to .*R2/ })).toBeVisible();

  for (let i = 0; i < 30 && (await focused()) !== "#54"; i++) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Record 54" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Record 54" })).toContainText("Ledger commit");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  for (let i = 0; i < 30 && !/Jump to/.test(await focused()); i++) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/seq=66/);

  // stage keys and the typed time
  await page.locator("body").focus();
  await page.keyboard.press("5");
  await expect(
    page.getByRole("navigation", { name: "Pipeline stages" }).locator('[aria-current="step"]'),
  ).toHaveText(/Bidding/);
  const time = page.getByRole("textbox", { name: "Playhead time, in seconds" });
  await time.fill("13.36");
  await time.press("Enter");
  await expect(page).toHaveURL(/t=13\.36/);
});

test("the mission view: peek placement, message counts, Expert, and axe", async ({ page }) => {
  // in 2D: the routes and their labels are the plan's, and two axe passes over the software-rendered 3D stage
  // took this test to 27 s of its 30
  await openRun(page, "/runs/uc2_ex2_success?plan=2d&seq=58&t=10.42&task=t1&rec=54");
  const peek = page.getByRole("dialog", { name: "Record 54" });
  await expect(peek).toBeVisible();
  const overlaps = await page.evaluate(() => {
    const M = 12;
    const box = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
    if (!box) return ["no peek"];
    return [...document.querySelectorAll('[aria-label="Stage"] [data-avoid]')]
      .filter((el) => {
        const a = el.getBoundingClientRect();
        return !(
          box.right + M <= a.left ||
          box.left - M >= a.right ||
          box.bottom + M <= a.top ||
          box.top - M >= a.bottom
        );
      })
      .map((el) => el.textContent);
  });
  expect(overlaps).toEqual([]);

  // no future leak: t3 is allocated at 18.60 s, so at 10.42 s it has no route
  const stage = page.getByRole("region", { name: "Stage" });
  await expect(stage.locator('[data-route="t3"]')).toHaveCount(0);
  await expect(stage.locator('[data-route="t1"]')).toHaveCount(1);
  await expect(stage.getByText(/On t1, 10\.42 of 18\.58/)).toBeVisible();
  await expect(stage.getByText(/1\.50 m, carry/)).toBeVisible();

  const counts = await page
    .getByRole("region", { name: "Timeline" })
    .locator("[data-messages]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-messages") ?? ""));
  expect(counts.flatMap((c) => c.split("+").map(Number)).reduce((a, b) => a + b, 0)).toBe(17);

  await axe(page);
  await page.getByRole("button", { name: "Expert" }).click();
  await expect(inspector(page).getByText("Margin")).toBeVisible();
  await expect(inspector(page).getByText(/payload 0\.75 kg < required 3\.125 kg/)).toBeVisible();
  await axe(page);
});

test("dimmed text keeps 4.5:1 in the mission view (computed; axe cannot read OKLCH)", async ({ page }) => {
  await openRun(page, "/runs/uc2_ex2_success?seq=58&t=10.42&task=t1");
  const pairs = await page.evaluate(() => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("no canvas");
    const lum = (css: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (fg: string, bg: string) => {
      const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x) as [number, number];
      return (hi + 0.05) / (lo + 0.05);
    };
    const out: { what: string; ratio: number }[] = [];
    for (const el of document.querySelectorAll('[aria-label="Stage"] [data-avoid]:not([data-linked])')) {
      const s = getComputedStyle(el);
      if (s.backgroundColor !== "rgba(0, 0, 0, 0)")
        out.push({ what: el.textContent ?? "", ratio: ratio(s.color, s.backgroundColor) });
    }
    for (const g of document.querySelectorAll('[aria-label="Timeline"] [data-span]:not([data-linked])')) {
      const rect = g.querySelector("rect");
      const text = g.querySelector("text");
      if (rect && text)
        out.push({
          what: g.getAttribute("data-span") ?? "",
          ratio: ratio(getComputedStyle(text).fill, getComputedStyle(rect).fill),
        });
    }
    return out;
  });
  expect(pairs.length).toBeGreaterThan(6);
  for (const p of pairs) expect(p.ratio, p.what).toBeGreaterThanOrEqual(4.5);
});

test("the edge cases say what they are", async ({ page }) => {
  // legacy: the record is shown, without seek and without record links
  await openRun(page, "/runs/legacy_success?task=t1");
  await expect(page.getByText("Legacy recording (v0.5)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Play" })).toBeDisabled();
  await expect(inspector(page).getByRole("heading", { name: /Goal met/ })).toBeVisible();
  await expect(inspector(page).getByRole("link", { name: /^Record / })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Stage" })).toContainText("motion was not recorded");

  // interrupted: shown through the last intact record; its round rebuilt from the log
  await openRun(page, "/runs/interrupted?task=t1");
  await expect(page.getByText("Recording interrupted")).toBeVisible();
  await expect(inspector(page).getByRole("heading", { name: /Awarded to .*R2/ })).toBeVisible();
  await expect(inspector(page).getByText(/The recording stops before R2 finishes t1/)).toBeVisible();

  // a run that never started
  await openRun(page, "/runs/instruction_rejected");
  await expect(inspector(page).getByRole("heading", { name: "Instruction not accepted" })).toBeVisible();
  await expect(inspector(page).getByText("Nothing moved.")).toBeVisible();
  await axe(page);

  // failed execution
  await openRun(page, "/runs/failed_timeout");
  await expect(inspector(page).getByRole("heading", { name: "Execution failed" })).toBeVisible();

  // a run that is not there
  await page.goto("/runs/no_such_run");
  await expect(page.getByRole("heading", { name: "This run is not here" })).toBeVisible();
});

test("the stage views keep the selection and the cursor: tasks, messages, bids and check", async ({
  page,
}) => {
  await openRun(page, "/runs/uc2_ex2_success?seq=58&t=10.42&task=t1");
  const stage = page.getByRole("region", { name: "Stage" });

  // Tasks: the graph from the recorded DOT, its states at the cursor; a node is a button
  await stage.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(page).toHaveURL(/view=tasks/);
  const node = (id: string) => stage.locator(`g[data-task="${id}"]`);
  await expect(node("t1")).toHaveAttribute("data-state", "active");
  await expect(node("t3")).toHaveAttribute("data-state", "waiting");
  await node("t2").click();
  await expect(page).toHaveURL(/task=t2/);
  await expect(inspector(page).getByRole("heading", { name: /Awarded to .*R3/ })).toBeVisible();
  await node("t1").focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/task=t1/);
  await expect(node("t1")).toHaveAttribute("aria-pressed", "true");
  await axe(page);

  // Messages: round 1 as a sequence chart; what is past the cursor says only who sends what
  await page.locator("body").focus();
  await page.keyboard.press("m");
  await expect(page).toHaveURL(/view=messages/);
  const rows = stage.getByRole("list", { name: "Messages in round 1" }).locator("li");
  await expect(rows).toHaveCount(10);
  await expect(stage.getByText(/7 of 9 messages so far in round 1/)).toBeVisible();
  await expect(rows.filter({ hasText: "STATUS" })).toHaveCount(2);
  for (const r of await rows.filter({ hasText: "STATUS" }).all()) await expect(r).toContainText("ahead");
  await expect(rows.filter({ hasText: "COMMIT" })).toContainText("t1 → R2, t2 → R3, signed by 3 of 3");
  await axe(page);

  // Bids: every cell says something; the award is marked once committed
  await stage.getByRole("button", { name: "Bids", exact: true }).click();
  const table = stage.getByRole("table", { name: "Bids in round 1" });
  await expect(table.locator('[data-cell="R1-t1"]')).toContainText(/Cannot bid.*too heavy/);
  await expect(table.locator('[data-cell="R2-t1"]')).toContainText(/52\.4.*awarded/);
  await expect(table.locator('[data-cell="R3-t2"]')).toContainText("awarded");
  await axe(page);

  // Check: the verdict only once the evaluator's record is reached
  await stage.getByRole("button", { name: "Check", exact: true }).click();
  await expect(stage.getByText(/The evaluator checks every goal at the end of the run/)).toBeVisible();
  await stage.getByRole("button", { name: /Jump to 46\.16/ }).click();
  await expect(stage.getByText("1.5 cm from the centre")).toBeVisible();
  await expect(stage.getByText(/Predicted by the bids, uncalibrated/)).toBeVisible();
  await expect(stage.getByText("Not measured in this build.")).toBeVisible();
  await axe(page);

  // a reload keeps the view
  await page.reload();
  await expect(stage.getByRole("button", { name: "Check", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("the goal and robots views: what was understood, and what each robot is doing", async ({ page }) => {
  await openRun(page, "/runs/uc2_ex2_success?seq=58&t=10.42&task=t1");
  const stage = page.getByRole("region", { name: "Stage" });

  // Goal: the instruction, each goal part with its chips and the tasks that move its object
  await page.locator("body").focus();
  await page.keyboard.press("g");
  await expect(page).toHaveURL(/view=goal/);
  await expect(stage.getByText("Read by the keyword rules, with no language model")).toBeVisible();
  const goal = stage.getByRole("region", { name: /^Goal/ }).getByRole("listitem");
  await expect(goal).toHaveCount(3);
  await expect(goal.filter({ hasText: "box b on station 2" })).toContainText(/t1.*R2.*running/);
  await expect(goal.filter({ hasText: "block a on pickup b" })).toContainText(/t3.*waiting/);
  await goal.filter({ hasText: "cylinder c" }).getByRole("button", { name: "t2" }).click();
  await expect(page).toHaveURL(/task=t2/);
  await axe(page);

  // Robots: what each robot is doing at the playhead; nothing past it
  await page.keyboard.press("r");
  await expect(page).toHaveURL(/view=robots/);
  const card = (id: string) => stage.locator(`article[data-robot="${id}"]`);
  await expect(card("R1")).toContainText("Idle, no task");
  await expect(card("R2")).toContainText("Moving box b from pickup b to station 2");
  await expect(card("R3")).toHaveAttribute("data-linked", "true");
  await expect(card("R2")).toContainText("at the end of the run");
  const log = stage.getByRole("region", { name: "Event log" });
  await expect(log.getByText(/more events are ahead of the playhead/)).toBeVisible();
  await expect(log.getByText(/finishes t1/)).toHaveCount(0);
  await axe(page);

  // past the end: measured energy and the whole log
  await page.goto("/runs/uc2_ex2_success?view=robots");
  await expect(card("R1")).toContainText("60.3 J");
  await expect(log.getByText(/R2 finishes t1/)).toBeVisible();
});

test("goal phrases the top bar's ellipsis cuts are text, not hidden buttons under the bar's controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openRun(page, "/runs/uc2_ex2_success?plan=2d");
  const bar = page.getByRole("banner");
  await expect(bar.locator("[data-clipped]").first()).toBeAttached();
  const line = await bar.locator("p[title]").boundingBox();
  if (!line) throw new Error("no instruction line");
  for (const b of await bar.locator("button[data-task]").all()) {
    const r = await b.boundingBox();
    expect((r?.x ?? 0) + (r?.width ?? 0)).toBeLessThanOrEqual(line.x + line.width);
  }
  await axe(page);
});

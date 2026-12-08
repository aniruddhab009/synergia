import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import index from "../../tests/fixtures/runs/index.json" with { type: "json" };

// Presenter mode and the message broadcast rings (plan §5.2 to §5.4), on the committed fixtures.

const inspector = (page: Page) => page.getByRole("complementary", { name: "Inspector" });

async function axe(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
}

test("projector mode: two steps up the type scale, heavier lines, kept on reload, and axe passes", async ({
  page,
}) => {
  await page.goto("/runs/uc2_ex2_success?plan=2d");
  await expect(inspector(page)).toBeVisible();
  const instruction = page.getByRole("banner").locator("p").first();
  await expect(instruction).toHaveCSS("font-size", "14px");
  const route = page.locator("[data-route]").first();
  const toggle = page.getByRole("button", { name: /^Projector/ });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("data-present", "");
  await expect(instruction).toHaveCSS("font-size", "20px");
  if (await route.count()) await expect(route).toHaveAttribute("stroke-width", "2.25");
  await axe(page);

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-present", "");
  await expect(instruction).toHaveCSS("font-size", "20px");
  await page.getByRole("button", { name: /^Projector/ }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-present");
  await expect(instruction).toHaveCSS("font-size", "14px");
});

test("F gives the stage the inspector's room; F again or Esc brings it back", async ({ page }) => {
  await page.goto("/runs/uc2_ex2_success?plan=2d");
  await expect(inspector(page)).toBeVisible();
  const stage = page.getByRole("region", { name: "Stage" });
  const narrow = (await stage.boundingBox())?.width ?? 0;
  await page.keyboard.press("f");
  await expect(inspector(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "The stage alone" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await stage.boundingBox())?.width).toBe(page.viewportSize()?.width);
  await expect
    .poll(async () => (await page.getByRole("region", { name: "Timeline" }).boundingBox())?.width)
    .toBe(page.viewportSize()?.width);
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toBeVisible();
  await expect.poll(async () => (await stage.boundingBox())?.width).toBe(narrow);
  await page.keyboard.press("f");
  await page.keyboard.press("f");
  await expect(inspector(page)).toBeVisible();
});

type Rec = { seq: number; t: number; kind: string; data: { type?: string } };

/** Python's %.2f on the record's t (the server's key); exact binary ties go to even. */
const key = (t: number) => {
  if (Number.isInteger(t * 8) && !Number.isInteger(t * 4)) {
    const lo = Math.floor(t * 100);
    return ((lo % 2 === 0 ? lo : lo + 1) / 100).toFixed(2);
  }
  return t.toFixed(2);
};

// The acceptance check (§5.4): the counts on the stage equal the record counts for every t, including shared-t
// bursts. The oracle is the server's `message_ticks`, computed in Python from the run's files.
for (const id of Object.keys(index).sort()) {
  test(`${id}: the stage's message counts equal the server's at every instant`, async ({ page }) => {
    const view = await (await page.request.get(`/api/runs/${id}`)).json();
    const ticks = view.message_ticks as Record<string, Record<string, number>>;
    test.skip(!Object.keys(ticks).length, "no messages recorded with a time");
    const { records } = (await (await page.request.get(`/api/runs/${id}/events?since=0`)).json()) as {
      records: Rec[];
    };
    const msgs = records.filter((r) => r.kind === "message");
    for (const [k, byType] of Object.entries(ticks)) {
      // the last message of the instant: its whole burst has happened at that cursor
      const last = msgs.filter((m) => key(m.t) === k).at(-1);
      expect(last, `a message at ${k}`).toBeDefined();
      await page.goto(`/runs/${id}?plan=2d&seq=${last?.seq}&t=${last?.t}`);
      await expect(inspector(page)).toBeVisible();
      // status reports alone are shown with the "all" setting; the default is bidding only
      const all = page.getByRole("button", { name: "Message rings during execution too" });
      await all.click();
      await expect(all).toHaveAttribute("aria-pressed", "true");
      const badge = page.locator("[data-instant]");
      await expect(badge).toHaveAttribute("data-instant", k);
      const shown: Record<string, number> = {};
      for (const chip of await badge.locator("[data-type]").all())
        shown[(await chip.getAttribute("data-type")) as string] = Number(
          await chip.locator("[data-n]").textContent(),
        );
      expect(shown, `counts at ${k}`).toEqual(byType);
      const total = Object.values(byType).reduce((a, b) => a + b, 0);
      await expect(badge).toContainText(`${total} message${total === 1 ? "" : "s"} at`);
    }
  });
}

test("a burst's rings go out in seq order from each sender, and leave nothing behind", async ({ page }) => {
  await page.goto("/runs/uc2_ex2_success?plan=2d&seq=0&t=0");
  await expect(inspector(page)).toBeVisible();
  // watch before pressing Play, and see every ring that is added however briefly it lives: a slow machine draws
  // few frames, and a ring can come and go between two of them; and wait for the burst's end, not a fixed time
  const watching = page.evaluate(
    () =>
      new Promise<string[]>((done) => {
        const order: string[] = [];
        const take = (n: Node) => {
          if (!(n instanceof Element)) return;
          for (const c of [n, ...n.querySelectorAll("[data-ring]")])
            if (c.hasAttribute("data-ring")) order.push(c.getAttribute("data-ring") as string);
        };
        // until the round's COMMIT has gone out (the burst's last ring), however long the machine takes
        const stop = () => {
          mo.disconnect();
          done(order);
        };
        const mo = new MutationObserver((list) => {
          for (const m of list) for (const n of m.addedNodes) take(n);
          if (order.includes("COMMIT")) stop();
        });
        mo.observe(document.body, { childList: true, subtree: true });
        setTimeout(stop, 15_000);
      }),
  );
  await page.getByRole("button", { name: "Play" }).click();
  const seen = await watching;
  await page.getByRole("button", { name: "Pause" }).click();
  expect(seen).toEqual([
    "REQUEST",
    "BID_SET",
    "BID_SET",
    "BID_SET",
    "ENDORSE",
    "ENDORSE",
    "ENDORSE",
    "COMMIT",
  ]);
  await expect(page.locator("[data-ring]")).toHaveCount(0);
});

test("projector at 1280×720: the playhead time is not cut, and no robot's tag covers a place's label", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/runs/uc2_ex2_success?plan=2d&view=plan&seq=60");
  await page.getByRole("button", { name: /^Projector/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-present", "");
  const time = page.getByLabel("Playhead time, in seconds");
  await expect(time).toHaveValue("13.36");
  expect(await time.evaluate((e: HTMLInputElement) => e.scrollWidth <= e.clientWidth)).toBe(true);

  // R2 stands just under station 2 here: its tag goes below its marker, clear of the station's label
  const boxes = async (sel: string) =>
    Promise.all((await page.locator(sel).all()).map(async (l) => (await l.boundingBox()) ?? undefined));
  const tags = await boxes("[data-tag]");
  const labels = await boxes("[data-place-label]");
  expect(tags.length).toBe(3);
  for (const a of tags)
    for (const b of labels) {
      if (!a || !b) continue;
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(w > 0 && h > 0).toBe(false);
    }
});

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// Flow 5 (plan §11.4): verification and the tamper demonstration (§9.3), on the committed fixtures through the
// real API. The browser checks the stored bytes itself; Python checks the same bytes through POST /api/verify.

const stage = (page: Page) => page.getByRole("region", { name: "Stage" });
const verdicts = (page: Page) => page.getByRole("table", { name: /Three separate verdicts/ });
const row = (page: Page, name: string) => verdicts(page).getByRole("row", { name: new RegExp(name) });
const chip = (page: Page) => page.getByRole("banner").getByText(/^(Replay|Edited copy)$/);

async function openCheck(page: Page, path: string) {
  await page.goto(path);
  await expect(verdicts(page)).toBeVisible();
  await expect(row(page, "Signed records")).not.toContainText("Checking");
}

async function axe(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
}

test("flow 5: three verdicts, then an award forged in a copy fails in the browser and in Python", async ({
  page,
}) => {
  await openCheck(page, "/runs/uc2_ex2_success?view=check&seq=0&t=0");
  await expect(row(page, "Signed records")).toContainText("Verified");
  await expect(row(page, "Signed records")).toContainText(/In your browser: all 39 checks pass/);
  await expect(row(page, "Award recomputed")).toContainText("Re-derived");
  // the physical goal follows the playhead: not shown before the evaluator's record
  await expect(row(page, "Physical goal")).toContainText("Not yet checked");
  await expect(chip(page)).toHaveText("Replay");
  await axe(page);

  // nothing is committed at the start: the form offers to go to the first commit (no future leak)
  const forge = stage(page).getByRole("region", { name: "Forge an award" });
  await forge.getByRole("button", { name: "Jump to the first commit" }).click();
  await forge.getByLabel("Task").selectOption("t1");
  await forge.getByLabel("Give it to").selectOption("R1");
  await forge.getByRole("button", { name: "Check the edited copy" }).click();

  await expect(chip(page)).toHaveText("Edited copy");
  await expect(verdicts(page).getByRole("columnheader", { name: "Original run" })).toBeVisible();
  await expect(verdicts(page).getByRole("columnheader", { name: "Edited copy" })).toBeVisible();
  const signed = row(page, "Signed records").getByRole("cell");
  await expect(signed.nth(0)).toContainText("Verified");
  await expect(signed.nth(1)).toContainText("Not verified");
  await expect(signed.nth(1)).toContainText(/block 0, check 5 \(award hash recomputed\)/);
  await expect(signed.nth(1)).toContainText(/Python: block 0: the stored award does not match its hash/);
  const award = row(page, "Award recomputed").getByRole("cell");
  await expect(award.nth(0)).toContainText("Re-derived");
  await expect(award.nth(1)).toContainText(/Differs.*t1: recorded R1, allocator R2/s);
  // Python's own report on the same edited bytes
  await expect(stage(page).getByText("Python's report on the same edited bytes")).toBeVisible();
  await expect(
    stage(page).getByText(/FAIL ledger: block 0: the stored award does not match its hash/),
  ).toBeVisible();
  await axe(page);

  // a careful forger also recomputes the award hash: the robots' endorsements still name the old one
  await forge.getByRole("button", { name: "Discard the copy" }).click();
  await expect(chip(page)).toHaveText("Replay");
  await forge.getByLabel("Task").selectOption("t1");
  await forge.getByLabel("Give it to").selectOption("R1");
  await forge.getByLabel(/Also recompute the award hash/).check();
  await forge.getByRole("button", { name: "Check the edited copy" }).click();
  await expect(signed.nth(1)).toContainText(
    /block 0, check 7 \(endorsements signed\).*R1 endorsed a different award/s,
  );
  await expect(signed.nth(1)).toContainText(/Python: block 0: R1 endorsed a different award/);

  // discarding the copy brings back the run as recorded
  await forge.getByRole("button", { name: "Discard the copy" }).click();
  await expect(chip(page)).toHaveText("Replay");
  await expect(verdicts(page).getByRole("columnheader", { name: "Edited copy" })).toHaveCount(0);
  await expect(row(page, "Signed records")).toContainText("Verified");
});

test("flow 5: the fixtures' verdicts, where the browser and Python differ", async ({ page }) => {
  // an edited payload_hex: the browser's check over the signed bytes fails; Python re-encodes and passes it
  await openCheck(page, "/runs/tampered_payload_hex?view=check");
  await expect(row(page, "Signed records")).toContainText("Not verified");
  await expect(row(page, "Signed records")).toContainText(
    /BID_SET from R\d, round 1: The signature does not hold/,
  );
  await expect(row(page, "Signed records")).toContainText(/They disagree on the messages/);

  // a missing message log: unavailable, never a silent pass
  await openCheck(page, "/runs/missing_messages?view=check");
  await expect(row(page, "Signed records")).toContainText("Incomplete");
  await expect(row(page, "Signed records")).toContainText(/1 unavailable: This run has no messages\.jsonl/);

  // an edited graph with the old hash, and an edited award: both fail in both languages
  await openCheck(page, "/runs/tampered_graph_old_hash?view=check");
  await expect(row(page, "Signed records")).toContainText(/Not verified.*signed graph bytes/s);
  await openCheck(page, "/runs/tampered_award?view=check");
  await expect(row(page, "Signed records")).toContainText("Not verified");
  await expect(row(page, "Award recomputed")).toContainText("Differs");

  // a valid signed commitment beside a failed physical outcome
  await openCheck(page, "/runs/failed_timeout?view=check");
  await expect(row(page, "Signed records")).toContainText("Verified");
  await expect(row(page, "Physical goal")).toContainText("Execution failed");

  // a legacy run: the ledger checked here; its messages and graph by Python only
  await openCheck(page, "/runs/legacy_success?view=check");
  await expect(row(page, "Signed records")).toContainText("Verified");
  await expect(row(page, "Signed records")).toContainText(/left to Python/);

  // no ledger
  await openCheck(page, "/runs/needs_confirmation?view=check");
  await expect(row(page, "Signed records")).toContainText("No ledger");
  await axe(page);
});

test("a run whose signed records fail says so outside the check view too: the top bar and the signed step", async ({
  page,
}) => {
  await page.goto("/runs/tampered_award?task=t1&q=signed");
  await expect(page.getByRole("banner")).toContainText("Signed records: not verified");
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector).toContainText("but the signatures do not check out");
  await expect(inspector).toContainText("Python could not verify these signatures.");
  await expect(inspector).toContainText("Python re-derived the award from the signed bids: it differs.");
  await expect(inspector).not.toContainText("it matches");

  // a sound run claims neither
  await page.goto("/runs/uc2_ex2_success?task=t1&q=signed");
  await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText(
    "Python re-derived the award from the signed bids: it matches.",
  );
  await expect(page.getByRole("banner")).not.toContainText("not verified");
});

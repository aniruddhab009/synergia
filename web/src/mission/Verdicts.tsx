import { type ReactNode, useId, useState } from "react";
import { cn } from "@/lib/cn";
import { seconds } from "@/lib/format";
import type { Verification } from "@/replay/load";
import { reached } from "@/replay/run";
import type { AwardEdit } from "@/verify/tamper";
import { type CopyChecked, useBrowserCheck, useCopyCheck } from "@/verify/useVerify";
import type { BrowserVerification, Check } from "@/verify/verify";
import { Ref, TextButton } from "./bits";
import { useMission, useRun } from "./store";

// The three verdicts of the Check view (plan §9.3), kept apart because they answer different questions:
//  - Signed records: were the records signed and chained as stored? Checked by the browser and by Python.
//  - Award recomputed: is each award what the allocator gives for the signed bids? Python only.
//  - Physical goal: did the objects end up where the goal wants them? The evaluator's, recorded at run end.
// The tamper demonstration edits one award in an in-memory copy; the copy's verdicts appear beside the
// original's, which stays labelled "Original run".

type Tone = "ok" | "fail" | "none" | "pending";
interface Cell {
  tone: Tone;
  word: string;
  lines: ReactNode[];
}

const MARK: Record<Tone, string> = { ok: "✓", fail: "✗", none: "–", pending: "…" };
const SAID: Record<Tone, string> = {
  ok: "passed",
  fail: "failed",
  none: "not established",
  pending: "checking",
};

function Mark({ tone }: { tone: Tone }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "w-4 shrink-0 font-semibold",
        tone === "ok" ? "text-ok" : tone === "fail" ? "text-fail" : "text-muted",
      )}
    >
      {MARK[tone]}
    </span>
  );
}

/** Where a check sits, in words: "block 0, check 5 (award hash recomputed)". */
export function where(c: Check): string {
  if (c.group === "block") return `block ${c.block}, check ${c.step} (${c.label.toLowerCase()})`;
  if (c.group === "message") return `${c.label}, round ${c.message?.round ?? "?"}`;
  return c.label.toLowerCase();
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const strip = (line: string) => line.replace(/^(FAIL|ok)\s+(ledger: |task graph: )?/, "");

function browserLine(v: BrowserVerification): string {
  const { pass, fail, unavailable, python_only } = v.counts;
  const total = v.checks.length;
  if (fail) {
    const first = v.checks.find((c) => c.status === "fail") as Check;
    return `In your browser: ${fail} of ${plural(total, "check")} fail; the first at ${where(first)}: ${first.detail}`;
  }
  const parts = [`In your browser: ${pass === total ? "all " : ""}${plural(pass, "check")} pass`];
  if (python_only) parts.push(`${python_only} left to Python (recorded before signed bytes were stored)`);
  if (unavailable) {
    const miss = v.checks.filter((c) => c.status === "unavailable");
    parts.push(`${unavailable} unavailable: ${miss[0]?.detail ?? ""}${miss.length > 1 ? " …" : ""}`);
  }
  return `${parts.join("; ")}.`;
}

function pythonLine(p: Verification): string {
  if (p.records === "verified")
    return "Python: the task graph, the ledger's signatures and chain, and every message signature hold.";
  const bad = p.parts.filter((x) => x.status !== "pass").map((x) => strip(x.line));
  return `Python: ${p.records === "incomplete" ? "everything it could check holds; " : ""}${bad.join("; ")}.`;
}

/** The signed-records verdict: the worse of the browser's and Python's. */
export function recordsCell(
  b: { data?: BrowserVerification; error?: string; pending: boolean },
  p: Verification | null | undefined,
  pError?: string,
): Cell {
  if (b.pending) return { tone: "pending", word: "Checking…", lines: [] };
  if (b.data?.verdict === "no_ledger" || p?.records === "no_ledger")
    return {
      tone: "none",
      word: "No ledger",
      lines: ["The mission ended before any bidding: there are no signed records."],
    };
  const lines: ReactNode[] = [];
  lines.push(
    b.data
      ? browserLine(b.data)
      : `In your browser: not checked (${b.error ?? "the files could not be read"}).`,
  );
  lines.push(p ? pythonLine(p) : `Python: not checked${pError ? ` (${pError})` : ""}.`);
  const browserFailsOnMessages = b.data?.checks.some((c) => c.status === "fail" && c.group === "message");
  if (browserFailsOnMessages && p?.parts.find((x) => x.part === "messages")?.status === "pass")
    lines.push(
      "They disagree on the messages: Python re-encodes each message from its readable fields, the browser checks the stored bytes that were signed.",
    );
  const verdicts = [b.data?.verdict, p?.records];
  if (verdicts.includes("not_verified")) return { tone: "fail", word: "Not verified", lines };
  if (!b.data || !p || verdicts.includes("incomplete")) return { tone: "none", word: "Incomplete", lines };
  return { tone: "ok", word: "Verified", lines };
}

export function awardCell(p: Verification | null | undefined, pending = false, pError?: string): Cell {
  if (pending) return { tone: "pending", word: "Checking…", lines: [] };
  if (!p)
    return {
      tone: "none",
      word: "Not checked",
      lines: [`Python's check did not run${pError ? ` (${pError})` : ""}.`],
    };
  const n = p.awards.length;
  switch (p.award) {
    case "no_ledger":
      return { tone: "none", word: "No ledger", lines: ["No award was committed."] };
    case "recomputed":
      return {
        tone: "ok",
        word: "Re-derived",
        lines: [
          `Python's allocator gives the recorded award for ${n === 1 ? "the block" : `each of the ${n} blocks`} from the signed bids.`,
        ],
      };
    case "differs":
      return {
        tone: "fail",
        word: "Differs",
        lines: p.awards
          .filter((a) => a.status === "fail")
          .map((a) => a.line.replace(/^block (\d+)/, "Block $1")),
      };
    default:
      return {
        tone: "none",
        word: p.award === "incomplete" ? "Incomplete" : "Not checked",
        lines: p.awards
          .filter((a) => a.status !== "pass")
          .map((a) => a.line.replace(/^block (\d+)/, "Block $1")),
      };
  }
}

function useGoalCell(): Cell {
  const run = useRun();
  const checked = useMission((s) => s.derived.checked);
  const v = run.view.verdict;
  const o = run.view.outcome;
  if (!v)
    return {
      tone: o.kind === "success" ? "ok" : o.kind === "failed" ? "fail" : "none",
      word: o.title,
      lines: [o.reason || "The recording holds no evaluator verdict."],
    };
  const at = seconds(run.log.timeOf(v.seq ?? 0));
  if (!checked)
    return {
      tone: "none",
      word: "Not yet checked",
      lines: [`Checked by the evaluator when the run ends, at ${at}.`],
    };
  const atoms = Object.values(v.atoms);
  const met = atoms.filter(Boolean).length;
  return {
    tone: met === atoms.length ? "ok" : "fail",
    word: o.title,
    lines: [
      `${met} of ${plural(atoms.length, "goal")} met, checked by the evaluator at ${at} (recorded). The signed records alone cannot establish this.`,
    ],
  };
}

function CellView({ cell, label }: { cell: Cell; label: string }) {
  return (
    <div aria-live="polite" aria-busy={cell.tone === "pending"}>
      <p className="flex items-baseline gap-1.5 text-sm font-semibold">
        <Mark tone={cell.tone} />
        {cell.word}
        <span className="sr-only">
          : {label} {SAID[cell.tone]}
        </span>
      </p>
      {cell.lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed lines, never reordered
        <p key={i} className="mt-0.5 pl-[22px] text-xs text-muted">
          {l}
        </p>
      ))}
    </div>
  );
}

/** The three verdicts, as one table: a row each, a column for the original run and, while there is one, for the
 *  edited copy. */
export function Verdicts() {
  const run = useRun();
  const copy = useMission((s) => s.copy);
  const enabled = !run.live;
  const orig = useBrowserCheck(run.id, run.legacy, enabled);
  const edited = useCopyCheck(run.id, orig.data, copy);
  const goal = useGoalCell();
  const py = run.verification;
  const rows: [string, string, Cell, Cell | null][] = [
    [
      "Signed records",
      "Your browser and Python",
      enabled
        ? recordsCell({ data: orig.data?.browser, error: orig.error?.message, pending: orig.isPending }, py)
        : { tone: "none", word: "Not yet", lines: ["Checked from the run's files once the mission ends."] },
      copy ? copyRecords(edited.data, edited.isPending, edited.error?.message) : null,
    ],
    [
      "Award recomputed",
      "Python's allocator",
      enabled ? awardCell(py) : { tone: "none", word: "Not yet", lines: ["Checked once the mission ends."] },
      copy
        ? awardCell(edited.data?.python, edited.isPending, edited.data?.pythonError ?? edited.error?.message)
        : null,
    ],
    [
      "Physical goal",
      "The evaluator, recorded",
      goal,
      copy
        ? {
            tone: "none",
            word: "Unchanged",
            lines: ["The copy edits only the ledger; the physical outcome is the evaluator's record."],
          }
        : null,
    ],
  ];
  return (
    <table className="w-full table-fixed border-collapse text-left">
      <caption className="sr-only">
        Three separate verdicts{copy ? ": the original run beside the edited copy" : ""}
      </caption>
      <colgroup>
        <col className="w-[148px]" />
        <col />
        {copy ? <col /> : null}
      </colgroup>
      {copy ? (
        <thead>
          <tr className="text-xs text-faint">
            <td />
            <th scope="col" className="pb-1.5 font-medium">
              Original run
            </th>
            <th scope="col" className="pb-1.5 pl-6 font-medium">
              Edited copy
            </th>
          </tr>
        </thead>
      ) : null}
      <tbody>
        {rows.map(([label, who, a, b]) => (
          <tr key={label} className="border-t border-hair align-top">
            <th scope="row" className="py-2.5 pr-4 font-normal">
              <span className="block text-sm font-medium text-ink">{label}</span>
              <span className="block text-xs text-faint">{who}</span>
            </th>
            <td className="py-2.5">
              <CellView cell={a} label={label} />
            </td>
            {b ? (
              <td className="border-l border-hair py-2.5 pl-6">
                <CellView cell={b} label={`${label}, edited copy`} />
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function copyRecords(d: CopyChecked | undefined, pending: boolean, error?: string): Cell {
  if (pending) return { tone: "pending", word: "Checking…", lines: [] };
  if (!d) return { tone: "none", word: "Not checked", lines: [error ?? "The copy could not be checked."] };
  return recordsCell({ data: d.browser, pending: false }, d.python, d.pythonError);
}

// ---------------------------------------------------------------------------------------------- the checks

function Group({
  title,
  checks,
  seq,
  children,
}: {
  title: string;
  checks: Check[];
  seq?: number | null;
  children?: ReactNode;
}) {
  const fail = checks.filter((c) => c.status === "fail").length;
  const pass = checks.filter((c) => c.status === "pass").length;
  const tone: Tone = fail ? "fail" : pass === checks.length ? "ok" : "none";
  const summary = fail
    ? `${fail} of ${checks.length} fail`
    : pass === checks.length
      ? `${pass} of ${checks.length} pass`
      : checks.every((c) => c.status === "python_only")
        ? "checked by Python only"
        : `${pass} pass, ${checks.length - pass} unavailable`;
  return (
    // the record link sits beside the summary, not in it: a link inside <summary> is nested interactive content
    <li className="flex items-start gap-2 border-t border-hair py-1.5 text-sm">
      <details open={fail > 0 || undefined} className="min-w-0 flex-1">
        <summary className="flex cursor-pointer items-baseline gap-1.5 hover:text-ink">
          <Mark tone={tone} />
          <span className="flex-1">{title}</span>
          <span className="text-xs text-muted tnum">{summary}</span>
        </summary>
        <ul className="mt-1 pb-1 pl-[22px]">
          {children ??
            checks.map((c) => (
              <li key={c.key} className="flex items-baseline gap-1.5 py-0.5 text-xs">
                <Mark tone={c.status === "pass" ? "ok" : c.status === "fail" ? "fail" : "none"} />
                <span className="min-w-0 flex-1">
                  <span className="text-ink">
                    {c.step ? `${c.step}. ` : ""}
                    {c.label}
                  </span>
                  <span className="text-muted">: {c.detail}</span>
                </span>
              </li>
            ))}
        </ul>
      </details>
      {seq != null ? <Ref seq={seq} className="mt-px" /> : null}
    </li>
  );
}

/** The browser's checks of the original run, or of the edited copy while there is one, grouped as Python checks
 *  them: the graph, each block, the messages. Blocks and messages after the playhead are not shown (C7). */
export function BrowserChecks() {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const copy = useMission((s) => s.copy);
  const mode = useMission((s) => s.mode);
  const seekSeq = useMission((s) => s.seekSeq);
  const pause = useMission((s) => s.pause);
  const orig = useBrowserCheck(run.id, run.legacy, !run.live);
  const edited = useCopyCheck(run.id, orig.data, copy);
  if (run.live)
    return <p className="text-sm text-muted">Checked from the run's files once the mission ends.</p>;
  if (orig.isPending) return <p className="text-sm text-muted">Checking the stored bytes…</p>;
  if (orig.error || !orig.data)
    return (
      <p className="text-sm text-muted">
        Not checked: {orig.error?.message ?? "the files could not be read"}.
      </p>
    );
  const v = copy ? edited.data?.browser : orig.data.browser;
  if (!v) return <p className="text-sm text-muted">Checking the edited copy…</p>;
  if (v.verdict === "no_ledger")
    return (
      <p className="text-sm text-muted">No ledger was recorded, so there are no signed records to check.</p>
    );

  const commits = run.view.rounds
    .filter((r) => r.commit)
    .map((r) => r.commit as NonNullable<(typeof r)["commit"]>);
  const msgSeq = new Map<string, number>();
  for (const r of run.log.records)
    if (r.kind === "message" && typeof r.data.sig === "string") msgSeq.set(r.data.sig, r.seq);
  const sigs = messageSigs(orig.data.bundle.files["messages.jsonl"]);
  const blocks = [...new Set(v.checks.filter((c) => c.group === "block").map((c) => c.block as number))];
  const shownBlocks = blocks.filter((i) => reached(commits[i]?.seq, d, run.legacy));
  const msgs = v.checks.filter((c) => c.group === "message");
  const seqOf = (c: Check) => (c.line !== undefined ? msgSeq.get(sigs[c.line] ?? "") : undefined);
  const shownMsgs = msgs.filter((c) => c.line === undefined || run.legacy || reached(seqOf(c), d, false));
  const hidden = blocks.length - shownBlocks.length + msgs.length - shownMsgs.length;
  const py = copy ? edited.data?.python : run.verification;

  return (
    <>
      {copy ? <p className="mb-1.5 text-xs font-medium text-ink">The edited copy</p> : null}
      <ul>
        {v.checks.some((c) => c.group === "ledger") ? (
          <Group title="Ledger" checks={v.checks.filter((c) => c.group === "ledger")} />
        ) : null}
        <Group title="Task graph" checks={v.checks.filter((c) => c.group === "graph")} />
        {shownBlocks.map((i) => (
          <Group
            key={i}
            title={`Block ${i}, round ${orig.data.blocks[i]?.round ?? "?"}`}
            checks={v.checks.filter((c) => c.block === i)}
            seq={commits[i]?.seq}
          />
        ))}
        {shownMsgs.length ? (
          <Group title="Messages" checks={shownMsgs}>
            {shownMsgs.map((c) => (
              <li key={c.key} className="flex items-baseline gap-1.5 py-0.5 text-xs">
                <Mark tone={c.status === "pass" ? "ok" : c.status === "fail" ? "fail" : "none"} />
                <span className="min-w-0 flex-1">
                  <span className="text-ink">
                    {c.label}
                    {c.message ? `, round ${c.message.round}` : ""}
                  </span>
                  {c.status !== "pass" || mode === "expert" ? (
                    <span className="text-muted">: {c.detail}</span>
                  ) : null}
                </span>
                <Ref seq={seqOf(c)} />
              </li>
            ))}
          </Group>
        ) : null}
      </ul>
      {hidden ? (
        <p className="mt-1 text-xs text-muted">
          {plural(hidden, "more check")} on records after the playhead{" "}
          <TextButton
            onClick={() => {
              pause();
              seekSeq(run.log.lastSeq);
            }}
          >
            Jump to the end
          </TextButton>
        </p>
      ) : null}
      {py && (mode === "expert" || py.verdict === "not_verified" || copy) ? (
        <>
          <p className="mt-3 text-xs font-medium text-faint">
            Python's report{copy ? " on the same edited bytes" : ""}
          </p>
          <ul className="mt-1 font-mono text-xs text-muted">
            {py.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

/** The signature of each line of messages.jsonl, to link a message check to its record. */
function messageSigs(raw: Uint8Array | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const line of new TextDecoder().decode(raw).split(/\r\n|\r|\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(String(JSON.parse(line).sig ?? ""));
    } catch {
      out.push("");
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- the tamper form

/** Edit one award in an in-memory copy of ledger.json; the browser and Python then check the edited bytes. */
export function TamperPanel() {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const copy = useMission((s) => s.copy);
  const setCopy = useMission((s) => s.setCopy);
  const seekSeq = useMission((s) => s.seekSeq);
  const pause = useMission((s) => s.pause);
  const orig = useBrowserCheck(run.id, run.legacy, !run.live);
  const ids = { block: useId(), task: useId(), robot: useId(), rehash: useId() };
  const commits = run.view.rounds
    .filter((r) => r.commit)
    .map((r) => r.commit as NonNullable<(typeof r)["commit"]>);
  const blocks = (orig.data?.blocks ?? []).filter((b) => reached(commits[b.index]?.seq, d, run.legacy));
  const [pick, setPick] = useState<Partial<AwardEdit>>({});
  if (run.live || !orig.data || orig.data.browser.verdict === "no_ledger") return null;

  if (copy) {
    const was = orig.data.blocks[copy.block]?.award[copy.task];
    return (
      <div className="text-sm">
        <p>
          In the copy, block {copy.block} gives <span className="font-mono">{copy.task}</span> to {copy.robot}{" "}
          instead of {was}; the award hash is{" "}
          {copy.rehash ? "recomputed to match" : "left as the robots signed it"}.
        </p>
        <p className="mt-1 text-xs text-muted">
          Only this copy, in memory, was edited. The run's files are unchanged.
        </p>
        <button
          type="button"
          onClick={() => setCopy(undefined)}
          className="mt-2 h-8 rounded-[6px] border border-rule px-3 text-sm font-medium hover:bg-raised"
        >
          Discard the copy
        </button>
      </div>
    );
  }

  if (!blocks.length) {
    const first = commits[0]?.seq;
    return (
      <p className="text-sm text-muted">
        No award is committed at the playhead yet.{" "}
        {first != null ? (
          <TextButton
            onClick={() => {
              pause();
              seekSeq(first);
            }}
          >
            Jump to the first commit
          </TextButton>
        ) : null}
      </p>
    );
  }
  const block = blocks.find((b) => b.index === pick.block) ?? (blocks[0] as (typeof blocks)[number]);
  const tasks = Object.keys(block.award).sort();
  const task = pick.task && tasks.includes(pick.task) ? pick.task : (tasks[0] ?? "");
  const robots = run.view.team.map((r) => r.id).filter((r) => r !== block.award[task]);
  const robot = pick.robot && robots.includes(pick.robot) ? pick.robot : (robots[0] ?? "");
  const field = "h-8 rounded-[6px] border border-rule bg-page px-2 text-sm";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (task && robot) setCopy({ block: block.index, task, robot, rehash: !!pick.rehash });
      }}
    >
      <p className="text-sm text-muted">
        Change who wins a task in an in-memory copy of <span className="font-mono">ledger.json</span>, then
        let your browser and Python check the edited bytes. The run's files are not changed.
      </p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1" htmlFor={ids.block}>
          <span className="text-xs text-muted">Block</span>
          <select
            id={ids.block}
            className={field}
            value={block.index}
            onChange={(e) => setPick({ ...pick, block: Number(e.target.value) })}
          >
            {blocks.map((b) => (
              <option key={b.index} value={b.index}>
                {b.index}, round {b.round}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1" htmlFor={ids.task}>
          <span className="text-xs text-muted">Task</span>
          <select
            id={ids.task}
            className={field}
            value={task}
            onChange={(e) => setPick({ ...pick, task: e.target.value })}
          >
            {tasks.map((t) => (
              <option key={t} value={t}>
                {t}, now {block.award[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1" htmlFor={ids.robot}>
          <span className="text-xs text-muted">Give it to</span>
          <select
            id={ids.robot}
            className={field}
            value={robot}
            onChange={(e) => setPick({ ...pick, robot: e.target.value })}
          >
            {robots.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={!task || !robot}
          className="h-8 rounded-[6px] border border-rule px-3 text-sm font-medium enabled:hover:bg-raised disabled:opacity-50"
        >
          Check the edited copy
        </button>
      </div>
      <label htmlFor={ids.rehash} className="mt-2 flex items-center gap-2 text-xs text-muted">
        <input
          id={ids.rehash}
          type="checkbox"
          checked={!!pick.rehash}
          onChange={(e) => setPick({ ...pick, rehash: e.target.checked })}
        />
        Also recompute the award hash, as a careful forger would
      </label>
    </form>
  );
}

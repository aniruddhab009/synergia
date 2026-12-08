import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, CircleCheck, CircleDashed, CircleX, Info, MoveRight } from "lucide-react";
import type { ReactNode } from "react";
import { api } from "@/api/client";
import type { components } from "@/api/schema";
import { OutcomeMark, recordingNote } from "@/components/OutcomeMark";
import { RobotMark } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { joules, seconds } from "@/lib/format";
import { ApiFailure, type RunSummary, useRuns } from "@/replay/load";
import { linkClick, navigate } from "@/router";
import { Notice, TopBar, Unreachable } from "@/runs/RunsPage";

type Comparison = components["schemas"]["Comparison"];
type Side = components["schemas"]["ComparedRun"];
type Field = components["schemas"]["AdmissionField"];

// Two recorded runs side by side (plan §10). The admission check comes first: a comparison is controlled only
// when the one change the reader declares is the only difference; otherwise it is exploratory and says what
// else differs or was not recorded. Completion times only when both succeeded; predicted energy apart from
// measured work; and always "2 runs: illustration, not evidence".

/** The fields a reader can declare as the intervention, in the admission check's order. */
const FIELDS: [string, string][] = [
  ["scene_hash", "Workspace"],
  ["model_hash", "Compiled model"],
  ["graph_hash", "Task graph"],
  ["goal_hash", "Goal"],
  ["team", "Team"],
  ["shuffle_seed", "Message shuffle seed"],
  ["max_sim_s", "Mission deadline"],
  ["timestep", "Physics timestep"],
  ["control_dt", "Control period"],
  ["catalogue_version", "Catalogue version"],
  ["energy_model", "Energy model"],
  ["evaluator_version", "Evaluator version"],
  ["git_rev", "Code version"],
];

const KIND: Record<Comparison["kind"], { title: string; tone: string }> = {
  controlled: { title: "Controlled comparison", tone: "border-ok" },
  repeat: { title: "Repeat: nothing changed", tone: "border-rule" },
  exploratory: { title: "Exploratory comparison", tone: "border-infeasible" },
};

const HASHES = new Set(["scene_hash", "model_hash", "graph_hash", "goal_hash", "git_rev"]);

export function hrefFor(a?: string, b?: string, intervention?: string) {
  const q = new URLSearchParams();
  if (a) q.set("a", a);
  if (b) q.set("b", b);
  if (intervention) q.set("intervention", intervention);
  const s = q.toString();
  return `/compare${s ? `?${s}` : ""}`;
}

function useComparison(a?: string, b?: string, intervention?: string) {
  return useQuery({
    queryKey: ["compare", a, b, intervention ?? null],
    enabled: !!a && !!b && a !== b,
    queryFn: async () => {
      try {
        const { data, error, response } = await api.GET("/api/compare", {
          params: { query: { a: a as string, b: b as string, intervention: intervention || undefined } },
        });
        if (data) return data;
        const e = (error ?? {}) as { code?: string; message?: string };
        throw new ApiFailure(response.status, e.code ?? "error", e.message ?? response.statusText);
      } catch (e) {
        if (e instanceof ApiFailure) throw e;
        throw new ApiFailure(0, "unreachable", "The Synergia server did not answer.");
      }
    },
  });
}

export function ComparePage({ search }: { search: string }) {
  const params = new URLSearchParams(search);
  const a = params.get("a") ?? undefined;
  const b = params.get("b") ?? undefined;
  const intervention = params.get("intervention") ?? undefined;
  const runs = useRuns();
  const cmp = useComparison(a, b, intervention);
  const set = (next: { a?: string; b?: string; intervention?: string }) =>
    navigate(hrefFor(next.a, next.b, next.intervention), { replace: true });

  return (
    <div className="min-h-screen min-w-[1280px] bg-page text-ink">
      <TopBar>
        <a href="/runs" onClick={linkClick} className="hover:text-ink">
          Runs
        </a>
        <span aria-hidden="true">&nbsp;&nbsp;/&nbsp;&nbsp;</span>
        <span aria-current="page" className="text-muted">
          Compare
        </span>
      </TopBar>
      {runs.error instanceof ApiFailure && runs.error.code === "unreachable" ? (
        <Unreachable />
      ) : (
        <main className="mx-auto max-w-[1120px] px-8 py-7">
          <h1 className="text-xl font-semibold">Compare two runs</h1>
          <p className="mt-1 max-w-[80ch] text-sm text-muted">
            Two recordings side by side. The comparison is controlled only when the one change you declare is
            the only difference the admission check finds; anything else makes it exploratory.
          </p>
          <Pickers runs={runs.data ?? []} a={a} b={b} intervention={intervention} onChange={set} />
          {!a || !b ? (
            <p className="mt-8 text-sm text-muted">Choose two runs to compare.</p>
          ) : a === b ? (
            <p className="mt-8 text-sm text-muted">Choose two different runs.</p>
          ) : cmp.error ? (
            <Notice title="The runs could not be compared">
              <p>{cmp.error.message}</p>
            </Notice>
          ) : cmp.data ? (
            <Result c={cmp.data} />
          ) : (
            <p className="mt-8 text-sm text-faint" aria-busy="true">
              Comparing…
            </p>
          )}
        </main>
      )}
    </div>
  );
}

const select =
  "h-8 w-full rounded-md border border-rule bg-panel px-2 text-sm text-ink hover:border-faint disabled:opacity-60";

function Pickers({
  runs,
  a,
  b,
  intervention,
  onChange,
}: {
  runs: RunSummary[];
  a?: string;
  b?: string;
  intervention?: string;
  onChange(next: { a?: string; b?: string; intervention?: string }): void;
}) {
  const options = (other?: string) =>
    runs.map((r) => (
      <option key={r.id} value={r.id} disabled={r.id === other}>
        {r.id} · {r.outcome.title}
      </option>
    ));
  return (
    <fieldset className="mt-6 grid grid-cols-[1fr_auto_1fr_260px] items-end gap-3">
      <legend className="sr-only">What to compare</legend>
      <label className="text-xs text-faint">
        Run A
        <select
          className={cn(select, "mt-1")}
          value={a ?? ""}
          onChange={(e) => onChange({ a: e.target.value || undefined, b, intervention })}
        >
          <option value="">Choose a run…</option>
          {options(b)}
        </select>
      </label>
      <button
        type="button"
        onClick={() => onChange({ a: b, b: a, intervention })}
        disabled={!a && !b}
        className="mb-0.5 grid size-7 place-items-center rounded-md border border-rule text-muted hover:text-ink disabled:opacity-50"
        aria-label="Swap runs A and B"
        title="Swap runs A and B"
      >
        <ArrowLeftRight size={14} aria-hidden="true" />
      </button>
      <label className="text-xs text-faint">
        Run B
        <select
          className={cn(select, "mt-1")}
          value={b ?? ""}
          onChange={(e) => onChange({ a, b: e.target.value || undefined, intervention })}
        >
          <option value="">Choose a run…</option>
          {options(a)}
        </select>
      </label>
      <label className="text-xs text-faint">
        Declared intervention
        <select
          className={cn(select, "mt-1")}
          value={intervention ?? ""}
          onChange={(e) => onChange({ a, b, intervention: e.target.value || undefined })}
        >
          <option value="">None declared</option>
          {FIELDS.map(([f, label]) => (
            <option key={f} value={f}>
              {label}
            </option>
          ))}
        </select>
      </label>
    </fieldset>
  );
}

function Result({ c }: { c: Comparison }) {
  const k = KIND[c.kind];
  const shown = c.admission.filter((f) => c.mismatched.includes(f.field));
  return (
    <>
      <section
        aria-labelledby="kind-title"
        data-kind={c.kind}
        className={cn("mt-7 rounded-[10px] border-l-[3px] bg-panel px-5 py-4", k.tone)}
      >
        <h2 id="kind-title" className="text-md font-semibold">
          {k.title}
        </h2>
        <p className="mt-1 text-sm text-muted">{c.reason}</p>
        {shown.length ? (
          <ul className="mt-2.5 space-y-1 text-sm" aria-label="What stops a controlled comparison">
            {shown.map((f) => (
              <li key={f.field} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium text-ink">{f.label}</span>
                <Value field={f.field} v={f.a} />
                <MoveRight size={12} aria-label="then" className="self-center text-faint" />
                <Value field={f.field} v={f.b} />
              </li>
            ))}
          </ul>
        ) : null}
        <p className="mt-3 flex items-center gap-1.5 text-xs text-muted" data-note>
          <Info size={13} aria-hidden="true" className="shrink-0" />
          <span>
            <span className="font-medium text-ink">{c.note}.</span> One pair shows what happened; it does not
            show what usually happens.
          </span>
        </p>
      </section>

      <Facts c={c} />
      <Admission c={c} />
    </>
  );
}

function Value({ field, v }: { field: string; v: string | null }) {
  if (v === null) return <span className="text-faint italic">not recorded</span>;
  if (HASHES.has(field))
    return (
      <code className="font-mono text-xs text-muted" title={v}>
        {v.slice(0, 12)}
      </code>
    );
  return <span className="text-muted">{v}</span>;
}

const STATUS: Record<Field["status"], { word: string; icon: ReactNode; tone: string }> = {
  same: { word: "Same", icon: <CircleCheck size={13} aria-hidden="true" />, tone: "text-muted" },
  intervention: {
    word: "Declared change",
    icon: <MoveRight size={13} aria-hidden="true" />,
    tone: "text-ink font-medium",
  },
  follows: {
    word: "Follows the team",
    icon: <MoveRight size={13} aria-hidden="true" />,
    tone: "text-muted",
  },
  differs: { word: "Differs", icon: <CircleX size={13} aria-hidden="true" />, tone: "text-fail font-medium" },
  absent: {
    word: "Not recorded",
    icon: <CircleDashed size={13} aria-hidden="true" />,
    tone: "text-infeasible font-medium",
  },
};

function Admission({ c }: { c: Comparison }) {
  const same = c.admission.filter((f) => f.status === "same").length;
  return (
    <details className="mt-8 group" open={c.kind !== "controlled"}>
      <summary className="cursor-pointer text-md font-semibold">
        Admission check{" "}
        <span className="text-sm font-normal text-muted">
          {c.admission.length} fields, {same} the same
        </span>
      </summary>
      <p className="mt-1 text-sm text-muted">
        What both runs recorded about how they ran. Only the declared intervention may differ; a field not
        recorded is never assumed to match.
      </p>
      <table className="mt-3 w-full table-fixed border-collapse text-left text-sm">
        <caption className="sr-only">The admission check, field by field</caption>
        <colgroup>
          <col className="w-[190px]" />
          <col />
          <col />
          <col className="w-[170px]" />
        </colgroup>
        <thead>
          <tr className="text-xs text-faint">
            <th scope="col" className="pb-1.5 font-normal">
              Field
            </th>
            <th scope="col" className="pb-1.5 font-normal">
              Run A
            </th>
            <th scope="col" className="pb-1.5 font-normal">
              Run B
            </th>
            <th scope="col" className="pb-1.5 font-normal">
              Check
            </th>
          </tr>
        </thead>
        <tbody>
          {c.admission.map((f) => {
            const s = STATUS[f.status];
            return (
              <tr
                key={f.field}
                className="border-t border-hair align-top"
                data-field={f.field}
                data-status={f.status}
              >
                <th scope="row" className="py-2 pr-3 font-normal">
                  <span className="block text-ink">{f.label}</span>
                  <code className="text-2xs text-faint">{f.field}</code>
                </th>
                <td className="truncate py-2 pr-3">
                  <Value field={f.field} v={f.a} />
                </td>
                <td className="truncate py-2 pr-3">
                  <Value field={f.field} v={f.b} />
                </td>
                <td className={cn("py-2", s.tone)}>
                  <span className="inline-flex items-center gap-1.5">
                    {s.icon}
                    {s.word}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </details>
  );
}

const num = (v: number | null | undefined) => (v === null || v === undefined ? null : v);
const total = (m: Record<string, number> | null) => (m ? Object.values(m).reduce((x, y) => x + y, 0) : null);

function Facts({ c }: { c: Comparison }) {
  const { a, b } = c;
  const types = [...new Set([...Object.keys(a.messages ?? {}), ...Object.keys(b.messages ?? {})])].sort();
  const d = c.first_award_difference;
  const runHref = (s: Side, seq: number | null | undefined, task?: string) => {
    const q = new URLSearchParams();
    if (seq != null) {
      q.set("seq", String(seq));
      q.set("rec", String(seq));
    }
    if (task) q.set("task", task);
    const qs = q.toString();
    return `/runs/${encodeURIComponent(s.id)}${qs ? `?${qs}` : ""}`;
  };
  return (
    <section aria-labelledby="facts-title" className="mt-8">
      <h2 id="facts-title" className="text-md font-semibold">
        Side by side
      </h2>
      <table className="mt-3 w-full table-fixed border-collapse text-left text-sm">
        <caption className="sr-only">The two runs side by side</caption>
        <colgroup>
          <col className="w-[230px]" />
          <col />
          <col />
          <col className="w-[120px]" />
        </colgroup>
        <thead>
          <tr className="align-bottom">
            <td />
            {[a, b].map((s, i) => (
              <th key={s.id} scope="col" className="pr-4 pb-2 font-normal">
                <span className="block text-xs text-faint">Run {i ? "B" : "A"}</span>
                <a
                  href={runHref(s, null)}
                  onClick={linkClick}
                  className="font-semibold text-ink underline decoration-rule underline-offset-2 hover:decoration-ink"
                >
                  {s.id}
                </a>
                {recordingNote(s.recording) ? (
                  <span className="block text-2xs text-faint">{recordingNote(s.recording)}</span>
                ) : null}
              </th>
            ))}
            <th scope="col" className="pb-2 text-right text-xs font-normal text-faint">
              B − A
            </th>
          </tr>
        </thead>
        <tbody>
          <Row label="Instruction">
            <Cell>{a.text ? <q>{a.text}</q> : "none recorded"}</Cell>
            <Cell>{b.text ? <q>{b.text}</q> : "none recorded"}</Cell>
            <td />
          </Row>
          <Row label="Outcome">
            <Cell>
              <OutcomeMark kind={a.outcome.kind} title={a.outcome.title} />
            </Cell>
            <Cell>
              <OutcomeMark kind={b.outcome.kind} title={b.outcome.title} />
            </Cell>
            <td />
          </Row>
          <NumRow
            label="Goal atoms met"
            a={a.goal_atoms_met}
            b={b.goal_atoms_met}
            show={(v, s) => `${v} of ${s.goal_atoms}`}
            sides={[a, b]}
          />
          <NumRow label="Rounds" a={a.rounds} b={b.rounds} />
          <NumRow
            label="Messages"
            hint="all types"
            a={total(a.messages)}
            b={total(b.messages)}
            missing="no message log"
          />
          {types.map((t) => (
            <NumRow
              key={t}
              label={t}
              sub
              a={a.messages ? (a.messages[t] ?? 0) : null}
              b={b.messages ? (b.messages[t] ?? 0) : null}
              show={(v, s) => {
                const bytes = s.message_bytes?.[t];
                return bytes != null ? `${v} · ${bytes} B signed` : String(v);
              }}
              sides={[a, b]}
              missing="no message log"
            />
          ))}
          <NumRow
            label="Message cost"
            hint="signed bytes, all types"
            a={total(a.message_bytes)}
            b={total(b.message_bytes)}
            fmt={(v) => `${v} B`}
            missing="not recorded"
          />
          <tr className="border-t border-hair align-top" data-row="first-award">
            <th scope="row" className="py-2.5 pr-4 font-normal">
              <span className="block text-ink">First differing award</span>
              <span className="block text-xs text-faint">same round, a task both awarded</span>
            </th>
            {d ? (
              <>
                <Cell>
                  <span className="text-muted">
                    Round {d.round}, {d.task} to{" "}
                  </span>
                  <RobotMark id={d.a_robot} />
                  <a
                    href={runHref(a, d.a_seq, d.task)}
                    onClick={linkClick}
                    className="ml-2 text-xs text-muted underline decoration-rule underline-offset-2 hover:text-ink"
                  >
                    Open the award in run A
                  </a>
                </Cell>
                <Cell>
                  <span className="text-muted">
                    Round {d.round}, {d.task} to{" "}
                  </span>
                  <RobotMark id={d.b_robot} />
                  <a
                    href={runHref(b, d.b_seq, d.task)}
                    onClick={linkClick}
                    className="ml-2 text-xs text-muted underline decoration-rule underline-offset-2 hover:text-ink"
                  >
                    Open the award in run B
                  </a>
                </Cell>
                <td />
              </>
            ) : (
              <td colSpan={3} className="py-2.5 text-muted">
                {c.awards_compared
                  ? `None: all ${c.awards_compared} awards both runs made, round by round, went to the same robots.`
                  : "None to compare: the runs share no awarded task in the same round."}
              </td>
            )}
          </tr>
          {c.both_succeeded ? (
            <NumRow
              label="Completion time"
              hint="simulated"
              a={a.sim_time_s}
              b={b.sim_time_s}
              fmt={seconds}
            />
          ) : (
            <tr className="border-t border-hair align-top" data-row="completion">
              <th scope="row" className="py-2.5 pr-4 font-normal text-ink">
                Completion time
              </th>
              <td colSpan={3} className="py-2.5 text-muted">
                Not compared: a completion time means something only when both runs succeeded.
              </td>
            </tr>
          )}
          <NumRow
            label="Predicted energy"
            hint="the allocator's model, uncalibrated"
            a={a.predicted_energy_J}
            b={b.predicted_energy_J}
            fmt={joules}
          />
          <NumRow
            label="Measured motor work"
            hint="summed over the robots"
            a={a.measured_work_J}
            b={b.measured_work_J}
            show={(v, s) => {
              const by = s.measured_work_by_robot;
              return by
                ? `${joules(v)} (${Object.entries(by)
                    .map(([r, j]) => `${r} ${joules(j)}`)
                    .join(", ")})`
                : joules(v);
            }}
            sides={[a, b]}
            fmt={joules}
          />
        </tbody>
      </table>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <tr className="border-t border-hair align-top">
      <th scope="row" className="py-2.5 pr-4 font-normal">
        <span className="block text-ink">{label}</span>
        {hint ? <span className="block text-xs text-faint">{hint}</span> : null}
      </th>
      {children}
    </tr>
  );
}

const Cell = ({ children }: { children: ReactNode }) => <td className="py-2.5 pr-4">{children}</td>;

function NumRow({
  label,
  hint,
  a,
  b,
  show,
  sides,
  sub = false,
  missing = "not recorded",
  fmt = (v) => String(v),
}: {
  label: string;
  hint?: string;
  a: number | null | undefined;
  b: number | null | undefined;
  show?: (v: number, s: Side) => string;
  sides?: [Side, Side];
  sub?: boolean;
  missing?: string;
  /** how a bare number is written, in the cells and the difference */
  fmt?: (v: number) => string;
}) {
  const va = num(a);
  const vb = num(b);
  const delta = va !== null && vb !== null ? Math.round((vb - va) * 100) / 100 : null;
  const cell = (v: number | null, s?: Side) =>
    v === null ? (
      <span className="text-faint italic">{missing}</span>
    ) : (
      <span className="tnum">{show ? show(v, s as Side) : fmt(v)}</span>
    );
  return (
    <tr className={cn("align-top", sub ? "text-xs" : "border-t border-hair")} data-row={label}>
      <th scope="row" className={cn("pr-4 font-normal", sub ? "py-1 pl-4" : "py-2.5")}>
        <span className={cn("block", sub ? "font-mono text-muted" : "text-ink")}>{label}</span>
        {hint ? <span className="block text-xs text-faint">{hint}</span> : null}
      </th>
      <td className={cn("pr-4", sub ? "py-1 text-muted" : "py-2.5")}>{cell(va, sides?.[0])}</td>
      <td className={cn("pr-4", sub ? "py-1 text-muted" : "py-2.5")}>{cell(vb, sides?.[1])}</td>
      <td className={cn("text-right tnum", sub ? "py-1" : "py-2.5", delta ? "text-ink" : "text-faint")}>
        {delta === null ? "" : delta === 0 ? "same" : `${delta > 0 ? "+" : "−"}${fmt(Math.abs(delta))}`}
      </td>
    </tr>
  );
}

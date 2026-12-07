import type { ReactNode } from "react";
import { OutcomeMark } from "@/components/OutcomeMark";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { joules, seconds } from "@/lib/format";
import { useStroke } from "@/lib/present";
import { assignmentPairs, group4, reached } from "@/replay/run";
import { Ref, TextButton } from "./bits";
import { ViewBody } from "./StageBar";
import { useMission, useRun } from "./store";

// The check (plan §7.8): the verdict first, then the metrics, predicted against measured energy, the ledger
// chain, Python's verification and the narration. What the evaluator found is shown once the playhead has
// reached its record; the ledger grows block by block with the commits.

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function Section({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn("mt-6 first:mt-0", className)}>
      <h3 className="text-xs font-medium tracking-[0.02em] text-faint">{title}</h3>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Verdict() {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const mode = useMission((s) => s.mode);
  const focus = useMission((s) => s.task);
  const select = useMission((s) => s.select);
  const seekSeq = useMission((s) => s.seekSeq);
  const pause = useMission((s) => s.pause);
  const v = run.view.verdict;
  const o = run.view.outcome;
  if (!v)
    return (
      <>
        <OutcomeMark kind={o.kind} title={o.title} size={16} className="text-md font-semibold" />
        <p className="mt-1.5 text-sm text-muted">{o.reason || "The recording holds no evaluator verdict."}</p>
      </>
    );
  if (!d.checked)
    return (
      <p className="text-sm text-muted">
        The evaluator checks every goal at the end of the run, at {seconds(run.log.timeOf(v.seq ?? 0))}.{" "}
        {v.seq != null ? (
          <TextButton
            onClick={() => {
              pause();
              seekSeq(v.seq as number);
            }}
          >
            Jump to {seconds(run.log.timeOf(v.seq))}
          </TextButton>
        ) : null}
      </p>
    );
  const goals = run.view.understanding?.goal ?? [];
  const atoms = Object.keys(v.atoms);
  return (
    <>
      <p className="flex items-center gap-2">
        <OutcomeMark kind={o.kind} title={o.title} size={16} className="text-md font-semibold" />
        <Ref seq={v.seq} className="ml-auto" />
      </p>
      <ul className="mt-2">
        {atoms.map((atom) => {
          const g = goals.find((x) => x.text === atom);
          const met = v.atoms[atom];
          const cm = v.distance_cm[atom];
          // the task whose move ends where this goal wants the object
          const task = run.tasks().find((t) => g && t.object === g.args[0] && t.dst === g.args.at(-1));
          const on = !!task && focus === task.id;
          return (
            <li key={atom} className="border-t border-hair py-2 text-sm" data-linked={on || undefined}>
              <span className="flex items-baseline gap-2">
                <span aria-hidden="true" className={cn("w-4 font-semibold", met ? "text-ok" : "text-fail")}>
                  {met ? "✓" : "✗"}
                </span>
                <span className="min-w-0 flex-1">
                  {task ? (
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => select(on ? undefined : task.id)}
                      className={cn(
                        "text-left underline underline-offset-2 hover:decoration-ink",
                        on ? "font-semibold decoration-ink" : "decoration-rule",
                      )}
                    >
                      {g?.sentence || atom}
                    </button>
                  ) : (
                    (g?.sentence ?? atom)
                  )}
                  <span className="sr-only">{met ? ": met" : ": not met"}</span>
                </span>
                <span className="text-xs text-muted tnum">
                  {cm != null ? `${cm} cm from the centre` : "distance not recorded"}
                </span>
              </span>
              {mode === "expert" ? (
                <span className="mt-1 block pl-6 text-xs text-muted">
                  <span className="font-mono">{atom}</span>: {v.details[atom]}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Metrics({ m }: { m: Record<string, unknown> }) {
  const tiles: [string, string | null][] = [
    ["Mission time", num(m.sim_time_s) != null ? seconds(num(m.sim_time_s) as number) : null],
    ["Messages", num(m.messages) != null ? String(m.messages) : null],
    ["Rounds", num(m.rounds) != null ? String(m.rounds) : null],
    ["Plan compiled in", num(m.compile_plan_s) != null ? seconds(num(m.compile_plan_s) as number) : null],
  ];
  const shown = tiles.filter(([, v]) => v != null);
  if (!shown.length) return <p className="text-sm text-muted">No metrics were recorded.</p>;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
      {shown.map(([k, v]) => (
        <div key={k} className="border-t border-hair pt-1.5">
          <dt className="text-xs text-faint">{k}</dt>
          <dd className="text-md font-semibold tnum">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Predicted (the bids' model, uncalibrated) and measured (motor work in the simulation) on separate tracks:
 *  they are different quantities, shown side by side, never as one bar. */
function Energy({ m }: { m: Record<string, unknown> }) {
  const k = useStroke();
  const run = useRun();
  const measured = (m.measured_energy_J ?? {}) as Record<string, number>;
  const predicted = run.predictedEnergy();
  const robots = run.view.team.filter((r) => predicted[r.id] != null || measured[r.id] != null);
  if (!robots.length) return <p className="text-sm text-muted">No energy was recorded.</p>;
  const max = Math.max(1, ...Object.values(measured), ...Object.values(predicted));
  const step = max > 100 ? 25 : max > 40 ? 10 : 5;
  const top = Math.ceil(max / step) * step;
  const W = 260;
  const L = 0;
  const x = (j: number) => L + (j / top) * W;
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  const TRACK = 14;
  const H = robots.length * (TRACK * 2 + 14) + 22;
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  return (
    <figure>
      <div className="flex gap-3">
        <div className="flex w-[52px] shrink-0 flex-col text-xs" style={{ paddingTop: 0 }}>
          {robots.map((r) => (
            <span
              key={r.id}
              className="flex items-center gap-1 font-semibold"
              style={{ height: TRACK * 2 + 14, color: robotColor(r.n) }}
            >
              <RobotShape n={r.n} size={9} />
              {r.id}
            </span>
          ))}
        </div>
        <svg
          width={W + 8}
          height={H}
          className="shrink-0 overflow-visible"
          role="img"
          aria-label="Predicted and measured energy per robot"
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={x(t)} x2={x(t)} y1={0} y2={H - 20} stroke="var(--line-hair)" />
              <text x={x(t)} y={H - 6} textAnchor="middle" className="text-2xs" fill="var(--ink-faint)">
                {t}
              </text>
            </g>
          ))}
          <text x={W + 8} y={H - 6} textAnchor="end" className="text-2xs" fill="var(--ink-faint)" dx={18}>
            J
          </text>
          {robots.map((r, i) => {
            const y0 = i * (TRACK * 2 + 14) + 6;
            const p = predicted[r.id];
            const me = measured[r.id];
            const c = robotColor(r.n);
            return (
              <g key={r.id}>
                {p != null ? (
                  <>
                    <line
                      x1={0}
                      x2={x(p)}
                      y1={y0 + TRACK / 2}
                      y2={y0 + TRACK / 2}
                      stroke={c}
                      strokeOpacity={0.5}
                      strokeDasharray="2 3"
                    />
                    <circle
                      cx={x(p)}
                      cy={y0 + TRACK / 2}
                      r={4.5}
                      fill="var(--surface-page)"
                      stroke={c}
                      strokeWidth={1.5 * k}
                    />
                  </>
                ) : null}
                {me != null ? (
                  <>
                    <line
                      x1={0}
                      x2={x(me)}
                      y1={y0 + TRACK * 1.5}
                      y2={y0 + TRACK * 1.5}
                      stroke={c}
                      strokeOpacity={0.5}
                    />
                    <circle cx={x(me)} cy={y0 + TRACK * 1.5} r={4.5} fill={c} />
                  </>
                ) : null}
              </g>
            );
          })}
        </svg>
        <div className="flex flex-col text-xs tnum">
          {robots.map((r) => (
            <span key={r.id} className="flex flex-col justify-center" style={{ height: TRACK * 2 + 14 }}>
              <span className="text-muted">
                {predicted[r.id] != null ? joules(predicted[r.id] as number) : "–"} predicted
              </span>
              <span className="text-ink">
                {measured[r.id] != null ? joules(measured[r.id] as number) : "–"} measured
              </span>
            </span>
          ))}
        </div>
      </div>
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <svg aria-hidden="true" width="10" height="10">
            <circle cx="5" cy="5" r="3.8" fill="none" stroke="currentColor" strokeWidth={1.4 * k} />
          </svg>
          Predicted by the bids, uncalibrated
          {num(m.predicted_energy_J) != null
            ? `: ${joules(num(m.predicted_energy_J) as number)} in all`
            : null}
        </span>
        <span className="flex items-center gap-1.5">
          <svg aria-hidden="true" width="10" height="10">
            <circle cx="5" cy="5" r="4" fill="currentColor" />
          </svg>
          Measured motor work in the simulation: {joules(sum(measured))} in all
        </span>
      </figcaption>
    </figure>
  );
}

function Ledger() {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const blocks = run.view.rounds.filter((r) => r.commit);
  if (!blocks.length) return <p className="text-sm text-muted">No block was committed.</p>;
  return (
    <ol>
      {blocks.map((r, i) => {
        const c = r.commit as NonNullable<typeof r.commit>;
        const ahead = !reached(c.seq, d, run.legacy);
        return (
          <li
            key={r.round}
            data-ahead={ahead || undefined}
            className="relative pb-3 pl-6 before:absolute before:top-4 before:bottom-0 before:left-[5px] before:w-px before:bg-rule last:pb-0 last:before:hidden"
          >
            <span
              aria-hidden="true"
              className={cn(
                "absolute top-1 left-0 size-[11px] rounded-[3px]",
                ahead ? "border-[1.5px] border-dashed border-faint" : "bg-ink",
              )}
            />
            <p className="flex items-center gap-2 text-sm">
              <span className={ahead ? "text-muted" : "font-semibold"}>
                Block {c.index ?? i}, round {r.round}
              </span>
              {ahead ? (
                <span className="text-xs text-muted">ahead, at {seconds(c.t ?? 0)}</span>
              ) : (
                <span className="text-xs text-muted">
                  signed by {c.same} of {c.of}
                </span>
              )}
              <Ref seq={ahead ? null : c.seq} className="ml-auto" />
            </p>
            {ahead ? null : (
              <>
                <p className="mt-0.5 text-xs text-muted">
                  {assignmentPairs(r.assignment)
                    .map(([a, b]) => `${a} → ${b}`)
                    .join(", ")}
                </p>
                <p className="mt-0.5 font-mono text-xs text-muted">
                  {i === 0 && /^0+$/.test(c.prev ?? "")
                    ? "0000 …"
                    : `${group4(c.prev ?? "")
                        .slice(0, 2)
                        .join(" ")} …`}{" "}
                  →{" "}
                  {group4(c.hash ?? "")
                    .slice(0, 2)
                    .join(" ")}{" "}
                  …
                </p>
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function CheckView() {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const mode = useMission((s) => s.mode);
  const m = run.view.metrics;
  const ver = run.verification;
  const narration = run.log.records.filter((r) => r.kind === "narration" && (run.legacy || r.seq <= d.seq));
  return (
    <ViewBody label="Check" className="px-6 py-5">
      <div className="grid grid-cols-2 gap-x-10">
        <div>
          <Section title="Verdict">
            <Verdict />
          </Section>
          {m && d.checked ? (
            <>
              <Section title="Metrics">
                <Metrics m={m} />
              </Section>
              <Section title="Energy">
                <Energy m={m} />
              </Section>
            </>
          ) : m ? (
            <Section title="Metrics and energy">
              <p className="text-sm text-muted">Measured at the end of the run.</p>
            </Section>
          ) : null}
          <Section title="Force and tracking">
            <p className="text-sm text-muted">Not measured in this build.</p>
          </Section>
        </div>
        <div>
          <Section title="Ledger">
            <Ledger />
          </Section>
          <Section title="Verification">
            {ver ? (
              <>
                <p className="text-sm text-ink">
                  {ver.verdict === "verified"
                    ? "Python re-checked the recorded files: the ledger is intact and every award re-derives from the signed bids."
                    : ver.verdict === "not_verified"
                      ? "Python could not verify the recorded ledger."
                      : "No ledger was recorded, so there is nothing to verify."}
                </p>
                {mode === "expert" || ver.verdict === "not_verified" ? (
                  <ul className="mt-1.5 font-mono text-xs text-muted">
                    {ver.lines.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : (
              <p className="text-sm text-muted">Not verified: the check did not run.</p>
            )}
          </Section>
          {narration.length ? (
            <Section title="Narration">
              <details className="text-sm">
                <summary className="cursor-pointer text-muted hover:text-ink">
                  {narration.length} lines{run.legacy ? "" : " so far"}
                </summary>
                <pre className="mt-2 rounded-md border border-hair bg-panel p-2.5 font-mono text-2xs leading-[1.5] whitespace-pre-wrap text-muted">
                  {narration.map((r) => String(r.data.line ?? "")).join("\n")}
                </pre>
              </details>
            </Section>
          ) : null}
        </div>
      </div>
    </ViewBody>
  );
}

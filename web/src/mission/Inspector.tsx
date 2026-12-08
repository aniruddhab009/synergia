import { Fragment, type ReactNode, type UIEventHandler, useEffect, useRef } from "react";
import { OutcomeMark } from "@/components/OutcomeMark";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { joules, seconds } from "@/lib/format";
import { gripperWords } from "@/live/setupDraft";
import type { Derived } from "@/replay/log";
import {
  assignmentPairs,
  CRITERIA,
  group4,
  PHASE_WORDS,
  type Ranked,
  type Round,
  type Run,
  reached,
} from "@/replay/run";
import type { Question } from "@/replay/url";
import { Ref, TextButton, Who } from "./bits";
import { type Mode, useMission, useRun } from "./store";

const kgFmt = (v: number) => `${new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(v)} kg`;
const j3 = (v: number) => `${new Intl.NumberFormat("en-GB", { minimumFractionDigits: 3 }).format(v)} J`;

/** One link in the decision chain. Steps the playhead has passed are settled (solid dot); steps ahead of it
 *  are quiet (dashed dot), so replay reads like the decision forming (C7). */
function Step({
  q,
  title,
  ahead = false,
  children,
}: {
  q: Question;
  title: ReactNode;
  ahead?: boolean;
  children: ReactNode;
}) {
  const current = useMission((s) => s.q === q);
  const ask = useMission((s) => s.ask);
  return (
    <li
      data-step={ahead ? "ahead" : "settled"}
      data-q={q}
      aria-current={current || undefined}
      onClickCapture={() => ask(q)}
      className="relative pb-[22px] pl-7 before:absolute before:top-3.5 before:bottom-0 before:left-[5px] before:w-px before:bg-rule last:before:hidden"
    >
      <span
        data-dot
        aria-hidden="true"
        className={cn(
          "absolute top-1 left-0 size-[11px] rounded-full",
          ahead ? "border-[1.5px] border-dashed border-faint bg-panel" : "border-2 border-ink bg-ink",
        )}
      />
      <h3
        className={cn(
          "flex items-center gap-2 text-md leading-[1.2]",
          ahead ? "font-medium text-muted" : "font-semibold text-ink",
        )}
      >
        {title}
      </h3>
      {children}
    </li>
  );
}

const Body = ({ children, className }: { children: ReactNode; className?: string }) => (
  <p className={cn("mt-1.5 text-sm text-muted", className)}>{children}</p>
);

/** Ruled key/value rows with exact values: Expert mode only (C8). */
function Rows({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="mt-2.5 grid grid-cols-[92px_1fr] text-xs">
      {rows.map(([k, v], i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed rows, never reordered
        <div key={i} className="contents">
          <dt className="border-t border-hair py-1.5 text-faint">{k}</dt>
          <dd className="flex flex-wrap items-center gap-1.5 border-t border-hair py-1.5 text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
const Right = ({ children, faint = false }: { children: ReactNode; faint?: boolean }) => (
  <span className={cn("ml-auto tnum", faint && "text-faint")}>{children}</span>
);

/** A seek the step offers, labelled with where it goes (plan §7.6: the label says which). */
function Jump({
  seq,
  t,
  what,
}: {
  seq: number | null | undefined;
  t: number | null | undefined;
  what: string;
}) {
  const seekSeq = useMission((s) => s.seekSeq);
  if (seq == null) return null;
  return (
    <TextButton onClick={() => seekSeq(seq)} title={`Jump to ${what} (record ${seq})`}>
      Jump to {seconds(t ?? 0)}
    </TextButton>
  );
}

/** The round's chosen and next-best whole assignments, as stacked per-task energy on one scale. */
function EnergyBars({ round }: { round: Round }) {
  const run = useRun();
  const rows = [
    { label: "This plan", r: round.ranking?.[0] },
    { label: "Next best", r: round.runner_up },
  ].filter((x): x is { label: string; r: Ranked } => !!x.r);
  if (!rows.length) return null;
  const max = Math.max(...rows.map((x) => x.r.energy_J), 1e-9);
  const bid = (t: string, robot: string) => round.bids.find((b) => b.task === t && b.robot === robot);
  return (
    <div className="mt-2.5 grid grid-cols-[70px_1fr_56px] items-center gap-x-2.5 gap-y-1.5 text-xs">
      {rows.map(({ label, r }, i) => (
        <div key={label} className="contents">
          <span className={i === 0 ? "text-muted" : "text-faint"}>{label}</span>
          <span
            className="flex h-1.5 gap-0.5"
            style={{ width: `${(r.energy_J / max) * 100}%` }}
            title={assignmentPairs(r.assignment)
              .map(([t, robot]) => `${t} ${robot}: ${joules(bid(t, robot)?.energy_J ?? 0)}`)
              .join(", ")}
          >
            {assignmentPairs(r.assignment).map(([t, robot]) => (
              <i
                key={t}
                className="block rounded-xs"
                style={{ flex: `${bid(t, robot)?.energy_J ?? 0} 0 0`, background: robotColor(run.n(robot)) }}
              />
            ))}
          </span>
          <span className={cn("tnum", i > 0 && "text-muted")}>{joules(r.energy_J)}</span>
        </div>
      ))}
    </div>
  );
}

const planText = (a: Record<string, string>) => (
  <span>
    {assignmentPairs(a).map(([t, r], i) => (
      <Fragment key={t}>
        {i > 0 ? ", " : null}
        {t} <Who id={r} plain />
      </Fragment>
    ))}
  </span>
);

/** Why a robot could not bid, in words: the payload case is said as numbers, anything else as recorded. */
function exclusion(run: Run, robot: string, taskId: string, plain: string | null, reason: string | null) {
  const need = run.task(taskId)?.required_payload_kg;
  const has = run.robot(robot)?.payload_kg;
  if (reason?.startsWith("payload") && need != null && has != null)
    return `carries ${kgFmt(has)}, needs ${kgFmt(need)}`;
  return plain ?? reason ?? "no reason recorded";
}

function Award({ taskId, mode, d }: { taskId: string; mode: Mode; d: Derived }) {
  const run = useRun();
  const award = run.awardOf(taskId);
  if (!award) {
    const why = run.view.unassignable[taskId] ?? run.view.failed[taskId];
    return (
      <Step q="why" title="Not awarded">
        <Body>{why ? `No robot took it: ${why}` : "No round awarded this task."}</Body>
      </Step>
    );
  }
  const { round, robot } = award;
  const c = round.commit;
  if (!reached(c?.seq, d, run.legacy))
    return (
      <Step q="why" ahead title="Allocation, ahead">
        <Body>
          Round {round.round} is decided at {seconds(round.t ?? 0)}.{" "}
          <Jump seq={c?.seq} t={c?.t ?? round.t} what={`round ${round.round}'s commit`} />
        </Body>
      </Step>
    );
  const best = round.ranking?.[0];
  const next = round.runner_up;
  const crit = CRITERIA.find((x) => x.key === round.deciding.criterion);
  const excluded = round.bids.filter((b) => b.task === taskId && !b.feasible);
  const bidders = round.bids.filter((b) => b.task === taskId && b.feasible);
  const expert = mode === "expert";
  const n = run.n(robot);
  return (
    <Step
      q="why"
      title={
        <>
          Awarded to <RobotShape n={n} size={11} />
          <span style={{ color: robotColor(n) }}>{robot}</span>
          <Ref seq={c?.seq} className="ml-auto" />
        </>
      }
    >
      {round.award_matches_top ? null : (
        <p role="alert" className="mt-1.5 rounded-md border border-fail px-2 py-1 text-sm text-ink">
          The committed award ({planText(round.assignment)}) is not the robots' top-ranked plan
          {best ? <> ({planText(best.assignment)})</> : null}.
        </p>
      )}
      {expert ? null : (
        <Body>
          {round.deciding.criterion === "energy" && best && next ? (
            <>
              Both front-runners start {best.tasks} tasks, so total predicted energy decides. The chosen plan
              needs <span className="text-ink tnum">{joules(best.energy_J)}</span>,{" "}
              <span className="tnum">{joules(next.energy_J - best.energy_J)}</span> less than the next best.
            </>
          ) : (
            round.why || "The robots' shared ranking picks this plan."
          )}
        </Body>
      )}
      {round.ranking_unavailable ? (
        <Body>Ranking unavailable: this round has more than 200,000 possible assignments.</Body>
      ) : (
        <EnergyBars round={round} />
      )}
      {expert ? (
        <Rows
          rows={[
            [
              "Criterion",
              <>
                {crit?.label ?? round.deciding.criterion}
                {best && next && crit?.key !== "tasks" ? (
                  <Right faint>
                    tasks tie, {best.tasks} = {next.tasks}
                  </Right>
                ) : null}
              </>,
            ],
            ...(best
              ? ([
                  [
                    "This plan",
                    <>
                      {planText(best.assignment)}
                      <Right>{j3(best.energy_J)}</Right>
                    </>,
                  ],
                ] as [ReactNode, ReactNode][])
              : []),
            ...(best && next
              ? ([
                  [
                    "Next best",
                    <>
                      {planText(next.assignment)}
                      <Right>{j3(next.energy_J)}</Right>
                    </>,
                  ],
                  [
                    "Margin",
                    <>
                      <span className="tnum">{j3(next.energy_J - best.energy_J)}</span>
                      <Right faint>predicted, uncalibrated</Right>
                    </>,
                  ],
                ] as [ReactNode, ReactNode][])
              : []),
            [
              "Bids",
              bidders.length
                ? bidders.map((b) => (
                    <span key={b.robot} className="mr-1.5 inline-flex items-center gap-1">
                      <Who id={b.robot} plain /> <Ref seq={b.seq} />
                    </span>
                  ))
                : "none recorded",
            ],
            ...excluded.map(
              (b) =>
                [
                  `${b.robot} excluded`,
                  <>
                    {b.reason}
                    <Ref seq={b.seq} className="ml-auto" />
                  </>,
                ] as [ReactNode, ReactNode],
            ),
          ]}
        />
      ) : (
        excluded.map((b) => (
          <Body key={b.robot} className="mt-2.5 flex items-center gap-1.5">
            <RobotShape n={run.n(b.robot)} size={9} />
            {b.robot} could not bid: {exclusion(run, b.robot, taskId, b.plain_reason, b.reason)}
            <Ref seq={b.seq} className="ml-auto" />
          </Body>
        ))
      )}
    </Step>
  );
}

function Signed({ taskId, mode, d }: { taskId: string; mode: Mode; d: Derived }) {
  const run = useRun();
  const award = run.awardOf(taskId);
  if (!award) return null;
  const { round } = award;
  const c = round.commit;
  if (!c)
    return (
      <Step q="signed" title="No signed block recorded">
        <Body>This run has no ledger block for round {round.round}.</Body>
      </Step>
    );
  if (!reached(c.seq, d, run.legacy))
    return (
      <Step q="signed" ahead title="Signing, ahead">
        <Body>
          The robots sign round {round.round}'s block at {seconds(c.t ?? round.t ?? 0)}.
        </Body>
      </Step>
    );
  const genesis = /^0+$/.test(c.prev ?? "");
  // two of the check's three verdicts, each from its own field: the signatures, and the award re-derived
  const records = run.verification?.records;
  const awardCheck = run.verification?.award;
  const rederived =
    awardCheck === "recomputed"
      ? "Python re-derived the award from the signed bids: it matches."
      : awardCheck === "differs"
        ? "Python re-derived the award from the signed bids: it differs."
        : null;
  const sig = (id: string) => {
    const g = group4(c.endorsements[id] ?? "");
    return g.length ? `${g[0]} ${g[1]} … ${g.at(-1)}` : "not recorded";
  };
  return (
    <Step
      q="signed"
      title={
        <>
          Signed by {c.same === c.of ? "all" : c.same} {c.of} robots
          {records === "not_verified" ? ", but the signatures do not check out" : null}
          <Ref seq={c.seq} className="ml-auto" />
        </>
      }
    >
      {mode === "expert" ? (
        <Rows
          rows={[
            [
              `Block ${c.index ?? "?"}`,
              <span
                key="h"
                className="grid grid-cols-[repeat(4,auto)] justify-start gap-x-2 font-mono text-muted"
              >
                {group4(c.hash ?? "").map((g, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: hash groups can repeat
                  <span key={i}>{g}</span>
                ))}
              </span>,
            ],
            [
              "Previous",
              <span key="p" className="font-mono text-faint">
                {genesis
                  ? "genesis (0000 … 0000)"
                  : `${group4(c.prev ?? "")
                      .slice(0, 4)
                      .join(" ")} …`}
              </span>,
            ],
            ...round.participants.map(
              (id) =>
                [
                  <Who key={id} id={id} />,
                  <>
                    <span className="font-mono">{sig(id)}</span>
                    <Ref seq={c.endorse_seqs[id]} className="ml-auto" />
                  </>,
                ] as [ReactNode, ReactNode],
            ),
            [
              "Re-derived",
              awardCheck === "recomputed"
                ? "Python, from the signed bids: matches"
                : awardCheck === "differs"
                  ? "Python, from the signed bids: differs"
                  : "Not re-derived",
            ],
          ]}
        />
      ) : (
        <Body>
          Ledger block {c.index},{" "}
          {round.participants.map((id, i) => (
            <span key={id}>
              {i > 0 ? ", " : null}
              <Who id={id} plain />
            </span>
          ))}{" "}
          signed. {records === "not_verified" ? "Python could not verify these signatures. " : null}
          {rederived}
        </Body>
      )}
    </Step>
  );
}

function OutcomeStep({ taskId, mode, d }: { taskId: string; mode: Mode; d: Derived }) {
  const run = useRun();
  const t = run.task(taskId);
  const award = run.awardOf(taskId);
  if (!t || !award) return null;
  const { robot } = award;
  const ev = run.outcomeEvent(taskId);
  const v = run.verdictFor(taskId);
  const verdictSeq = run.view.verdict?.seq;
  const evReached = !!ev && reached(ev.seq, d, run.legacy);
  // an earlier move of an object the goal sends elsewhere: the evaluator's verdict is not about this task
  const onTheWay = !!v && !v.final;
  const checked = d.checked && !!v && !onTheWay;
  const obj = run.objectLabel(t.object);
  const dst = run.placeLabel(t.dst);
  const failed = ev?.event === "failed";

  const rows: [ReactNode, ReactNode][] = [
    ...(ev && evReached
      ? ([
          [
            "Outcome event",
            <>
              <span>
                {taskId} {ev.event}, <Who id={ev.robot ?? robot} plain />,{" "}
                <span className="tnum">{seconds(ev.t ?? 0)}</span>
              </span>
              <Ref seq={ev.seq} className="ml-auto" />
            </>,
          ],
        ] as [ReactNode, ReactNode][])
      : []),
    ...(v
      ? ([
          [
            "Goal atom",
            <span key="atom" className="font-mono">
              {v.atom}
            </span>,
          ],
        ] as [ReactNode, ReactNode][])
      : []),
    ...(checked && v ? ([["Evaluator", v.detail]] as [ReactNode, ReactNode][]) : []),
  ];

  // ahead: the task has not finished at the playhead
  if (!evReached && !checked)
    return (
      <Step q="outcome" ahead title={onTheWay ? "Outcome, ahead" : "Goal check, ahead"}>
        <Body>
          {ev ? (
            <>
              {ev.robot ?? robot} {failed ? "fails" : "finishes"} {taskId} at {seconds(ev.t ?? 0)}
              {onTheWay
                ? `: a step on the way, since the goal is ${v?.sentence}.`
                : `, and the evaluator then checks ${obj} on ${dst}.`}{" "}
              <Jump seq={ev.seq} t={ev.t} what={`${taskId} ${ev.event}`} />
            </>
          ) : (
            <>
              {run.live
                ? `${robot} has not finished ${taskId} yet.`
                : run.view.recording.state === "incomplete"
                  ? `The recording stops before ${robot} finishes ${taskId}.`
                  : `${robot} never finishes ${taskId}.`}{" "}
              {verdictSeq != null ? (
                <Jump seq={verdictSeq} t={run.log.timeOf(verdictSeq)} what="the final evaluation" />
              ) : null}
            </>
          )}
        </Body>
        {mode === "expert" ? <Rows rows={rows} /> : null}
      </Step>
    );

  // the task's event is behind the playhead, the evaluator's verdict still ahead
  if (!checked)
    return (
      <Step
        q="outcome"
        title={
          <>
            {taskId} {failed ? "failed" : "done"}
            <span className="font-normal text-muted tnum">at {seconds(ev?.t ?? 0)}</span>
            <Ref seq={ev?.seq} className="ml-auto" />
          </>
        }
      >
        <Body>
          {failed && ev?.reason ? `${ev.reason}. ` : null}
          {onTheWay ? (
            <>
              A step on the way: {obj} has to end up elsewhere, since the goal is {v?.sentence}.
              {d.checked ? ` The evaluator found that goal ${v?.met ? "met" : "not met"}.` : null}{" "}
              {verdictSeq != null ? (
                <Jump seq={verdictSeq} t={run.log.timeOf(verdictSeq)} what="the final evaluation" />
              ) : null}
            </>
          ) : verdictSeq != null ? (
            <>
              The evaluator checks {obj} on {dst} at the end of the run.{" "}
              <Jump seq={verdictSeq} t={run.log.timeOf(verdictSeq)} what="the final evaluation" />
            </>
          ) : (
            "The recording holds no evaluator verdict."
          )}
        </Body>
        {mode === "expert" ? <Rows rows={rows} /> : null}
      </Step>
    );

  return (
    <Step
      q="outcome"
      title={
        <>
          {v?.met ? "Goal met" : "Goal not met"}
          {ev ? <span className="font-normal text-muted tnum">at {seconds(ev.t ?? 0)}</span> : null}
          <Ref seq={verdictSeq} className="ml-auto" />
        </>
      }
    >
      <Body>
        {failed && ev?.reason ? `${taskId} failed: ${ev.reason}. ` : null}
        The evaluator found {obj} {v?.cm != null ? `${v.cm} cm` : "at a distance not recorded"} from the
        centre of {dst}
        {v?.met ? "." : ", outside tolerance."}
      </Body>
      {mode === "expert" ? <Rows rows={rows} /> : null}
    </Step>
  );
}

/** What the task asks of a robot, from the task graph (Streamlit's subtask table): the object's weight, the
 *  lift it needs with the safety factor, the grippers that fit, and the tasks it waits for. */
function TaskFacts({ taskId }: { taskId: string }) {
  const run = useRun();
  const t = run.task(taskId);
  if (!t) return null;
  const after = run.view.edges.filter((e) => e.b === taskId).map((e) => e.a);
  const facts = [
    t.mass_kg != null ? `weighs ${kgFmt(t.mass_kg)}` : null,
    t.required_payload_kg != null ? `needs a robot that lifts ${kgFmt(t.required_payload_kg)}` : null,
    t.grippers.length
      ? `gripper: ${t.grippers.map((g) => gripperWords([g]).replace(/ gripper$/, "")).join(" or ")}`
      : null,
    after.length ? `after ${after.join(", ")}` : null,
  ].filter(Boolean);
  if (!facts.length) return null;
  return (
    <p data-task-facts className="mt-1 text-sm text-muted">
      {facts.join(" · ")}
    </p>
  );
}

/** With no task selected: what happened, and the tasks to choose from. */
function Overview({ d }: { d: Derived }) {
  const run = useRun();
  const select = useMission((s) => s.select);
  const v = run.view;
  // still recording: the outcome is not known yet, whatever the half-written files suggest
  const o = run.live
    ? { ...v.outcome, kind: "unknown" as const, title: "In progress", reason: "", nothing_moved: false }
    : v.outcome;
  const decomposed = run.legacy || (run.log.stageStarts().Decomposition ?? Infinity) <= d.seq;
  const u = v.understanding;
  const problems: [string, unknown[]][] = u
    ? [
        ["Not understood", u.unparsed],
        ["Negated, so not a goal", u.negated],
        ["Needs confirmation", u.confirm],
        ["Errors", u.errors],
      ]
    : [];
  const asText = (x: unknown) => (typeof x === "string" ? x : JSON.stringify(x));
  return (
    <>
      <p className="text-sm text-muted">How this run ended</p>
      <h2 className="mt-1.5 text-lg leading-[1.2] font-semibold">
        <OutcomeMark kind={o.kind} title={o.title} size={17} />
      </h2>
      {o.reason ? <p className="mt-2 text-sm text-muted">{o.reason}</p> : null}
      {o.nothing_moved ? <p className="mt-1 text-sm text-muted">Nothing moved.</p> : null}
      {v.recording.state === "incomplete" && !run.live ? (
        <p className="mt-2 text-sm text-muted">
          The recording stops at record #{run.log.lastSeq}
          {run.damaged ? ", where a line is torn" : ""}. Everything up to there is shown.
        </p>
      ) : null}
      {problems
        .filter(([, list]) => list.length)
        .map(([label, list]) => (
          <div key={label} className="mt-3 text-sm">
            <p className="text-faint">{label}</p>
            <ul className="mt-1 list-disc pl-5 text-ink">
              {list.map((x) => (
                <li key={asText(x)}>{asText(x)}</li>
              ))}
            </ul>
          </div>
        ))}

      {run.tasks().length ? (
        <section aria-label="Tasks" className="mt-6">
          <h3 className="text-sm font-medium text-muted">Tasks</h3>
          {decomposed ? (
            <ul className="mt-2">
              {run.tasks().map((t) => {
                const st = d.tasks[t.id];
                const reason = v.unassignable[t.id] ?? v.failed[t.id];
                return (
                  <li key={t.id} className="border-t border-hair">
                    <button
                      type="button"
                      onClick={() => select(t.id)}
                      className="grid w-full grid-cols-[28px_1fr_auto] items-baseline gap-x-2 py-2 text-left text-sm hover:bg-raised"
                    >
                      <span className="text-faint">{t.id}</span>
                      <span className="min-w-0 text-ink">
                        {t.title}
                        {reason && !st ? <span className="block text-xs text-muted">{reason}</span> : null}
                      </span>
                      <span className="flex items-center gap-2 text-xs text-muted">
                        {st?.robot ? <Who id={st.robot} /> : null}
                        {st ? PHASE_WORDS[st.phase] : reason ? "not taken" : "waiting"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-faint">Not yet decomposed at this moment.</p>
          )}
          <p className="mt-3 text-xs text-faint">
            Select a task to see who got it and why, what the robots signed, and whether it worked.
          </p>
        </section>
      ) : null}

      {v.ledger ? (
        <section aria-label="Ledger" className="mt-6 text-sm">
          <h3 className="font-medium text-muted">Ledger</h3>
          <p className="mt-1 text-muted">{v.ledger.check}</p>
          {v.ledger.identical_on_all_robots != null ? (
            <p data-ledger-copies className="mt-1 text-muted">
              {v.ledger.identical_on_all_robots
                ? "Every robot holds an identical copy of it."
                : "The robots' copies of it are not identical."}
            </p>
          ) : null}
          {run.verification ? (
            <p className="mt-1 text-muted">
              {run.verification.verdict === "verified"
                ? "Python verified the ledger from the recorded files."
                : run.verification.verdict === "not_verified"
                  ? "Python could not verify the ledger from the recorded files."
                  : "No ledger was recorded."}
            </p>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

export function Inspector({ onScroll }: { onScroll?: UIEventHandler<HTMLElement> }) {
  const run = useRun();
  const taskId = useMission((s) => s.task);
  const mode = useMission((s) => s.mode);
  const d = useMission((s) => s.derived);
  const q = useMission((s) => s.q);
  const select = useMission((s) => s.select);
  const ref = useRef<HTMLElement>(null);
  const t = taskId ? run.task(taskId) : undefined;
  const award = taskId ? run.awardOf(taskId) : null;

  // a shared link with ?q= brings its question into view once, when the run opens
  const firstQ = useRef(q);
  useEffect(() => {
    if (firstQ.current)
      ref.current?.querySelector(`[data-q="${firstQ.current}"]`)?.scrollIntoView({ block: "nearest" });
  }, []);

  return (
    <aside
      ref={ref}
      aria-label="Inspector"
      onScroll={onScroll}
      className="row-span-2 min-h-0 overflow-y-auto overscroll-contain border-l border-hair bg-panel px-[26px] py-[22px]"
    >
      {t ? (
        <>
          <p className="flex items-center gap-3 text-sm text-muted">
            <span>Task {t.id}</span>
            {award ? <span className="text-faint">Round {award.round.round}</span> : null}
            <button
              type="button"
              onClick={() => select(undefined)}
              className="ml-auto text-xs text-faint underline decoration-rule underline-offset-2 hover:text-ink"
            >
              All tasks
            </button>
          </p>
          <h2 className="mt-1.5 text-lg leading-[1.2] font-semibold">{t.title}</h2>
          <TaskFacts taskId={t.id} />
          <ol className="mt-5">
            <Award taskId={t.id} mode={mode} d={d} />
            <Signed taskId={t.id} mode={mode} d={d} />
            <OutcomeStep taskId={t.id} mode={mode} d={d} />
          </ol>
        </>
      ) : (
        <Overview d={d} />
      )}
    </aside>
  );
}

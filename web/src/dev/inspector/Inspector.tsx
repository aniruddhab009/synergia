import { ArrowRight, ChevronDown, CircleCheck, Copy } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { RecordLink } from "@/components/RecordLink";
import { RobotMark, RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { joules, seconds, shortHash } from "@/lib/format";
import {
  assignmentPairs,
  awardOf,
  CRITERIA,
  data,
  outcomeEvent,
  type Ranked,
  type Round,
  robotById,
  startEvent,
  task,
} from "../data";

export type Question = "why" | "signed" | "outcome";

// The inspector answers one question at a time (plan §7.6). Wording here is what the design gate fixes.
function Section({
  q,
  open,
  onToggle,
  title,
  summary,
  children,
}: {
  q: Question;
  open: boolean;
  onToggle: (q: Question) => void;
  title: string;
  summary: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={cn("border-b border-rule", open && "bg-panel")}>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => onToggle(q)}
          className="flex w-full items-center gap-2 px-4 pt-2 pb-1 text-left text-md font-semibold"
        >
          <ChevronDown
            size={16}
            aria-hidden="true"
            className={cn("shrink-0 text-muted transition-transform duration-200", !open && "-rotate-90")}
          />
          {title}
        </button>
      </h3>
      <div id={id} className="px-4 pb-2 pl-10">
        {open ? children : summary}
      </div>
    </section>
  );
}

function criterionValue(key: string, r: Ranked): string {
  if (key === "tasks") return String(r.tasks);
  if (key === "energy") return joules(r.energy_J);
  if (key === "time") return seconds(r.time_s);
  return "";
}

/** The criterion ladder: the first row that separates the committed assignment from the runner-up decides. */
function Ladder({ round }: { round: Round }) {
  const committed = round.ranking[0];
  const runner = round.runner_up;
  if (!committed || !runner) return null;
  let decided = false;
  return (
    <table className="mt-1.5 w-full text-sm tnum">
      <caption className="sr-only">Ranking criteria, in order</caption>
      <thead>
        <tr className="text-left text-xs text-faint">
          <th className="pb-0.5 font-normal">Criterion, in order</th>
          <th className="pb-0.5 text-right font-normal">Committed</th>
          <th className="pb-0.5 text-right font-normal">Runner-up</th>
          <th className="w-22 pb-0.5 pl-3 font-normal">
            <span className="sr-only">Result</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {CRITERIA.map((c) => {
          const here = !decided && c.key === round.deciding.criterion;
          const after = decided;
          if (here) decided = true;
          const a = criterionValue(c.key, committed);
          const b = criterionValue(c.key, runner);
          return (
            <tr
              key={c.key}
              className={cn(
                here && "bg-raised font-medium text-ink outline-1 -outline-offset-1 outline-ink",
                after && "text-faint",
                !here && !after && "text-muted",
              )}
            >
              <td className="py-0.5 pl-2">{c.label}</td>
              <td className="py-0.5 text-right">{after ? "" : a}</td>
              <td className="py-0.5 text-right">{after ? "" : b}</td>
              <td className="py-0.5 pl-3 pr-2 text-xs">{here ? "decides" : after ? "not reached" : "tie"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Stacked per-task energy for the committed and runner-up round assignments. */
function EnergyBars({ round }: { round: Round }) {
  const rows = [
    { label: "Committed", r: round.ranking[0] },
    { label: "Runner-up", r: round.runner_up },
  ].filter((x): x is { label: string; r: Ranked } => !!x.r);
  const max = Math.max(...rows.map((x) => x.r.energy_J));
  const bidOf = (t: string, robot: string) => round.bids.find((b) => b.task === t && b.robot === robot);
  return (
    <div className="mt-2.5">
      <div className="mb-1 flex items-baseline justify-between text-xs text-faint">
        <span>Energy per task</span>
        <span>predicted, uncalibrated</span>
      </div>
      {rows.map(({ label, r }) => (
        <div key={label} className="mb-1 flex items-center gap-2">
          <span className="w-18 shrink-0 text-xs text-muted">{label}</span>
          <div className="flex h-5 flex-1">
            <div className="flex h-full" style={{ width: `${(r.energy_J / max) * 100}%` }}>
              {assignmentPairs(r.assignment).map(([t, robot]) => {
                const b = bidOf(t, robot);
                const n = robotById(robot).n;
                return (
                  <div
                    key={t}
                    className="flex h-full items-center gap-1 overflow-hidden border-r-2 border-panel px-1.5 text-xs font-medium whitespace-nowrap"
                    style={{
                      flexGrow: b?.energy_J ?? 0,
                      flexBasis: 0,
                      background: robotColor(n),
                      color: "var(--surface-page)",
                    }}
                    title={`${t} by ${robot}: ${b?.energy_J != null ? joules(b.energy_J) : "?"}`}
                  >
                    {t} {robot} {b?.energy_J != null ? joules(b.energy_J) : ""}
                  </div>
                );
              })}
            </div>
          </div>
          <span className="w-14 shrink-0 text-right text-xs tnum">{joules(r.energy_J)}</span>
        </div>
      ))}
    </div>
  );
}

function Why({ taskId }: { taskId: string }) {
  const { round, robot } = awardOf(taskId);
  const excluded = round.bids.filter((b) => b.task === taskId && !b.feasible);
  return (
    <div className="text-sm">
      <div className="flex items-center gap-2">
        <p>
          <RobotMark id={robot} /> won {taskId} in round {round.round}.
          <RecordLink seq={round.commit.seq} />
        </p>
        <button
          type="button"
          disabled
          title="Arrives in Phase 1"
          className="ml-auto rounded-[var(--radius-control)] border border-rule bg-raised px-2 py-0.5 text-xs text-muted"
        >
          Compare bids
        </button>
      </div>
      <p className="mt-1.5 text-muted">
        Robots rank whole-round assignments, not single bids; the first criterion where the top two differ
        decides.
      </p>
      <Ladder round={round} />
      <EnergyBars round={round} />
      {excluded.map((b) => (
        <p key={b.robot} className="mt-1.5 text-muted">
          <RobotMark id={b.robot} /> could not bid for {taskId}: {b.reason}.
          <RecordLink seq={b.seq} />
        </p>
      ))}
    </div>
  );
}

function SignedSummary({ taskId }: { taskId: string }) {
  const { round } = awardOf(taskId);
  const c = round.commit;
  return (
    <p className="text-sm text-muted">
      {c.same === c.of ? "All" : c.same} {c.of} robots signed the same award:{" "}
      <span className="inline-flex gap-2 align-bottom">
        {round.participants.map((p) => (
          <RobotMark key={p} id={p} />
        ))}
      </span>
      .<RecordLink seq={c.seq} />
    </p>
  );
}

function Signed({ taskId }: { taskId: string }) {
  const { round } = awardOf(taskId);
  const c = round.commit;
  return (
    <div className="text-sm">
      <h4 className="text-xs text-faint">Round {round.round} committed</h4>
      <ul className="mt-1 flex flex-col gap-0.5">
        {assignmentPairs(round.assignment).map(([t, robot]) => (
          <li
            key={t}
            className={cn(
              "flex items-center gap-2 rounded-[var(--radius-control)] px-2 py-0.5",
              t === taskId ? "bg-raised outline-1 outline-ink" : "text-muted",
            )}
          >
            <span className="w-5 font-medium">{t}</span>
            <span className="min-w-0 flex-1 truncate">{task(t).title}</span>
            <ArrowRight size={14} aria-hidden="true" className="text-faint" />
            <RobotMark id={robot} />
          </li>
        ))}
      </ul>
      <h4 className="mt-2 text-xs text-faint">
        Endorsements: {c.same} of {c.of} signed the same award
      </h4>
      <ul className="mt-1 flex flex-col gap-1">
        {round.participants.map((p) => (
          <li key={p} className="flex items-center gap-2">
            <span className="w-10">
              <RobotMark id={p} />
            </span>
            <span className="font-mono text-xs text-muted">{shortHash(c.endorsements[p] ?? "")}</span>
            <Copy size={12} aria-hidden="true" className="text-faint" />
            <RecordLink seq={c.endorse_seqs[p] ?? 0} />
          </li>
        ))}
      </ul>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 text-xs">
        <dt className="text-faint">Block</dt>
        <dd className="tnum">{c.index}</dd>
        <dt className="text-faint">Block hash</dt>
        <dd className="font-mono">{shortHash(c.hash)}</dd>
        <dt className="text-faint">Previous hash</dt>
        <dd className="font-mono">{shortHash(c.prev)}</dd>
        <dt className="text-faint">Award hash</dt>
        <dd className="font-mono">{shortHash(c.award_hash)}</dd>
        <dt className="text-faint">Bid digest</dt>
        <dd className="font-mono">{shortHash(c.bids_digest)}</dd>
      </dl>
      <ul className="mt-2 flex flex-col gap-0.5 text-xs">
        <li className="text-muted">Signed records, checked in your browser: not in this mock</li>
        <li className="flex items-start gap-1.5">
          <CircleCheck size={14} aria-hidden="true" className="mt-px shrink-0 text-ok" />
          <span>Award recomputed by Python from the signed bids: {data.verification.ledger_check}</span>
        </li>
      </ul>
    </div>
  );
}

function outcomeParts(taskId: string) {
  const t = task(taskId);
  const atom = data.verdict.goal_of[t.object] ?? "";
  return {
    atom,
    met: data.verdict.atoms[atom],
    detail: data.verdict.details[atom] ?? "",
    ev: outcomeEvent(taskId),
  };
}

function JumpButton({ taskId }: { taskId: string }) {
  const { ev } = outcomeParts(taskId);
  return (
    <button
      type="button"
      className="mt-1.5 inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-rule bg-raised px-2.5 py-0.5 text-sm hover:border-ink"
    >
      {ev
        ? `Jump to outcome: ${taskId} ${ev.event} at ${seconds(ev.t)}`
        : `Jump to the final evaluation at ${seconds(data.duration_s)}`}
    </button>
  );
}

function OutcomeSummary({ taskId }: { taskId: string }) {
  const { atom, met, detail } = outcomeParts(taskId);
  return (
    <div className="text-sm text-muted">
      <p className="flex items-start gap-1.5">
        <CircleCheck size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-ok" />
        <span>
          <span className="font-medium text-ink">{met ? "Goal met" : "Goal not met"}</span>:{" "}
          <span className="text-ink">{atom}</span>. Evaluator: {detail}.
          <RecordLink seq={data.verdict.seq} />
        </span>
      </p>
      <JumpButton taskId={taskId} />
    </div>
  );
}

function Outcome({ taskId }: { taskId: string }) {
  const { ev } = outcomeParts(taskId);
  const { robot } = awardOf(taskId);
  const start = startEvent(taskId);
  const bid = awardOf(taskId).round.bids.find((b) => b.task === taskId && b.robot === robot);
  return (
    <div className="text-sm">
      <OutcomeSummary taskId={taskId} />
      <h4 className="mt-3 text-xs text-faint">What {robot} did</h4>
      <ul className="mt-1 flex flex-col gap-1 text-muted tnum">
        {start ? (
          <li>
            Started {taskId} at {seconds(start.t)}
            <RecordLink seq={start.seq} />
          </li>
        ) : null}
        {ev ? (
          <li>
            {ev.event === "done" ? "Finished" : "Failed"} {taskId} at {seconds(ev.t)}
            {ev.reason ? `: ${ev.reason}` : ""}
            <RecordLink seq={ev.seq} />
          </li>
        ) : null}
        <li>
          Energy: {joules(bid?.energy_J ?? 0)} predicted for {taskId};{" "}
          {joules(data.metrics.measured_energy_J[robot] ?? 0)} measured over the run (motor work)
        </li>
      </ul>
      <h4 className="mt-3 text-xs text-faint">Every goal atom</h4>
      <ul className="mt-1 flex flex-col gap-0.5 text-xs">
        {Object.entries(data.verdict.atoms).map(([a, ok]) => (
          <li
            key={a}
            className={cn("flex gap-2", a === outcomeParts(taskId).atom ? "text-ink" : "text-muted")}
          >
            <span className={ok ? "text-ok" : "text-fail"}>{ok ? "Met" : "Not met"}</span>
            <span className="min-w-0 flex-1">
              {a}: {data.verdict.details[a]}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Inspector({ taskId, initial }: { taskId: string; initial: Question }) {
  const [open, setOpen] = useState<Question>(initial);
  const t = task(taskId);
  const { round, robot } = awardOf(taskId);
  return (
    <aside
      aria-label="Inspector"
      className="flex w-108 shrink-0 flex-col overflow-y-auto border-l border-rule"
    >
      <div className="flex items-center gap-2 border-b border-rule bg-panel px-4 py-2.5">
        <h2 className="flex min-w-0 items-baseline gap-2 text-md font-semibold">
          <span className="sr-only">Selected task</span>
          <span>{taskId}</span>
          <span className="min-w-0 truncate font-normal">{t.title}</span>
        </h2>
        <span className="ml-auto shrink-0 text-xs text-faint tnum">Round {round.round}</span>
        <RobotShape n={robotById(robot).n} size={12} />
      </div>
      <Section
        q="why"
        open={open === "why"}
        onToggle={setOpen}
        title="Who got it, and why?"
        summary={
          <p className="text-sm text-muted">
            <RobotMark id={robot} /> won {taskId} in round {round.round}, decided by{" "}
            {CRITERIA.find((c) => c.key === round.deciding.criterion)?.label.toLowerCase()}.
          </p>
        }
      >
        <Why taskId={taskId} />
      </Section>
      <Section
        q="signed"
        open={open === "signed"}
        onToggle={setOpen}
        title="What did the peers agree to?"
        summary={<SignedSummary taskId={taskId} />}
      >
        <Signed taskId={taskId} />
      </Section>
      <Section
        q="outcome"
        open={open === "outcome"}
        onToggle={setOpen}
        title="Did the physical action achieve the goal?"
        summary={<OutcomeSummary taskId={taskId} />}
      >
        <Outcome taskId={taskId} />
      </Section>
    </aside>
  );
}

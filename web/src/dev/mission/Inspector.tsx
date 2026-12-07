import { Check, CircleCheck, Copy, Crosshair, ListTree } from "lucide-react";
import type { ReactNode } from "react";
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
  task,
} from "../data";

const nf1 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 });
const kg = (v: number) => `${nf1.format(v)} kg`;

/** A link to the record a sentence comes from (plan §7.6). Quiet, keyed by sequence number. */
function Ref({ seq }: { seq: number }) {
  return (
    <a
      href={`?seq=${seq}`}
      onClick={(e) => e.preventDefault()}
      aria-label={`Record ${seq}`}
      title={`Open record ${seq}`}
      className="inline-flex h-6 min-w-6 items-center justify-center rounded px-1 font-mono text-xs text-faint hover:bg-raised hover:text-ink"
    >
      #{seq}
    </a>
  );
}

/** One link in the decision chain: a dot on the rail, the answer as the heading, then the evidence. */
function Step({
  title,
  refs,
  children,
  last = false,
}: {
  title: ReactNode;
  refs?: ReactNode;
  children: ReactNode;
  last?: boolean;
}) {
  return (
    <li className="relative pb-4 pl-7 last:pb-3">
      {!last ? <span aria-hidden="true" className="absolute top-3 bottom-0 left-[5px] w-px bg-rule" /> : null}
      <span
        aria-hidden="true"
        className="absolute top-[7px] left-0 size-[11px] rounded-full border-2 border-ink bg-panel"
      />
      <div className="flex items-start gap-2">
        <h3 className="min-w-0 flex-1 text-md leading-snug font-semibold">{title}</h3>
        {refs}
      </div>
      <div className="mt-1.5">{children}</div>
    </li>
  );
}

/** Per-task energy of the chosen and the next-best round assignment, stacked, on one scale. */
function EnergyCompare({ round }: { round: Round }) {
  const rows = [
    { label: "Chosen", r: round.ranking[0] },
    { label: "Next best", r: round.runner_up },
  ].filter((x): x is { label: string; r: Ranked } => !!x.r);
  const max = Math.max(...rows.map((x) => x.r.energy_J));
  const bid = (t: string, robot: string) => round.bids.find((b) => b.task === t && b.robot === robot);
  return (
    <figure className="mt-3">
      <div className="grid grid-cols-[72px_1fr] items-center gap-x-3 gap-y-1.5">
        {rows.map(({ label, r }, i) => (
          <div key={label} className="contents">
            <span className={cn("text-sm", i === 0 ? "font-medium text-ink" : "text-muted")}>{label}</span>
            <div className="flex items-center gap-2">
              <div className="flex h-6 gap-px" style={{ width: `${(r.energy_J / max) * 78}%` }}>
                {assignmentPairs(r.assignment).map(([t, robot]) => {
                  const n = robotById(robot).n;
                  const e = bid(t, robot)?.energy_J ?? 0;
                  return (
                    <div
                      key={t}
                      title={`${t} by ${robot}: ${joules(e)}`}
                      className="flex min-w-0 items-center gap-1 overflow-hidden px-1.5 text-xs font-medium whitespace-nowrap first:rounded-l last:rounded-r"
                      style={{ flex: `${e} 0 0`, background: robotColor(n), color: "var(--surface-page)" }}
                    >
                      {t} {robot}
                    </div>
                  );
                })}
              </div>
              <span className={cn("text-sm tnum", i === 0 ? "font-medium" : "text-muted")}>
                {joules(r.energy_J)}
              </span>
            </div>
          </div>
        ))}
      </div>
      <figcaption className="mt-1 flex items-center pl-[84px] text-xs text-faint">
        Round assignments, predicted (uncalibrated)
        <button
          type="button"
          className="ml-auto inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-xs whitespace-nowrap text-muted hover:bg-raised hover:text-ink"
        >
          <ListTree size={13} aria-hidden="true" />
          Compare all bids
        </button>
      </figcaption>
    </figure>
  );
}

const SHORT: Record<string, string> = {
  tasks: "Tasks",
  energy: "Energy",
  time: "Time",
  "robot order": "Order",
};

/** The robots' fixed ranking order as a strip: ties, the criterion that decides, the ones never reached. */
function RankingStrip({ round }: { round: Round }) {
  const at = CRITERIA.findIndex((c) => c.key === round.deciding.criterion);
  return (
    <div className="mt-3 flex items-center gap-3">
      <p className="shrink-0 text-xs text-muted">Ranked by</p>
      <ol className="grid flex-1 grid-cols-4 gap-px overflow-hidden rounded-md border border-rule bg-rule text-xs">
        {CRITERIA.map((c, i) => (
          <li
            key={c.key}
            title={`${c.label}: ${i < at ? "tie" : i === at ? "decides" : "not needed"}`}
            className={cn(
              "flex h-7 items-center justify-center gap-1 px-1.5 whitespace-nowrap",
              i === at ? "bg-ink font-semibold text-page" : "bg-panel",
              i < at && "text-muted",
              i > at && "text-faint",
            )}
          >
            {SHORT[c.key]}
            {i < at ? <span className="font-normal">tie</span> : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Award({ taskId }: { taskId: string }) {
  const { round, robot } = awardOf(taskId);
  const r = robotById(robot);
  const chosen = round.ranking[0];
  const next = round.runner_up;
  const t = task(taskId);
  const excluded = round.bids.filter((b) => b.task === taskId && !b.feasible);
  const crit = CRITERIA.find((c) => c.key === round.deciding.criterion)?.label.toLowerCase() ?? "";
  return (
    <Step
      title={
        <>
          Awarded to <RobotMark id={robot} arm={r.arm} />
        </>
      }
      refs={<Ref seq={round.commit.seq} />}
    >
      <p className="text-sm text-muted text-pretty">
        Both front-runners start {chosen?.tasks} tasks, so {crit} decides:{" "}
        <span className="font-medium text-ink tnum">{joules(chosen?.energy_J ?? 0)}</span>
        {next ? (
          <>
            , <span className="text-ink tnum">{joules(next.energy_J - (chosen?.energy_J ?? 0))}</span> less
            than the next best
          </>
        ) : null}
        .
      </p>
      <EnergyCompare round={round} />
      <RankingStrip round={round} />
      {excluded.map((b) => {
        const x = robotById(b.robot);
        return (
          <p key={b.robot} className="mt-3 flex items-center gap-2 text-sm text-muted">
            <span className="min-w-0 flex-1 truncate" title={b.reason ?? undefined}>
              <RobotMark id={b.robot} /> could not bid: carries {kg(x.payload_kg)}, needs{" "}
              {kg(t.required_payload_kg)}
            </span>
            <Ref seq={b.seq} />
          </p>
        );
      })}
    </Step>
  );
}

function Signed({ taskId }: { taskId: string }) {
  const { round } = awardOf(taskId);
  const c = round.commit;
  return (
    <Step title={`Signed by ${c.same === c.of ? "all" : c.same} ${c.of} robots`} refs={<Ref seq={c.seq} />}>
      {/* the signed record: the one emphasised surface (plan §5.1) */}
      <div className="rounded-[var(--radius-panel)] border border-ink/60 bg-raised">
        <div className="flex items-center gap-2 border-b border-rule px-3 py-2 text-sm">
          <span className="font-medium">Ledger block {c.index}</span>
          <span className="ml-auto font-mono text-xs text-muted">{shortHash(c.hash)}</span>
          <button
            type="button"
            aria-label="Copy block hash"
            className="grid size-6 place-items-center rounded text-faint hover:text-ink"
          >
            <Copy size={13} aria-hidden="true" />
          </button>
        </div>
        <ul className="grid grid-cols-3 divide-x divide-rule">
          {round.participants.map((p) => (
            <li
              key={p}
              title={`Signature ${c.endorsements[p] ?? ""}`}
              className="flex h-9 items-center gap-1.5 px-3 text-sm"
            >
              <Check size={14} aria-hidden="true" className="shrink-0 text-ok" />
              <RobotMark id={p} />
              <span className="ml-auto">
                <Ref seq={c.endorse_seqs[p] ?? 0} />
              </span>
            </li>
          ))}
        </ul>
        <div className="flex items-center gap-2 border-t border-rule px-3 py-2 text-xs text-muted">
          <CircleCheck size={14} aria-hidden="true" className="shrink-0 text-ok" />
          <span>Award re-derived by Python from the signed bids</span>
        </div>
      </div>
    </Step>
  );
}

function Outcome({ taskId }: { taskId: string }) {
  const t = task(taskId);
  const atom = data.verdict.goal_of[t.object] ?? "";
  const met = data.verdict.atoms[atom];
  const cm = data.verdict.distance_cm[atom];
  const ev = outcomeEvent(taskId);
  const obj = data.objects[t.object]?.label ?? t.object;
  const dst = data.places[t.dst]?.label ?? t.dst;
  return (
    <Step
      last
      title={
        <span className={cn("inline-flex items-center gap-1.5", met ? "text-ok" : "text-fail")}>
          <CircleCheck size={16} aria-hidden="true" />
          {met ? "Goal met" : "Goal not met"}
          {ev ? <span className="font-normal text-muted tnum">at {seconds(ev.t)}</span> : null}
        </span>
      }
      refs={<Ref seq={data.verdict.seq} />}
    >
      <p className="text-sm text-muted text-pretty">
        The evaluator found {obj} {cm != null ? `${nf1.format(cm)} cm` : "near"} from the centre of {dst}.
      </p>
      {ev ? (
        <button
          type="button"
          className="mt-2 inline-flex h-7 items-center gap-1.5 rounded-md border border-rule bg-raised px-2.5 text-sm hover:border-muted"
        >
          <Crosshair size={14} aria-hidden="true" />
          Jump to {seconds(ev.t)}
        </button>
      ) : null}
    </Step>
  );
}

export function Inspector({ taskId }: { taskId: string }) {
  const t = task(taskId);
  const { round, robot } = awardOf(taskId);
  const obj = data.objects[t.object];
  return (
    <aside
      aria-label="Inspector"
      className="flex w-[420px] shrink-0 flex-col overflow-y-auto overscroll-contain border-l border-rule bg-panel @min-[1400px]:w-[448px]"
    >
      <div className="px-5 pt-4 pb-3">
        <p className="flex items-center gap-2 text-sm text-muted">
          <RobotShape n={robotById(robot).n} size={10} />
          Task {taskId}
          <span aria-hidden="true" className="text-faint">
            /
          </span>
          Round {round.round}
        </p>
        <h2 className="mt-1 text-lg font-semibold text-balance">
          Move {obj?.label} from {data.places[t.src]?.label} to {data.places[t.dst]?.label}
        </h2>
      </div>
      <ol className="border-t border-rule px-5 pt-4">
        <Award taskId={taskId} />
        <Signed taskId={taskId} />
        <Outcome taskId={taskId} />
      </ol>
    </aside>
  );
}

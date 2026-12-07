import { Fragment, type ReactNode, type UIEventHandler } from "react";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { joules, seconds } from "@/lib/format";
import {
  assignmentPairs,
  awardOf,
  CRITERIA,
  data,
  group4,
  objectLabel,
  outcomeEvent,
  placeLabel,
  type Ranked,
  type Round,
  robotById,
  task,
} from "../data";
import type { Mode } from "./AppBar";
import { Ref, Who } from "./bits";

const kg = (v: number) => `${new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(v)} kg`;
const j3 = (v: number) => `${new Intl.NumberFormat("en-GB", { minimumFractionDigits: 3 }).format(v)} J`;

/** One link in the decision chain. Steps the playhead has passed are settled (solid dot); steps ahead of it
 *  are quiet (dashed dot), so replay reads like the decision forming. */
function Step({
  title,
  ahead = false,
  children,
}: {
  title: ReactNode;
  ahead?: boolean;
  children: ReactNode;
}) {
  return (
    <li
      data-step={ahead ? "ahead" : "settled"}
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

/** Ruled key/value rows with exact values: Expert mode only. */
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

/** The round's chosen and next-best whole assignments, as stacked per-task energy on one scale. */
function EnergyBars({ round }: { round: Round }) {
  const rows = [
    { label: "This plan", r: round.ranking[0] },
    { label: "Next best", r: round.runner_up },
  ].filter((x): x is { label: string; r: Ranked } => !!x.r);
  const max = Math.max(...rows.map((x) => x.r.energy_J));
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
                style={{
                  flex: `${bid(t, robot)?.energy_J ?? 0} 0 0`,
                  background: robotColor(robotById(robot).n),
                }}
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

function Award({ taskId, mode }: { taskId: string; mode: Mode }) {
  const { round, robot } = awardOf(taskId);
  const best = round.ranking[0] as Ranked;
  const next = round.runner_up;
  const t = task(taskId);
  const crit = CRITERIA.find((c) => c.key === round.deciding.criterion);
  const excluded = round.bids.filter((b) => b.task === taskId && !b.feasible);
  const bidders = round.bids.filter((b) => b.task === taskId && b.feasible);
  const expert = mode === "expert";
  return (
    <Step
      title={
        <>
          Awarded to <RobotShape n={robotById(robot).n} size={11} />
          <span style={{ color: robotColor(robotById(robot).n) }}>{robot}</span>
          <Ref seq={round.commit.seq} className="ml-auto" />
        </>
      }
    >
      {expert ? null : (
        <Body>
          {round.deciding.criterion === "energy" && next ? (
            <>
              Both front-runners start {best.tasks} tasks, so total predicted energy decides. The chosen plan
              needs <span className="text-ink tnum">{joules(best.energy_J)}</span>,{" "}
              <span className="tnum">{joules(next.energy_J - best.energy_J)}</span> less than the next best.
            </>
          ) : (
            <>The robots' shared ranking picks this plan on {crit?.label.toLowerCase() ?? "a tie"}.</>
          )}
        </Body>
      )}
      <EnergyBars round={round} />
      {expert ? (
        <Rows
          rows={[
            [
              "Criterion",
              <>
                {crit?.label}
                {next && crit?.key === "energy" ? (
                  <Right faint>
                    tasks tie, {best.tasks} = {next.tasks}
                  </Right>
                ) : null}
              </>,
            ],
            [
              "This plan",
              <>
                {planText(best.assignment)}
                <Right>{j3(best.energy_J)}</Right>
              </>,
            ],
            ...(next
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
              bidders.map((b) => (
                <span key={b.robot} className="mr-1.5 inline-flex items-center gap-1">
                  <Who id={b.robot} plain /> <Ref seq={b.seq} />
                </span>
              )),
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
            <RobotShape n={robotById(b.robot).n} size={9} />
            {b.robot} could not bid: carries {kg(robotById(b.robot).payload_kg)}, needs{" "}
            {kg(t.required_payload_kg)}
            <Ref seq={b.seq} className="ml-auto" />
          </Body>
        ))
      )}
    </Step>
  );
}

function Signed({
  taskId,
  mode,
  peek,
  onPeek,
}: {
  taskId: string;
  mode: Mode;
  peek: number | null;
  onPeek: (seq: number | null) => void;
}) {
  const { round } = awardOf(taskId);
  const c = round.commit;
  const genesis = /^0+$/.test(c.prev);
  const verified = data.verification.python_verify === "verified";
  const sig = (id: string) => {
    const g = group4(c.endorsements[id] ?? "");
    return `${g[0]} ${g[1]} … ${g.at(-1)}`;
  };
  return (
    <Step
      title={
        <>
          Signed by {c.same === c.of ? "all" : c.same} {c.of} robots
          <Ref
            seq={c.seq}
            open={peek === c.seq}
            onOpen={() => onPeek(peek === c.seq ? null : c.seq)}
            className="ml-auto"
          />
        </>
      }
    >
      {mode === "expert" ? (
        <Rows
          rows={[
            [
              `Block ${c.index}`,
              <span
                key="h"
                className="grid grid-cols-[repeat(4,auto)] justify-start gap-x-2 font-mono text-muted"
              >
                {group4(c.hash).map((g, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: hash groups can repeat
                  <span key={i}>{g}</span>
                ))}
              </span>,
            ],
            [
              "Previous",
              <span key="p" className="font-mono text-faint">
                {genesis ? "genesis (0000 … 0000)" : `${group4(c.prev).slice(0, 4).join(" ")} …`}
              </span>,
            ],
            ...round.participants.map(
              (id) =>
                [
                  <Who key={id} id={id} />,
                  <>
                    <span className="font-mono">{sig(id)}</span>
                    <Ref seq={c.endorse_seqs[id] ?? 0} className="ml-auto" />
                  </>,
                ] as [ReactNode, ReactNode],
            ),
            ["Re-derived", verified ? "Python, from the signed bids: matches" : "Not re-derived"],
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
          signed. {verified ? "Python re-derived the award: it matches." : null}
        </Body>
      )}
    </Step>
  );
}

function Outcome({ taskId, mode, now }: { taskId: string; mode: Mode; now: number }) {
  const t = task(taskId);
  const { robot } = awardOf(taskId);
  const ev = outcomeEvent(taskId);
  const atom = data.verdict.goal_of[t.object] ?? "";
  const met = data.verdict.atoms[atom];
  const cm = data.verdict.distance_cm[atom];
  const ahead = !ev || ev.t > now;
  const obj = objectLabel(t.object);
  const dst = placeLabel(t.dst);
  const rows: [ReactNode, ReactNode][] = [
    ...(ev
      ? ([
          [
            "Outcome event",
            <>
              <span>
                {taskId} {ev.event}, <Who id={robot} plain />, <span className="tnum">{seconds(ev.t)}</span>
              </span>
              <Ref seq={ev.seq} className="ml-auto" />
            </>,
          ],
        ] as [ReactNode, ReactNode][])
      : []),
    [
      "Goal atom",
      <span key="atom" className="font-mono">
        {atom}
      </span>,
    ],
    ...(ahead ? [] : ([["Evaluator", data.verdict.details[atom]]] as [ReactNode, ReactNode][])),
  ];
  return (
    <Step
      ahead={ahead}
      title={
        ahead ? (
          "Goal check, ahead"
        ) : (
          <>
            {met ? "Goal met" : "Goal not met"}
            {ev ? <span className="font-normal text-muted tnum">at {seconds(ev.t)}</span> : null}
            <Ref seq={data.verdict.seq} className="ml-auto" />
          </>
        )
      }
    >
      {ahead ? (
        <Body>
          {robot} finishes {taskId} at {ev ? seconds(ev.t) : "the end"}, and the evaluator then checks {obj}{" "}
          on {dst}.{" "}
          {ev ? (
            <button
              type="button"
              title={`Jump to ${taskId} ${ev.event} (record ${ev.seq})`}
              className="whitespace-nowrap text-ink underline decoration-rule underline-offset-2 hover:decoration-ink"
            >
              Jump to {seconds(ev.t)}
            </button>
          ) : null}
        </Body>
      ) : (
        <Body>
          The evaluator found {obj} {cm != null ? `${cm} cm` : "near"} from the centre of {dst}.
        </Body>
      )}
      {mode === "expert" ? <Rows rows={rows} /> : null}
    </Step>
  );
}

export function Inspector({
  taskId,
  mode,
  now,
  peek,
  onPeek,
  onScroll,
}: {
  taskId: string;
  mode: Mode;
  now: number;
  peek: number | null;
  onPeek: (seq: number | null) => void;
  onScroll?: UIEventHandler<HTMLElement>;
}) {
  const { round } = awardOf(taskId);
  return (
    <aside
      aria-label="Inspector"
      onScroll={onScroll}
      className="row-span-2 overflow-y-auto overscroll-contain border-l border-hair bg-panel px-[26px] py-[22px]"
    >
      <p className="flex gap-3 text-sm text-muted">
        <span>Task {taskId}</span>
        <span className="text-faint">Round {round.round}</span>
      </p>
      <h2 className="mt-1.5 text-lg leading-[1.2] font-semibold">{task(taskId).title}</h2>
      <ol className="mt-5">
        <Award taskId={taskId} mode={mode} />
        <Signed taskId={taskId} mode={mode} peek={peek} onPeek={onPeek} />
        <Outcome taskId={taskId} mode={mode} now={now} />
      </ol>
    </aside>
  );
}

import { useEffect, useState } from "react";
import type { components } from "@/api/schema";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { joules, seconds } from "@/lib/format";
import { assignmentPairs, type Run, reached } from "@/replay/run";
import { Ref, Who } from "./bits";
import { RoundPicker, useDefaultRound, ViewBody } from "./StageBar";
import { useMission, useRun } from "./store";

type Bid = components["schemas"]["Bid"];

// The bid matrix (plan §7.5): what each robot bid on each task of a round, as predicted by its own model.
// A robot that could not bid shows its logged reason, never a blank. Bids past the cursor are ahead and show
// no values; the award is marked once the round's commit has been reached.

const byTask = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
const kg = (v: number) => `${new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(v)} kg`;
const pairs = (a: Record<string, string>) =>
  assignmentPairs(a)
    .map(([t, r]) => `${t} → ${r}`)
    .join(", ");
const j3 = (v: number) => `${new Intl.NumberFormat("en-GB", { minimumFractionDigits: 3 }).format(v)} J`;
const m2 = (v: number) =>
  `${new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)} m`;
const g = (v: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(v);

type Cost = NonNullable<Bid["cost"]>;
type Round = Run["view"]["rounds"][number];

/** A bid's energy as the robot's model computes it, with its own numbers in. */
const formula = (c: Cost) =>
  `${g(c.c_r)} × (${g(c.robot_kg)} kg × ${m2(c.drive_m)} + ${g(c.robot_kg + c.object_kg)} kg × ${m2(c.carry_m)}) + ${g(c.manip_J)} J = ${j3(c.energy_J)}`;

/** Expert: where the numbers come from (Streamlit's "who is able, what it would cost"), stated once for the
 *  round, with one bid's arithmetic in full. Only bids whose arithmetic reproduces the recorded energy have it. */
function Arithmetic({ bids }: { bids: Bid[] }) {
  const worked = bids.find((b) => b.cost);
  const c = worked?.cost;
  if (!worked || !c) return null;
  return (
    <section aria-label="Where the bids come from" className="mt-4 max-w-[76ch] text-sm text-muted">
      <h3 className="text-xs font-semibold text-ink">Where the bids come from</h3>
      <p className="mt-1">
        A robot bids only if it can lift the task's required weight and one of its grippers fits the object.
        Its predicted energy is c<sub>r</sub> × (robot mass × drive + (robot + object mass) × carry) + grasp
        and place, from where it stood when it bid; c<sub>r</sub> = {g(c.c_r)} J/(kg·m) is rolling resistance,
        and grasp and place is {g(c.manip_J)} J. For {worked.robot} on {worked.task}:{" "}
        <span className="text-ink tnum">{formula(c)}</span>.
      </p>
    </section>
  );
}

/** Expert: every whole-round assignment the robots ranked (the best six), as each robot ranks them: most
 *  tasks started, then least total energy, then least total time, then robot order. */
function Ranking({ round: r, committed }: { round: Round; committed: boolean }) {
  if (r.ranking_unavailable)
    return (
      <p className="mt-4 text-sm text-muted">
        Too many possible assignments to list (more than 200,000); the robots still rank them all.
      </p>
    );
  if (!r.ranking?.length) return null;
  return (
    <table
      aria-label={`Every assignment of round ${r.round}, ranked`}
      className="mt-4 w-full max-w-[76ch] border-collapse text-sm"
    >
      <caption className="pb-1 text-left text-xs font-semibold text-ink">
        Every assignment, ranked: most tasks started, then least total energy
        {r.ranking.length >= 6 ? " (the best six)" : ""}
      </caption>
      <thead>
        <tr className="text-xs text-faint">
          <th scope="col" className="py-1 pr-3 text-left font-normal">
            Rank
          </th>
          <th scope="col" className="py-1 pr-3 text-left font-normal">
            Assignment
          </th>
          <th scope="col" className="py-1 pr-3 text-right font-normal">
            Tasks started
          </th>
          <th scope="col" className="py-1 pr-3 text-right font-normal">
            Total energy
          </th>
          <th scope="col" className="py-1 pr-3 text-right font-normal">
            Total time
          </th>
          <th scope="col" className="py-1 text-left font-normal">
            <span className="sr-only">Committed</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {r.ranking.map((a, i) => {
          const chosen = committed && pairs(a.assignment) === pairs(r.assignment);
          return (
            <tr
              key={pairs(a.assignment) || "none"}
              data-chosen={chosen || undefined}
              className="border-t border-hair"
            >
              <td className="py-1 pr-3 tnum">{i + 1}</td>
              <td className="py-1 pr-3">{pairs(a.assignment) || "(none)"}</td>
              <td className="py-1 pr-3 text-right tnum">{a.tasks}</td>
              <td className="py-1 pr-3 text-right tnum">{j3(a.energy_J)}</td>
              <td className="py-1 pr-3 text-right tnum">{seconds(a.time_s)}</td>
              <td className="py-1 text-xs font-medium text-ink">{chosen ? "committed" : ""}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function BidsView() {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const focus = useMission((s) => s.task);
  const select = useMission((s) => s.select);
  const mode = useMission((s) => s.mode);
  const auto = useDefaultRound();
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => {
    void focus;
    setPicked(null);
  }, [focus]);
  const round = picked ?? auto;
  const r = run.view.rounds.find((x) => x.round === round);

  if (!r)
    return (
      <p className="grid h-full place-items-center px-8 text-center text-sm text-muted">
        No bids: the run ended before bidding.
      </p>
    );

  const tasks = [...new Set([...r.bids.map((b) => b.task), ...Object.keys(r.assignment)])].sort(byTask);
  const committed = !!r.commit && reached(r.commit.seq, d, run.legacy);
  const lowest: Record<string, number> = {};
  for (const t of tasks) {
    const es = r.bids
      .filter((b) => b.task === t && b.feasible && b.energy_J != null)
      .map((b) => b.energy_J as number);
    if (es.length > 1) lowest[t] = Math.min(...es);
  }
  const allIn = r.bids.every((b) => reached(b.seq, d, run.legacy));

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-hair px-5 text-xs text-muted">
        <span>Predicted by each robot's own model, uncalibrated</span>
        <span className="ml-auto">
          <RoundPicker round={round} onPick={setPicked} />
        </span>
      </div>
      <ViewBody label={`Bids, round ${round}`} className="px-5 py-4">
        <table aria-label={`Bids in round ${round}`} className="w-full table-fixed border-collapse text-sm">
          <colgroup>
            <col className="w-[150px]" />
            {tasks.map((t) => (
              <col key={t} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="pb-2 text-left text-xs font-normal text-faint">
                Robot
              </th>
              {tasks.map((t) => {
                const task = run.task(t);
                const on = focus === t;
                return (
                  <th key={t} scope="col" className="min-w-0 px-1 pb-2 text-left font-normal">
                    <button
                      type="button"
                      aria-pressed={on}
                      data-linked={on || undefined}
                      onClick={() => select(on ? undefined : t)}
                      title={task?.title}
                      className={cn(
                        "block w-full truncate rounded px-1.5 py-0.5 text-left hover:bg-raised",
                        on ? "bg-raised font-semibold text-ink" : "text-muted",
                      )}
                    >
                      <span className="text-ink">{t}</span> {task ? run.objectLabel(task.object) : null}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {run.view.team.map((robot) => {
              const idle = r.participants.includes(robot.id);
              return (
                <tr key={robot.id}>
                  <th scope="row" className="border-t border-hair py-2 text-left font-normal">
                    <span className="flex flex-col justify-center">
                      <Who id={robot.id} size={10} />
                      {robot.payload_kg != null ? (
                        <span className="text-xs text-faint">carries {kg(robot.payload_kg)}</span>
                      ) : null}
                    </span>
                  </th>
                  {tasks.map((t) => {
                    const bid = r.bids.find((b) => b.robot === robot.id && b.task === t);
                    const ahead = !!bid && !reached(bid.seq, d, run.legacy);
                    const won = committed && r.assignment[t] === robot.id;
                    const linked = focus === t;
                    const n = robot.n;
                    return (
                      <td
                        key={t}
                        data-linked={linked || undefined}
                        data-cell={`${robot.id}-${t}`}
                        className={cn("border-t border-hair p-1", linked && "bg-raised")}
                      >
                        <div
                          className={cn(
                            "relative flex h-full min-h-[52px] flex-col justify-center rounded-md px-2.5 py-1.5",
                            ahead && "border border-dashed border-rule",
                          )}
                          style={
                            won
                              ? {
                                  boxShadow: `inset 0 0 0 2px ${robotColor(n)}`,
                                  background: `color-mix(in oklch, ${robotColor(n)} 10%, transparent)`,
                                }
                              : undefined
                          }
                        >
                          {!bid ? (
                            <span className="text-xs text-muted">
                              {idle ? "No bid recorded" : "Not idle this round, so no bid"}
                            </span>
                          ) : ahead ? (
                            <span className="text-xs text-muted">
                              Bid ahead, at {seconds(run.log.timeOf(bid.seq ?? 0))}
                            </span>
                          ) : bid.feasible && bid.energy_J != null ? (
                            <>
                              <span className="flex items-baseline gap-2">
                                <span className="font-semibold tnum">
                                  {mode === "expert" ? j3(bid.energy_J) : joules(bid.energy_J)}
                                </span>
                                {allIn && lowest[t] === bid.energy_J ? (
                                  <span className="text-xs text-muted">lowest</span>
                                ) : null}
                              </span>
                              <span className="text-xs text-muted tnum">
                                {bid.time_s != null ? seconds(bid.time_s) : "time not recorded"}
                              </span>
                              {mode === "expert" && bid.cost ? (
                                <span className="text-xs text-muted tnum" title={formula(bid.cost)}>
                                  drive {m2(bid.cost.drive_m)} · carry {m2(bid.cost.carry_m)}
                                </span>
                              ) : null}
                            </>
                          ) : (
                            <>
                              <span className="text-xs font-medium text-ink">Cannot bid</span>
                              <span className="text-xs text-muted">
                                {mode === "expert"
                                  ? (bid.reason ?? bid.plain_reason)
                                  : (bid.plain_reason ?? bid.reason)}
                              </span>
                            </>
                          )}
                          {won ? (
                            // the word in ink: on the winner's tinted cell a robot hue can fall below 4.5:1
                            <span className="absolute top-1.5 right-2 flex items-center gap-1 text-xs font-medium text-ink">
                              <RobotShape n={n} size={8} />
                              awarded
                            </span>
                          ) : null}
                          {mode === "expert" && bid && !ahead ? (
                            <Ref seq={bid.seq} className="absolute right-1 bottom-1" />
                          ) : null}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        {mode === "expert" && allIn ? <Arithmetic bids={r.bids} /> : null}
        {mode === "expert" && allIn ? <Ranking round={r} committed={committed} /> : null}
        {committed && !r.award_matches_top ? (
          <p className="mt-4 max-w-[68ch] rounded-md border border-fail px-2 py-1 text-sm text-ink">
            The committed award ({pairs(r.assignment)}) is not the robots' top-ranked plan
            {r.ranking?.[0] ? ` (${pairs(r.ranking[0].assignment)})` : ""}.
          </p>
        ) : null}
        <p className="mt-4 max-w-[68ch] text-sm text-muted">
          {committed ? (
            <>
              <span className="font-medium text-ink">Round {round}: </span>
              {r.why}
            </>
          ) : r.commit?.t != null ? (
            `The award is decided when round ${round} commits, at ${seconds(r.commit.t)}.`
          ) : (
            `Round ${round} never committed.`
          )}
        </p>
        {committed && r.commit ? (
          <p className="mt-1 text-xs text-faint">
            Every robot ranks the whole-round assignments the same way and signs the same pick.{" "}
            <Ref seq={r.commit.seq} />
          </p>
        ) : null}
      </ViewBody>
    </div>
  );
}

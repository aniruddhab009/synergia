import { useEffect, useState } from "react";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { joules, seconds } from "@/lib/format";
import { assignmentPairs, reached } from "@/replay/run";
import { Ref, Who } from "./bits";
import { RoundPicker, useDefaultRound, ViewBody } from "./StageBar";
import { useMission, useRun } from "./store";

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
                            <span
                              className="absolute top-1.5 right-2 flex items-center gap-1 text-xs font-medium"
                              style={{ color: robotColor(n) }}
                            >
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

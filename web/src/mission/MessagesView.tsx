import { type ReactNode, useEffect, useMemo, useState } from "react";
import { RobotShape, robotColor, SHAPES } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { joules, seconds } from "@/lib/format";
import { useStroke } from "@/lib/present";
import { assignmentPairs, type Message } from "@/replay/run";
import { Ref } from "./bits";
import { RoundPicker, useDefaultRound, ViewBody } from "./StageBar";
import { useMission, useRun } from "./store";

// A sequence chart per round (plan §7.5): one lifeline per robot, each signed message a row in log order,
// REQUEST → BID_SET → ENDORSE → COMMIT, then STATUS as tasks finish. Every message is broadcast, so its line
// runs from the sender to every other robot. Messages that share a time carry a count. Rows past the cursor
// are drawn as ahead and say only who sends what, never the contents (no future leaks).

const ROW = 30;
const GUTTER = 128;

type Row =
  | { kind: "message"; m: Message }
  | { kind: "commit"; seq: number | null; t: number | null; round: number };

const num = (v: unknown) => (typeof v === "number" ? v : null);
const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

/** "t1 → R2, t2 → R3" for each committed award's hash: what an ENDORSE agrees to. */
type Plans = ReadonlyMap<string, string>;

function summary(m: Message, plans: Plans): ReactNode {
  const b = m.body;
  switch (m.type) {
    case "REQUEST":
      return `Round ${m.round} opens: ${list(b.participants).join(", ")} idle, ${list(b.ready).join(", ")} ready`;
    case "BID_SET": {
      const bids = (Array.isArray(b.bids) ? b.bids : []) as Record<string, unknown>[];
      return bids
        .map((x) => {
          const e = num(x.energy_mJ);
          const t = num(x.time_ms);
          return x.feasible && e != null
            ? `${x.task} ${joules(e / 1000)}${t != null ? `, ${seconds(t / 1000)}` : ""}`
            : `${x.task} cannot`;
        })
        .join("  ·  ");
    }
    case "ENDORSE": {
      const h = String(b.award_hash ?? "");
      const plan = plans.get(h);
      return (
        <>
          Endorses {plan ? `${plan} ` : null}
          <span className="text-muted">
            ({plan ? "award " : ""}
            <span className="font-mono text-xs">{`${h.slice(0, 4)} ${h.slice(4, 8)}`}</span>)
          </span>
        </>
      );
    }
    case "STATUS":
      return `${b.task} ${b.state}${b.reason ? `: ${b.reason}` : ""}`;
    default:
      return m.type;
  }
}

/** Does this message concern the task? */
function mentions(m: Message, task: string): boolean {
  const b = m.body;
  if (m.type === "REQUEST") return list(b.ready).includes(task);
  if (m.type === "BID_SET") return ((b.bids ?? []) as { task?: string }[]).some((x) => x.task === task);
  if (m.type === "STATUS") return b.task === task;
  return false;
}

export function MessagesView({ width }: { width: number }) {
  const k = useStroke();
  const run = useRun();
  const d = useMission((s) => s.derived);
  const focus = useMission((s) => s.task);
  const plans = useMemo<Plans>(
    () =>
      new Map(
        run.view.rounds.flatMap((r) =>
          r.commit?.award_hash
            ? [
                [
                  r.commit.award_hash,
                  assignmentPairs(r.assignment ?? {})
                    .map(([t, x]) => `${t} → ${x}`)
                    .join(", "),
                ],
              ]
            : [],
        ),
      ),
    [run],
  );
  const seekSeq = useMission((s) => s.seekSeq);
  const pause = useMission((s) => s.pause);
  const auto = useDefaultRound();
  const [picked, setPicked] = useState<number | null>(null);
  // a new selection shows its own round
  useEffect(() => {
    void focus;
    setPicked(null);
  }, [focus]);
  const round = picked ?? auto;
  const all = run.messages();

  if (!all.length)
    return (
      <p className="grid h-full place-items-center px-8 text-center text-sm text-muted">
        {run.legacy
          ? "This recording (v0.5) kept no messages: the bids are in the Bids view."
          : "No messages were exchanged: the run ended before bidding."}
      </p>
    );

  const team = run.view.team.map((r) => r.id);
  const r = run.view.rounds.find((x) => x.round === round);
  const rows: Row[] = all.filter((m) => m.round === round).map((m) => ({ kind: "message", m }));
  if (r?.commit) {
    const at = rows.findIndex((x) => x.kind === "message" && (x.m.seq ?? 0) > (r.commit?.seq ?? 0));
    const c: Row = { kind: "commit", seq: r.commit.seq, t: r.commit.t, round };
    if (at < 0) rows.push(c);
    else rows.splice(at, 0, c);
  }
  const seqOf = (x: Row) => (x.kind === "message" ? x.m.seq : x.seq);
  const tOf = (x: Row) => (x.kind === "message" ? x.m.t : x.t);
  const ahead = (x: Row) => !run.legacy && (seqOf(x) ?? 0) > d.seq;
  const seen = rows.filter((x) => x.kind === "message" && !ahead(x)).length;
  const messages = rows.filter((x) => x.kind === "message").length;

  const lanes = Math.min(380, Math.max(220, Math.round((width - GUTTER) * 0.42)));
  const xs = (i: number) => (team.length < 2 ? lanes / 2 : 22 + (i * (lanes - 44)) / (team.length - 1));
  const laneOf = (id: string) => Math.max(0, team.indexOf(id));
  const lifelines = team.map((id, i) => (
    <line key={id} x1={xs(i)} x2={xs(i)} y1={0} y2={ROW} stroke="var(--line-rule)" />
  ));

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-hair px-5 text-xs text-muted">
        <span>
          {seen === messages ? `${messages} messages` : `${seen} of ${messages} messages so far`} in round{" "}
          {round}, each signed and sent to every robot
        </span>
        <span className="ml-auto">
          <RoundPicker round={round} onPick={setPicked} />
        </span>
      </div>
      <ViewBody label={`Messages, round ${round}`} className="px-5 pb-4">
        {/* the robots, one lifeline each */}
        <div className="sticky top-0 z-[1] flex bg-page pt-3 pb-1">
          <span className="text-xs text-faint" style={{ width: GUTTER }}>
            Time
          </span>
          <div className="relative h-5 shrink-0" style={{ width: lanes }}>
            {team.map((id, i) => (
              <span
                key={id}
                className="absolute flex -translate-x-1/2 items-center gap-1 text-xs font-semibold"
                style={{ left: xs(i), color: robotColor(run.n(id)) }}
              >
                <RobotShape n={run.n(id)} size={9} />
                {id}
              </span>
            ))}
          </div>
        </div>
        <ol aria-label={`Messages in round ${round}`}>
          {rows.map((x, i) => {
            const seq = seqOf(x);
            const t = tOf(x);
            const prev = rows[i - 1];
            const first = !prev || tOf(prev) !== t;
            const same = rows.filter((y) => tOf(y) === t && y.kind === "message").length;
            const later = ahead(x);
            const linked =
              !!focus &&
              (x.kind === "message" ? mentions(x.m, focus) : !!r && r.assignment[focus] !== undefined);
            const go = () => {
              if (seq == null) return;
              pause();
              seekSeq(seq);
            };
            if (x.kind === "commit") {
              return (
                <li
                  key={`commit-${x.round}`}
                  data-ahead={later || undefined}
                  data-linked={linked || undefined}
                  className={cn("flex items-center text-sm", linked && "bg-raised")}
                  style={{ minHeight: ROW + 6 }}
                >
                  <span className="text-xs text-faint tnum" style={{ width: GUTTER }}>
                    {first && t != null ? seconds(t) : null}
                  </span>
                  <svg aria-hidden="true" width={lanes} height={ROW + 6} className="shrink-0">
                    {team.map((id, j) => (
                      <line key={id} x1={xs(j)} x2={xs(j)} y1={0} y2={ROW + 6} stroke="var(--line-rule)" />
                    ))}
                    <rect
                      x={xs(0) - 8}
                      y={7}
                      width={xs(team.length - 1) - xs(0) + 16}
                      height={ROW - 8}
                      rx={4}
                      fill={later ? "none" : "color-mix(in oklch, var(--ink) 9%, transparent)"}
                      stroke="var(--ink)"
                      strokeOpacity={later ? 0.35 : 0.7}
                      strokeDasharray={later ? "4 3" : undefined}
                    />
                  </svg>
                  <span className="flex min-w-0 flex-1 items-center gap-2 pl-4">
                    <button
                      type="button"
                      onClick={go}
                      disabled={seq == null || run.legacy}
                      className="font-semibold tracking-[0.04em] text-ink underline decoration-rule underline-offset-2 enabled:hover:decoration-ink"
                    >
                      COMMIT
                    </button>
                    <span className={cn("min-w-0 truncate", later ? "text-muted" : "text-ink")}>
                      {later
                        ? "ahead"
                        : `block ${r?.commit?.index ?? "?"}: ${assignmentPairs(r?.assignment ?? {})
                            .map(([a, b]) => `${a} → ${b}`)
                            .join(", ")}, signed by ${r?.commit?.same} of ${r?.commit?.of}`}
                    </span>
                    <Ref seq={seq} className="ml-auto" />
                  </span>
                </li>
              );
            }
            const m = x.m;
            const from = laneOf(m.sender);
            const n = run.n(m.sender);
            const color = robotColor(n);
            const lo = xs(0);
            const hi = xs(team.length - 1);
            return (
              <li
                key={m.seq}
                data-ahead={later || undefined}
                data-linked={linked || undefined}
                data-message={m.type}
                className={cn("flex items-center text-sm", linked && "bg-raised")}
                style={{ minHeight: ROW }}
              >
                <span className="flex items-center gap-1.5 text-xs text-faint tnum" style={{ width: GUTTER }}>
                  {first ? seconds(m.t) : null}
                  {first && same > 1 ? (
                    <span
                      title={`${same} messages at ${seconds(m.t)}`}
                      className="rounded-full border border-rule px-1.5 leading-4 text-muted"
                    >
                      ×{same}
                    </span>
                  ) : null}
                </span>
                <svg aria-hidden="true" width={lanes} height={ROW} className="shrink-0">
                  {lifelines}
                  <g opacity={later ? 0.4 : 1}>
                    <line
                      x1={lo}
                      x2={hi}
                      y1={ROW / 2}
                      y2={ROW / 2}
                      stroke={color}
                      strokeWidth={1.5 * k}
                      strokeDasharray={later ? "4 3" : undefined}
                    />
                    {team.map((id, j) =>
                      j === from ? null : (
                        <path
                          key={id}
                          d={
                            j > from
                              ? `M${xs(j) - 7} ${ROW / 2 - 4}L${xs(j)} ${ROW / 2}L${xs(j) - 7} ${ROW / 2 + 4}`
                              : `M${xs(j) + 7} ${ROW / 2 - 4}L${xs(j)} ${ROW / 2}L${xs(j) + 7} ${ROW / 2 + 4}`
                          }
                          fill="none"
                          stroke={color}
                          strokeWidth={1.5 * k}
                        />
                      ),
                    )}
                    <g transform={`translate(${xs(from) - 6} ${ROW / 2 - 6})`}>
                      <path d="M-2 6a8 8 0 1 0 16 0a8 8 0 1 0-16 0z" fill="var(--surface-page)" />
                      <path d={(SHAPES[n] ?? SHAPES[1])?.path} fill={color} />
                    </g>
                  </g>
                </svg>
                <span className="flex min-w-0 flex-1 items-center gap-2 pl-4">
                  <button
                    type="button"
                    onClick={go}
                    title={`Go to this message, ${seconds(m.t)}`}
                    className="w-[68px] shrink-0 text-left text-xs font-semibold tracking-[0.04em] text-ink underline decoration-rule underline-offset-2 hover:decoration-ink"
                  >
                    {m.type}
                  </button>
                  <span className={cn("min-w-0 truncate", later ? "text-muted" : "text-ink")}>
                    <span className="sr-only">{m.sender}: </span>
                    {later ? "ahead" : summary(m, plans)}
                  </span>
                  <Ref seq={m.seq} className="ml-auto" />
                </span>
              </li>
            );
          })}
        </ol>
        <HowTheyTalk />
      </ViewBody>
    </div>
  );
}

/** How a round works (Streamlit's "How do the robots communicate and decide?"): folded under the messages,
 *  open to anyone who wants the mechanism behind the lanes above. */
function HowTheyTalk() {
  return (
    <details data-how className="mt-5 max-w-[72ch] border-t border-hair pt-3 text-sm text-muted">
      <summary className="cursor-pointer text-ink">How the robots talk and decide</summary>
      <p className="mt-2">
        Each robot is its own agent, with its own signing key, its own copy of the task graph and its own
        ledger. No central computer hands out work: robots only broadcast signed messages that every robot
        hears. A round has four steps:
      </p>
      <ol className="mt-2 list-decimal space-y-1 pl-5">
        <li>
          <span className="font-medium text-ink">Request.</span> The idle robot with the lowest name says
          which robots are free and which tasks are ready.
        </li>
        <li>
          <span className="font-medium text-ink">Bid.</span> Every free robot checks each ready task against
          its own lift capacity and grippers. If it can do it, it predicts the energy and time from where it
          stands; if not, it says why.
        </li>
        <li>
          <span className="font-medium text-ink">Endorse.</span> With all the bids in, each robot works out
          the best assignment by itself and signs its fingerprint.
        </li>
        <li>
          <span className="font-medium text-ink">Commit.</span> When every robot signed the same fingerprint,
          each writes the award into its own ledger and the winners start. Different fingerprints would mean
          disagreement: nothing starts and the round is tried again.
        </li>
      </ol>
      <p className="mt-2">
        The best assignment starts the most tasks now, then uses the least predicted energy in total, then the
        least time, then robot-name order. It is an exact search over every combination, not first come, first
        served.
      </p>
    </details>
  );
}

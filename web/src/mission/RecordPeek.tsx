import { type ReactNode, useState } from "react";
import { seconds } from "@/lib/format";
import type { LogRecord } from "@/replay/log";
import { group4 } from "@/replay/run";
import { Kbd } from "./bits";
import { type Mode, useMission, useRun } from "./store";

export const PEEK_W = 380;

type Box = { l: number; t: number; r: number; b: number };

/** Where the peek may sit: inside the stage, never over a scene label or the HUD (12 px margin). Search
 *  right-aligned to the stage edge first, then left-aligned, taking the free top nearest the link (C8). */
export function placePeek({
  stage,
  link,
  height,
  avoid,
  top,
}: {
  stage: { w: number; h: number };
  link: { t: number };
  height: number;
  avoid: Box[];
  top: number;
}): Box {
  const M = 12;
  const hit = (b: Box) =>
    avoid.some((a) => !(b.r + M <= a.l || b.l - M >= a.r || b.b + M <= a.t || b.t - M >= a.b));
  const top0 = top + 12;
  const top1 = top + stage.h - height - 12;
  const want = Math.min(Math.max(link.t - 14, top0), top1);
  for (const left of [stage.w - PEEK_W - 14, 14])
    for (let d = 0; d <= stage.h; d += 4)
      for (const t of [want - d, want + d]) {
        if (t < top0 || t > top1) continue;
        const b = { l: left, t, r: left + PEEK_W, b: t + height };
        if (!hit(b)) return b;
      }
  return { l: stage.w - PEEK_W - 14, t: want, r: stage.w - 14, b: want + height };
}

const KIND_WORDS: Record<string, string> = {
  start: "Mission start",
  team: "The team",
  understood: "Instruction understood",
  plan: "Task graph",
  bidding: "Bidding opens",
  message: "Message",
  commit: "Ledger commit",
  event: "Task event",
  result: "Result",
  narration: "Narration",
};

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));
const short = (hex: string) => `${group4(hex).slice(0, 4).join(" ")} …`;

/** The record's fields that say what it is, in plain rows; the rest stays in the file. */
function fields(r: LogRecord, mode: Mode): [string, ReactNode][] {
  const d = r.data;
  const mono = (v: string) => <span className="font-mono">{v}</span>;
  switch (r.kind) {
    case "commit": {
      const hash = str(d.hash);
      const h = group4(hash);
      const endorse = (d.block as Record<string, unknown> | undefined)?.endorsements as
        | Record<string, unknown>
        | undefined;
      return [
        ["Block", str(d.index)],
        ["Round", str(d.round)],
        ["Hash", mono(mode === "expert" ? h.join(" ") : `${h.slice(0, 4).join(" ")} … ${h.at(-1) ?? ""}`)],
        ["Previous", mono(/^0+$/.test(str(d.prev)) ? "genesis" : short(str(d.prev)))],
        [
          "Award hash",
          mono(short(str((d.block as Record<string, unknown> | undefined)?.award_hash ?? d.award_hash))),
        ],
        [
          "Award",
          Object.entries((d.award ?? {}) as Record<string, string>)
            .map(([t, r]) => `${t} ${r}`)
            .join(", "),
        ],
        ["Signers", Object.keys(endorse ?? {}).join(", ") || str(d.participants)],
      ];
    }
    case "message": {
      const body = (d.body ?? {}) as Record<string, unknown>;
      return [
        ["Type", str(d.type)],
        ["From", str(d.sender)],
        ["Round", str(d.round)],
        ...Object.entries(body)
          .slice(0, 4)
          .map(
            ([k, v]) =>
              [
                k,
                <span key={k} className="font-mono">
                  {str(v).slice(0, 160)}
                </span>,
              ] as [string, ReactNode],
          ),
        ["Signature", mono(short(str(d.sig)))],
      ];
    }
    case "event":
      return [
        ["Task", str(d.task)],
        ["Robot", str(d.robot)],
        ["Event", str(d.event)],
        ...(d.reason ? ([["Reason", str(d.reason)]] as [string, ReactNode][]) : []),
      ];
    case "result":
      return [
        ["Status", str(d.status)],
        ["Cause", str(d.cause)],
        ["Message", str(d.message)],
      ];
    case "narration":
      return [["Line", str(d.line)]];
    default:
      return Object.entries(d)
        .slice(0, 6)
        .map(([k, v]) => [
          k,
          <span key={k} className="font-mono">
            {str(v).slice(0, 160)}
          </span>,
        ]);
  }
}

/** A record, opened in place beside the inspector (the record peek, §7.6). */
export function RecordPeek({ seq }: { seq: number }) {
  const run = useRun();
  const mode = useMission((s) => s.mode);
  const openRecord = useMission((s) => s.openRecord);
  const r = run.record(seq);
  const [copied, setCopied] = useState(false);
  if (!r) return null;
  const btn = "rounded px-1 hover:text-ink disabled:opacity-40";
  const copyText = r.kind === "commit" ? str(r.data.hash) : JSON.stringify(r);
  const title =
    r.kind === "message" ? `${str(r.data.type)} from ${str(r.data.sender)}` : (KIND_WORDS[r.kind] ?? r.kind);
  return (
    <>
      <header className="flex items-baseline gap-2">
        <b className="font-semibold">Record {r.seq}</b>
        <span className="truncate text-faint">
          {title}, at {seconds(r.t)}
        </span>
      </header>
      <dl className="mt-2.5 grid grid-cols-[92px_1fr] gap-x-2.5 gap-y-[5px]">
        {fields(r, mode).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-xs text-faint">{k}</dt>
            <dd className="overflow-hidden text-xs text-ellipsis whitespace-nowrap text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <footer className="mt-3 flex items-center gap-3.5 border-t border-rule pt-2.5 text-xs text-muted">
        <button
          type="button"
          className={btn}
          disabled={seq <= 1}
          onClick={() => openRecord(seq - 1)}
          aria-label={`Previous record, ${seq - 1}`}
        >
          ‹ #{seq - 1}
        </button>
        <button
          type="button"
          className={btn}
          disabled={seq >= run.log.lastSeq}
          onClick={() => openRecord(seq + 1)}
          aria-label={`Next record, ${seq + 1}`}
        >
          #{seq + 1} ›
        </button>
        <button
          type="button"
          className={`${btn} ml-auto`}
          onClick={() => {
            void navigator.clipboard?.writeText(copyText).catch(() => undefined);
            setCopied(true);
          }}
        >
          <span aria-live="polite">
            {copied ? "Copied" : r.kind === "commit" ? "Copy hash" : "Copy record"}
          </span>
        </button>
        <button
          type="button"
          onClick={() => openRecord(undefined)}
          aria-label="Esc, close the record"
          className="rounded"
        >
          <Kbd>Esc</Kbd>
        </button>
      </footer>
    </>
  );
}

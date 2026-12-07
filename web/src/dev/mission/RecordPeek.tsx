import { useState } from "react";
import { seconds } from "@/lib/format";
import { data, group4, type Round } from "../data";
import type { Mode } from "./AppBar";
import { Kbd } from "./bits";

export const PEEK_W = 380;

/** Where the peek may sit: inside the stage, never over a scene label or the HUD (12 px margin). Search
 *  right-aligned to the stage edge first, then left-aligned, taking the free top nearest the link. */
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
  avoid: { l: number; t: number; r: number; b: number }[];
  top: number;
}) {
  const M = 12;
  const hit = (b: { l: number; t: number; r: number; b: number }) =>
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

/** The commit record, opened in place beside the inspector (record peek). */
export function RecordPeek({ round, mode, onClose }: { round: Round; mode: Mode; onClose: () => void }) {
  const c = round.commit;
  const h = group4(c.hash);
  const [copied, setCopied] = useState(false);
  const signers = round.participants.map((id) => `${id} #${c.endorse_seqs[id]}`).join(", ");
  const short = (hex: string) => `${group4(hex).slice(0, 4).join(" ")} …`;
  const dd = "overflow-hidden font-mono text-xs text-ellipsis whitespace-nowrap text-ink";
  const btn = "rounded px-1 hover:text-ink";
  return (
    <>
      <header className="flex items-baseline gap-2">
        <b className="font-semibold">Record {c.seq}</b>
        <span className="text-faint">
          Ledger commit, round {round.round}, at {seconds(round.t)}
        </span>
      </header>
      <dl className="mt-2.5 grid grid-cols-[92px_1fr] gap-x-2.5 gap-y-[5px]">
        <dt className="text-xs text-faint">Block</dt>
        <dd className={dd}>{c.index}</dd>
        <dt className="text-xs text-faint">Hash</dt>
        <dd className={mode === "expert" ? "font-mono text-xs text-ink" : dd}>
          {mode === "expert" ? h.join(" ") : `${h.slice(0, 4).join(" ")} … ${h.at(-1)}`}
        </dd>
        <dt className="text-xs text-faint">Previous</dt>
        <dd className={dd}>{/^0+$/.test(c.prev) ? "genesis" : short(c.prev)}</dd>
        <dt className="text-xs text-faint">Award hash</dt>
        <dd className={dd}>{short(c.award_hash)}</dd>
        <dt className="text-xs text-faint">Bids digest</dt>
        <dd className={dd}>{short(c.bids_digest)}</dd>
        <dt className="text-xs text-faint">Signers</dt>
        <dd className={dd}>{signers}</dd>
      </dl>
      <footer className="mt-3 flex items-center gap-3.5 border-t border-rule pt-2.5 text-xs text-muted">
        <button type="button" className={btn} aria-label={`Previous record, ${c.seq - 1}`}>
          ‹ #{c.seq - 1}
        </button>
        <button type="button" className={btn} aria-label={`Next record, ${c.seq + 1}`}>
          #{c.seq + 1} ›
        </button>
        <button
          type="button"
          className={`${btn} ml-auto`}
          onClick={() => {
            void navigator.clipboard?.writeText(c.hash).catch(() => undefined);
            setCopied(true);
          }}
        >
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
        <a href={`?seq=${c.seq}`} onClick={(e) => e.preventDefault()} className={btn}>
          Open in records
        </a>
        <button type="button" onClick={onClose} aria-label="Esc, close the record" className="rounded">
          <Kbd>Esc</Kbd>
        </button>
      </footer>
    </>
  );
}

export const commitRound = (seq: number) => data.rounds.find((r) => r.commit.seq === seq);

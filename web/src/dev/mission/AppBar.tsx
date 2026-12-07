import { CircleCheck, History, ShieldCheck } from "lucide-react";
import { data } from "../data";

/** Where you are, what was asked, and how it ended. Labelled fields, no status-chip row. */
export function AppBar() {
  const s = data.source;
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-rule bg-panel px-4 text-sm">
      <span className="font-semibold">Synergia</span>
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-muted">
        <span aria-hidden="true" className="text-faint">
          /
        </span>
        <a href="/runs" onClick={(e) => e.preventDefault()} className="hover:text-ink">
          Runs
        </a>
        <span aria-hidden="true" className="text-faint">
          /
        </span>
        <span aria-current="page" className="font-medium text-ink">
          {s.fixture}
        </span>
      </nav>
      <span className="inline-flex h-6 items-center gap-1 rounded-full border border-rule px-2 text-xs text-muted">
        <History size={12} aria-hidden="true" />
        Replay
      </span>
      <p className="mx-3 min-w-0 flex-1 truncate text-muted" title={s.text}>
        <span className="text-faint">Instruction </span>
        <q className="text-ink">{s.text}</q>
      </p>
      <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-ok">
        <CircleCheck size={16} aria-hidden="true" />
        Goal reached
      </span>
      <span aria-hidden="true" className="h-4 w-px bg-rule" />
      <span className="inline-flex shrink-0 items-center gap-1.5 text-muted">
        <ShieldCheck size={16} aria-hidden="true" />
        Ledger verified
      </span>
    </header>
  );
}

const STAGES = [
  "Set-up",
  "Instruction",
  "Understanding",
  "Decomposition",
  "Bidding",
  "Allocation",
  "Execution",
  "Check",
] as const;

/** The eight pipeline stages as tabs. The run is complete, so every stage can be opened. */
export function StageTabs({ active }: { active: (typeof STAGES)[number] }) {
  return (
    <nav
      aria-label="Pipeline stages"
      className="flex h-9 shrink-0 items-end gap-6 border-b border-rule bg-panel px-4"
    >
      {STAGES.map((name) => {
        const on = name === active;
        return (
          <a
            key={name}
            href={`#${name.toLowerCase()}`}
            onClick={(e) => e.preventDefault()}
            aria-current={on ? "page" : undefined}
            className={
              on
                ? "-mb-px border-b-2 border-ink pb-2 text-sm font-medium text-ink"
                : "-mb-px border-b-2 border-transparent pb-2 text-sm text-muted hover:text-ink"
            }
          >
            {name}
          </a>
        );
      })}
    </nav>
  );
}

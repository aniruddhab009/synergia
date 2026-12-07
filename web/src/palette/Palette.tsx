import { Command } from "cmdk";
import { ArrowLeft, Search } from "lucide-react";
import { useState } from "react";
import { OutcomeMark } from "@/components/OutcomeMark";
import { seconds } from "@/lib/format";
import { useRuns } from "@/replay/load";
import { navigate } from "@/router";
import { type Command as Cmd, setPaletteOpen, useCommandList } from "./commands";
import { rank } from "./rank";

// The ⌘K palette (plan §5.5, cmdk 1.1): "Open run…" and every command the screen registers (views, stages,
// tasks, rounds, page switches), found by typing. Enter runs the highlighted row; Esc closes; Backspace in an
// empty field goes back from the runs list. Styled with the app's tokens in the manner of shadcn's Command.
// Browsing, the rows are grouped; typing, they are one list, best match first, each saying its group. (cmdk
// 1.1.1 sorts the rows inside a group but never moves the groups themselves, so a grouped list would keep a weak
// match in an early group above the best one.)

const row =
  "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-muted aria-selected:bg-raised aria-selected:text-ink data-[disabled=true]:opacity-50";
const heading =
  "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-faint";

const slug = (g: string) => g.toLowerCase().replace(/\s+/g, "-");

const ORDER = ["Go to", "Stage view", "Pipeline stage", "Tasks", "Rounds", "Actions", "Pages", "Settings"];

export default function Palette({ open }: { open: boolean }) {
  const commands = useCommandList();
  const [page, setPage] = useState<"home" | "runs">("home");
  const [search, setSearch] = useState("");
  const runs = useRuns();
  const close = () => {
    setPaletteOpen(false);
    setPage("home");
    setSearch("");
  };
  const run = (c: Pick<Cmd, "run">) => {
    close();
    c.run();
  };
  const groups = new Map<string, Cmd[]>();
  for (const c of commands) groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  const ordered = [...groups.entries()].sort(
    ([a], [b]) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99),
  );
  const current = decodeURIComponent(/^\/runs\/([^/]+)/.exec(window.location.pathname)?.[1] ?? "");

  const runRows = (runs.data ?? []).map((r) => (
    <Command.Item
      key={r.id}
      value={`run ${r.id}`}
      keywords={[r.text ?? "", r.workspace_title ?? "", r.outcome.title]}
      onSelect={() => run({ run: () => navigate(`/runs/${encodeURIComponent(r.id)}`) })}
      className={row}
    >
      <span className="font-medium text-ink">{r.id}</span>
      {r.id === current ? <span className="text-xs text-faint">open now</span> : null}
      <span className="min-w-0 flex-1 truncate text-xs text-faint">{r.text}</span>
      <OutcomeMark kind={r.outcome.kind} title={r.outcome.title} size={13} className="text-xs" />
      <span className="w-12 text-right text-xs text-faint tnum">
        {r.duration_s != null ? seconds(r.duration_s) : ""}
      </span>
    </Command.Item>
  ));

  const openRun = (
    <Command.Item
      key="open-run"
      value="open run"
      keywords={["runs", "replay", "go to"]}
      onSelect={() => {
        setPage("runs");
        setSearch("");
      }}
      className={row}
    >
      <span className="text-ink">Open run…</span>
      <span className="flex-1 text-xs text-faint">{runs.data ? `${runs.data.length} recorded` : ""}</span>
    </Command.Item>
  );
  const item = (c: Cmd, tagged: boolean) => (
    <Command.Item
      key={c.id}
      value={`${c.group} ${c.label}`}
      keywords={c.keywords}
      onSelect={() => run(c)}
      className={row}
    >
      <span className="text-ink">{c.label}</span>
      {c.hint ? (
        <span className="min-w-0 flex-1 truncate text-xs text-faint">{c.hint}</span>
      ) : (
        <span className="flex-1" />
      )}
      {tagged ? <span className="shrink-0 text-2xs text-faint">{c.group}</span> : null}
      {c.shortcut ? (
        <kbd className="rounded border border-rule px-1.5 text-2xs text-faint">{c.shortcut}</kbd>
      ) : null}
    </Command.Item>
  );

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(o) => (o ? setPaletteOpen(true) : close())}
      label="Search and commands"
      loop
      filter={rank}
      overlayClassName="fixed inset-0 z-40 bg-black/50"
      contentClassName="fixed top-[14vh] left-1/2 z-50 w-[640px] max-w-[94vw] -translate-x-1/2 overflow-hidden rounded-[10px] border border-rule bg-panel text-ink shadow-2xl"
      onKeyDown={(e) => {
        if (page === "runs" && e.key === "Backspace" && !search) {
          e.preventDefault();
          setPage("home");
        }
      }}
    >
      <div className="flex items-center gap-2 border-b border-hair px-3">
        {page === "runs" ? (
          <button
            type="button"
            aria-label="Back to all commands"
            onClick={() => {
              setPage("home");
              setSearch("");
            }}
            className="grid size-6 place-items-center rounded text-muted hover:bg-raised hover:text-ink"
          >
            <ArrowLeft size={14} aria-hidden="true" />
          </button>
        ) : (
          <Search size={15} aria-hidden="true" className="text-faint" />
        )}
        <Command.Input
          value={search}
          onValueChange={setSearch}
          placeholder={
            page === "runs"
              ? "Open run… (type an ID, an instruction or an outcome)"
              : "Type a command, a run, a task…"
          }
          className="h-11 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-faint"
        />
        <kbd className="rounded border border-rule px-1.5 text-2xs text-faint">Esc</kbd>
      </div>
      <Command.List className="max-h-[min(60vh,440px)] overflow-y-auto p-1.5">
        <Command.Empty className="px-3 py-6 text-center text-sm text-muted">
          Nothing matches “{search}”.
        </Command.Empty>
        {runs.isPending && page === "runs" ? (
          <Command.Loading>
            <p className="px-3 py-3 text-sm text-faint">Listing the runs…</p>
          </Command.Loading>
        ) : null}
        {page === "runs" ? (
          <Command.Group heading="Recorded runs" value="recorded-runs" className={heading}>
            {runRows}
          </Command.Group>
        ) : (
          <>
            {search.trim() ? null : (
              <Command.Group heading="Go to" value="go-to" className={heading}>
                {openRun}
              </Command.Group>
            )}
            {search.trim()
              ? [openRun, ...commands.map((c) => item(c, true)), ...runRows]
              : ordered.map(([g, list]) => (
                  <Command.Group key={g} heading={g} value={slug(g)} className={heading}>
                    {list.map((c) => item(c, false))}
                  </Command.Group>
                ))}
          </>
        )}
      </Command.List>
      <p className="flex gap-4 border-t border-hair px-3 py-1.5 text-2xs text-faint">
        <span>↑ ↓ to move</span>
        <span>Enter to choose</span>
        {page === "runs" ? <span>Backspace to go back</span> : null}
        <span>Esc to close</span>
      </p>
    </Command.Dialog>
  );
}

import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { OutcomeMark, recordingNote } from "@/components/OutcomeMark";
import { cn } from "@/lib/cn";
import { seconds } from "@/lib/format";
import { useRuns } from "@/replay/load";
import { linkClick } from "@/router";

/** The runs, from inside a mission (plan §6.4): a drawer from the left with every recorded run, newest first,
 *  its outcome and instruction, filtered by typing. Choosing one opens it; the current one is marked. */
export function RunsDrawer({ current, onClose }: { current?: string; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const runs = useRuns();
  const [q, setQ] = useState("");
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (runs.data ?? []).filter((r) => {
      const hay = `${r.id} ${r.text ?? ""} ${r.workspace_title ?? ""} ${r.outcome.title}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [runs.data, q]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the backdrop click is the pointer twin of Esc, which the dialog handles natively
    <dialog
      ref={ref}
      aria-labelledby="runs-drawer-title"
      onClose={onClose}
      onCancel={onClose}
      // a click on the backdrop (the dialog element itself, outside its panel) closes it
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="m-0 h-full max-h-none w-[420px] max-w-[92vw] border-r border-rule bg-panel p-0 text-ink shadow-2xl backdrop:bg-black/40"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-3 border-b border-hair px-4 py-3">
          <h2 id="runs-drawer-title" className="text-md font-semibold">
            Recorded runs
          </h2>
          <span className="text-xs text-faint tnum">
            {runs.data ? `${shown.length} of ${runs.data.length}` : ""}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="ml-auto grid size-7 place-items-center rounded-md text-muted hover:bg-raised hover:text-ink"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <label className="border-b border-hair px-4 py-2.5">
          <span className="sr-only">Filter the runs</span>
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter by ID, instruction or outcome"
            className="h-8 w-full rounded-md border border-rule bg-page px-2.5 text-sm text-ink placeholder:text-faint"
          />
        </label>
        <nav aria-label="Recorded runs" className="min-h-0 flex-1 overflow-y-auto">
          {runs.error ? (
            <p className="px-4 py-6 text-sm text-muted">The runs could not be listed: {runs.error.message}</p>
          ) : runs.isPending ? (
            <p className="px-4 py-6 text-sm text-faint">Listing the runs…</p>
          ) : shown.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted">No run matches “{q}”.</p>
          ) : (
            <ul>
              {shown.map((r) => {
                const on = r.id === current;
                const note = recordingNote(r.recording.state);
                return (
                  <li key={r.id} className="border-b border-hair">
                    <a
                      href={`/runs/${encodeURIComponent(r.id)}`}
                      aria-current={on ? "page" : undefined}
                      onClick={(e) => {
                        linkClick(e);
                        if (e.defaultPrevented) onClose();
                      }}
                      className={cn(
                        "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 px-4 py-2.5 hover:bg-raised",
                        on && "bg-raised",
                      )}
                    >
                      <span className={cn("truncate text-sm", on ? "font-semibold" : "font-medium")}>
                        {r.id}
                        {on ? <span className="ml-2 text-xs font-normal text-faint">open now</span> : null}
                      </span>
                      <span className="text-right text-xs text-faint tnum">
                        {r.duration_s != null ? seconds(r.duration_s) : "—"}
                      </span>
                      <span className="truncate text-xs text-muted" title={r.text ?? undefined}>
                        {r.text || "no instruction recorded"}
                      </span>
                      <span className="text-right text-xs">
                        <OutcomeMark kind={r.outcome.kind} title={r.outcome.title} size={12} />
                      </span>
                      {note ? <span className="col-span-2 text-2xs text-faint">{note}</span> : null}
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </nav>
        <a
          href="/runs"
          onClick={(e) => {
            linkClick(e);
            if (e.defaultPrevented) onClose();
          }}
          className="border-t border-hair px-4 py-2.5 text-sm text-muted hover:text-ink"
        >
          All runs, as a table
        </a>
      </div>
    </dialog>
  );
}

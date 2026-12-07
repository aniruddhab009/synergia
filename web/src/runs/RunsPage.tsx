import type { ReactNode } from "react";
import { OutcomeMark, recordingNote } from "@/components/OutcomeMark";
import { PresentToggle } from "@/components/PresentToggle";
import { ThemeToggle } from "@/components/ThemeToggle";
import { seconds } from "@/lib/format";
import { PaletteButton } from "@/palette/PaletteHost";
import { ApiFailure, type RunSummary, useRuns } from "@/replay/load";
import { linkClick } from "@/router";

export function TopBar({ children }: { children?: ReactNode }) {
  return (
    <header className="flex h-12 items-center gap-[18px] border-b border-hair bg-panel px-5">
      <a href="/runs" onClick={linkClick} className="text-lead font-semibold">
        Synergia
      </a>
      <nav aria-label="Breadcrumb" className="text-sm text-faint">
        {children ?? (
          <span aria-current="page" className="text-muted">
            Runs
          </span>
        )}
      </nav>
      {children ? null : (
        <>
          <a href="/compare" onClick={linkClick} className="ml-auto text-sm text-muted hover:text-ink">
            Compare runs
          </a>
          <a href="/mission" onClick={linkClick} className="text-sm text-muted hover:text-ink">
            Live mission
          </a>
        </>
      )}
      <PaletteButton className={children ? "ml-auto" : undefined} />
      <ThemeToggle />
      <PresentToggle />
    </header>
  );
}

/** A full-width message for the empty, error and not-found states: what happened, then how to fix it. */
export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mx-auto mt-24 max-w-[60ch] px-6">
      <h1 className="text-lg font-semibold">{title}</h1>
      <div className="mt-2 space-y-2 text-sm text-muted">{children}</div>
    </div>
  );
}

export const Code = ({ children }: { children: ReactNode }) => (
  <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-xs text-ink">{children}</code>
);

export function Unreachable() {
  return (
    <Notice title="The Synergia server is not answering">
      <p>
        Start it with <Code>synergia serve</Code> in the project folder, then reload this page.
      </p>
      <p>
        Until then, <Code>synergia ui</Code> opens the current interface.
      </p>
    </Notice>
  );
}

function Row({ r }: { r: RunSummary }) {
  const note = recordingNote(r.recording.state);
  return (
    <tr className="border-t border-hair hover:bg-panel">
      <td className="py-2.5 pr-4 pl-5 align-top">
        <a
          href={`/runs/${encodeURIComponent(r.id)}`}
          onClick={linkClick}
          className="font-medium text-ink underline decoration-rule underline-offset-2 hover:decoration-ink"
        >
          {r.id}
        </a>
        <span className="block text-xs text-faint">{r.workspace_title || r.scene}</span>
      </td>
      <td className="max-w-[44ch] truncate py-2.5 pr-4 align-top text-muted" title={r.text}>
        {r.text ? <q>{r.text}</q> : <span className="text-faint">none recorded</span>}
      </td>
      <td className="py-2.5 pr-4 align-top">
        <OutcomeMark kind={r.outcome.kind} title={r.outcome.title} size={14} className="text-sm" />
        {note ? <span className="block text-xs text-faint">{note}</span> : null}
      </td>
      <td className="py-2.5 pr-4 text-right align-top text-muted tnum">
        {r.duration_s != null ? seconds(r.duration_s) : "—"}
      </td>
      <td className="py-2.5 pr-5 text-right align-top text-muted tnum">{r.messages ?? "—"}</td>
    </tr>
  );
}

function Skeleton() {
  return (
    <tbody aria-hidden="true">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <tr key={i} className="border-t border-hair">
          {[160, 320, 120, 60, 40].map((w) => (
            <td key={w} className="py-3.5 pr-4 first:pl-5">
              <span className="block h-3 animate-pulse rounded bg-raised" style={{ width: w }} />
            </td>
          ))}
        </tr>
      ))}
    </tbody>
  );
}

/** Every recorded run, newest first, each with its outcome and recording state (plan §6.4). */
export function RunsPage() {
  const q = useRuns();
  const runs = q.data ?? [];
  return (
    <div className="min-h-screen bg-page text-ink">
      <TopBar />
      {q.error ? (
        q.error instanceof ApiFailure && q.error.code === "unreachable" ? (
          <Unreachable />
        ) : (
          <Notice title="The runs could not be listed">
            <p>{q.error.message}</p>
          </Notice>
        )
      ) : !q.isPending && runs.length === 0 ? (
        <Notice title="No recorded runs yet">
          <p>
            Every mission is recorded in the <Code>runs/</Code> folder. Run one with <Code>synergia run</Code>{" "}
            or from <Code>synergia ui</Code>, and it appears here.
          </p>
          <p>
            To open another folder of runs, start the server with{" "}
            <Code>synergia serve --runs &lt;folder&gt;</Code>.
          </p>
        </Notice>
      ) : (
        <main className="mx-auto max-w-[1200px] px-0 py-6">
          <h1 className="px-5 text-lg font-semibold">Recorded runs</h1>
          <p className="mt-1 px-5 text-sm text-muted">
            Open a run to replay it: who got each task and why, what the robots signed, and whether it worked.
          </p>
          <table className="mt-5 w-full text-sm" aria-busy={q.isPending || undefined}>
            <caption className="sr-only">Recorded runs, newest first</caption>
            <thead>
              <tr className="text-left text-xs text-faint">
                <th scope="col" className="pb-2 pl-5 font-normal">
                  Run
                </th>
                <th scope="col" className="pb-2 font-normal">
                  Instruction
                </th>
                <th scope="col" className="pb-2 font-normal">
                  Physical outcome
                </th>
                <th scope="col" className="pr-4 pb-2 text-right font-normal">
                  Duration
                </th>
                <th scope="col" className="pr-5 pb-2 text-right font-normal">
                  Messages
                </th>
              </tr>
            </thead>
            {q.isPending ? (
              <Skeleton />
            ) : (
              <tbody>
                {runs.map((r) => (
                  <Row key={r.id} r={r} />
                ))}
              </tbody>
            )}
          </table>
        </main>
      )}
    </div>
  );
}

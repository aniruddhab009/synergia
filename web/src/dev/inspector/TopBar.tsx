import { CircleCheck } from "lucide-react";
import type { ReactNode } from "react";
import { RobotMark } from "@/components/RobotMark";
import { seconds } from "@/lib/format";
import { data } from "../data";

/** Separate labelled fields, never an "A · B · C" string (plan §5.1). */
function Field({ label, children, grow = false }: { label: string; children: ReactNode; grow?: boolean }) {
  return (
    <div className={grow ? "min-w-0 flex-1" : "shrink-0"}>
      <div className="text-xs leading-4 text-faint">{label}</div>
      <div className="truncate text-sm leading-5">{children}</div>
    </div>
  );
}

export function TopBar({ cursor }: { cursor: number }) {
  const s = data.source;
  return (
    <header className="flex h-12 items-center gap-6 border-b border-rule bg-panel px-4">
      {/* mode chip: REPLAY is outlined; LIVE (filled) and EDITED COPY (dashed) differ in Phase 3 */}
      <span className="shrink-0 rounded-[var(--radius-control)] border border-ink px-2 py-0.5 text-xs font-semibold tracking-wide">
        REPLAY
      </span>
      <Field label="Run">{s.fixture}</Field>
      <Field label="Workspace" grow>
        {s.workspace_title}
      </Field>
      <Field label="Team">
        <span className="flex gap-3">
          {data.robots.map((r) => (
            <RobotMark key={r.id} id={r.id} />
          ))}
        </span>
      </Field>
      <Field label="Sim time">
        <span className="tnum">
          {seconds(cursor)} <span className="text-faint">of {seconds(data.duration_s)}</span>
        </span>
      </Field>
      <Field label="Speed">
        <span className="tnum">1×</span>
      </Field>
      <Field label="Recording">{s.recording === "complete" ? "Complete" : s.recording}</Field>
      <Field label="Outcome">
        <span className="inline-flex items-center gap-1 font-medium text-ok">
          <CircleCheck size={14} aria-hidden="true" />
          Goal reached
        </span>
      </Field>
    </header>
  );
}

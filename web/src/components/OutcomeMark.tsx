import {
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleSlash,
  CircleX,
  Info,
  type LucideIcon,
  Square,
  TriangleAlert,
} from "lucide-react";
import type { components } from "@/api/schema";
import { cn } from "@/lib/cn";

type Kind = components["schemas"]["Outcome"]["kind"];

// The outcome's icon and colour per kind (plan §6.4). Icon and words always together: never colour alone.
const MARKS: Record<Kind, { icon: LucideIcon; tone: string }> = {
  success: { icon: CircleCheck, tone: "text-ok" },
  failed: { icon: CircleX, tone: "text-fail" },
  infeasible: { icon: CircleSlash, tone: "text-infeasible" },
  partial: { icon: CircleSlash, tone: "text-infeasible" },
  not_started: { icon: Info, tone: "text-muted" },
  infra: { icon: TriangleAlert, tone: "text-infra" },
  cancelled: { icon: Square, tone: "text-cancelled" },
  needs_confirmation: { icon: CircleHelp, tone: "text-muted" },
  unknown: { icon: CircleDashed, tone: "text-faint" },
  rejected: { icon: CircleSlash, tone: "text-muted" },
};

export function OutcomeMark({
  kind,
  title,
  size = 15,
  className,
}: {
  kind: Kind;
  title: string;
  size?: number;
  className?: string;
}) {
  const m = MARKS[kind] ?? MARKS.unknown;
  const Icon = m.icon;
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 font-medium whitespace-nowrap", m.tone, className)}
      data-outcome={kind}
    >
      <Icon size={size} aria-hidden="true" className="shrink-0" />
      {title}
    </span>
  );
}

/** The recording's state, the second axis (§6.4): said only when it is not simply complete. */
export function recordingNote(state: components["schemas"]["Recording"]["state"]): string | null {
  if (state === "incomplete") return "Recording interrupted";
  if (state === "legacy") return "Legacy recording (v0.5)";
  return null;
}

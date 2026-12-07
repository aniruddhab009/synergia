import { Projector } from "lucide-react";
import { cn } from "@/lib/cn";
import { togglePresent, usePresent } from "@/lib/present";

/** The projector-mode switch, in every top bar (plan §5.2). It stays on in this browser until switched off. */
export function PresentToggle({ className }: { className?: string }) {
  const on = usePresent();
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={togglePresent}
      title={
        on
          ? "Projector mode is on: larger type, lighter surfaces and heavier lines for a room"
          : "Projector mode: larger type, lighter surfaces and heavier lines for a room"
      }
      className={cn(
        "flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] border border-rule px-2 text-xs transition-colors duration-[120ms]",
        on ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink",
        className,
      )}
    >
      <Projector size={14} aria-hidden="true" />
      Projector
    </button>
  );
}

import type { ReactNode } from "react";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { useMission, useRun } from "./store";

/** A record reference, "#54": every claim links to the record behind it (plan §7.6). It opens the record in
 *  the peek; a second press closes it. A claim with no record (a legacy run) shows no link. */
export function Ref({ seq, className }: { seq: number | null | undefined; className?: string }) {
  const open = useMission((s) => s.rec === seq);
  const openRecord = useMission((s) => s.openRecord);
  if (seq == null) return null;
  return (
    <a
      href={`?rec=${seq}`}
      onClick={(e) => {
        e.preventDefault();
        openRecord(open ? undefined : seq);
      }}
      aria-label={`Record ${seq}`}
      aria-expanded={open}
      data-ref={seq}
      className={cn(
        "rounded px-[5px] py-0.5 font-mono text-xs font-normal underline underline-offset-2 transition-colors duration-[120ms]",
        open ? "bg-ink text-page no-underline" : "text-faint hover:text-ink",
        className,
      )}
    >
      #{seq}
    </a>
  );
}

/** A key cap in the shortcut strip and in sentences. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-grid h-5 min-w-5 place-items-center rounded-[5px] border border-rule px-[5px] font-sans text-[11px] leading-none font-medium text-muted">
      {children}
    </kbd>
  );
}

/** "▲ R2" inline: shape and ID, in the robot's colour (plan §5.2: never colour alone). */
export function Who({ id, size = 8, plain = false }: { id: string; size?: number; plain?: boolean }) {
  const n = useRun().n(id);
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <RobotShape n={n} size={size} />
      <span style={plain ? undefined : { color: robotColor(n) }}>{id}</span>
    </span>
  );
}

/** A quiet text button: underlined, ink on hover. */
export function TextButton({
  children,
  onClick,
  title,
  className,
}: {
  children: ReactNode;
  onClick: () => void;
  title?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        "whitespace-nowrap text-ink underline decoration-rule underline-offset-2 hover:decoration-ink",
        className,
      )}
    >
      {children}
    </button>
  );
}

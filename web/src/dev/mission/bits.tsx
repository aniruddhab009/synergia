import type { ReactNode } from "react";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { robotById } from "../data";

/** A record reference, "#54": every claim links to the record behind it (plan §7.6). `open` marks the record
 *  shown in the peek. Plex Mono, because a sequence number is a key. */
export function Ref({
  seq,
  open = false,
  onOpen,
  className,
}: {
  seq: number;
  open?: boolean;
  onOpen?: () => void;
  className?: string;
}) {
  return (
    <a
      href={`?seq=${seq}`}
      onClick={(e) => {
        e.preventDefault();
        onOpen?.();
      }}
      aria-label={`Record ${seq}`}
      aria-expanded={onOpen ? open : undefined}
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
  const n = robotById(id).n;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <RobotShape n={n} size={size} />
      <span style={plain ? undefined : { color: robotColor(n) }}>{id}</span>
    </span>
  );
}

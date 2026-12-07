import { cn } from "@/lib/cn";

// Identity = short ID + shape + colour, always together (plan §5.2). Shapes survive greyscale printing.
export const SHAPES: Record<number, { name: string; path: string }> = {
  1: { name: "circle", path: "M6 1.5a4.5 4.5 0 1 1 0 9a4.5 4.5 0 1 1 0-9z" },
  2: { name: "triangle", path: "M6 1.2L10.8 10.2H1.2z" },
  3: { name: "square", path: "M1.8 1.8h8.4v8.4H1.8z" },
  4: { name: "diamond", path: "M6 0.8L11.2 6L6 11.2L0.8 6z" },
  5: { name: "pentagon", path: "M6 1L10.9 4.6L9 10.4H3L1.1 4.6z" },
  6: { name: "cross", path: "M4.4 1h3.2v3.4H11v3.2H7.6V11H4.4V7.6H1V4.4h3.4z" },
};

const CIRCLE = SHAPES[1] as { name: string; path: string };

export const robotColor = (n: number) => `var(--robot-${n})`;

export function RobotShape({ n, size = 12, className }: { n: number; size?: number; className?: string }) {
  const s = SHAPES[n] ?? CIRCLE;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <path d={s.path} fill={robotColor(n)} />
    </svg>
  );
}

/** "▲ R2" and, optionally, the arm: the robot identity triplet. */
export function RobotMark({ id, arm, dim = false }: { id: string; arm?: string; dim?: boolean }) {
  const n = Number(id.slice(1));
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap", dim && "opacity-55")}>
      <RobotShape n={n} />
      <span className="font-semibold" style={{ color: robotColor(n) }}>
        {id}
      </span>
      {arm ? <span className="text-muted">{arm}</span> : null}
    </span>
  );
}

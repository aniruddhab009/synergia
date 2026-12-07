import { RobotShape } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { assignmentPairs, awardOf, data, robotById } from "../data";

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

/** The eight pipeline stages (the only numbered markers, because they are a sequence) and the task list,
 *  which is the keyboard and screen-reader route to the selection (plan §7.4). */
export function StageRail({ active, selected }: { active: number; selected: string }) {
  const tasks = data.rounds.flatMap((r) => assignmentPairs(r.assignment).map(([t]) => t));
  return (
    <nav aria-label="Pipeline" className="flex w-46 shrink-0 flex-col border-r border-rule bg-panel">
      <ol className="flex flex-col gap-0.5 p-2">
        {STAGES.map((name, i) => {
          const n = i + 1;
          const on = n === active;
          return (
            <li key={name}>
              <a
                href={`#stage-${n}`}
                onClick={(e) => e.preventDefault()}
                aria-current={on ? "step" : undefined}
                className={cn(
                  "flex h-8 items-center gap-2.5 rounded-[var(--radius-control)] px-2 text-sm",
                  on ? "bg-raised font-medium text-ink ring-1 ring-ink" : "text-muted hover:text-ink",
                )}
              >
                <span
                  className={cn(
                    "grid size-5 place-items-center rounded-full border text-xs tnum",
                    on ? "border-ink" : "border-rule",
                  )}
                >
                  {n}
                </span>
                {name}
              </a>
            </li>
          );
        })}
      </ol>
      <div className="mt-1 border-t border-rule p-2">
        <h2 className="px-2 pb-1 text-xs text-faint">Tasks</h2>
        <ul className="flex flex-col gap-0.5">
          {tasks.map((t) => {
            const { robot } = awardOf(t);
            const on = t === selected;
            const r = robotById(robot);
            return (
              <li key={t}>
                <a
                  href={`?task=${t}`}
                  onClick={(e) => e.preventDefault()}
                  aria-current={on ? "true" : undefined}
                  className={cn(
                    "flex h-7 items-center gap-2 rounded-[var(--radius-control)] px-2 text-sm",
                    on ? "bg-raised text-ink ring-1 ring-ink" : "text-muted hover:text-ink",
                  )}
                >
                  <span className="w-5 font-medium">{t}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {data.objects[data.tasks[t]?.object ?? ""]?.label}
                  </span>
                  <RobotShape n={r.n} size={10} />
                  <span className="text-xs" style={{ color: `var(--robot-${r.n})` }}>
                    {robot}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}

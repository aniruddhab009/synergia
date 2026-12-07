import type { CSSProperties } from "react";
import { RobotShape, robotColor } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { seconds } from "@/lib/format";
import type { Robot } from "@/replay/run";

const num2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A robot's label over the scene, on an opaque backing (plan §5.2), in the 2D plan and the 3D stage alike:
 *  shape, ID and arm; with its running task's progress when that task is the linked one. Clicking it inspects
 *  the robot's task, or releases it. Quieted, its graphics fade and its text stays at ink-faint (C4). */
export function RobotTag({
  robot,
  linked,
  quiet,
  own,
  focus,
  progress,
  onSelect,
  className,
  style,
}: {
  robot: Robot;
  linked: boolean;
  /** another task is linked: this robot is quieted */
  quiet: boolean;
  /** the robot's task at the playhead, if any */
  own?: string;
  focus?: string;
  /** the linked task is running on this robot: mission time now, and when it ends */
  progress?: { now: number; end: number };
  onSelect: (task: string | undefined) => void;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <button
      type="button"
      data-avoid
      data-tag={robot.id}
      data-linked={linked || undefined}
      disabled={!own}
      onClick={() => own && onSelect(own === focus ? undefined : own)}
      title={own ? `${own === focus ? "Release" : "Inspect"} task ${own}` : `${robot.id} has no task yet`}
      className={cn(
        "flex items-center gap-1.5 rounded-md border bg-panel px-2 py-[3px] text-xs whitespace-nowrap",
        linked ? "text-ink" : "border-hair text-faint",
        className,
      )}
      style={{ ...style, borderColor: linked ? robotColor(robot.n) : undefined }}
    >
      <span className={linked || !quiet ? undefined : "opacity-45"}>
        <RobotShape n={robot.n} size={10} />
      </span>
      <b
        className="text-sm font-semibold"
        style={{ color: linked || !quiet ? robotColor(robot.n) : undefined }}
      >
        {robot.id}
      </b>
      <span className={linked ? "text-muted" : undefined}>{robot.arm.split(" + ")[0]}</span>
      {progress && focus ? (
        <span className="border-l border-rule pl-2 font-medium tnum">
          On {focus}, {num2.format(progress.now)} of {seconds(progress.end)}
        </span>
      ) : null}
    </button>
  );
}

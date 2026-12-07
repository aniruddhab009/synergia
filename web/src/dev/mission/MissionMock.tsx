import { data } from "../data";
import { AppBar, StageTabs } from "./AppBar";
import { Inspector } from "./Inspector";
import { Stage } from "./Stage";
import { Timeline } from "./Timeline";

/** The mission view (plan §5.3) at the Allocation stage, filled with the committed uc2_ex2 fixture run.
 *  Laptop and desktop first; the frame is a size container, so the gallery can show several widths. */
export function MissionMock({
  theme,
  width,
  height,
  cursor = 0,
}: {
  theme: "dark" | "light";
  width: number;
  height: number;
  cursor?: number;
}) {
  const selected = data.selected_task;
  return (
    <div
      data-theme={theme}
      data-testid={`mission-${theme}-${width}`}
      className="@container flex shrink-0 flex-col overflow-hidden bg-page font-sans text-ink"
      style={{ width, height }}
    >
      <AppBar />
      <StageTabs active="Allocation" />
      <div className="flex min-h-0 flex-1">
        <Stage theme={theme} selected={selected} cursor={cursor} />
        <Inspector taskId={selected} />
      </div>
      <Timeline cursor={cursor} selected={selected} />
    </div>
  );
}

import { data } from "./data";
import { Inspector, type Question } from "./inspector/Inspector";
import { PlanView } from "./inspector/PlanView";
import { StageRail } from "./inspector/StageRail";
import { Timeline } from "./inspector/Timeline";
import { TopBar } from "./inspector/TopBar";

export const FRAME_W = 1280;
export const FRAME_H = 720;

/** The static award-inspector mock (plan §13 Phase 0, design slice): the mission view of plan §5.3 at
 *  exactly 1280×720, stage ⑥ Allocation, filled with the committed uc2_ex2 fixture run. */
export function AwardInspectorMock({
  theme,
  question = "why",
  cursor = 0,
}: {
  theme: "dark" | "light";
  question?: Question;
  cursor?: number;
}) {
  const selected = data.selected_task;
  return (
    <div
      data-theme={theme}
      data-testid={`inspector-${theme}-${question}`}
      className="flex shrink-0 flex-col overflow-hidden bg-page font-sans text-ink"
      style={{ width: FRAME_W, height: FRAME_H }}
    >
      <TopBar cursor={cursor} />
      <div className="flex min-h-0 flex-1">
        <StageRail active={6} selected={selected} />
        <PlanView selected={selected} cursor={cursor} />
        <Inspector taskId={selected} initial={question} />
      </div>
      <Timeline cursor={cursor} selected={selected} />
    </div>
  );
}

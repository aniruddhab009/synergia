import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { robotColor } from "@/components/RobotMark";
import { awardOf, data, robotById } from "../data";
import { AppBar, type Mode, Pipeline } from "./AppBar";
import { Inspector } from "./Inspector";
import { commitRound, PEEK_W, placePeek, RecordPeek } from "./RecordPeek";
import { Stage } from "./Stage";
import { Timeline } from "./Timeline";

const TOP = 88; // top bar 48 + pipeline bar 40
const TIMELINE = 176;

type Box = { l: number; t: number; r: number; b: number };

/** The mission view (direction C, 7 Dec) at the Allocation stage, filled with the committed uc2_ex2 run at the
 *  recorded playhead. The linked task (`focus`) lights up in every view: the instruction phrase, its object, its
 *  target and its robot on the stage, its span in the timeline, and the inspector. Laptop and desktop first:
 *  fluid from 1280 × 800 to 1440 × 900 and up; the inspector is 440 px at 1366 and wider, else 400. */
export function MissionMock({
  theme,
  width,
  height,
  initialMode = "explain",
}: {
  theme: "dark" | "light";
  width: number;
  height: number;
  initialMode?: Mode;
}) {
  const focus = data.selected_task;
  const now = data.stage.t;
  const { round, robot } = awardOf(focus);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [peek, setPeek] = useState<number | null>(round.commit.seq);
  const I = width >= 1366 ? 440 : 400;
  const SW = width - I;
  const SH = height - TOP - TIMELINE;
  const peekRound = peek == null ? undefined : commitRound(peek);

  const root = useRef<HTMLDivElement>(null);
  const peekEl = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ box: Box; path: string | null } | null>(null);

  const layout = useCallback(() => {
    const el = root.current;
    const pk = peekEl.current;
    if (!el || !pk || peek == null) return;
    const F = el.getBoundingClientRect();
    const rel = (r: DOMRect): Box => ({
      l: r.left - F.left,
      t: r.top - F.top,
      r: r.right - F.left,
      b: r.bottom - F.top,
    });
    const link = el.querySelector(`[aria-label="Inspector"] [data-ref="${peek}"][aria-expanded]`);
    if (!link) return;
    const avoid = [...el.querySelectorAll('[aria-label="Stage"] [data-avoid]')].map((a) =>
      rel(a.getBoundingClientRect()),
    );
    const box = placePeek({
      stage: { w: SW, h: SH },
      link: rel(link.getBoundingClientRect()),
      height: pk.offsetHeight,
      avoid,
      top: TOP,
    });
    // connector: from the peek's right edge to the step's dot, with an elbow when they are not level; it never
    // crosses heading text. Hidden when the dot is scrolled out of the inspector.
    const dotEl = link.closest("li")?.querySelector("[data-dot]");
    const dot = dotEl ? rel(dotEl.getBoundingClientRect()) : null;
    let path: string | null = null;
    if (dot && dot.t >= TOP && dot.b <= height) {
      const y1 = (dot.t + dot.b) / 2;
      const y0 = Math.min(Math.max(y1, box.t + 18), box.b - 18);
      path = `M${box.r} ${y0} H${SW + 10} V${y1} H${dot.l - 3}`;
    }
    setPlace({ box, path });
  }, [peek, SW, SH, height]);

  useLayoutEffect(() => {
    void mode; // the inspector's content, and so the link's position, depends on the mode
    layout();
  }, [layout, mode]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc closes the record peek from anywhere in the frame
    <div
      ref={root}
      data-theme={theme}
      data-mode={mode}
      data-testid={`mission-${theme}-${width}${initialMode === "expert" ? "-expert" : ""}`}
      onKeyDown={(e) => {
        if (e.key === "Escape" && peek != null) setPeek(null);
      }}
      className="relative grid shrink-0 overflow-hidden bg-page font-sans text-ink"
      style={{
        width,
        height,
        gridTemplateColumns: `${SW}px ${I}px`,
        gridTemplateRows: `48px 40px ${SH}px ${TIMELINE}px`,
      }}
    >
      <AppBar mode={mode} onMode={setMode} focus={focus} focusColor={robotColor(robotById(robot).n)} />
      <Pipeline active="Allocation" />
      <Stage theme={theme} width={SW} height={SH} focus={focus} now={now} />
      <Inspector taskId={focus} mode={mode} now={now} peek={peek} onPeek={setPeek} onScroll={layout} />
      <Timeline width={SW} focus={focus} now={now} />

      {peekRound ? (
        <>
          <div
            ref={peekEl}
            role="dialog"
            aria-label={`Record ${peek}`}
            className="absolute z-[2] rounded-[10px] border border-rule bg-raised px-4 py-3.5 text-sm"
            style={{
              width: PEEK_W,
              left: place?.box.l ?? SW - PEEK_W - 14,
              top: place?.box.t ?? TOP + 12,
              visibility: place ? "visible" : "hidden",
            }}
          >
            <RecordPeek round={peekRound} mode={mode} onClose={() => setPeek(null)} />
          </div>
          {place?.path ? (
            <svg
              aria-hidden="true"
              width={width}
              height={height}
              className="pointer-events-none absolute inset-0 z-[3]"
            >
              <path
                d={place.path}
                fill="none"
                stroke="var(--ink)"
                strokeOpacity="0.55"
                strokeDasharray="2 3"
              />
            </svg>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

import { type KeyboardEvent, type PointerEvent, useRef } from "react";

// The stage | inspector splitter (plan §5.5: every control keyboard-operable; deferred to Phase 5): drag it, or
// focus it and use the arrow keys (Shift for bigger steps), Home and End for the limits, Enter for the default.
// The width is kept for this browser, for every run.

export const INSPECTOR = { min: 320, max: 720, step: 16, bigStep: 64 } as const;
const KEY = "synergia.inspector-width";

export function storedInspectorWidth(): number | null {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v >= INSPECTOR.min && v <= INSPECTOR.max ? v : null;
  } catch {
    return null;
  }
}

function store(w: number | null) {
  try {
    if (w === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(w));
  } catch {
    // storage blocked: the width lasts as long as the page
  }
}

/** The widest the inspector may be with `total` pixels for both: the stage keeps at least 640. */
const most = (total: number) => Math.max(INSPECTOR.min, Math.min(INSPECTOR.max, total - 640));

export function Splitter({
  at,
  width,
  total,
  onWidth,
}: {
  /** the stage's width: where the splitter stands */
  at: number;
  /** the inspector's width now */
  width: number;
  /** the frame's width (stage and inspector) */
  total: number;
  /** a new width, or null for the default */
  onWidth(w: number | null): void;
}) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  const set = (w: number | null) => {
    const v = w === null ? null : Math.round(Math.min(most(total), Math.max(INSPECTOR.min, w)));
    store(v);
    onWidth(v);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? INSPECTOR.bigStep : INSPECTOR.step;
    if (e.key === "ArrowLeft") set(width + step);
    else if (e.key === "ArrowRight") set(width - step);
    else if (e.key === "Home") set(most(total));
    else if (e.key === "End") set(INSPECTOR.min);
    else if (e.key === "Enter") set(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, w: width };
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current) set(drag.current.w + drag.current.x - e.clientX);
  };
  const onUp = () => {
    drag.current = null;
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable, movable separator has no native element (<hr> is static)
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Resize the inspector"
      aria-valuemin={INSPECTOR.min}
      aria-valuemax={most(total)}
      aria-valuenow={Math.round(width)}
      aria-valuetext={`Inspector ${Math.round(width)} pixels wide`}
      title="Drag, or use the arrow keys, to resize the inspector; Enter for the default width"
      onKeyDown={onKey}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={() => set(null)}
      className="group absolute top-[88px] bottom-0 z-[2] w-[9px] -translate-x-1/2 cursor-col-resize touch-none focus-visible:outline-none"
      style={{ left: at }}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-transparent transition-colors duration-[120ms] group-hover:bg-rule group-focus-visible:w-[3px] group-focus-visible:bg-ink group-active:bg-ink"
      />
    </div>
  );
}

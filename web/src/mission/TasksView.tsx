import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { robotColor, SHAPES } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import type { Derived } from "@/replay/log";
import { PHASE_WORDS, type Run } from "@/replay/run";
import { Who } from "./bits";
import { useMission, useRun } from "./store";

// The task graph (plan §7.4): the Python DOT generator in its class-based form, laid out once by Graphviz
// (`@viz-js/viz`, loaded on first use). The cursor and the selection change classes on the same SVG, so the
// layout never jumps. Pan with a drag, zoom with the wheel or the buttons; a task node is a button.

type Viz = Awaited<ReturnType<typeof import("@viz-js/viz").instance>>;
let vizP: Promise<Viz> | null = null;
const loadViz = () => {
  vizP ??= import("@viz-js/viz").then((m) => m.instance());
  return vizP;
};

const SVG = "http://www.w3.org/2000/svg";
const CHECK = "M3 6.2l2 2L9 4";
const CROSS = "M3.5 3.5l5 5M8.5 3.5l-5 5";

type State = "waiting" | "unassignable" | Derived["tasks"][string]["phase"];

function stateOf(run: Run, d: Derived, id: string): State {
  const st = d.tasks[id];
  if (st) return st.phase;
  // a task no robot could take is known once a round has committed, or the run has ended
  return run.view.unassignable[id] && (run.legacy || d.checked || d.committed.length > 0)
    ? "unassignable"
    : "waiting";
}

const STATE_WORDS: Record<State, string> = { ...PHASE_WORDS, waiting: "waiting", unassignable: "not taken" };

/** Mark up a freshly rendered graph: task nodes become buttons, with a badge for the robot and the status. */
function prepare(svg: SVGSVGElement) {
  for (const t of svg.querySelectorAll("title")) t.remove();
  svg.removeAttribute("width");
  svg.removeAttribute("height");
  svg.classList.add("dag");
  svg.setAttribute("aria-label", "Task graph");
  svg.setAttribute("role", "group");
  for (const g of svg.querySelectorAll<SVGGElement>("g.node.task")) {
    const id = g.id.replace(/^task-/, "");
    g.dataset.task = id;
    g.setAttribute("role", "button");
    g.setAttribute("tabindex", "0");
    const box = g.getBBox();
    // the badges sit in their own groups, so the node's outline rules never reach them
    const badge = document.createElementNS(SVG, "g");
    badge.setAttribute("transform", `translate(${box.x - 6} ${box.y - 6})`);
    const robot = document.createElementNS(SVG, "path");
    robot.setAttribute("class", "dag-robot");
    badge.append(robot);
    const status = document.createElementNS(SVG, "g");
    status.setAttribute("class", "dag-status");
    status.setAttribute("transform", `translate(${box.x + box.width - 6} ${box.y - 6})`);
    const ring = document.createElementNS(SVG, "circle");
    ring.setAttribute("class", "dag-ring");
    ring.setAttribute("cx", "6");
    ring.setAttribute("cy", "6");
    ring.setAttribute("r", "6");
    const mark = document.createElementNS(SVG, "path");
    mark.setAttribute("class", "dag-check");
    status.append(ring, mark);
    g.append(badge, status);
  }
}

function Graph({ dot, width, height }: { dot: string; width: number; height: number }) {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const focus = useMission((s) => s.task);
  const select = useMission((s) => s.select);
  const host = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<SVGSVGElement | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [vb, setVb] = useState({ w: 1, h: 1 });
  const [view, setView] = useState<{ k: number; x: number; y: number } | null>(null);
  const moved = useRef(false);
  const focusRef = useRef(focus);
  focusRef.current = focus;

  useEffect(() => {
    let live = true;
    loadViz()
      .then((viz) => {
        if (!live) return;
        setSvg(viz.renderSVGElement(dot));
      })
      .catch((e: unknown) => live && setFailed(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [dot]);

  // attach once per graph; the badges need the laid-out boxes, so they are added after attaching
  useLayoutEffect(() => {
    const h = host.current?.querySelector("[data-canvas]");
    if (!h || !svg) return;
    h.replaceChildren(svg);
    prepare(svg);
    const b = svg.viewBox.baseVal;
    setVb({ w: b.width, h: b.height });
    return () => svg.remove();
  }, [svg]);

  const fit = (() => {
    const k = Math.min((width - 48) / vb.w, (height - 48) / vb.h, 1.5);
    return { k, x: (width - vb.w * k) / 2, y: (height - vb.h * k) / 2 };
  })();
  const at = view ?? fit;

  // classes from the cursor and the selection, on the same SVG
  useLayoutEffect(() => {
    if (!svg) return;
    const related = new Set<string>();
    if (focus)
      for (const e of run.view.edges) if (e.a === focus || e.b === focus) related.add(`${e.a}-${e.b}`);
    for (const g of svg.querySelectorAll<SVGGElement>("g.node.task")) {
      const id = g.dataset.task as string;
      const state = stateOf(run, d, id);
      const robot = d.tasks[id]?.robot;
      const n = robot ? run.n(robot) : 0;
      g.dataset.state = state;
      g.style.setProperty("--robot", n ? robotColor(n) : "var(--ink-faint)");
      g.toggleAttribute("data-linked", focus === id);
      g.toggleAttribute("data-quiet", !!focus && focus !== id);
      g.setAttribute("aria-pressed", String(focus === id));
      // the name starts with the words on the node (WCAG 2.5.3), then says what the graph shows by colour
      const shown = [...g.querySelectorAll("text")]
        .map((x) => x.textContent?.replace(/\s+/g, " ").trim())
        .join(", ");
      g.setAttribute("aria-label", `${shown}. ${STATE_WORDS[state]}${robot ? `, ${robot}` : ""}.`);
      const shape = g.querySelector(".dag-robot");
      shape?.setAttribute("d", n ? ((SHAPES[n] ?? SHAPES[1])?.path ?? "") : "");
      const status = g.querySelector(".dag-status");
      status?.setAttribute("data-on", String(state === "done" || state === "failed"));
      status
        ?.querySelector("path")
        ?.setAttribute("d", state === "done" ? CHECK : state === "failed" ? CROSS : "");
    }
    for (const g of svg.querySelectorAll<SVGGElement>("g.edge")) {
      const dep = g.id.startsWith("dep-") ? g.id.slice(4) : null;
      const touches = focus ? g.classList.contains(focus) : false;
      g.toggleAttribute("data-linked", !!dep && related.has(dep));
      g.toggleAttribute("data-quiet", !!focus && !touches);
    }
    const goal = svg.querySelector<SVGGElement>("g.node.goal");
    if (goal) goal.dataset.met = d.checked && run.view.verdict ? String(run.view.verdict.success) : "";
  }, [svg, d, focus, run]);

  // a press or Enter on a node selects its task; a second press releases it
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const pick = (e: Event) => {
      const g = (e.target as Element).closest?.("[data-task]");
      const id = g?.getAttribute("data-task");
      if (!id) return false;
      select(focusRef.current === id ? undefined : id);
      return true;
    };
    const onClick = (e: MouseEvent) => {
      if (moved.current) return;
      pick(e);
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "Enter" || e.key === " ") && pick(e)) e.preventDefault();
    };
    el.addEventListener("click", onClick);
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("click", onClick);
      el.removeEventListener("keydown", onKey);
    };
  }, [select]);

  // pan and zoom
  const drag = useRef<{ x: number; y: number; at: typeof at } | null>(null);
  const atRef = useRef(at);
  atRef.current = at;
  const fitRef = useRef(fit);
  fitRef.current = fit;
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      const a = atRef.current;
      const k = Math.min(Math.max(a.k * Math.exp(-e.deltaY * 0.0015), fitRef.current.k * 0.5), 4);
      setView({ k, x: px - ((px - a.x) * k) / a.k, y: py - ((py - a.y) * k) / a.k });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  const zoom = (f: number) => {
    const k = Math.min(Math.max(at.k * f, fit.k * 0.5), 4);
    const cx = width / 2;
    const cy = height / 2;
    setView({ k, x: cx - ((cx - at.x) * k) / at.k, y: cy - ((cy - at.y) * k) / at.k });
  };

  return (
    <div
      ref={host}
      className="relative cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing"
      style={{ width, height }}
      onPointerDown={(e) => {
        moved.current = false;
        drag.current = { x: e.clientX, y: e.clientY, at };
      }}
      onPointerMove={(e) => {
        const g = drag.current;
        if (!g) return;
        const dx = e.clientX - g.x;
        const dy = e.clientY - g.y;
        if (!moved.current && Math.hypot(dx, dy) < 4) return;
        if (!moved.current) e.currentTarget.setPointerCapture(e.pointerId);
        moved.current = true;
        setView({ k: g.at.k, x: g.at.x + dx, y: g.at.y + dy });
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
    >
      <div
        data-canvas
        className="absolute top-0 left-0 origin-top-left"
        style={{ width: vb.w, height: vb.h, transform: `translate(${at.x}px, ${at.y}px) scale(${at.k})` }}
      />
      {failed ? (
        <p className="absolute inset-0 grid place-items-center text-sm text-muted">
          The task graph could not be drawn: {failed}
        </p>
      ) : !svg ? (
        <p className="absolute inset-0 grid place-items-center text-sm text-faint">
          Laying out the task graph…
        </p>
      ) : null}
      <div
        data-avoid
        className="absolute right-3 bottom-3 flex overflow-hidden rounded-md border border-rule bg-panel text-xs"
      >
        {[
          ["−", "Zoom out", () => zoom(1 / 1.25)],
          ["+", "Zoom in", () => zoom(1.25)],
          ["Fit", "Fit the graph to the view", () => setView(null)],
        ].map(([label, title, on]) => (
          <button
            key={label as string}
            type="button"
            title={title as string}
            aria-label={title as string}
            onClick={on as () => void}
            onPointerDown={(e) => e.stopPropagation()}
            className="h-7 min-w-7 border-l border-hair px-2 text-muted first:border-l-0 hover:bg-raised hover:text-ink"
          >
            {label as string}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The keyboard and screen-reader route to the same selection: every task, its state and its order. */
function TaskList() {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const focus = useMission((s) => s.task);
  const select = useMission((s) => s.select);
  const v = run.view;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)] gap-8 px-5 py-4">
      <section aria-label="Task list">
        <h3 className="text-xs font-medium text-faint">Tasks</h3>
        <ul className="mt-1.5">
          {run.tasks().map((t) => {
            const state = stateOf(run, d, t.id);
            const robot = d.tasks[t.id]?.robot;
            const on = focus === t.id;
            return (
              <li key={t.id} className="border-t border-hair">
                <button
                  type="button"
                  aria-pressed={on}
                  data-linked={on || undefined}
                  onClick={() => select(on ? undefined : t.id)}
                  className={cn(
                    "grid w-full grid-cols-[28px_minmax(0,1fr)_auto] items-baseline gap-x-2 py-1.5 text-left text-sm hover:bg-raised",
                    on && "bg-raised",
                  )}
                >
                  <span className={on ? "font-semibold" : "text-faint"}>{t.id}</span>
                  <span className="min-w-0 truncate">{t.title}</span>
                  <span className="flex items-center gap-2 text-xs text-muted">
                    {robot ? <Who id={robot} /> : null}
                    {STATE_WORDS[state]}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      <section aria-label="Order" className="text-sm">
        <h3 className="text-xs font-medium text-faint">Order</h3>
        {v.edges.length ? (
          <ul className="mt-1.5">
            {v.edges.map((e) => (
              <li
                key={`${e.a}-${e.b}`}
                className={cn(
                  "border-t border-hair py-1.5 text-muted",
                  (focus === e.a || focus === e.b) && "text-ink",
                )}
              >
                <span className="font-medium text-ink">{e.a}</span> before{" "}
                <span className="font-medium text-ink">{e.b}</span>: {e.reason}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 border-t border-hair py-1.5 text-muted">No task waits for another.</p>
        )}
        {v.waves.length > 1 ? (
          <p className="mt-2 text-xs text-faint">
            {v.waves.length} waves: {v.waves.map((w) => w.join(", ")).join(", then ")}.
          </p>
        ) : null}
        {Object.entries(v.unassignable).map(([id, why]) => (
          <p key={id} className="mt-2 text-xs text-muted">
            <span className="font-medium text-ink">{id}</span> not taken: {why}
          </p>
        ))}
      </section>
    </div>
  );
}

export function TasksView({ width, height }: { width: number; height: number }) {
  const run = useRun();
  const dot = run.view.dag_dot;
  const decomposed = useMission(
    (s) => run.legacy || (run.log.stageStarts().Decomposition ?? Number.POSITIVE_INFINITY) <= s.derived.seq,
  );
  if (!dot || !run.tasks().length)
    return (
      <p className="grid h-full place-items-center text-sm text-muted">
        {run.view.outcome.nothing_moved
          ? "No tasks: the instruction never became a plan."
          : "No task graph was recorded."}
      </p>
    );
  const gh = Math.max(200, Math.round(height * 0.56));
  return (
    <div className="flex h-full flex-col">
      {decomposed ? (
        <Graph dot={dot} width={width} height={gh} />
      ) : (
        <p className="grid shrink-0 place-items-center text-sm text-muted" style={{ height: gh }}>
          The instruction is not yet decomposed at this moment.
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto border-t border-hair">
        {decomposed ? <TaskList /> : null}
      </div>
    </div>
  );
}

import { robotColor, SHAPES } from "@/components/RobotMark";
import type { Derived } from "@/replay/log";
import { PHASE_WORDS, type Run } from "@/replay/run";

// The two Graphviz graphs (plan §8.2): the task graph and a round's allocation, both from the server's
// class-based DOT. Graphviz lays each out once; these functions add the robot and status badges and set the
// state on the same SVG, so the Tasks view and an exported figure draw the same picture from the same code.

type Viz = Awaited<ReturnType<typeof import("@viz-js/viz").instance>>;
let vizP: Promise<Viz> | null = null;
/** Graphviz, compiled to WebAssembly, loaded on first use. */
export const loadViz = () => {
  vizP ??= import("@viz-js/viz").then((m) => m.instance());
  return vizP;
};

const SVG = "http://www.w3.org/2000/svg";
const CHECK = "M3 6.2l2 2L9 4";
const CROSS = "M3.5 3.5l5 5M8.5 3.5l-5 5";
const shapeOf = (n: number) => (SHAPES[n] ?? SHAPES[1])?.path ?? "";

export type State = "waiting" | "unassignable" | Derived["tasks"][string]["phase"];

export function stateOf(run: Run, d: Derived, id: string): State {
  const st = d.tasks[id];
  if (st) return st.phase;
  // a task no robot could take is known once a round has committed, or the run has ended
  return run.view.unassignable[id] && (run.legacy || d.checked || d.committed.length > 0)
    ? "unassignable"
    : "waiting";
}

export const STATE_WORDS: Record<State, string> = {
  ...PHASE_WORDS,
  waiting: "waiting",
  unassignable: "not taken",
};

function strip(svg: SVGSVGElement, cls: string, label: string) {
  for (const t of svg.querySelectorAll("title")) t.remove();
  svg.removeAttribute("width");
  svg.removeAttribute("height");
  svg.classList.add(cls);
  svg.setAttribute("aria-label", label);
  svg.setAttribute("role", "group");
}

function badge(x: number, y: number, cls: string): SVGGElement {
  const g = document.createElementNS(SVG, "g");
  g.setAttribute("transform", `translate(${x} ${y})`);
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("class", cls);
  g.append(p);
  return g;
}

/** Mark up a freshly rendered task graph (it must be in the document: the badges need the laid-out boxes).
 *  Task nodes become buttons, with a badge for the robot and one for the status. */
export function prepareDag(svg: SVGSVGElement, interactive = true) {
  strip(svg, "dag", "Task graph");
  for (const g of svg.querySelectorAll<SVGGElement>("g.node.task")) {
    const id = g.id.replace(/^task-/, "");
    g.dataset.task = id;
    if (interactive) {
      g.setAttribute("role", "button");
      g.setAttribute("tabindex", "0");
    }
    const box = g.getBBox();
    // the badges sit in their own groups, so the node's outline rules never reach them
    const robot = badge(box.x - 6, box.y - 6, "dag-robot");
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
    g.append(robot, status);
  }
}

/** The task graph's state at `d`, set as attributes: each task's phase and robot (colour and shape), the
 *  selected task and its dependencies linked, the rest quieted, the goal met or not once checked. */
export function paintDag(svg: SVGSVGElement, run: Run, d: Derived, focus: string | undefined) {
  const related = new Set<string>();
  if (focus) for (const e of run.view.edges) if (e.a === focus || e.b === focus) related.add(`${e.a}-${e.b}`);
  for (const g of svg.querySelectorAll<SVGGElement>("g.node.task")) {
    const id = g.dataset.task as string;
    const state = stateOf(run, d, id);
    const robot = d.tasks[id]?.robot;
    const n = robot ? run.n(robot) : 0;
    g.dataset.state = state;
    g.style.setProperty("--robot", n ? robotColor(n) : "var(--ink-faint)");
    g.toggleAttribute("data-linked", focus === id);
    g.toggleAttribute("data-quiet", !!focus && focus !== id);
    if (g.hasAttribute("role")) {
      g.setAttribute("aria-pressed", String(focus === id));
      // the name starts with the words on the node (WCAG 2.5.3), then says what the graph shows by colour
      const shown = [...g.querySelectorAll("text")]
        .map((x) => x.textContent?.replace(/\s+/g, " ").trim())
        .join(", ");
      g.setAttribute("aria-label", `${shown}. ${STATE_WORDS[state]}${robot ? `, ${robot}` : ""}.`);
    }
    g.querySelector(".dag-robot")?.setAttribute("d", n ? shapeOf(n) : "");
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
}

/** Mark up a rendered allocation graph (in the document): every robot gets its marker beside its node, every
 *  awarded task the winner's marker on its corner, every bid its robot's colour. Identity is shape + colour +
 *  ID, so the graph reads in greyscale; a won bid is also drawn heavier and solid, a lost one dashed. */
export function prepareAlloc(svg: SVGSVGElement, run: Run) {
  strip(svg, "alloc", "Allocation");
  for (const t of svg.querySelectorAll("text")) t.classList.add("alloc-text");
  for (const p of svg.querySelectorAll("g.node > path, g.node > polygon")) p.classList.add("alloc-box");
  for (const p of svg.querySelectorAll("g.edge > path")) p.classList.add("alloc-line");
  for (const g of svg.querySelectorAll<SVGGElement>("g.node.robot")) {
    const n = run.n(g.id.replace(/^robot-/, ""));
    g.style.setProperty("--robot", robotColor(n));
    const box = g.getBBox();
    const b = badge(box.x - 17, box.y + box.height / 2 - 6, "alloc-mark");
    b.firstElementChild?.setAttribute("d", shapeOf(n));
    g.append(b);
  }
  for (const g of svg.querySelectorAll<SVGGElement>("g.node.task")) {
    const winner = g.classList.contains("awarded") ? [...g.classList].at(-1) : undefined;
    if (!winner) continue;
    const n = run.n(winner);
    g.style.setProperty("--robot", robotColor(n));
    const box = g.getBBox();
    const b = badge(box.x - 6, box.y - 6, "alloc-mark");
    b.firstElementChild?.setAttribute("d", shapeOf(n));
    g.append(b);
  }
  for (const g of svg.querySelectorAll<SVGGElement>("g.edge.bid")) {
    const robot = g.classList.item(2); // "edge bid R2 t1 won"
    if (robot) g.style.setProperty("--robot", robotColor(run.n(robot)));
  }
}

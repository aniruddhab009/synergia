import type { ReactNode } from "react";
import { contrast, parseOklch } from "@/design/color";
import { seconds } from "@/lib/format";
import { data } from "./data";
import { MissionMock } from "./mission/MissionMock";

// /dev/gallery (plan §5.5): every designed state of every panel lands here as it is built. Phase 0 holds the
// tokens and the mission view in direction C at the Allocation stage. ?frame=<id> renders one frame alone at
// 0,0 for screenshots, e.g. ?frame=dark-1440 or ?frame=dark-1440-expert.

const FRAMES: {
  theme: "dark" | "light";
  width: number;
  height: number;
  mode: "explain" | "expert";
  caption: string;
}[] = [
  { theme: "dark", width: 1440, height: 900, mode: "explain", caption: "Laptop, 1440 × 900, dark" },
  { theme: "light", width: 1440, height: 900, mode: "explain", caption: "Laptop, 1440 × 900, light" },
  { theme: "dark", width: 1280, height: 800, mode: "explain", caption: "Small laptop, 1280 × 800, dark" },
  { theme: "dark", width: 1440, height: 900, mode: "expert", caption: "Laptop, 1440 × 900, dark, Expert" },
];
const frameId = (f: (typeof FRAMES)[number]) =>
  `${f.theme}-${f.width}${f.mode === "expert" ? "-expert" : ""}`;

const SURFACES = ["--surface-page", "--surface-panel", "--surface-raised"] as const;
const INKS = ["--ink", "--ink-muted", "--ink-faint"] as const;
const ROBOTS = [1, 2, 3, 4, 5, 6].map((n) => `--robot-${n}`);
const OUTCOMES = ["success", "failed", "infeasible", "infra", "cancelled"].map((o) => `--outcome-${o}`);

function readVar(el: HTMLElement | null, name: string): string {
  return el ? getComputedStyle(el).getPropertyValue(name).trim() : "";
}

function Swatches({ theme }: { theme: "dark" | "light" }) {
  return (
    <div data-theme={theme} className="rounded-[var(--radius-panel)] border border-rule bg-page p-4 text-ink">
      <h3 className="text-md font-semibold">{theme === "dark" ? "Dark “stage”" : "Light “paper”"}</h3>
      <div
        className="mt-3 grid grid-cols-3 gap-2"
        ref={(el) => {
          // fill each contrast cell from the computed custom properties
          if (!el) return;
          for (const cell of el.querySelectorAll<HTMLElement>("[data-pair]")) {
            const [fg, bg] = (cell.dataset.pair ?? "").split("|") as [string, string];
            const ratio = contrast(parseOklch(readVar(el, fg)), parseOklch(readVar(el, bg)));
            cell.textContent = `${ratio.toFixed(2)}:1`;
          }
        }}
      >
        {SURFACES.map((bg) => (
          <div
            key={bg}
            className="rounded-[var(--radius-control)] border border-rule p-2"
            style={{ background: `var(${bg})` }}
          >
            <div className="text-xs text-faint">{bg.replace("--surface-", "")}</div>
            {INKS.map((fg) => (
              <div key={fg} className="flex justify-between text-sm" style={{ color: `var(${fg})` }}>
                <span>{fg.replace("--", "")}</span>
                <span className="tnum" data-pair={`${fg}|${bg}`} />
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {[...ROBOTS, ...OUTCOMES].map((v) => (
          <span
            key={v}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-rule px-2 py-1 text-xs"
          >
            <span className="size-3 rounded-sm" style={{ background: `var(${v})` }} />
            {v.replace("--", "")}
          </span>
        ))}
      </div>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Gallery() {
  const only = new URLSearchParams(window.location.search).get("frame");
  const solo = FRAMES.find((f) => frameId(f) === only);
  if (solo)
    return <MissionMock theme={solo.theme} width={solo.width} height={solo.height} initialMode={solo.mode} />;
  return (
    <main className="min-h-dvh p-8">
      <h1 className="text-2xl font-semibold">Design gallery</h1>
      <p className="mt-2 max-w-[72ch] text-muted text-pretty">
        The mission view in direction C at the Allocation stage, filled with the committed{" "}
        <code>{data.source.fixture}</code> run at the recorded playhead, {seconds(data.stage.t)}. Task{" "}
        {data.selected_task} is selected and its linked-hover state is shown frozen: its phrase in the
        instruction, its object, target and robot on the stage, and its span in the timeline. The record peek
        is open on the commit. The stage is a MuJoCo render posed from the recording; Phase 2 replaces it with
        the live three.js stage. The Explain/Expert switch and the peek work; other controls are inert.
      </p>
      {FRAMES.map((f) => (
        <Block key={frameId(f)} title={f.caption}>
          <a className="text-sm text-muted underline" href={`?frame=${frameId(f)}`}>
            Open this frame alone
          </a>
          <div className="mt-2 w-fit overflow-hidden rounded-[var(--radius-panel)] border border-rule">
            <MissionMock theme={f.theme} width={f.width} height={f.height} initialMode={f.mode} />
          </div>
        </Block>
      ))}
      <Block title="Tokens">
        <div className="grid max-w-[1440px] grid-cols-2 gap-4">
          <Swatches theme="dark" />
          <Swatches theme="light" />
        </div>
      </Block>
    </main>
  );
}

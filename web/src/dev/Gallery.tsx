import type { ReactNode } from "react";
import { contrast, parseOklch } from "@/design/color";
import { AwardInspectorMock } from "./AwardInspectorMock";
import { data } from "./data";
import type { Question } from "./inspector/Inspector";

// /dev/gallery (plan §5.5): every designed state of every panel lands here as it is built. Phase 0 holds the
// tokens and the award-inspector mock. ?frame=<theme>-<question> renders one frame alone at 0,0, for
// screenshots at exactly 1280×720.

const FRAMES: { theme: "dark" | "light"; question: Question; caption: string }[] = [
  { theme: "dark", question: "why", caption: "Dark, “Who got it, and why?” open (the default)" },
  { theme: "light", question: "why", caption: "Light, “Who got it, and why?” open" },
  { theme: "dark", question: "signed", caption: "Dark, “What did the peers agree to?” open" },
  { theme: "light", question: "outcome", caption: "Light, “Did the physical action achieve the goal?” open" },
];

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
  const params = new URLSearchParams(window.location.search);
  const only = params.get("frame");
  if (only) {
    const [theme, question] = only.split("-") as ["dark" | "light", Question];
    return <AwardInspectorMock theme={theme} question={question} />;
  }
  return (
    <main className="min-h-screen p-8">
      <h1 className="text-2xl font-semibold">Design gallery</h1>
      <p className="mt-2 max-w-[80ch] text-muted">
        The award-inspector mock at 1280×720, filled with the committed <code>{data.source.fixture}</code>{" "}
        fixture run (“{data.source.text}”). Task {data.selected_task} is selected and the cursor is at 0.00 s.
        Links, buttons and the timeline are inert.
      </p>
      <Block title="Tokens">
        <div className="grid max-w-[1280px] grid-cols-2 gap-4">
          <Swatches theme="dark" />
          <Swatches theme="light" />
        </div>
      </Block>
      {FRAMES.map((f) => (
        <Block key={`${f.theme}-${f.question}`} title={f.caption}>
          <a className="text-sm text-muted underline" href={`?frame=${f.theme}-${f.question}`}>
            Open this frame alone
          </a>
          <div className="mt-2 w-fit rounded-[var(--radius-panel)] border border-rule">
            <AwardInspectorMock theme={f.theme} question={f.question} />
          </div>
        </Block>
      ))}
    </main>
  );
}

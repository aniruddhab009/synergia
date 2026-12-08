import { Check, Copy, Download, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { PlanView } from "@/mission/PlanView";
import { useMission, useRun } from "@/mission/store";
import { stillCapture, subscribeStill } from "@/stage3d/still";
import { serialise } from "./bake";
import {
  type Built,
  buildAllocation,
  buildPlan,
  buildStill,
  buildTasks,
  type Ctx,
  forPdf,
  type Kind,
  MIN_PT,
  planPixels,
  WIDTHS,
  type Width,
} from "./build";
import { type FigureFont, figureFonts } from "./fonts";
import { rasterise, tagPng } from "./png";

// "Export figure" (plan §8.3): one of four figure types at the playhead, at report column or full width, in
// the light theme, shown at print size with its check (smallest label, clipping, markers) and its caption;
// saved as SVG with the fonts embedded, as PDF, or for the 3D still as PNG at 2× or 4×.

interface Option {
  kind: Kind;
  label: string;
  /** why it cannot be made at this moment */
  off?: string;
}

const pt = (x: number) => `${x.toFixed(1)} pt`;

function save(bytes: Uint8Array | string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function ExportDialog({ onClose }: { onClose(): void }) {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const t = useMission((s) => s.t);
  const view = useMission((s) => s.view);
  const still = useSyncExternalStore(subscribeStill, stillCapture);
  const ref = useRef<HTMLDialogElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const planBox = useRef<HTMLDivElement>(null);

  const rounds = useMemo(
    () =>
      run.view.rounds
        .filter((r) => r.allocation_dot && (run.legacy || d.committed.includes(r.round)))
        .map((r) => r.round),
    [run, d.committed],
  );
  const decomposed = run.legacy || (run.log.stageStarts().Decomposition ?? Number.POSITIVE_INFINITY) <= d.seq;
  const options: Option[] = [
    {
      kind: "tasks",
      label: "Task graph",
      off: !run.view.dag_dot
        ? "This run has no task graph."
        : decomposed
          ? undefined
          : "The instruction is not yet decomposed at this moment.",
    },
    {
      kind: "allocation",
      label: "Allocation",
      off: rounds.length ? undefined : "No round has committed at this moment.",
    },
    { kind: "plan", label: "Plan from above" },
    {
      kind: "still",
      label: "3D still",
      off: still ? undefined : "Show the plan in 3D on the stage to export a still.",
    },
  ];
  const usable = (k: Kind) => !options.find((o) => o.kind === k)?.off;
  const first: Kind =
    view === "plan" && still
      ? "still"
      : view === "plan"
        ? "plan"
        : (view === "bids" || view === "messages") && usable("allocation")
          ? "allocation"
          : usable("tasks")
            ? "tasks"
            : "plan";

  const [kind, setKind] = useState<Kind>(first);
  const [width, setWidth] = useState<Width>("column");
  const [round, setRound] = useState<number>(rounds.at(-1) ?? 0);
  const [scale, setScale] = useState<2 | 4>(2);
  const [grey, setGrey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [built, setBuilt] = useState<(Built & { file: string; png?: Uint8Array }) | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const fonts = useRef<FigureFont[] | null>(null);
  const widthMm = WIDTHS[width];
  const planPx = planPixels(widthMm);

  // opened once; it leaves the page when unmounted (closing it here would fire `close` and unmount it again)
  useEffect(() => {
    const dlg = ref.current;
    if (dlg && !dlg.open) dlg.showModal();
  }, []);

  // build the figure whenever a choice changes
  useEffect(() => {
    let live = true;
    const h = host.current;
    if (!h) return;
    setBusy(true);
    setError(null);
    (async () => {
      fonts.current ??= await figureFonts();
      const ctx: Ctx = { host: h, run, d, t, fonts: fonts.current, widthMm };
      h.querySelectorAll(":scope > svg").forEach((s) => {
        s.remove();
      });
      let b: Built;
      if (kind === "tasks") b = await buildTasks(ctx);
      else if (kind === "allocation") b = await buildAllocation(ctx, round);
      else if (kind === "plan") {
        await new Promise((ok) => requestAnimationFrame(ok));
        if (!planBox.current) throw new Error("The plan is not drawn yet.");
        b = buildPlan(ctx, planBox.current);
      } else {
        const capture = stillCapture();
        if (!capture) throw new Error("The 3D stage is not showing.");
        b = await capture(scale, (parts) => buildStill(ctx, parts, scale));
      }
      const svgText = serialise(b.svg, b.widthMm, ctx.fonts, b.cap);
      let png: Uint8Array | undefined;
      if (b.pixels) {
        png = tagPng(
          await rasterise(svgText, b.pixels.width, b.pixels.height),
          { Title: b.cap.title, Description: b.cap.caption, Source: "SYNERGIA", ...b.cap.meta },
          b.pixels.width / (b.widthMm / 1000),
        );
      }
      if (!live) return;
      const name = [
        "synergia",
        run.id,
        kind === "allocation" ? `round${round}` : kind,
        `t${t.toFixed(2)}s`,
        `${widthMm}mm`,
        ...(b.pixels ? [`${scale}x`] : []),
      ].join("_");
      setBuilt({ ...b, file: name, png });
      setPreview((old) => {
        if (old) URL.revokeObjectURL(old);
        return URL.createObjectURL(
          png
            ? new Blob([png as BlobPart], { type: "image/png" })
            : new Blob([svgText], { type: "image/svg+xml" }),
        );
      });
    })()
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [kind, widthMm, round, scale, run, d, t]);

  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const c = built?.check;
  const okSize = c ? c.minPt >= MIN_PT : false;
  const ok = c ? okSize && c.clipped === 0 && c.missing.length === 0 : false;

  const download = async (format: "svg" | "pdf" | "png") => {
    if (!built || !fonts.current) return;
    if (format === "svg")
      save(
        serialise(built.svg, built.widthMm, fonts.current, built.cap),
        `${built.file}.svg`,
        "image/svg+xml",
      );
    else if (format === "png" && built.png) save(built.png, `${built.file}.png`, "image/png");
    else if (format === "pdf") {
      setBusy(true);
      try {
        const { toPdf } = await import("./pdf");
        save(
          await toPdf(forPdf(built.svg), built.widthMm, built.heightMm, fonts.current, built.cap),
          `${built.file}.pdf`,
          "application/pdf",
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    }
  };

  const radio = (on: boolean, disabled?: boolean) =>
    cn(
      "flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-left text-sm",
      on ? "border-ink bg-raised font-medium text-ink" : "border-rule text-muted",
      disabled ? "cursor-not-allowed opacity-60" : "hover:text-ink",
    );

  return (
    <dialog
      ref={ref}
      aria-labelledby="figure-title"
      onClose={onClose}
      onCancel={onClose}
      className="m-auto max-h-[92vh] w-[1080px] max-w-[96vw] overflow-hidden rounded-[10px] border border-rule bg-panel p-0 text-ink shadow-2xl backdrop:bg-black/50"
    >
      <div className="flex items-center gap-3 border-b border-hair px-5 py-3">
        <h2 id="figure-title" className="text-md font-semibold">
          Export figure
        </h2>
        <span className="text-xs text-muted tnum">
          {run.id} at {t.toFixed(2)} s · light theme, for print
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="ml-auto grid size-7 place-items-center rounded-md text-muted hover:bg-raised hover:text-ink"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="grid max-h-[calc(92vh-56px)] grid-cols-[260px_minmax(0,1fr)] overflow-hidden">
        <div className="flex flex-col gap-4 overflow-auto border-r border-hair p-4">
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-xs font-medium text-faint">Figure</legend>
            {options.map((o) => (
              <label key={o.kind} className={radio(kind === o.kind, !!o.off)} title={o.off}>
                <input
                  type="radio"
                  name="figure-kind"
                  className="mt-1 accent-current"
                  checked={kind === o.kind}
                  disabled={!!o.off}
                  onChange={() => setKind(o.kind)}
                />
                <span>
                  {o.label}
                  {o.off ? <span className="block text-xs font-normal text-faint">{o.off}</span> : null}
                </span>
              </label>
            ))}
          </fieldset>
          {kind === "allocation" && rounds.length > 1 ? (
            <label className="flex flex-col gap-1 text-xs text-faint">
              Round
              <select
                value={round}
                onChange={(e) => setRound(Number(e.target.value))}
                className="h-8 rounded-md border border-rule bg-page px-2 text-sm text-ink"
              >
                {rounds.map((r) => (
                  <option key={r} value={r}>
                    Round {r}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-xs font-medium text-faint">Width in the report</legend>
            {(["column", "full"] as const).map((w) => (
              <label key={w} className={radio(width === w)}>
                <input
                  type="radio"
                  name="figure-width"
                  className="mt-1 accent-current"
                  checked={width === w}
                  onChange={() => setWidth(w)}
                />
                <span>
                  {w === "column" ? "One column" : "Full width"}
                  <span className="block text-xs font-normal text-faint">{WIDTHS[w] / 10} cm</span>
                </span>
              </label>
            ))}
          </fieldset>
          {kind === "still" ? (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-xs font-medium text-faint">Resolution</legend>
              {([2, 4] as const).map((s) => (
                <label key={s} className={radio(scale === s)}>
                  <input
                    type="radio"
                    name="figure-scale"
                    className="mt-1 accent-current"
                    checked={scale === s}
                    onChange={() => setScale(s)}
                  />
                  <span>{s}× the stage</span>
                </label>
              ))}
            </fieldset>
          ) : null}
          <label className="flex items-center gap-2 text-sm text-muted">
            <input type="checkbox" checked={grey} onChange={(e) => setGrey(e.target.checked)} />
            Preview in greyscale
          </label>
        </div>

        <div className="flex min-h-0 flex-col">
          <section
            aria-label="Preview at print size"
            aria-busy={busy}
            className="min-h-[280px] flex-1 overflow-auto bg-[oklch(0.86_0_0)] p-6"
          >
            {preview && built ? (
              <img
                src={preview}
                alt={`${built.cap.title}: ${built.cap.caption}`}
                data-figure={kind}
                className={cn("mx-auto block bg-white shadow-md", grey && "grayscale")}
                style={{ width: `${built.widthMm}mm` }}
              />
            ) : (
              <p className="grid h-full place-items-center text-sm text-[oklch(0.3_0_0)]">
                {error ? null : "Drawing the figure…"}
              </p>
            )}
          </section>
          <div className="flex flex-col gap-3 border-t border-hair p-4">
            {error ? (
              <p role="alert" className="text-sm text-failed">
                The figure could not be made: {error}
              </p>
            ) : null}
            {c && built ? (
              <ul
                aria-label="Print check"
                className="flex flex-wrap gap-x-5 gap-y-1 text-sm"
                aria-live="polite"
              >
                <li
                  data-check="size"
                  data-value={c.minPt.toFixed(2)}
                  className={okSize ? "text-muted" : "text-failed"}
                >
                  Smallest label {pt(c.minPt)}{" "}
                  {okSize ? `(at least ${MIN_PT} pt)` : `: below ${MIN_PT} pt, try full width`}
                </li>
                <li
                  data-check="clipped"
                  data-value={c.clipped}
                  className={c.clipped ? "text-failed" : "text-muted"}
                >
                  {c.clipped
                    ? `${c.clipped} label${c.clipped === 1 ? "" : "s"} cut off at the edge`
                    : "Nothing clipped"}
                </li>
                <li data-check="markers" data-value={c.markers} className="text-muted">
                  {c.markers} robot marker{c.markers === 1 ? "" : "s"} (shape and colour, for greyscale)
                </li>
                {c.overlaps ? (
                  <li data-check="overlaps" data-value={c.overlaps} className="text-muted">
                    {c.overlaps} label{c.overlaps === 1 ? "" : "s"} overlap
                  </li>
                ) : null}
                {c.missing.length ? (
                  <li data-check="missing" className="text-failed">
                    Characters the figure fonts lack: {c.missing.join(" ")}
                  </li>
                ) : null}
                <li className="text-faint tnum">
                  {built.widthMm / 10} × {(built.heightMm / 10).toFixed(1)} cm
                  {built.pixels ? `, ${built.pixels.width} × ${built.pixels.height} px` : ""}
                </li>
              </ul>
            ) : null}
            {built ? (
              <div className="flex items-start gap-3">
                <p className="min-w-0 flex-1 text-sm text-muted" data-caption>
                  <span className="font-medium text-ink">{built.cap.title}.</span> {built.cap.caption}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(`${built.cap.title}. ${built.cap.caption}`)
                      .then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      });
                  }}
                  className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-rule px-2.5 text-sm text-muted hover:text-ink"
                >
                  {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  {copied ? "Copied" : "Copy caption"}
                </button>
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <span className={cn("text-xs", ok ? "text-faint" : "text-failed")}>
                {!c ? "" : ok ? "Ready to print." : "Check the warnings above before using it."}
              </span>
              {(built?.png ? (["png"] as const) : (["svg", "pdf"] as const)).map((f, i) => (
                <button
                  key={f}
                  type="button"
                  disabled={!built || busy}
                  onClick={() => void download(f)}
                  className={cn(
                    "flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm disabled:opacity-50",
                    i === 0 ? "ml-auto" : "",
                    f === "svg" || f === "png"
                      ? "border-ink bg-ink font-medium text-page"
                      : "border-rule text-ink hover:bg-raised",
                  )}
                >
                  <Download size={14} aria-hidden="true" />
                  Download {f.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
      {createPortal(
        <div
          ref={host}
          aria-hidden="true"
          data-theme="light"
          data-figure-host
          className="pointer-events-none fixed top-0 left-[-20000px] bg-page text-ink"
          style={{ "--stroke": 1, "--text-xs": "12px", "--text-sm": "13px" } as React.CSSProperties}
        >
          {kind === "plan" ? (
            <div ref={planBox}>
              <PlanView width={planPx} height={Math.round(planPx * 0.72)} />
            </div>
          ) : null}
        </div>,
        document.body,
      )}
    </dialog>
  );
}

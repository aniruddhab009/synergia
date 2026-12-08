import { Gauge } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useStore } from "zustand";
import { api } from "@/api/client";
import { choices, PAUSES, SPEEDS } from "./setupDraft";
import type { LiveSource } from "./source";

const speedWords = (s: number) => `${s}×`;
const pauseWords = (s: number) => (s === 0 ? "no pause" : `${s} s pause`);

/** The live session's pacing, changeable while it runs (plan §13 Phase 5, Streamlit parity): simulation speed,
 *  the demo pause after each decision stage, and stopping the session. PATCH and DELETE /api/session take effect
 *  at once; the chip shows what the server now says. */
export function Pacing({ source }: { source: LiveSource }) {
  const session = useStore(source.store, (s) => s.session);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [at, setAt] = useState({ top: 56, right: 20 });
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  if (!session) return null;

  const change = async (body: { speed?: number; stage_pause_s?: number }) => {
    setBusy(true);
    setError(null);
    try {
      const { data, error: e } = await api.PATCH("/api/session", { body });
      if (data) source.adopt(data);
      else setError(e?.message ?? "The server did not take the change.");
    } catch {
      setError("The server cannot be reached.");
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      const { response } = await api.DELETE("/api/session");
      if (!response.ok) setError("The session could not be stopped.");
      else await source.refreshSession(); // no session now: the page goes back to the set-up
    } catch {
      setError("The server cannot be reached.");
    } finally {
      setBusy(false);
      setStopping(false);
    }
  };

  const field = "h-8 rounded-[6px] border border-rule bg-page px-2 text-sm text-ink disabled:opacity-60";
  return (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        title="Change the pacing, or stop the session"
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] border border-rule px-2 text-xs text-muted tabular-nums hover:bg-raised hover:text-ink"
      >
        <Gauge size={14} aria-hidden="true" />
        <span className="sr-only">Pacing: </span>
        {speedWords(session.speed)} · {pauseWords(session.stage_pause_s)}
      </button>
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-labelledby={`${id}-title`}
        style={{ position: "fixed", inset: "auto", top: at.top, right: at.right }}
        onBeforeToggle={(e) => {
          // under its button, right edges aligned (the top layer has no layout parent to place it by)
          const r = button.current?.getBoundingClientRect();
          if (e.newState === "open" && r) setAt({ top: r.bottom + 6, right: window.innerWidth - r.right });
        }}
        onToggle={(e) => {
          if (e.newState === "closed") {
            setStopping(false);
            setError(null);
          }
        }}
        className="m-0 w-[300px] rounded-[8px] border border-rule bg-panel p-4 text-ink shadow-lg"
      >
        <h2 id={`${id}-title`} className="text-sm font-semibold">
          Pacing
        </h2>
        <p className="mt-0.5 text-xs text-muted">Changes take effect at once, mid-mission too.</p>
        <div className="mt-3 grid gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted">Simulation speed</span>
            <select
              value={session.speed}
              disabled={busy}
              onChange={(e) => void change({ speed: Number(e.target.value) })}
              className={field}
            >
              {choices(SPEEDS, session.speed).map((s) => (
                <option key={s} value={s}>
                  {s}× real time
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted">Pause after each decision</span>
            <select
              value={session.stage_pause_s}
              disabled={busy}
              onChange={(e) => void change({ stage_pause_s: Number(e.target.value) })}
              className={field}
            >
              {choices(PAUSES, session.stage_pause_s).map((s) => (
                <option key={s} value={s}>
                  {s === 0 ? "None" : `${s} s (for a talk)`}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="mt-4 border-t border-hair pt-3">
          {stopping ? (
            <fieldset>
              <legend className="sr-only">Stop the session?</legend>
              <p className="text-sm">
                {session.busy
                  ? "Stop the session? The mission now running is cancelled, and recorded as cancelled."
                  : "Stop the session? Its recorded runs stay; a new session starts from the set-up."}
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void stop()}
                  className="h-7 rounded-[6px] bg-ink px-2.5 text-sm font-semibold text-page disabled:opacity-60"
                >
                  Stop the session
                </button>
                <button
                  type="button"
                  onClick={() => setStopping(false)}
                  className="h-7 rounded-[6px] border border-rule px-2.5 text-sm hover:bg-raised"
                >
                  Keep it running
                </button>
              </div>
            </fieldset>
          ) : (
            <button
              type="button"
              onClick={() => setStopping(true)}
              className="h-7 rounded-[6px] border border-rule px-2.5 text-sm hover:bg-raised"
            >
              Stop session…
            </button>
          )}
        </div>
        {error ? (
          <p role="alert" className="mt-2 text-sm text-ink">
            {error}
          </p>
        ) : null}
      </div>
    </>
  );
}

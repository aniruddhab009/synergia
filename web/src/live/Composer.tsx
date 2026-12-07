import { useQuery } from "@tanstack/react-query";
import { ArrowUp, Sparkles, Star } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "@/api/client";
import type { components } from "@/api/schema";
import { OutcomeMark } from "@/components/OutcomeMark";
import { RobotMark } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { kg } from "@/lib/format";
import { linkClick } from "@/router";
import type { SessionInfo } from "./source";

type History = components["schemas"]["MissionHistory"];
type Kind = components["schemas"]["Outcome"]["kind"];

/** A mission's status (pipeline.MissionResult) as the outcome mark shows it. */
const STATUS: Record<string, [Kind, string]> = {
  SUCCESS: ["success", "Goal reached"],
  FAILED: ["failed", "Failed"],
  REJECTED: ["rejected", "Rejected"],
  UNPLANNABLE: ["infeasible", "Cannot be planned"],
  PARTIAL: ["partial", "Partly done"],
  NEEDS_CONFIRMATION: ["needs_confirmation", "Asked for confirmation"],
  ERROR: ["infra", "Stopped by an error"],
  CANCELLED: ["cancelled", "Cancelled"],
};
const statusMark = (s: string): [Kind, string] => STATUS[s] ?? ["unknown", s.toLowerCase()];

/** "Keyword parser" or a provider with its model: the instruction's reader. */
export interface Reader {
  provider: string | null;
  model: string | null;
}

function useProviders() {
  return useQuery({
    queryKey: ["providers"],
    staleTime: 60_000,
    queryFn: async () => (await api.GET("/api/providers")).data ?? [],
  });
}

type Failure = { code?: string; field?: string; message?: string };

/** POST /api/missions with a fresh idempotency key; a retry of the same press reuses it. */
async function send(body: components["schemas"]["MissionRequest"], key: string) {
  try {
    const { data, error } = await api.POST("/api/missions", {
      body,
      params: { header: { "idempotency-key": key } },
    });
    return data ? { ok: data } : { fail: (error ?? { message: "The mission was not accepted." }) as Failure };
  } catch {
    return { fail: { code: "unreachable", message: "The Synergia server did not answer." } as Failure };
  }
}

/** The card a mission that stopped to ask shows (plan §7.2): what was understood and will be done exactly,
 *  what was not, and the two ways on. Confirming sends the same mission's run ID: the server reruns exactly
 *  what was shown, never edited text. */
function Confirmation({
  h,
  onConfirm,
  onEdit,
  busy,
}: {
  h: History;
  onConfirm(): void;
  onEdit(): void;
  busy: boolean;
}) {
  const view = useQuery({
    queryKey: ["confirm-view", h.run_id],
    enabled: !!h.run_id,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () =>
      (await api.GET("/api/runs/{run_id}", { params: { path: { run_id: h.run_id as string } } })).data ??
      null,
  });
  const u = view.data?.understanding;
  const will = u?.goal ?? [];
  const not = [
    ...(u?.unparsed ?? []),
    ...(u?.negated ?? []).map((n) => (typeof n === "string" ? n : JSON.stringify(n))),
  ];
  return (
    <section
      aria-labelledby="confirm-title"
      className="rounded-[10px] border border-ink/40 bg-raised px-4 py-3.5"
      data-confirm={h.run_id ?? ""}
    >
      <h2 id="confirm-title" className="text-sm font-semibold">
        <OutcomeMark kind="needs_confirmation" title="Only part of this was understood" size={15} />
      </h2>
      <p className="mt-2 text-sm text-ink">
        <q>{h.text}</q>
      </p>
      {will.length ? (
        <div className="mt-3">
          <p className="text-xs font-medium text-muted">Will do exactly</p>
          <ul className="mt-1 space-y-0.5 text-sm">
            {will.map((g) => (
              <li key={g.text}>{g.sentence || g.text}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {not.length ? (
        <div className="mt-3">
          <p className="text-xs font-medium text-muted">Not understood, so left out</p>
          <ul className="mt-1 space-y-0.5 text-sm text-muted">
            {not.map((x) => (
              <li key={x}>
                <q>{x}</q>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {!will.length && !not.length && h.confirm.length ? (
        <ul className="mt-3 space-y-0.5 text-sm text-muted">
          {h.confirm.map((c) => (
            <li key={String(c)}>{String(c)}</li>
          ))}
        </ul>
      ) : null}
      <div className="mt-3.5 flex gap-2">
        <button
          type="button"
          disabled={busy || !will.length}
          onClick={onConfirm}
          className="h-8 rounded-[7px] bg-ink px-3 text-sm font-semibold text-page disabled:opacity-50"
        >
          Run the understood part
        </button>
        <button
          type="button"
          onClick={onEdit}
          className="h-8 rounded-[7px] border border-rule px-3 text-sm hover:bg-panel"
        >
          Edit instruction
        </button>
      </div>
    </section>
  );
}

/** The instruction panel of the live session (plan §7.2): write an instruction (or take a ready-made one),
 *  choose who reads it, send it; a mission that asks for confirmation shows its card here. */
export function Composer({
  session,
  pending,
  onAccepted,
}: {
  session: SessionInfo;
  pending: boolean;
  onAccepted(runId: string | null): void;
}) {
  const providers = useProviders();
  const [text, setText] = useState("");
  const [reader, setReader] = useState<string>("keyword");
  const [fail, setFail] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const keyFor = useRef<{ body: string; key: string } | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const last = session.history.at(-1);
  const asks = last?.status === "NEEDS_CONFIRMATION" && last.run_id && !session.busy ? last : null;
  const busy = session.busy || pending || sending;
  const ready = (providers.data ?? []).filter((p) => p.ready);
  const chosen = ready.find((p) => p.name === reader);

  const submit = async (body: components["schemas"]["MissionRequest"]) => {
    // the same press, retried (a dropped answer), reuses its key: the server then starts nothing twice
    const sig = JSON.stringify(body);
    if (keyFor.current?.body !== sig) keyFor.current = { body: sig, key: crypto.randomUUID() };
    setSending(true);
    setFail(null);
    const r = await send(body, keyFor.current.key);
    setSending(false);
    if (r.ok) {
      keyFor.current = null;
      onAccepted(r.ok.run_id);
      if (!body.confirm) setText("");
    } else setFail(r.fail);
  };

  const go = () => {
    const t = text.trim();
    if (!t || busy) return;
    void submit({ text: t, provider: chosen?.name ?? null, model: chosen?.model ?? null, confirm: false });
  };

  return (
    <aside
      aria-label="Instruction"
      className="row-span-1 flex min-h-0 flex-col overflow-y-auto border-l border-hair bg-panel"
    >
      <div className="space-y-4 px-5 py-5">
        {asks ? (
          <Confirmation
            h={asks}
            busy={busy}
            onConfirm={() =>
              void submit({
                text: asks.text,
                provider: asks.provider ?? null,
                model: asks.model ?? null,
                confirm: true,
                confirms: asks.run_id,
              })
            }
            onEdit={() => {
              setText(asks.text);
              requestAnimationFrame(() => box.current?.focus());
            }}
          />
        ) : null}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            go();
          }}
        >
          <label htmlFor="instruction" className="text-md font-semibold">
            What should the robots do?
          </label>
          <div className="mt-2 rounded-[10px] border border-rule bg-page focus-within:border-muted">
            <textarea
              id="instruction"
              ref={box}
              rows={3}
              value={text}
              maxLength={2000}
              onChange={(e) => {
                setText(e.target.value);
                setFail(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  go();
                }
              }}
              placeholder="e.g. put box b on station 3"
              className="block w-full resize-none bg-transparent px-3 pt-2.5 text-lead text-ink placeholder:text-faint focus:outline-none"
            />
            <div className="flex items-center gap-2 px-2 pb-2">
              <label className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                <span className="shrink-0">Read by</span>
                <select
                  value={chosen ? reader : "keyword"}
                  onChange={(e) => setReader(e.target.value)}
                  className="h-7 min-w-0 rounded-[6px] border border-rule bg-panel px-1.5 text-xs text-ink"
                >
                  <option value="keyword">Keyword parser (offline)</option>
                  {(providers.data ?? []).map((p) => (
                    <option key={p.name} value={p.name} disabled={!p.ready}>
                      {p.name}
                      {p.model ? ` · ${p.model}` : ""}
                      {p.ready ? "" : " (no key)"}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="submit"
                aria-label="Send the instruction"
                disabled={busy || !text.trim()}
                className="ml-auto grid size-8 shrink-0 place-items-center rounded-full bg-ink text-page disabled:opacity-40"
              >
                <ArrowUp size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
          <p className="mt-1.5 text-xs text-faint" aria-live="polite">
            {pending || sending
              ? "Starting the mission…"
              : session.busy
                ? "A mission is running: the next one can start when it ends."
                : "Enter sends · Shift+Enter for a new line"}
          </p>
          {(providers.data ?? []).some((p) => !p.ready) ? (
            <p data-keys className="mt-1 text-xs text-faint">
              A language model marked "no key" needs its key in a .env file next to the project;
              configs/llm.yaml names each one. The keyword parser needs none.
            </p>
          ) : null}
          {fail ? (
            <p role="alert" className="mt-2 rounded-[8px] border border-rule bg-raised px-3 py-2 text-sm">
              {fail.message}
            </p>
          ) : null}
        </form>

        {session.suggestions.length ? (
          <section aria-labelledby="sugg-title">
            <h2 id="sugg-title" className="text-xs font-medium text-muted">
              Ready-made, for where the objects are now
            </h2>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {session.suggestions.map((s) => {
                const Icon = s.source === "workspace" ? Star : Sparkles;
                return (
                  <li key={`${s.source}:${s.text}`}>
                    <button
                      type="button"
                      title={`${s.source === "workspace" ? "The workspace's own task" : "Generated for this layout"}: ${s.text}`}
                      onClick={() => {
                        setText(s.text);
                        setFail(null);
                        box.current?.focus();
                      }}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-rule px-2.5 py-1 text-left text-xs text-ink hover:bg-raised"
                    >
                      <Icon size={12} aria-hidden="true" className="shrink-0 text-muted" />
                      <span className="truncate">{s.title}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <section aria-labelledby="team-title">
          <h2 id="team-title" className="text-xs font-medium text-muted">
            Team
          </h2>
          <ul className="mt-1.5 divide-y divide-hair">
            {Object.entries(session.team)
              .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
              .map(([id, raw]) => {
                const r = raw as { arm?: string; role?: string; payload_kg?: number };
                return (
                  <li key={id} className="flex items-center gap-3 py-1.5 text-sm">
                    <RobotMark id={id} arm={r.arm} />
                    <span className="ml-auto text-xs text-faint tnum">
                      {r.payload_kg != null ? `up to ${kg(r.payload_kg)}` : ""}
                    </span>
                  </li>
                );
              })}
          </ul>
        </section>

        {session.history.length ? (
          <section aria-labelledby="hist-title">
            <h2 id="hist-title" className="text-xs font-medium text-muted">
              Earlier in this session
            </h2>
            <ol className="mt-1.5 divide-y divide-hair">
              {[...session.history].reverse().map((h) => {
                const [kind, title] = statusMark(h.status);
                return (
                  <li key={h.no} className="py-2 text-sm">
                    <div className="flex items-baseline gap-2">
                      <span className="text-xs text-faint tnum">#{h.no}</span>
                      <q className="min-w-0 flex-1 truncate text-ink" title={h.text}>
                        {h.text}
                      </q>
                      {h.run_id ? (
                        <a
                          href={`/runs/${encodeURIComponent(h.run_id)}`}
                          onClick={linkClick}
                          className="shrink-0 text-xs text-muted underline decoration-rule underline-offset-2 hover:text-ink"
                        >
                          Replay
                        </a>
                      ) : null}
                    </div>
                    <OutcomeMark kind={kind} title={title} size={13} className={cn("mt-0.5 text-xs")} />
                  </li>
                );
              })}
            </ol>
          </section>
        ) : null}
      </div>
    </aside>
  );
}

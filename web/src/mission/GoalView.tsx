import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { kg, seconds } from "@/lib/format";
import { PHASE_WORDS, reached } from "@/replay/run";
import { Ref, TextButton, Who } from "./bits";
import { ViewBody } from "./StageBar";
import { useMission, useRun } from "./store";

// The understanding (plan §7.3): what the instruction was read as. The goal as sentences with object and place
// chips, the compiler that read it, what it could not use and why, and the recorded result in a disclosure.
// Each goal links to the tasks that move its object; their robot and state follow the cursor.

const asText = (x: unknown) => (typeof x === "string" ? x : JSON.stringify(x));

/** "keyword" or "provider:model", in plain words. */
function compilerWords(c: string | null | undefined): string {
  if (!c) return "The compiler was not recorded";
  if (c === "keyword") return "Read by the keyword rules, with no language model";
  const [provider, ...model] = c.split(":");
  return model.length ? `Read by ${model.join(":")} (${provider})` : `Read by ${c}`;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="mt-6 first:mt-0">
      <h3 className="text-xs font-medium tracking-[0.02em] text-faint">{title}</h3>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Chip({ kind, children, title }: { kind: "object" | "place"; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1 rounded-[5px] border px-1.5 py-px text-xs whitespace-nowrap",
        kind === "object" ? "border-rule bg-raised text-ink" : "border-dashed border-rule text-ink",
      )}
    >
      <span aria-hidden="true" className="text-faint">
        {kind === "object" ? "■" : "◎"}
      </span>
      {children}
    </span>
  );
}

export function GoalView() {
  const run = useRun();
  const d = useMission((s) => s.derived);
  const mode = useMission((s) => s.mode);
  const focus = useMission((s) => s.task);
  const select = useMission((s) => s.select);
  const seekSeq = useMission((s) => s.seekSeq);
  const pause = useMission((s) => s.pause);
  const u = run.view.understanding;
  const rec = run.log.records.find((r) => r.kind === "understood");
  const decomposed = run.legacy || (run.log.stageStarts().Decomposition ?? Number.POSITIVE_INFINITY) <= d.seq;

  if (!u && !rec)
    return (
      <p className="grid h-full place-items-center px-8 text-center text-sm text-muted">
        The recording holds no reading of the instruction.
      </p>
    );

  if (rec && !reached(rec.seq, d, run.legacy))
    return (
      <p className="grid h-full place-items-center px-8 text-center text-sm text-muted">
        <span>
          The instruction is read at {seconds(rec.t)}.{" "}
          <TextButton
            onClick={() => {
              pause();
              seekSeq(rec.seq);
            }}
          >
            Jump to {seconds(rec.t)}
          </TextButton>
        </span>
      </p>
    );

  const goals = u?.goal ?? [];
  const problems: [string, string, unknown[]][] = u
    ? [
        ["Not understood", "These words matched nothing the robots know, so they are left out.", u.unparsed],
        ["Said what not to do", "Robots carry out goals only: where things should end up.", u.negated],
        ["Needs confirmation", "The run waits for a person before doing the understood part.", u.confirm],
        ["Errors", "", u.errors],
      ]
    : [];
  const shown = problems.filter(([, , list]) => list.length);
  const llm = !!u?.compiler && u.compiler !== "keyword";

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-hair px-5 text-xs text-muted">
        <span>{compilerWords(u?.compiler)}</span>
        <Ref seq={rec?.seq} className="ml-auto" />
      </div>
      <ViewBody label="Goal" className="px-6 py-5">
        <div className="max-w-[760px]">
          <Section title="Instruction">
            <blockquote className="border-l-2 border-rule pl-3 text-md text-ink">
              “{run.view.text}”
            </blockquote>
          </Section>

          <Section title={goals.length > 1 ? `Goal, ${goals.length} parts` : "Goal"}>
            {goals.length ? (
              <ol>
                {goals.map((g, i) => {
                  const [obj = "", place = ""] = [g.args[0], g.args.at(-1)];
                  const o = run.view.objects[obj];
                  const p = run.view.places[place];
                  // the tasks that move this object; the last one ends where the goal wants it
                  const tasks = run.tasks().filter((t) => t.object === obj);
                  const linked = tasks.some((t) => t.id === focus);
                  return (
                    <li
                      key={g.text}
                      data-linked={linked || undefined}
                      className={cn(
                        "grid grid-cols-[22px_1fr] gap-x-2 border-t border-hair py-2.5",
                        linked && "bg-raised",
                      )}
                    >
                      <span className="pl-1 text-sm text-faint tnum">{i + 1}</span>
                      <div className="min-w-0">
                        <p className="text-sm text-ink">{g.sentence || g.text}</p>
                        <p className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <Chip
                            kind="object"
                            title={o?.mass_kg != null ? `${o.kind || "object"}, ${kg(o.mass_kg)}` : o?.kind}
                          >
                            {o?.label ?? obj}
                            {o?.mass_kg != null ? <span className="text-muted">{kg(o.mass_kg)}</span> : null}
                          </Chip>
                          <span aria-hidden="true" className="text-xs text-faint">
                            to
                          </span>
                          <Chip kind="place" title={p?.kind}>
                            {p?.label ?? place}
                          </Chip>
                          {mode === "expert" ? (
                            <span className="ml-1 font-mono text-xs text-muted">{g.text}</span>
                          ) : null}
                        </p>
                        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                          {!decomposed
                            ? "Not yet decomposed into tasks at this moment."
                            : tasks.length
                              ? tasks.map((t) => {
                                  const st = d.tasks[t.id];
                                  const on = focus === t.id;
                                  const reason = run.view.unassignable[t.id] ?? run.view.failed[t.id];
                                  return (
                                    <span key={t.id} className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        aria-pressed={on}
                                        onClick={() => select(on ? undefined : t.id)}
                                        title={t.title}
                                        className={cn(
                                          "underline underline-offset-2 hover:decoration-ink",
                                          on
                                            ? "font-semibold text-ink decoration-ink"
                                            : "text-ink decoration-rule",
                                        )}
                                      >
                                        {t.id}
                                        {t.dst !== place ? `, via ${run.placeLabel(t.dst)}` : ""}
                                      </button>
                                      {st?.robot ? <Who id={st.robot} /> : null}
                                      <span>
                                        {st
                                          ? PHASE_WORDS[st.phase]
                                          : reason && d.checked
                                            ? "not taken"
                                            : "waiting"}
                                      </span>
                                    </span>
                                  );
                                })
                              : "No task moves it: it may already be there."}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="text-sm text-muted">No goal was understood from the instruction.</p>
            )}
          </Section>

          {run.view.unavailable_objects?.length ? (
            <Section title="Not available">
              <p className="text-sm text-muted">
                In the world, but not resting on a place a mission can plan from, so this instruction could
                not use them.
              </p>
              <ul data-unavailable className="mt-1 list-disc pl-5 text-sm text-ink">
                {run.view.unavailable_objects.map((x) => (
                  <li key={x.object}>
                    {x.label}: {x.why}
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}

          {shown.map(([label, hint, list]) => (
            <Section key={label} title={label}>
              {hint ? <p className="text-sm text-muted">{hint}</p> : null}
              <ul className="mt-1 list-disc pl-5 text-sm text-ink">
                {list.map((x) => (
                  <li key={asText(x)}>{asText(x)}</li>
                ))}
              </ul>
            </Section>
          ))}

          <Section title="Recorded result">
            <details className="text-sm">
              <summary className="cursor-pointer text-muted hover:text-ink">
                {rec ? `The compiler's output, record #${rec.seq}` : "The goal as kept in result.json"}
              </summary>
              {llm ? (
                <p className="mt-2 text-xs text-muted">
                  The model's raw reply is not recorded in this build: this is what the compiler made of it.
                </p>
              ) : null}
              <pre className="mt-2 rounded-md border border-hair bg-panel p-2.5 font-mono text-2xs leading-[1.5] whitespace-pre-wrap text-muted">
                {JSON.stringify(rec?.data ?? u, null, 2)}
              </pre>
            </details>
          </Section>
        </div>
      </ViewBody>
    </div>
  );
}

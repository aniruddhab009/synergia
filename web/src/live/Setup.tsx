import { useQuery } from "@tanstack/react-query";
import { Minus, Plus } from "lucide-react";
import { useState } from "react";
import { api } from "@/api/client";
import type { components } from "@/api/schema";
import { cn } from "@/lib/cn";
import { kg } from "@/lib/format";
import { linkClick } from "@/router";
import { TopBar } from "@/runs/RunsPage";
import type { SessionInfo } from "./source";

type Workspace = components["schemas"]["Workspace"];
type Profile = components["schemas"]["RobotProfileInfo"];

const MAX_TEAM = 6;
const MAX_EACH = 3;
const SPEEDS = [0.5, 1, 2, 4] as const;
const PAUSES = [0, 1, 2, 4] as const;

const counts = (w: Workspace | undefined): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of w?.team ?? []) out[r.profile] = (out[r.profile] ?? 0) + 1;
  return out;
};
const same = (a: Record<string, number>, b: Record<string, number>) =>
  Object.keys({ ...a, ...b }).every((k) => (a[k] ?? 0) === (b[k] ?? 0));

function useCatalogue() {
  const ws = useQuery({
    queryKey: ["workspaces"],
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => (await api.GET("/api/workspaces")).data ?? [],
  });
  const robots = useQuery({
    queryKey: ["robots"],
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => (await api.GET("/api/robots")).data ?? [],
  });
  return { ws, robots };
}

function WorkspaceCard({ w, on, onPick }: { w: Workspace; on: boolean; onPick(): void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onPick}
      className={cn(
        "flex h-full flex-col rounded-[10px] border bg-panel p-4 text-left transition-colors duration-[120ms]",
        on ? "border-ink ring-1 ring-ink" : "border-rule hover:border-muted",
      )}
    >
      <span className="text-[15px] leading-snug font-semibold text-ink">{w.title}</span>
      <span className="mt-1.5 line-clamp-2 text-sm text-muted">{w.description || "No description."}</span>
      <span className="mt-auto pt-3 text-xs text-faint tnum">
        {w.places} places · {w.objects} objects · {w.team.length} robot{w.team.length === 1 ? "" : "s"}
        {w.tasks.length ? ` · ${w.tasks.length} ready-made task${w.tasks.length === 1 ? "" : "s"}` : ""}
      </span>
    </button>
  );
}

function RobotRow({
  p,
  n,
  total,
  onChange,
}: {
  p: Profile;
  n: number;
  total: number;
  onChange(n: number): void;
}) {
  const can = n < MAX_EACH && total < MAX_TEAM;
  return (
    <li className="flex items-center gap-4 border-t border-hair py-2.5 first:border-t-0">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink">
          {p.label} <span className="font-normal text-faint">· {p.role}</span>
        </p>
        <p className="truncate text-xs text-muted" title={p.summary}>
          {p.summary}; carries up to {kg(p.payload_kg)}
        </p>
      </div>
      <fieldset className="flex items-center gap-1">
        <legend className="sr-only">{`${p.label}: how many`}</legend>
        <button
          type="button"
          aria-label={`One ${p.label} fewer`}
          disabled={n === 0}
          onClick={() => onChange(n - 1)}
          className="grid size-7 place-items-center rounded-[6px] border border-rule text-muted enabled:hover:text-ink disabled:opacity-40"
        >
          <Minus size={13} aria-hidden="true" />
        </button>
        <output aria-live="polite" className="w-6 text-center text-sm font-medium tnum">
          {n}
        </output>
        <button
          type="button"
          aria-label={`One ${p.label} more`}
          disabled={!can}
          title={
            !can
              ? total >= MAX_TEAM
                ? `A team has at most ${MAX_TEAM} robots`
                : `At most ${MAX_EACH} of each`
              : undefined
          }
          onClick={() => onChange(n + 1)}
          className="grid size-7 place-items-center rounded-[6px] border border-rule text-muted enabled:hover:text-ink disabled:opacity-40"
        >
          <Plus size={13} aria-hidden="true" />
        </button>
      </fieldset>
    </li>
  );
}

type Failure = { code?: string; field?: string; message?: string };

/** The set-up screen (plan §7.1): a workspace from the library and the robots that work in it. Starting builds
 *  the world once; it stays up across missions. Editing the layout comes in a later piece. */
export function Setup({
  current,
  onStarted,
  onBack,
}: {
  current: SessionInfo | null;
  onStarted(s: SessionInfo): void;
  onBack?: () => void;
}) {
  const { ws, robots } = useCatalogue();
  const [pick, setPick] = useState<string | null>(current?.workspace ?? null);
  const [team, setTeam] = useState<Record<string, number> | null>(null);
  const [speed, setSpeed] = useState<number>(current?.speed ?? 1);
  const [pause, setPause] = useState<number>(current?.stage_pause_s ?? 0);
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<Failure | null>(null);

  const list = ws.data ?? [];
  const chosen = list.find((w) => w.name === pick) ?? list[0];
  const own = counts(chosen);
  const now = team ?? own;
  const total = Object.values(now).reduce((a, b) => a + b, 0);
  const custom = team !== null && !same(team, own);
  const groups = [...new Set(list.map((w) => w.category))];

  const start = async (replace = false) => {
    if (!chosen || total === 0) return;
    setBusy(true);
    setFail(null);
    const order = (robots.data ?? []).map((p) => p.profile);
    const members = custom ? order.flatMap((p) => Array<string>(now[p] ?? 0).fill(p)) : null;
    try {
      const { data, error } = await api.POST("/api/session", {
        body: {
          workspace: chosen.name,
          team: members,
          speed,
          stage_pause_s: pause,
          replace_running: replace,
          title: "",
        },
      });
      if (data) onStarted(data);
      else setFail((error ?? { message: "The session could not start." }) as Failure);
    } catch {
      setFail({ code: "unreachable", message: "The Synergia server did not answer." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen min-w-[1280px] bg-page text-ink">
      <TopBar>
        {current ? (
          <a
            href="/mission"
            onClick={(e) => {
              if (!onBack) return linkClick(e);
              e.preventDefault();
              onBack();
            }}
            className="hover:text-ink"
          >
            Mission
          </a>
        ) : (
          <span className="text-muted">Mission</span>
        )}
        <span aria-hidden="true">&nbsp;&nbsp;/&nbsp;&nbsp;</span>
        <span aria-current="page" className="text-muted">
          Set-up
        </span>
      </TopBar>
      <main className="mx-auto grid max-w-[1320px] grid-cols-[minmax(0,1fr)_420px] gap-10 px-8 py-8">
        <section aria-labelledby="ws-title">
          <h1 id="ws-title" className="text-xl font-semibold">
            Set up a live session
          </h1>
          <p className="mt-1.5 max-w-[68ch] text-sm text-muted">
            Choose a workspace and the robots that work in it. The world is built once and stays up across
            missions: each instruction starts from where the last one left the objects.
          </p>
          {ws.isPending ? (
            <p className="mt-8 text-sm text-faint">Reading the workspace library…</p>
          ) : ws.isError || !list.length ? (
            <p className="mt-8 text-sm text-muted">The workspace library could not be read.</p>
          ) : (
            groups.map((g) => (
              <div key={g} className="mt-7">
                <h2 className="text-xs font-semibold tracking-[0.06em] text-faint uppercase">{g}</h2>
                <ul className="mt-2.5 grid grid-cols-2 gap-3 min-[1500px]:grid-cols-3">
                  {list
                    .filter((w) => w.category === g)
                    .map((w) => (
                      <li key={w.name}>
                        <WorkspaceCard
                          w={w}
                          on={w.name === chosen?.name}
                          onPick={() => {
                            setPick(w.name);
                            setTeam(null);
                            setFail(null);
                          }}
                        />
                      </li>
                    ))}
                </ul>
              </div>
            ))
          )}
        </section>

        <aside
          aria-label="Team and start"
          className="self-start rounded-[12px] border border-rule bg-panel p-5"
        >
          <h2 className="text-md font-semibold">{chosen ? chosen.title : "Workspace"}</h2>
          <div className="mt-4 flex items-baseline justify-between">
            <h3 className="text-sm font-medium">Team</h3>
            <span className="text-xs text-faint tnum">
              {total} of at most {MAX_TEAM}
              {custom ? (
                <>
                  {" · "}
                  <button
                    type="button"
                    onClick={() => setTeam(null)}
                    className="text-muted underline underline-offset-2 hover:text-ink"
                  >
                    the workspace's own
                  </button>
                </>
              ) : (
                " · the workspace's own"
              )}
            </span>
          </div>
          <ul className="mt-1">
            {(robots.data ?? []).map((p) => (
              <RobotRow
                key={p.profile}
                p={p}
                n={now[p.profile] ?? 0}
                total={total}
                onChange={(n) => setTeam({ ...now, [p.profile]: n })}
              />
            ))}
          </ul>
          {chosen && robots.data && total === 0 ? (
            <p className="mt-1 text-xs text-fail">A team needs at least one robot.</p>
          ) : null}

          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-hair pt-4 text-sm">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted">Simulation speed</span>
              <select
                value={speed}
                onChange={(e) => setSpeed(Number(e.target.value))}
                className="h-8 rounded-[6px] border border-rule bg-page px-2"
              >
                {SPEEDS.map((s) => (
                  <option key={s} value={s}>
                    {s}× real time
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted">Pause after each decision</span>
              <select
                value={pause}
                onChange={(e) => setPause(Number(e.target.value))}
                className="h-8 rounded-[6px] border border-rule bg-page px-2"
              >
                {PAUSES.map((s) => (
                  <option key={s} value={s}>
                    {s === 0 ? "None" : `${s} s (for a talk)`}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {fail ? (
            <div role="alert" className="mt-4 rounded-[8px] border border-rule bg-raised px-3 py-2.5 text-sm">
              <p>{fail.message}</p>
              {fail.code === "session_busy" ? (
                <button
                  type="button"
                  onClick={() => start(true)}
                  className="mt-2 rounded-[6px] border border-rule px-2.5 py-1 text-xs font-medium hover:bg-panel"
                >
                  Replace it anyway (the mission is cancelled)
                </button>
              ) : null}
            </div>
          ) : null}

          <button
            type="button"
            disabled={!chosen || total === 0 || busy}
            onClick={() => start(false)}
            className="mt-5 h-10 w-full rounded-[8px] bg-ink text-sm font-semibold text-page disabled:opacity-50"
          >
            {busy ? "Building the world…" : current ? "Start a new session" : "Start the session"}
          </button>
          <p className="mt-2 text-xs text-faint">
            {current
              ? "This replaces the running session. Its recorded runs stay in Runs."
              : "Building the world takes a few seconds."}
          </p>
        </aside>
      </main>
    </div>
  );
}

import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileUp, Minus, Plus, RotateCcw, TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "@/api/client";
import { RobotShape } from "@/components/RobotMark";
import { cn } from "@/lib/cn";
import { linkClick } from "@/router";
import { TopBar } from "@/runs/RunsPage";
import { PlanThumb, SetupPlan } from "./SetupPlan";
import {
  byCategory,
  counts,
  type Dict,
  type Draft,
  type Edit,
  gripperWords,
  type Layout,
  type LibraryObject,
  MAX_EACH,
  MAX_TEAM,
  mass,
  members,
  PAUSES,
  type Problem,
  type Profile,
  robotN,
  round,
  type Source,
  SPEEDS,
  sameCounts,
  type Workspace,
} from "./setupDraft";
import type { SessionInfo } from "./source";

const IMPORTED = "Imported";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function useCatalogue() {
  const forever = { staleTime: Number.POSITIVE_INFINITY } as const;
  const ws = useQuery({
    queryKey: ["workspaces"],
    ...forever,
    queryFn: async () => (await api.GET("/api/workspaces")).data ?? [],
  });
  const robots = useQuery({
    queryKey: ["robots"],
    ...forever,
    queryFn: async () => (await api.GET("/api/robots")).data ?? [],
  });
  const objects = useQuery({
    queryKey: ["objects"],
    ...forever,
    queryFn: async () => (await api.GET("/api/objects")).data ?? [],
  });
  return { ws, robots, objects };
}

const outline = (w: Workspace): Layout => ({
  places: w.outline.places,
  objects: w.outline.objects.map((at) => ({ at })),
  robots: w.outline.robots,
});
const layoutOf = (d: Draft): Layout => ({ places: d.places, objects: d.objects, robots: d.robots });

/** A workspace from outside the library: a file imported here, or the one the running session started from
 *  (edited or imported). Kept for this browser tab, so a reload does not lose them. */
type Imported = Extract<Source, { kind: "imported" }> & { id: string; layout: Layout; note: string };
const IMPORTS_KEY = "synergia.imports";
const MAX_IMPORTS = 6;
const FROM_FILE = "From a file on this computer. It is not saved in the library.";
const FROM_SESSION = "The running session's workspace, as it was started: edited or imported.";

function loadImports(): Imported[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(IMPORTS_KEY) ?? "[]");
    return Array.isArray(v) ? (v as Imported[]).filter((x) => x?.kind === "imported" && x.id) : [];
  } catch {
    return [];
  }
}

function saveImports(list: Imported[]) {
  try {
    sessionStorage.setItem(IMPORTS_KEY, JSON.stringify(list));
  } catch {
    // storage full or blocked: the list lasts as long as the page
  }
}

const sameWorkspace = (a: Dict, b: Dict) => JSON.stringify(a) === JSON.stringify(b);

function Card({
  title,
  description,
  facts,
  layout,
  on,
  onPick,
}: {
  title: string;
  description: string;
  facts: string;
  layout: Layout;
  on: boolean;
  onPick(): void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onPick}
      className={cn(
        "flex h-full w-full flex-col overflow-hidden rounded-[10px] border bg-panel text-left transition-colors duration-[120ms]",
        on ? "border-ink ring-1 ring-ink" : "border-rule hover:border-muted",
      )}
    >
      <span className="block border-b border-hair bg-page px-3 py-2">
        <PlanThumb layout={layout} width={320} height={84} />
      </span>
      <span className="flex flex-1 flex-col p-4 pt-3">
        <span className="text-lead leading-snug font-semibold text-ink">{title}</span>
        <span className="mt-1.5 line-clamp-2 text-sm text-muted">{description || "No description."}</span>
        <span className="mt-auto pt-3 text-xs text-faint tnum">{facts}</span>
      </span>
    </button>
  );
}

function RobotCard({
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
  const step =
    "grid size-7 place-items-center rounded-[6px] border border-rule text-muted enabled:hover:text-ink disabled:opacity-40";
  return (
    <li
      className={cn(
        "flex items-center gap-3 rounded-[8px] border px-3 py-2.5 transition-colors duration-[120ms]",
        n ? "border-rule bg-raised" : "border-hair",
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink">{p.label}</p>
        <p className="text-xs text-faint" title={p.summary}>
          {p.role}
        </p>
        <p className="mt-0.5 text-xs text-muted tnum">
          Carries up to {mass(p.carries_kg)} <span className="text-faint">(rated {mass(p.payload_kg)})</span>
          {" · "}
          {gripperWords(p.grippers)}
        </p>
      </div>
      <fieldset className="flex items-center gap-1">
        <legend className="sr-only">{`${p.label}: how many`}</legend>
        <button
          type="button"
          aria-label={`One ${p.label} fewer`}
          disabled={n === 0}
          onClick={() => onChange(n - 1)}
          className={step}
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
          className={step}
        >
          <Plus size={13} aria-hidden="true" />
        </button>
      </fieldset>
    </li>
  );
}

/** "Who can move it": the team's robots that can carry the object, or why none can. */
function Movers({ d, o, labels }: { d: Draft; o: Draft["objects"][number]; labels: Map<string, string> }) {
  const can = d.robots.filter((r) => o.movers.includes(r.profile));
  if (!can.length) {
    const why = [...new Set(Object.entries(o.refusals).map(([p, w]) => `${labels.get(p) ?? p}: ${w}`))];
    return (
      <div>
        <p className="text-sm font-medium text-fail">Nobody in this team</p>
        {why.map((w) => (
          <p key={w} className="text-xs text-muted">
            {w}
          </p>
        ))}
      </div>
    );
  }
  const not = Object.entries(o.refusals);
  return (
    <div>
      <ul className="flex flex-wrap gap-x-2.5 gap-y-1" aria-label={`Robots that can move ${o.label}`}>
        {can.map((r) => {
          const n = robotN(d.robots, r.id);
          return (
            <li key={r.id} className="inline-flex items-center gap-1 text-sm font-semibold">
              <RobotShape n={n} size={11} />
              <span style={{ color: `var(--robot-${n})` }}>{r.id}</span>
            </li>
          );
        })}
      </ul>
      {not.length ? (
        <p className="sr-only">{not.map(([p, w]) => `${labels.get(p) ?? p} cannot: ${w}.`).join(" ")}</p>
      ) : null}
    </div>
  );
}

function Objects({
  d,
  lib,
  labels,
  selected,
  busy,
  onSelect,
  onEdit,
}: {
  d: Draft;
  lib: readonly LibraryObject[];
  labels: Map<string, string>;
  selected: string | null;
  busy: boolean;
  onSelect(id: string | null): void;
  onEdit(e: Edit): void;
}) {
  const free = d.places.filter((p) => p.free);
  const [item, setItem] = useState("");
  const [where, setWhere] = useState("");
  const chosen = lib.some((o) => o.key === item) ? item : (lib[0]?.key ?? "");
  const place = free.some((p) => p.id === where) ? where : (free[0]?.id ?? "");
  const ids = { item: useId(), where: useId() };
  const field = "h-8 rounded-[6px] border border-rule bg-page px-2 text-sm";

  return (
    <div>
      <table className="w-full text-left text-sm">
        <caption className="sr-only">The workspace's objects, where each starts and who can move it</caption>
        <thead className="text-xs text-faint">
          <tr className="border-b border-hair">
            <th scope="col" className="py-2 pr-3 font-medium">
              Object
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              Starts on
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              Who can move it
            </th>
            <th scope="col" className="w-8 py-2">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {d.objects.map((o) => {
            const on = o.id === selected;
            return (
              <tr
                key={o.id}
                data-row={o.id}
                className={cn("border-b border-hair align-top", on && "bg-raised")}
              >
                <td className="py-2.5 pr-3">
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => onSelect(on ? null : o.id)}
                    className="flex items-center gap-2 text-left font-medium hover:underline hover:underline-offset-2"
                    title={
                      on ? "Choose a free place on the plan" : "Select it, then choose a place on the plan"
                    }
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2.5 shrink-0 bg-muted",
                        round(o.kind) ? "rounded-full" : "rounded-[2px]",
                      )}
                    />
                    {o.label}
                  </button>
                  <p className="pl-[18px] text-xs text-faint tnum">
                    {o.kind_label} · {mass(o.mass_kg)}
                  </p>
                  {o.aliases?.length ? (
                    <p data-aliases className="pl-[18px] text-xs text-faint">
                      Say {o.aliases.map((a) => `“${a}”`).join(" or ")}
                    </p>
                  ) : null}
                </td>
                <td className="py-2 pr-3">
                  <select
                    aria-label={`Where ${o.label} starts`}
                    value={o.at}
                    disabled={busy}
                    onChange={(e) => onEdit({ op: "move", object: o.id, place: e.target.value })}
                    className={cn(field, "max-w-[160px]")}
                  >
                    {d.places
                      .filter((p) => p.id === o.at || p.free)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                  </select>
                </td>
                <td className="py-2.5 pr-3">
                  <Movers d={d} o={o} labels={labels} />
                </td>
                <td className="py-2 text-right">
                  <button
                    type="button"
                    aria-label={`Remove ${o.label}`}
                    disabled={busy}
                    onClick={() => onEdit({ op: "remove", object: o.id })}
                    className="grid size-7 place-items-center rounded-[6px] text-faint enabled:hover:bg-raised enabled:hover:text-ink"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </td>
              </tr>
            );
          })}
          {!d.objects.length ? (
            <tr>
              <td colSpan={4} className="py-3 text-sm text-muted">
                No objects yet: add one from the library below.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (chosen && place) onEdit({ op: "add", item: chosen, place });
        }}
      >
        <label className="flex flex-col gap-1" htmlFor={ids.item}>
          <span className="text-xs text-muted">Add from the library</span>
          <select id={ids.item} value={chosen} onChange={(e) => setItem(e.target.value)} className={field}>
            {byCategory(lib).map(([cat, os]) => (
              <optgroup key={cat} label={cat}>
                {os.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label} ({mass(o.mass_kg)})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1" htmlFor={ids.where}>
          <span className="text-xs text-muted">on</span>
          <select
            id={ids.where}
            value={place}
            disabled={!free.length}
            onChange={(e) => setWhere(e.target.value)}
            className={field}
          >
            {free.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={busy || !free.length || !chosen}
          className="flex h-8 items-center gap-1.5 rounded-[6px] border border-rule px-3 text-sm font-medium enabled:hover:bg-raised disabled:opacity-50"
        >
          <Plus size={14} aria-hidden="true" />
          Add
        </button>
        {!free.length ? (
          <p className="pb-1.5 text-xs text-muted">Every place is full: move or remove an object first.</p>
        ) : null}
      </form>
    </div>
  );
}

type Failure = { code?: string; field?: string | null; message?: string };

/** The set-up screen (plan §7.1): a workspace from the library or a file, its objects moved, added or removed
 *  on the plan, and the robots that work in it. Starting builds the world once; it stays up across missions. */
export function Setup({
  current,
  onStarted,
  onBack,
  replayOnly = false,
}: {
  current: SessionInfo | null;
  onStarted(s: SessionInfo): void;
  onBack?: () => void;
  /** the server was started with --replay-only: no session can start here, and the page says so first */
  replayOnly?: boolean;
}) {
  const qc = useQueryClient();
  const { ws, robots, objects } = useCatalogue();
  const [picked, setPicked] = useState<Source | null>(
    current?.workspace ? { kind: "library", name: current.workspace } : null,
  );
  const [imports, setImports] = useState<Imported[]>(loadImports);
  const remember = (item: Imported) =>
    setImports((prev) => {
      const next = [item, ...prev.filter((x) => !sameWorkspace(x.workspace, item.workspace))].slice(
        0,
        MAX_IMPORTS,
      );
      saveImports(next);
      return next;
    });
  const [shelfPick, setShelf] = useState<string | null>(null);
  const [edited, setEdited] = useState<{ ws: Dict; v: number } | null>(null);
  const [team, setTeam] = useState<Record<string, number> | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [speed, setSpeed] = useState<number>(current?.speed ?? 1);
  const [pause, setPause] = useState<number>(current?.stage_pause_s ?? 0);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editFail, setEditFail] = useState<string | null>(null);
  const [problems, setProblems] = useState<{ file: string; list: Problem[] } | null>(null);
  const [fail, setFail] = useState<Failure | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const version = useRef(0);

  // "Change set-up" on a running session starts from its own workspace and team, whatever they were
  const mine = useQuery({
    queryKey: ["session-workspace", current?.session_epoch],
    enabled: !!current,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    queryFn: async () => {
      const { data } = await api.GET("/api/session/workspace");
      if (!data) return null;
      if (data.library_name || !data.workspace) return { team: data.team, item: null };
      const { data: dr } = await api.POST("/api/workspaces/draft", {
        body: { workspace: data.workspace, team: null },
      });
      if (!dr) return { team: data.team, item: null };
      const item: Imported = {
        kind: "imported",
        id: `session-${current?.session_epoch}`,
        workspace: dr.workspace,
        title: current?.title || dr.title,
        own: counts(dr.robots),
        layout: layoutOf(dr),
        note: FROM_SESSION,
      };
      return { team: data.team, item };
    },
  });
  const adopted = useRef(false);

  const list = ws.data ?? [];
  const order = (robots.data ?? []).map((p) => p.profile);
  const labels = new Map((robots.data ?? []).map((p) => [p.profile, p.label]));
  // while the running session's own workspace is being read, nothing else stands in for it
  const waitingMine = !picked && !!current && !current.workspace && mine.isPending;
  const source: Source | null =
    picked && (picked.kind === "imported" || list.some((w) => w.name === picked.name))
      ? picked
      : list[0] && !waitingMine
        ? { kind: "library", name: list[0].name }
        : null;
  const card = source?.kind === "library" ? list.find((w) => w.name === source.name) : undefined;
  const own = source?.kind === "imported" ? source.own : counts(card?.team);
  const now = team ?? own;
  const total = Object.values(now).reduce((a, b) => a + b, 0);
  const chosenTeam = members(order, now, own);
  const base: string | Dict | null =
    source?.kind === "library" ? source.name : source?.kind === "imported" ? source.workspace : null;
  const workspace = edited?.ws ?? base;
  const key = (v: string) => [
    "draft",
    source?.kind === "library" ? source.name : `imported:${source?.id ?? source?.title}`,
    v,
    chosenTeam?.join(",") ?? "own",
  ];
  const draft = useQuery({
    queryKey: key(edited ? `e${edited.v}` : "saved"),
    enabled: workspace !== null && total > 0 && !!robots.data,
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await api.POST("/api/workspaces/draft", {
        body: { workspace: workspace as string | Dict, team: chosenTeam },
      });
      if (!data) throw new Error(error?.message ?? "The workspace could not be read.");
      return data;
    },
  });
  const d = draft.data;

  const pick = (s: Source) => {
    setPicked(s);
    setEdited(null);
    setTeam(null);
    setSelected(null);
    setEditFail(null);
    setFail(null);
  };

  // once: the session's workspace (when it was not a library one) and its team, if that is not the own team
  // biome-ignore lint/correctness/useExhaustiveDependencies: adopted once, when both answers are in
  useEffect(() => {
    const m = mine.data;
    if (!m || adopted.current || !ws.data) return;
    adopted.current = true;
    if (m.item) {
      remember(m.item);
      setPicked(m.item);
      setShelf(IMPORTED);
    }
    const own0 = m.item ? m.item.own : counts(ws.data.find((w) => w.name === current?.workspace)?.team);
    const theirs = counts(m.team.map((profile) => ({ profile })));
    if (m.team.length && !sameCounts(theirs, own0)) setTeam(theirs);
  }, [mine.data, ws.data]);

  useEffect(() => {
    if (!selected) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [selected]);

  const edit = async (e: Edit) => {
    if (workspace === null) return;
    setEditing(true);
    setEditFail(null);
    try {
      const { data, error } = await api.POST("/api/workspaces/draft", {
        body: { workspace, team: chosenTeam, edit: e },
      });
      if (data) {
        const v = ++version.current;
        qc.setQueryData(key(`e${v}`), data);
        setEdited({ ws: data.workspace, v });
        setSelected(null);
      } else setEditFail(error?.message ?? "That change could not be made.");
    } catch {
      setEditFail("The Synergia server did not answer.");
    } finally {
      setEditing(false);
    }
  };

  const importFile = async (f: File) => {
    setProblems(null);
    if (f.size > 200_000) {
      setProblems({ file: f.name, list: [{ field: "file", message: "is larger than 200 kB" }] });
      return;
    }
    const text = await f.text();
    try {
      const { data, error } = await api.POST("/api/workspaces/import", { body: { text, team: null } });
      if (!data) {
        setProblems({
          file: f.name,
          list: [{ field: "file", message: error?.message ?? "could not be read" }],
        });
      } else if (!data.draft) setProblems({ file: f.name, list: data.problems });
      else {
        const item: Imported = {
          kind: "imported",
          id: `file-${Date.now()}`,
          workspace: data.draft.workspace,
          title: data.draft.title,
          own: counts(data.draft.robots),
          layout: layoutOf(data.draft),
          note: FROM_FILE,
        };
        remember(item);
        setShelf(IMPORTED);
        pick(item);
      }
    } catch {
      setProblems({
        file: f.name,
        list: [{ field: "file", message: "could not be sent: the server did not answer" }],
      });
    }
  };

  const start = async (replace = false) => {
    if (workspace === null || total === 0) return;
    setBusy(true);
    setFail(null);
    try {
      const { data, error } = await api.POST("/api/session", {
        body: {
          workspace,
          team: chosenTeam,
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

  const groups = [...new Set(list.map((w) => w.category))];
  const shelves = imports.length ? [IMPORTED, ...groups] : groups;
  // the shelf shown: the one chosen, else the chosen workspace's
  const shelf =
    shelfPick && shelves.includes(shelfPick)
      ? shelfPick
      : source?.kind === "imported"
        ? IMPORTED
        : (card?.category ?? groups[0] ?? "");
  const nobody = d ? d.objects.filter((o) => d.nobody.includes(o.id)) : [];
  const title = d?.title ?? card?.title ?? (source?.kind === "imported" ? source.title : "Workspace");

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
      {replayOnly ? (
        <p className="border-b border-hair bg-panel px-8 py-2.5 text-sm text-muted">
          <span className="font-medium text-ink">This server only replays recorded runs</span> (
          <code className="font-mono text-xs text-ink">--replay-only</code>): look through the set-up freely,
          but no session can start here.{" "}
          <a
            href="/runs"
            onClick={linkClick}
            className="text-ink underline decoration-rule underline-offset-2"
          >
            Open the recorded runs
          </a>
          , or restart with <code className="font-mono text-xs text-ink">synergia serve</code> for live
          missions.
        </p>
      ) : null}
      <main className="mx-auto grid max-w-[1400px] grid-cols-[minmax(0,1fr)_400px] gap-10 px-8 py-8">
        <div className="min-w-0">
          <section aria-labelledby="ws-title">
            <div className="flex items-start justify-between gap-6">
              <div>
                <h1 id="ws-title" className="text-xl font-semibold">
                  Set up a live session
                </h1>
                <p className="mt-1.5 max-w-[68ch] text-sm text-muted">
                  Choose a workspace, arrange its objects and pick the robots that work in it. The world is
                  built once and stays up across missions: each instruction starts from where the last one
                  left the objects.
                </p>
              </div>
              <button
                type="button"
                onClick={() => file.current?.click()}
                className="flex h-8 shrink-0 items-center gap-1.5 rounded-[6px] border border-rule px-3 text-sm text-muted hover:text-ink"
              >
                <FileUp size={14} aria-hidden="true" />
                Import a workspace file…
              </button>
              <input
                ref={file}
                type="file"
                accept=".yaml,.yml,text/yaml"
                className="hidden"
                aria-label="Workspace file (YAML)"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void importFile(f);
                }}
              />
            </div>
            {problems ? (
              <div role="alert" className="mt-4 rounded-[8px] border border-rule bg-raised px-4 py-3 text-sm">
                <div className="flex items-start justify-between gap-4">
                  <p className="font-medium">
                    {problems.file} can't be used yet: {plural(problems.list.length, "thing")} to fix.
                  </p>
                  <button
                    type="button"
                    aria-label="Dismiss"
                    onClick={() => setProblems(null)}
                    className="text-faint hover:text-ink"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
                <ul className="mt-2 space-y-1">
                  {problems.list.map((p) => (
                    <li key={`${p.field}:${p.message}`} className="flex gap-3">
                      <code className="shrink-0 rounded bg-panel px-1.5 py-px font-mono text-2xs text-ink">
                        {p.field}
                      </code>
                      <span className="text-muted">{p.message}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {ws.isPending ? (
              <p className="mt-8 text-sm text-faint">Reading the workspace library…</p>
            ) : ws.isError || !list.length ? (
              <p className="mt-8 text-sm text-muted">The workspace library could not be read.</p>
            ) : (
              <>
                <fieldset className="mt-6 flex flex-wrap gap-1.5">
                  <legend className="sr-only">Kinds of workspace</legend>
                  {shelves.map((g) => (
                    <button
                      key={g}
                      type="button"
                      aria-pressed={g === shelf}
                      onClick={() => setShelf(g)}
                      className={cn(
                        "h-7 rounded-full border px-3 text-xs transition-colors duration-[120ms]",
                        g === shelf
                          ? "border-ink bg-raised font-medium text-ink"
                          : "border-rule text-muted hover:text-ink",
                      )}
                    >
                      {g}{" "}
                      <span className="ml-1 text-faint tnum">
                        {g === IMPORTED ? imports.length : list.filter((w) => w.category === g).length}
                      </span>
                    </button>
                  ))}
                </fieldset>
                <ul aria-label={shelf} className="mt-4 grid grid-cols-3 gap-3">
                  {shelf === IMPORTED && imports.length
                    ? imports.map((item) => (
                        <li key={item.id}>
                          <Card
                            title={item.title}
                            description={item.note}
                            facts={plural(
                              Object.values(item.own).reduce((a, b) => a + b, 0),
                              "robot",
                            )}
                            layout={item.layout}
                            on={source?.kind === "imported" && source.id === item.id}
                            onPick={() => pick(item)}
                          />
                        </li>
                      ))
                    : list
                        .filter((w) => w.category === shelf)
                        .map((w) => (
                          <li key={w.name}>
                            <Card
                              title={w.title}
                              description={w.description}
                              layout={outline(w)}
                              facts={[
                                plural(w.places, "place"),
                                plural(w.objects, "object"),
                                plural(w.team.length, "robot"),
                                ...(w.tasks.length ? [plural(w.tasks.length, "ready-made task")] : []),
                              ].join(" · ")}
                              on={source?.kind === "library" && w.name === source.name}
                              onPick={() => pick({ kind: "library", name: w.name })}
                            />
                          </li>
                        ))}
                </ul>
              </>
            )}
          </section>

          {d ? (
            <section aria-labelledby="edit-title" className="mt-10 border-t border-hair pt-7">
              <div className="flex items-baseline justify-between gap-6">
                <h2 id="edit-title" className="text-lg font-semibold">
                  Arrange the objects
                </h2>
                <p className="flex items-center gap-3 text-xs text-faint tnum">
                  {plural(d.places.length, "place")} · {plural(d.objects.length, "object")}
                  {edited ? (
                    <>
                      <span className="rounded-[4px] border border-rule px-1.5 py-px text-muted">Edited</span>
                      <button
                        type="button"
                        onClick={() => {
                          setEdited(null);
                          setSelected(null);
                          setEditFail(null);
                        }}
                        className="flex items-center gap-1 text-muted underline-offset-2 hover:text-ink hover:underline"
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        Back to the saved layout
                      </button>
                    </>
                  ) : null}
                </p>
              </div>
              <p className="mt-1.5 text-sm text-muted">
                Select an object, on the plan or in the list, then choose a free place for it. A slot holds
                one object; a bin holds many.
              </p>
              <div className="mt-4 grid gap-6 min-[1500px]:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
                <div>
                  <SetupPlan
                    layout={layoutOf(d)}
                    objects={d.objects}
                    selected={selected}
                    busy={editing}
                    onSelect={setSelected}
                    onMove={(object, place) => void edit({ op: "move", object, place })}
                  />
                  {editFail ? (
                    <p role="alert" className="mt-2 text-sm text-fail">
                      {editFail}
                    </p>
                  ) : null}
                  {d.warnings.length ? (
                    <ul aria-label="Layout warnings" className="mt-3 space-y-1">
                      {d.warnings.map((w) => (
                        <li key={w} className="flex items-start gap-2 text-xs text-muted">
                          <TriangleAlert
                            size={13}
                            aria-hidden="true"
                            className="mt-px shrink-0 text-infeasible"
                          />
                          {w}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                <Objects
                  d={d}
                  lib={objects.data ?? []}
                  labels={labels}
                  selected={selected}
                  busy={editing}
                  onSelect={setSelected}
                  onEdit={(e) => void edit(e)}
                />
              </div>
            </section>
          ) : draft.isError ? (
            <p role="alert" className="mt-8 text-sm text-fail">
              {draft.error.message}
            </p>
          ) : null}
        </div>

        <aside
          aria-label="Team and start"
          className="sticky top-6 max-h-[calc(100vh-3rem)] self-start overflow-y-auto rounded-[12px] border border-rule bg-panel p-5"
        >
          <h2 className="text-md font-semibold">{title}</h2>
          <div className="mt-4 flex items-baseline justify-between">
            <h3 className="text-sm font-medium">Team</h3>
            <span className="text-xs text-faint tnum">
              {total} of at most {MAX_TEAM}
              {chosenTeam ? (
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
          <ul className="mt-2 space-y-1.5">
            {(robots.data ?? []).map((p) => (
              <RobotCard
                key={p.profile}
                p={p}
                n={now[p.profile] ?? 0}
                total={total}
                onChange={(n) => setTeam({ ...now, [p.profile]: n })}
              />
            ))}
          </ul>
          {source && robots.data && total === 0 ? (
            <p className="mt-2 text-xs text-fail">A team needs at least one robot.</p>
          ) : null}
          {nobody.length && total ? (
            <p className="mt-3 flex items-start gap-2 text-xs text-muted">
              <TriangleAlert size={13} aria-hidden="true" className="mt-px shrink-0 text-infeasible" />
              <span>
                No robot in this team can carry {nobody.map((o) => o.label).join(", ")}. An instruction that
                moves {nobody.length === 1 ? "it" : "them"} will be refused.
              </span>
            </p>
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
            disabled={replayOnly || workspace === null || total === 0 || busy}
            onClick={() => start(false)}
            className="mt-5 h-10 w-full rounded-[8px] bg-ink text-sm font-semibold text-page disabled:opacity-50"
          >
            {busy ? "Building the world…" : current ? "Start a new session" : "Start the session"}
          </button>
          <p className="mt-2 text-xs text-faint">
            {replayOnly
              ? "Restart the server with synergia ui to start a session here."
              : current
                ? "This replaces the running session. Its recorded runs stay in Runs."
                : edited || source?.kind === "imported"
                  ? "Starts the workspace as arranged here; the library's copy is unchanged."
                  : "Building the world takes a few seconds."}
          </p>
        </aside>
      </main>
    </div>
  );
}

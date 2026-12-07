import { useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";
import type { components } from "@/api/schema";
import { decodeFrames, type Frames, gunzip, type Manifest } from "./frames";
import type { LogRecord } from "./log";

export type RunSummary = components["schemas"]["RunSummary"];
export type RunView = components["schemas"]["RunView"];
export type Verification = components["schemas"]["Verification"];

/** What the API said went wrong, in its own words, with the HTTP status for the empty and error states. */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function failure(res: Response, body: unknown): Promise<ApiFailure> {
  const b = (body ?? {}) as { code?: string; message?: string };
  if (res.status >= 500 || res.status === 0)
    return new ApiFailure(res.status, "unreachable", "The Synergia server did not answer.");
  return new ApiFailure(res.status, b.code ?? "error", b.message ?? res.statusText);
}

/** fetch() throws a TypeError when nothing listens: report it as unreachable, not as a crash. */
async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (e instanceof ApiFailure) throw e;
    throw new ApiFailure(0, "unreachable", "The Synergia server did not answer.");
  }
}

export function useRuns() {
  return useQuery({
    queryKey: ["runs"],
    queryFn: () =>
      guarded(async () => {
        const { data, error, response } = await api.GET("/api/runs");
        if (!data) throw await failure(response, error);
        return data;
      }),
  });
}

export interface ReplayData {
  view: RunView;
  records: LogRecord[];
  /** the log ends in a torn line: shown through the last intact record (§6.1) */
  damaged: boolean;
  frames: Frames | null;
  verification: Verification | null;
}

async function allEvents(id: string): Promise<{ records: LogRecord[]; damaged: boolean }> {
  const records: LogRecord[] = [];
  let since = 0;
  for (;;) {
    const { data, error, response } = await api.GET("/api/runs/{run_id}/events", {
      params: { path: { run_id: id }, query: { since } },
    });
    if (!data) throw await failure(response, error);
    for (const r of data.records) records.push({ ...r, t: r.t ?? 0, data: r.data ?? {} });
    const last = records.at(-1)?.seq ?? since;
    if (data.records.length === 0 || last >= data.last_seq) return { records, damaged: data.damaged };
    since = last;
  }
}

async function frames(id: string): Promise<Frames | null> {
  const m = await api.GET("/api/runs/{run_id}/manifest", { params: { path: { run_id: id } } });
  if (!m.data) return null;
  const res = await fetch(`/api/runs/${encodeURIComponent(id)}/frames`);
  if (!res.ok) return null;
  const raw = await res.arrayBuffer();
  const buf = res.headers.get("x-frames-encoding") === "gzip" ? await gunzip(raw) : raw;
  return decodeFrames(buf, m.data as unknown as Manifest);
}

/** The view, the whole event log, the poses and the verification of one run (`ReplaySource`, plan §6.1). Poses
 *  and verification are optional: a run without them still opens. */
export function useReplay(id: string) {
  return useQuery({
    queryKey: ["replay", id],
    retry: false,
    queryFn: () =>
      guarded(async (): Promise<ReplayData> => {
        const {
          data: view,
          error,
          response,
        } = await api.GET("/api/runs/{run_id}", {
          params: { path: { run_id: id } },
        });
        if (!view) throw await failure(response, error);
        const [events, poses, verify] = await Promise.all([
          view.recording.has_events ? allEvents(id) : Promise.resolve({ records: [], damaged: false }),
          view.recording.has_frames ? frames(id).catch(() => null) : Promise.resolve(null),
          api
            .GET("/api/runs/{run_id}/verify", { params: { path: { run_id: id } } })
            .then((r) => r.data ?? null)
            .catch(() => null),
        ]);
        return { view, ...events, frames: poses, verification: verify };
      }),
  });
}

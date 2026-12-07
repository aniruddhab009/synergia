import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { api } from "@/api/client";
import type { LogRecord } from "@/replay/log";
import { Run } from "@/replay/run";
import type { LiveSource } from "./source";

const VIEW_EVERY_MS = 500; // the run's view is re-read twice a second while it records

/** The live run as a `Run`, rebuilt as it grows. The view comes from `GET /api/runs/{id}` (it reads the files
 *  being written); the records from the stream, cut at the view's last record so the two always agree. Should
 *  the view be ahead of the stream (a page that joined late), the missing records are read from disk. */
export function useLiveRun(source: LiveSource, runId: string, ended: boolean): Run | null {
  const q = useQuery({
    queryKey: ["live-run", runId],
    refetchInterval: ended ? false : VIEW_EVERY_MS,
    refetchIntervalInBackground: true,
    retry: 2,
    queryFn: async () => {
      const { data: view } = await api.GET("/api/runs/{run_id}", { params: { path: { run_id: runId } } });
      if (!view) throw new Error("The run is not readable yet.");
      const last = view.recording.last_seq;
      const held = source.state.runId === runId ? source.records : [];
      const records: LogRecord[] = held.filter((r) => r.seq <= last);
      let since = records.at(-1)?.seq ?? 0;
      while (since < last) {
        const { data } = await api.GET("/api/runs/{run_id}/events", {
          params: { path: { run_id: runId }, query: { since } },
        });
        if (!data?.records.length) break;
        for (const r of data.records)
          if (r.seq === since + 1 && r.seq <= last) {
            records.push({ ...r, t: r.t ?? 0, data: r.data ?? {} });
            since = r.seq;
          }
        if (data.records.at(-1)?.seq !== since) break;
      }
      return { view, records };
    },
  });
  const verify = useQuery({
    queryKey: ["verify", runId],
    enabled: ended,
    retry: false,
    queryFn: async () =>
      (await api.GET("/api/runs/{run_id}/verify", { params: { path: { run_id: runId } } })).data ?? null,
  });

  // the end: read the finished view once more (complete, with its outcome)
  const { refetch } = q;
  useEffect(() => {
    if (ended) void refetch();
  }, [ended, refetch]);

  const prev = useRef<Run | null>(null);
  const run = useMemo(() => {
    if (!q.data) return prev.current;
    const { view, records } = q.data;
    const done = ended && view.recording.state !== "incomplete";
    return new Run(view, records, source.framesFor(runId), verify.data ?? null, false, !done);
  }, [q.data, verify.data, ended, source, runId]);
  prev.current = run;
  return run;
}

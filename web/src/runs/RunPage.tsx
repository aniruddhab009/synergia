import { useMemo } from "react";
import { MissionView } from "@/mission/MissionView";
import { ApiFailure, useReplay } from "@/replay/load";
import { Run } from "@/replay/run";
import { linkClick } from "@/router";
import { Code, Notice, TopBar, Unreachable } from "./RunsPage";

function Crumb({ id }: { id: string }) {
  return (
    <>
      <a href="/runs" onClick={linkClick} className="hover:text-ink">
        Runs
      </a>
      <span aria-hidden="true">&nbsp;&nbsp;/&nbsp;&nbsp;</span>
      <span aria-current="page" className="text-muted">
        {id}
      </span>
    </>
  );
}

/** The loading state keeps the mission view's frame, so nothing jumps when the run arrives (§5.5). */
function Loading({ id }: { id: string }) {
  return (
    <div
      className="grid h-screen min-h-[800px] min-w-[1280px] grid-cols-[minmax(0,1fr)_400px] bg-page min-[1366px]:grid-cols-[minmax(0,1fr)_440px]"
      style={{ gridTemplateRows: "48px 40px minmax(0,1fr) 176px" }}
      aria-busy="true"
    >
      <div className="col-span-2">
        <TopBar>
          <Crumb id={id} />
        </TopBar>
      </div>
      <div className="col-span-2 border-b border-hair bg-panel" />
      <p className="grid place-items-center text-sm text-faint">Loading the recording…</p>
      <div className="row-span-2 border-l border-hair bg-panel" />
      <div className="border-t border-hair bg-panel" />
    </div>
  );
}

export function RunPage({ id, search }: { id: string; search: string }) {
  const q = useReplay(id);
  const run = useMemo(
    () =>
      q.data
        ? new Run(q.data.view, q.data.records, q.data.frames, q.data.verification, q.data.damaged)
        : null,
    [q.data],
  );
  if (q.error) {
    const e = q.error;
    return (
      <div className="min-h-screen bg-page text-ink">
        <TopBar>
          <Crumb id={id} />
        </TopBar>
        {e instanceof ApiFailure && e.code === "unreachable" ? (
          <Unreachable />
        ) : e instanceof ApiFailure && e.status === 404 ? (
          <Notice title="This run is not here">
            <p>
              There is no run called <Code>{id}</Code> in the folder the server is reading.
            </p>
            <p>
              <a href="/runs" onClick={linkClick} className="text-ink underline underline-offset-2">
                See the recorded runs
              </a>
              , or start the server on the folder that holds it with{" "}
              <Code>synergia serve --runs &lt;folder&gt;</Code>.
            </p>
          </Notice>
        ) : (
          <Notice title="This run could not be opened">
            <p>{e.message}</p>
          </Notice>
        )}
      </div>
    );
  }
  if (!run) return <Loading id={id} />;
  return <MissionView key={id} run={run} search={search} />;
}

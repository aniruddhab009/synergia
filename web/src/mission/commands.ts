import { useMemo } from "react";
import { type Command, useCommands } from "@/palette/commands";
import { STAGES } from "@/replay/log";
import type { Run } from "@/replay/run";
import { navigate } from "@/router";
import { VIEWS } from "./StageBar";
import { useMission, useMissionStore } from "./store";

/** The mission view's part of the ⌘K palette (plan §5.5): every stage view, pipeline stage, task and round,
 *  and the actions the bars offer. Each command does exactly what its button or key already does. */
export function useMissionCommands(run: Run, onHelp: () => void) {
  const store = useMissionStore();
  const playing = useMission((s) => s.playing || s.follow);
  const stageOnly = useMission((s) => s.stageOnly);
  const mode = useMission((s) => s.mode);
  const live = useMission((s) => s.live);
  const task = useMission((s) => s.task);

  const fixed = useMemo(() => {
    const s = () => store.getState();
    const seek = (seq: number) => {
      s().pause();
      s().seekSeq(seq);
    };
    const list: Command[] = VIEWS.map((v) => ({
      id: `view-${v.id}`,
      group: "Stage view",
      label: v.label,
      hint: v.hint,
      shortcut: v.key.toUpperCase(),
      keywords: ["view", "stage", "show"],
      run: () => s().setView(v.id),
    }));
    if (!run.legacy) {
      const starts = run.log.stageStarts();
      STAGES.forEach((stage, i) => {
        const seq = starts[stage];
        if (seq !== undefined)
          list.push({
            id: `stage-${i}`,
            group: "Pipeline stage",
            label: stage,
            hint: "go to where it starts",
            shortcut: String(i + 1),
            keywords: ["pipeline", "stage", "seek", "go to"],
            run: () => seek(seq),
          });
      });
      let n = 0;
      for (const r of run.log.records) {
        if (r.kind !== "commit") continue;
        n += 1;
        const round = Number(r.data.round ?? n);
        const award = Object.entries((r.data.award ?? {}) as Record<string, string>)
          .map(([t, robot]) => `${t} → ${robot}`)
          .join(", ");
        list.push({
          id: `round-${r.seq}`,
          group: "Rounds",
          label: `Round ${round} committed`,
          hint: award || "nothing awarded",
          keywords: ["round", "award", "commit", "bidding", ...Object.keys((r.data.award ?? {}) as object)],
          run: () => seek(r.seq),
        });
      }
    }
    return list;
  }, [run, store]);

  const s = () => store.getState();
  const commands: Command[] = [
    ...fixed,
    ...run.tasks().map((t) => ({
      id: `task-${t.id}`,
      group: "Tasks",
      label: `${t.id} · ${t.title}`,
      hint: t.id === task ? "selected: choose to release it" : undefined,
      keywords: ["task", "select", t.object, t.src, t.dst],
      run: () => s().select(t.id === s().task ? undefined : t.id),
    })),
  ];
  if (!run.legacy)
    commands.push({
      id: "play",
      group: "Actions",
      label: playing ? "Pause" : "Play",
      shortcut: "Space",
      keywords: ["play", "pause", "replay", "resume", "stop"],
      run: () => (s().playing || s().follow ? s().pause() : s().play()),
    });
  if (live && !run.legacy)
    commands.push({
      id: "follow",
      group: "Actions",
      label: "Back to live",
      shortcut: "L",
      keywords: ["live", "follow", "now"],
      run: () => s().followLive(),
    });
  commands.push(
    {
      id: "stage-only",
      group: "Actions",
      label: stageOnly ? "Bring the inspector back" : "The stage alone",
      hint: stageOnly ? undefined : "for a projector",
      shortcut: "F",
      keywords: ["full", "focus", "projector", "inspector", "stage"],
      run: () => s().setStageOnly(!s().stageOnly),
    },
    {
      id: "export",
      group: "Actions",
      label: "Export figure…",
      hint: "the stage's view as SVG, PDF or PNG for a report",
      shortcut: "E",
      keywords: ["export", "figure", "svg", "pdf", "png", "report", "download"],
      run: () => s().setExporting(true),
    },
    {
      id: "switch-run",
      group: "Actions",
      label: "Switch run…",
      hint: "the recorded runs, from the left",
      keywords: ["runs", "drawer", "open", "switch"],
      run: () => s().setRunsDrawer(true),
    },
    ...(live
      ? []
      : [
          {
            id: "compare",
            group: "Actions",
            label: "Compare this run with another…",
            hint: "as run A",
            keywords: ["compare", "diff", "versus", "intervention"],
            run: () => navigate(`/compare?a=${encodeURIComponent(run.id)}`),
          },
        ]),
    {
      id: "mode",
      group: "Actions",
      label: mode === "explain" ? "Expert detail" : "Explain detail",
      hint: mode === "explain" ? "exact numbers and each record's fields" : "plain words first",
      keywords: ["mode", "detail", "explain", "expert"],
      run: () => s().setMode(s().mode === "explain" ? "expert" : "explain"),
    },
    {
      id: "help",
      group: "Actions",
      label: "Keyboard shortcuts",
      shortcut: "?",
      keywords: ["keys", "help", "shortcuts"],
      run: onHelp,
    },
  );
  useCommands("mission", commands);
}

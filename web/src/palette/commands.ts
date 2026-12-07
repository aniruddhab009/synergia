import { useEffect, useRef, useSyncExternalStore } from "react";

// What the ⌘K palette offers (plan §5.5): each screen contributes its commands while it is shown (the mission
// view its views, stages, tasks and rounds; every page the runs and the page switches), and the palette lists
// whatever is registered when it opens. A command only calls what a button on the screen already does.

export interface Command {
  id: string;
  /** what the row says */
  label: string;
  /** the group it is listed under */
  group: string;
  /** extra words it is found by */
  keywords?: string[];
  /** the key that does the same, shown at the row's end */
  shortcut?: string;
  /** shown after the label, quieter */
  hint?: string;
  run(): void;
}

const sources = new Map<string, Command[]>();
const subs = new Set<() => void>();
let snapshot: Command[] = [];
let open = false;

function emit() {
  snapshot = [...sources.values()].flat();
  for (const f of subs) f();
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

/** Register `commands` under `source` while the calling component is mounted (and as they change). */
export function useCommands(source: string, commands: Command[]) {
  const latest = useRef(commands);
  latest.current = commands;
  const key = commands.map((c) => `${c.id}\u0000${c.label}\u0000${c.hint ?? ""}`).join("\u0001");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the commands' content
  useEffect(() => {
    // each command runs the latest closure, so a re-render never needs a re-registration
    sources.set(
      source,
      latest.current.map((c) => ({ ...c, run: () => latest.current.find((x) => x.id === c.id)?.run() })),
    );
    emit();
    return () => {
      sources.delete(source);
      emit();
    };
  }, [source, key]);
}

export const useCommandList = () => useSyncExternalStore(subscribe, () => snapshot);

/** The palette's open state, shared so any button can open it. */
const openSubs = new Set<() => void>();
export function setPaletteOpen(on: boolean) {
  if (on === open) return;
  open = on;
  for (const f of openSubs) f();
}
export const usePaletteOpen = () =>
  useSyncExternalStore(
    (f) => {
      openSubs.add(f);
      return () => {
        openSubs.delete(f);
      };
    },
    () => open,
  );

/** Whether a modal (the palette, a dialog) has the keyboard: the page's single-key shortcuts wait. */
export const modalOpen = () =>
  open || !!document.querySelector("dialog[open], [role=dialog][data-state=open]");

export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

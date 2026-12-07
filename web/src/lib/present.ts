import { useSyncExternalStore } from "react";

// Projector mode (plan §5.2): larger type (+2 steps on the scale), lighter surfaces (+0.03 L), 1.5× strokes
// and 3D labels at 1.4×. The tokens live in app.css under `html[data-present]`; this module owns the switch.
// It is saved in this browser, so the room's laptop opens in it; `?present=1` (or `=0`) sets it from a link.

const KEY = "synergia.present";
const subs = new Set<() => void>();

function initial(): boolean {
  if (typeof window === "undefined") return false;
  const q = new URLSearchParams(window.location.search).get("present");
  if (q === "1" || q === "0") {
    save(q === "1");
    return q === "1";
  }
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function save(on: boolean) {
  try {
    window.localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    // private browsing: the switch still works for this page
  }
}

function apply(on: boolean) {
  if (typeof document !== "undefined") document.documentElement.toggleAttribute("data-present", on);
}

let on = initial();
apply(on);

export function setPresent(next: boolean) {
  if (next === on) return;
  on = next;
  save(on);
  apply(on);
  for (const f of subs) f();
}

export const togglePresent = () => setPresent(!on);
export const isPresent = () => on;

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

/** Whether projector mode is on; the component re-renders when it changes. */
export const usePresent = () => useSyncExternalStore(subscribe, isPresent, () => false);

/** The stroke-width factor for drawn lines: 1.5 in projector mode, else 1. */
export const useStroke = () => (usePresent() ? 1.5 : 1);

import { useSyncExternalStore } from "react";

// The light "paper" theme (plan §5.2: report figures and daylight rooms) beside the default dark "stage". The
// tokens live in app.css under `[data-theme]`; this module owns the switch on <html>. Dark stays the default:
// direction C was designed as a dark stage, and light is a mode one chooses for a bright room. The choice is
// saved in this browser; `?theme=light` (or `=dark`) sets it from a link.

export type Theme = "dark" | "light";
const KEY = "synergia.theme";
const subs = new Set<() => void>();

function save(t: Theme) {
  try {
    window.localStorage.setItem(KEY, t);
  } catch {
    // private browsing: the switch still works for this page
  }
}

function initial(): Theme {
  if (typeof window === "undefined") return "dark";
  const q = new URLSearchParams(window.location.search).get("theme");
  if (q === "light" || q === "dark") {
    save(q);
    return q;
  }
  try {
    return window.localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function apply(t: Theme) {
  if (typeof document !== "undefined") document.documentElement.dataset.theme = t;
}

let theme = initial();
apply(theme);

export function setTheme(next: Theme) {
  if (next === theme) return;
  theme = next;
  save(theme);
  apply(theme);
  for (const f of subs) f();
}

export const toggleTheme = () => setTheme(theme === "dark" ? "light" : "dark");
export const getTheme = () => theme;

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

/** The page's theme; the component re-renders when it changes. */
export const useTheme = () => useSyncExternalStore(subscribe, getTheme, () => "dark" as Theme);

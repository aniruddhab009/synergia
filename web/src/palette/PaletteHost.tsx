import { Search } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { togglePresent, usePresent } from "@/lib/present";
import { toggleTheme, useTheme } from "@/lib/theme";
import { navigate } from "@/router";
import { isMac, setPaletteOpen, useCommands, usePaletteOpen } from "./commands";

const load = () => import("./Palette");
const Palette = lazy(load);

/** ⌘K (Ctrl+K elsewhere) opens the palette on every page; the palette itself loads on first use. The page
 *  switches and settings are registered here, the mission view adds its own. */
export function PaletteHost() {
  const open = usePaletteOpen();
  const [loaded, setLoaded] = useState(false);
  const light = useTheme() === "light";
  const present = usePresent();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        setPaletteOpen(!open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  useEffect(() => {
    if (open) setLoaded(true);
  }, [open]);
  // fetched once the page is idle, so the first ⌘K opens at once (the chunk stays out of the first paint)
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 1500));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const id = idle(() => void load());
    return () => cancel(id);
  }, []);

  useCommands("global", [
    {
      id: "page-runs",
      group: "Pages",
      label: "Recorded runs",
      keywords: ["list", "replay"],
      run: () => navigate("/runs"),
    },
    {
      id: "page-compare",
      group: "Pages",
      label: "Compare two runs",
      hint: "the admission check, then side by side",
      keywords: ["compare", "diff", "versus", "intervention", "baseline"],
      run: () => navigate("/compare"),
    },
    {
      id: "page-mission",
      group: "Pages",
      label: "Live mission",
      keywords: ["set-up", "start", "session"],
      run: () => navigate("/mission"),
    },
    {
      id: "theme",
      group: "Settings",
      label: light ? "Dark theme" : "Light theme",
      hint: light ? "the stage" : "for a bright room and report figures",
      keywords: ["theme", "light", "dark", "colour"],
      run: toggleTheme,
    },
    {
      id: "present",
      group: "Settings",
      label: present ? "Leave projector mode" : "Projector mode",
      hint: "larger type and lines",
      keywords: ["presenter", "projector", "present", "large"],
      run: togglePresent,
    },
  ]);

  return loaded ? (
    <Suspense fallback={null}>
      <Palette open={open} />
    </Suspense>
  ) : null;
}

/** The palette's visible door in the top bars, for those who do not know the shortcut. */
export function PaletteButton({ className, compact = false }: { className?: string; compact?: boolean }) {
  const key = isMac() ? "⌘K" : "Ctrl K";
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-keyshortcuts={isMac() ? "Meta+K" : "Control+K"}
      onClick={() => setPaletteOpen(true)}
      title={`Search runs, views, tasks and commands (${key})`}
      className={cn(
        "flex h-7 shrink-0 items-center gap-2 rounded-[6px] border border-rule px-2 text-xs text-muted transition-colors duration-[120ms] hover:text-ink",
        className,
      )}
    >
      <Search size={13} aria-hidden="true" />
      {/* the name keeps the visible key (WCAG 2.5.3): "Search and commands ⌘K" */}
      {compact ? <span className="sr-only">Search and commands</span> : "Search"}
      <kbd className="rounded border border-hair px-1 text-2xs text-faint">{key}</kbd>
    </button>
  );
}

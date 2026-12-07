import { Moon, Sun } from "lucide-react";
import { cn } from "@/lib/cn";
import { toggleTheme, useTheme } from "@/lib/theme";

/** The light-theme switch, beside Projector in every top bar (plan §5.2). Saved in this browser. */
export function ThemeToggle({ className }: { className?: string }) {
  const light = useTheme() === "light";
  return (
    <button
      type="button"
      aria-pressed={light}
      onClick={toggleTheme}
      title={light ? "Light theme is on: press for the dark stage" : "Light theme, for a bright room"}
      className={cn(
        "flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] border border-rule px-2 text-xs transition-colors duration-[120ms]",
        light ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink",
        className,
      )}
    >
      {light ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />}
      Light
    </button>
  );
}

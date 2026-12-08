// A still of the 3D stage for a figure (plan §8.3): the drawn stage registers how to capture itself, and the
// figure dialog asks for one. The stage switches to the light theme for the capture, renders once at the asked
// pixel ratio and hands the picture and its live labels to `build` before switching back.

export interface StillParts {
  /** the WebGL picture, PNG data URL, at `scale` × the stage's size */
  image: string;
  /** the stage's size in CSS pixels */
  width: number;
  height: number;
  /** the stage's box, the labels' layer and each label's anchor wrapper (its top-left is the anchor) */
  origin: DOMRect;
  labels: HTMLElement[];
}

export type Capture = <T>(scale: number, build: (parts: StillParts) => T | Promise<T>) => Promise<T>;

let current: Capture | null = null;
const subs = new Set<() => void>();

export function registerStill(c: Capture | null) {
  current = c;
  for (const f of subs) f();
}

export const stillCapture = () => current;

export function subscribeStill(f: () => void) {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
}

/** Two frames: the time a theme change takes to reach the styles, the labels and the scene. */
export const twoFrames = () =>
  new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok())));

import type { components } from "@/api/schema";

// The set-up screen's model (plan §7.1). A workspace is edited as a draft: the screen holds the workspace dict,
// sends it back with one edit, and the server answers with the next draft, checked. Nothing is stored on the
// server until Start sends the dict (or the library name, while it is unchanged) to POST /api/session.

export type Workspace = components["schemas"]["Workspace"];
export type Profile = components["schemas"]["RobotProfileInfo"];
export type LibraryObject = components["schemas"]["LibraryObject"];
export type Draft = components["schemas"]["WorkspaceDraft"];
export type DraftPlace = components["schemas"]["DraftPlace"];
export type DraftObject = components["schemas"]["DraftObject"];
export type DraftRobot = components["schemas"]["DraftRobot"];
export type Problem = components["schemas"]["Problem"];
export type Edit = components["schemas"]["DraftEdit"];
export type Dict = Record<string, unknown>;

/** What the draft starts from: a library workspace, or a file the user imported (kept until another import). */
export type Source =
  | { kind: "library"; name: string }
  | { kind: "imported"; id?: string; workspace: Dict; title: string; own: Record<string, number> };

/** The places, objects and robots a plan draws: a card's outline, or a draft. */
export interface Layout {
  places: DraftPlace[];
  /** where each object stands: its place, with its kind and id when known */
  objects: { at: string; id?: string; kind?: string }[];
  robots: DraftRobot[];
}

export const MAX_TEAM = 6;
export const MAX_EACH = 3;

/** Simulation speeds and demo pauses offered at set-up and while the session runs. */
export const SPEEDS = [0.5, 1, 2, 4] as const;
export const PAUSES = [0, 1, 2, 4] as const;

/** The offered values, with the current one too when the session was started with another (the CLI, say). */
export const choices = (offered: readonly number[], current: number) =>
  offered.includes(current) ? [...offered] : [...offered, current].sort((a, b) => a - b);

export const counts = (robots: readonly { profile: string }[] | undefined): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of robots ?? []) out[r.profile] = (out[r.profile] ?? 0) + 1;
  return out;
};

export const sameCounts = (a: Record<string, number>, b: Record<string, number>) =>
  Object.keys({ ...a, ...b }).every((k) => (a[k] ?? 0) === (b[k] ?? 0));

/** The team as profiles, in catalogue order (R1 is the first), or null for the workspace's own. */
export function members(order: readonly string[], n: Record<string, number>, own: Record<string, number>) {
  if (sameCounts(n, own)) return null;
  return order.flatMap((p) => Array<string>(n[p] ?? 0).fill(p));
}

/** A robot's colour and shape index: its place in the team, 1-based (as the mission view numbers them). */
export const robotN = (robots: readonly DraftRobot[], id: string) =>
  Math.max(1, robots.findIndex((r) => r.id === id) + 1);

/** Round items and cans are drawn as circles, the rest as squares (as on the mission plan). */
export const round = (kind: string | undefined) => kind === "fruit" || kind === "cylinder";

/** The metres a plan shows: every place and dock, with room around them for labels. */
export function extent(l: Layout, pad = 0.45) {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of l.places) {
    xs.push(p.x - p.radius, p.x + p.radius);
    ys.push(p.y - p.radius, p.y + p.radius);
  }
  for (const r of l.robots) {
    xs.push(r.x - 0.2, r.x + 0.2);
    ys.push(r.y - 0.2, r.y + 0.2);
  }
  if (!xs.length) return { x0: -1, y0: -1, x1: 1, y1: 1 };
  return {
    x0: Math.min(...xs) - pad,
    y0: Math.min(...ys) - pad,
    x1: Math.max(...xs) + pad,
    y1: Math.max(...ys) + pad,
  };
}

/** Metres to pixels for a plan of `w` × `h`, north up, the workspace centred. */
export function projector(l: Layout, w: number, h: number, pad?: number) {
  const b = extent(l, pad);
  const s = Math.min(w / (b.x1 - b.x0), h / (b.y1 - b.y0));
  const ox = (w - (b.x1 - b.x0) * s) / 2;
  const oy = (h - (b.y1 - b.y0) * s) / 2;
  return {
    s,
    at: (x: number, y: number): [number, number] => [ox + (x - b.x0) * s, oy + (b.y1 - y) * s],
  };
}

/** Where the objects on one place sit, in pixels from its centre: one in the middle, a bin's several in a
 *  small ring so each stays visible and can be picked. */
export function spread(n: number, gap: number): [number, number][] {
  if (n <= 1) return [[0, 0]];
  return Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
    const r = gap / (2 * Math.sin(Math.PI / n));
    return [Math.cos(a) * r, Math.sin(a) * r] as [number, number];
  });
}

const GRIPPERS: Record<string, string> = {
  parallel: "two-finger gripper",
  adaptive: "adaptive gripper",
  wide: "wide gripper",
  cylindrical: "cylinder gripper",
};
export const gripperWords = (g: readonly string[]) => g.map((x) => GRIPPERS[x] ?? `${x} gripper`).join(", ");

/** The library objects grouped by category, in file order. */
export function byCategory(lib: readonly LibraryObject[]): [string, LibraryObject[]][] {
  const out = new Map<string, LibraryObject[]>();
  for (const o of lib) out.set(o.category, [...(out.get(o.category) ?? []), o]);
  return [...out];
}

const upTo2 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });
/** A mass as people say it: 0.75 kg, 0.6 kg, 12.5 kg, never 0.750 kg. */
export const mass = (k: number) => `${upTo2.format(k)} kg`;

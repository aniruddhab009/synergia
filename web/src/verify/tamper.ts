import {
  byCodePoint,
  canonicalBytes,
  canonicalInt,
  type IntJson,
  JsonFloat,
  parseIntJson,
} from "./canonical-int";
import { type Bundle, sha256Hex } from "./verify";

// The tamper demonstration (plan §9.3): edit one award in an in-memory copy of the run's ledger.json, then let
// the browser and Python check the edited bytes. The run on disk is never touched.
//
// The copy is written back in Python's own format (`json.dumps(indent=2, sort_keys=True)`, as RunDir writes
// ledger.json), so an unedited round-trip gives the stored bytes exactly and the edit is the only difference.

/** Python's json.dumps(v, indent, sort_keys=True, ensure_ascii=True), for values read by parseIntJson. */
export function pythonDumps(v: IntJson, indent = 2, level = 0): string {
  if (v instanceof JsonFloat) return v.text;
  if (v === null || typeof v !== "object") return canonicalInt(v);
  const pad = " ".repeat(indent * (level + 1));
  const end = " ".repeat(indent * level);
  if (Array.isArray(v)) {
    if (!v.length) return "[]";
    return `[\n${v.map((x) => pad + pythonDumps(x, indent, level + 1)).join(",\n")}\n${end}]`;
  }
  const keys = Object.keys(v).sort(byCodePoint);
  if (!keys.length) return "{}";
  return `{\n${keys.map((k) => `${pad}${canonicalInt(k)}: ${pythonDumps(v[k] as IntJson, indent, level + 1)}`).join(",\n")}\n${end}}`;
}

export interface AwardEdit {
  /** the block's index in the ledger */
  block: number;
  task: string;
  robot: string;
  /** also recompute the award hash, as a careful forger would: the robots' endorsements still name the old one */
  rehash: boolean;
}

type Obj = Record<string, IntJson>;

/** The ledger's blocks (read-only view) for the editor: index, round and award. */
export function ledgerBlocks(
  bundle: Bundle,
): { index: number; round: number; award: Record<string, string> }[] {
  const raw = bundle.files["ledger.json"];
  if (!raw) return [];
  try {
    const l = parseIntJson(new TextDecoder().decode(raw)) as Obj;
    return ((l.blocks as Obj[]) ?? []).map((b, i) => ({
      index: typeof b.index === "number" ? b.index : i,
      round: Number(b.round),
      award: Object.fromEntries(Object.entries((b.award as Obj) ?? {}).map(([t, r]) => [t, String(r)])),
    }));
  } catch {
    return [];
  }
}

/** A copy of the bundle whose ledger.json has one award edited. Every other file is the same bytes. */
export async function editAward(bundle: Bundle, edit: AwardEdit): Promise<Bundle> {
  const raw = bundle.files["ledger.json"];
  if (!raw) throw new Error("This run has no ledger to edit.");
  const ledger = parseIntJson(new TextDecoder().decode(raw)) as Obj;
  const block = (ledger.blocks as Obj[] | undefined)?.[edit.block];
  if (!block) throw new Error(`The ledger has no block ${edit.block}.`);
  const award = block.award as Obj;
  if (!(edit.task in award)) throw new Error(`Block ${edit.block} awards no task ${edit.task}.`);
  award[edit.task] = edit.robot;
  if (edit.rehash)
    block.award_hash = await sha256Hex(canonicalBytes({ round: block.round, assignment: award }));
  return {
    legacy: bundle.legacy,
    files: { ...bundle.files, "ledger.json": new TextEncoder().encode(pythonDumps(ledger)) },
  };
}

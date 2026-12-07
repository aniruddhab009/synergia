import { verifyAsync } from "@noble/ed25519";
import { byCodePoint, canonicalBytes, FloatError, type IntJson, parseIntJson } from "./canonical-int";

// The browser's own check of a run's signed records (plan §9.3), mirroring Python's `ledger.verify_blocks` and
// `runs/verify.py` check by check. Every check runs over the stored bytes: signatures over `payload_hex` and the
// blocks' stored payloads, hashes over `taskgraph.canonical.json` and over integer-only canonical JSON. Nothing is
// re-encoded from parsed floats. A missing file makes its checks "unavailable", never a silent pass; a legacy run's
// messages and graph, which have no stored bytes, are "checked by Python only".
//
// The award itself is not re-derived here: the allocator lives in Python ("award recomputed", Python only).

export const BUNDLE_FILES = [
  "ledger.json",
  "messages.jsonl",
  "taskgraph.json",
  "taskgraph.canonical.json",
] as const;
export type FileName = (typeof BUNDLE_FILES)[number];

/** A run's verification files as stored. `legacy`: a v0.5 run, recorded before stored bytes existed. */
export interface Bundle {
  files: Partial<Record<FileName, Uint8Array>>;
  legacy: boolean;
}

export type Status = "pass" | "fail" | "unavailable" | "python_only";

export interface Check {
  key: string;
  group: "ledger" | "graph" | "block" | "message";
  /** what was checked, in plain words */
  label: string;
  status: Status;
  /** why it passed or failed, in plain words */
  detail: string;
  /** block checks: the block's index and the check's number in Python's order (1 to 10) */
  block?: number;
  step?: number;
  /** message checks: the line in messages.jsonl (from 0) and the message */
  line?: number;
  message?: { type: string; sender: string; round: number };
}

export type BrowserVerdict = "verified" | "not_verified" | "incomplete" | "no_ledger";

export interface BrowserVerification {
  verdict: BrowserVerdict;
  checks: Check[];
  counts: Record<Status, number>;
}

export const GENESIS = "0".repeat(64);

// ---------------------------------------------------------------------------------------------- bytes

export const toHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** Hex as Python's bytes.fromhex reads what Python wrote (.hex(): lowercase, no spaces); null when malformed. */
export function fromHex(h: unknown): Uint8Array | null {
  if (typeof h !== "string" || h.length % 2 || !/^[0-9a-fA-F]*$/.test(h)) return null;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}

export async function sha256Hex(b: Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>)));
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const ascii = new TextEncoder();

async function signed(
  sig: Uint8Array | null,
  msg: Uint8Array | null,
  key: Uint8Array | null,
): Promise<boolean> {
  if (!sig || !msg || !key || sig.length !== 64 || key.length !== 32) return false;
  try {
    // RFC 8032's stricter rules, the closer match to libsodium (PyNaCl) than ZIP 215's
    return await verifyAsync(sig, msg, key, { zip215: false });
  } catch {
    return false;
  }
}

/** The signed message a stored payload holds, as JSON; null when the bytes are not UTF-8 JSON. */
function payloadOf(bytes: Uint8Array | null): Record<string, unknown> | null {
  if (!bytes) return null;
  try {
    const v = JSON.parse(utf8.decode(bytes));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** By value, as Python's == on parsed JSON (key order ignored, list order kept). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  const ob = b as Record<string, unknown>;
  return (
    ka.length === kb.length && ka.every((k) => Object.hasOwn(ob, k) && deepEqual((a as never)[k], ob[k]))
  );
}

// ---------------------------------------------------------------------------------------------- blocks

const BLOCK_KEYS = [
  "index",
  "round",
  "graph_hash",
  "participants",
  "award",
  "award_hash",
  "bids_digest",
  "endorsements",
  "endorse_payloads",
  "prev",
] as const;

/** The fields Python's block hash covers (`asdict(Block)`): the stored block without `hash`, and `bid_sets` null
 *  when an older block has none. Throws TypeError, as Python's `Block.from_dict` does, on a missing or extra field. */
export function blockFields(stored: Record<string, unknown>): Record<string, unknown> {
  const extra = Object.keys(stored).filter(
    (k) => k !== "hash" && k !== "bid_sets" && !(BLOCK_KEYS as readonly string[]).includes(k),
  );
  const missing = BLOCK_KEYS.filter((k) => !(k in stored));
  if (missing.length || extra.length)
    throw new TypeError(
      missing.length
        ? `a block lacks ${missing.join(", ")}`
        : `a block has unknown fields: ${extra.join(", ")}`,
    );
  const out: Record<string, unknown> = {};
  for (const k of BLOCK_KEYS) out[k] = stored[k];
  out.bid_sets = stored.bid_sets ?? null;
  return out;
}

/** sha256 of canonical JSON, or why it cannot be computed here (a float in the input, a malformed value). */
async function canonicalHash(v: unknown): Promise<{ hash: string } | { why: string }> {
  try {
    return { hash: await sha256Hex(canonicalBytes(v)) };
  } catch (e) {
    if (e instanceof FloatError)
      return { why: `its input holds a float (${e.text}), which only Python can hash` };
    return { why: `its input cannot be encoded (${(e as Error).message})` };
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const keysOf = (v: unknown) => (isObj(v) ? Object.keys(v) : []);
const sameSet = (a: string[], b: Set<string>) => a.length === b.size && a.every((x) => b.has(x));

const STEPS: Record<number, string> = {
  1: "Index",
  2: "Link to the previous block",
  3: "Same task graph as the run",
  4: "Endorsers are the participants",
  5: "Award hash recomputed",
  6: "Awarded robots took part",
  7: "Endorsements signed",
  8: "Bid sets signed",
  9: "Bid digest recomputed",
  10: "Block hash recomputed",
};

interface Ctx {
  keys: Map<string, Uint8Array | null>;
  graphHash: string | null;
  checks: Check[];
}

/** Checks 1 to 10 of one block, in Python's order. Returns the block's recomputed hash for the next link. */
async function checkBlock(ctx: Ctx, i: number, stored: unknown, prev: string | null): Promise<string | null> {
  const push = (step: number, status: Status, detail: string) =>
    ctx.checks.push({
      key: `block-${i}-${step}`,
      group: "block",
      label: STEPS[step] as string,
      status,
      detail,
      block: i,
      step,
    });
  if (!isObj(stored)) {
    push(1, "fail", "The block is not a JSON object.");
    return null;
  }
  let fields: Obj;
  try {
    fields = blockFields(stored);
  } catch (e) {
    push(1, "fail", `Malformed block: ${(e as Error).message}.`);
    return null;
  }
  const b = fields as {
    index: unknown;
    round: unknown;
    graph_hash: unknown;
    participants: unknown;
    award: unknown;
    award_hash: unknown;
    bids_digest: unknown;
    endorsements: unknown;
    endorse_payloads: unknown;
    prev: unknown;
    bid_sets: unknown;
  };

  // 1. index
  push(
    1,
    b.index === i ? "pass" : "fail",
    b.index === i
      ? `Block ${i} is at position ${i}.`
      : `Wrong index: expected ${i}, found ${String(b.index)}.`,
  );

  // 2. the link to the previous block's recomputed hash
  if (prev === null) push(2, "unavailable", "The previous block's hash could not be recomputed.");
  else if (b.prev === prev)
    push(
      2,
      "pass",
      i === 0 ? "The first block starts the chain." : `Links to block ${i - 1}'s recomputed hash.`,
    );
  else push(2, "fail", "Broken link: this block does not point to the previous block's contents.");

  // 3. the run's task graph
  if (ctx.graphHash === null) push(3, "unavailable", "The ledger names no task graph.");
  else
    push(
      3,
      b.graph_hash === ctx.graphHash ? "pass" : "fail",
      b.graph_hash === ctx.graphHash
        ? "Signed for the run's task graph."
        : "Belongs to a different task graph.",
    );

  // 4. participants = endorsement keys = endorse-payload keys
  const parts = new Set(Array.isArray(b.participants) ? b.participants.map(String) : []);
  const ok4 =
    parts.size > 0 && sameSet(keysOf(b.endorsements), parts) && sameSet(keysOf(b.endorse_payloads), parts);
  push(
    4,
    ok4 ? "pass" : "fail",
    ok4 ? `${parts.size} participants, each endorsed.` : "The endorsements do not match the participants.",
  );

  // 5. the award hash, recomputed over integer-only canonical JSON
  const ah = await canonicalHash({ round: b.round, assignment: b.award });
  if ("why" in ah) push(5, "unavailable", `Not recomputed: ${ah.why}.`);
  else
    push(
      5,
      ah.hash === b.award_hash ? "pass" : "fail",
      ah.hash === b.award_hash
        ? "The stored award hashes to the hash every robot endorsed."
        : "The stored award does not match its hash: the award was altered.",
    );

  // 6. awarded robots ⊆ participants
  const outsiders = isObj(b.award)
    ? [...new Set(Object.values(b.award).map(String))].filter((r) => !parts.has(r))
    : ["?"];
  push(
    6,
    outsiders.length ? "fail" : "pass",
    outsiders.length
      ? `A task was awarded to a robot that did not take part (${outsiders.join(", ")}).`
      : "Every awarded robot took part.",
  );

  // 7. each participant's ENDORSE over the block's stored payload
  const sorted = [...parts].sort(byCodePoint);
  let why7 = "";
  for (const r of sorted) {
    if (!ctx.keys.has(r)) {
      why7 = `Unknown robot ${r}: no public key.`;
      break;
    }
    const raw = fromHex((b.endorse_payloads as Obj)[r]);
    const good = await signed(fromHex((b.endorsements as Obj)[r]), raw, ctx.keys.get(r) ?? null);
    const msg = good ? payloadOf(raw) : null;
    if (!msg) {
      why7 = `Bad endorsement signature from ${r}.`;
      break;
    }
    if (
      msg.type !== "ENDORSE" ||
      msg.sender !== r ||
      msg.round !== b.round ||
      msg.graph_hash !== b.graph_hash
    ) {
      why7 = `${r}'s endorsement is for another round, graph or sender.`;
      break;
    }
    const body = isObj(msg.body) ? msg.body : {};
    if (body.award_hash !== b.award_hash) {
      why7 = `${r} endorsed a different award.`;
      break;
    }
    if (body.bids_digest !== b.bids_digest) {
      why7 = `${r} endorsed a different set of bids.`;
      break;
    }
  }
  if (!ok4) push(7, "unavailable", "Not checked: the endorsements do not match the participants.");
  else
    push(
      7,
      why7 ? "fail" : "pass",
      why7 || `All ${sorted.length} endorsements are signed for this round, graph, award and bid digest.`,
    );

  // 8 and 9. the stored, signed bid sets and their digest (older blocks have none)
  if (b.bid_sets === null) {
    push(8, "unavailable", "This block was written before bid sets were stored.");
    push(9, "unavailable", "No stored bid sets to digest.");
  } else if (!isObj(b.bid_sets) || !sameSet(Object.keys(b.bid_sets), parts)) {
    push(8, "fail", "The bid sets do not match the participants.");
    push(9, "unavailable", "Not recomputed: the bid sets do not match the participants.");
  } else {
    const sets = b.bid_sets as Record<string, unknown>;
    let why8 = "";
    for (const r of sorted) {
      const s = sets[r];
      const raw = isObj(s) ? fromHex(s.payload) : null;
      const good =
        isObj(s) && ctx.keys.has(r) && (await signed(fromHex(s.sig), raw, ctx.keys.get(r) ?? null));
      const msg = good ? payloadOf(raw) : null;
      if (!msg) {
        why8 = `Bad bid signature from ${r}.`;
        break;
      }
      if (
        msg.type !== "BID_SET" ||
        msg.sender !== r ||
        msg.round !== b.round ||
        msg.graph_hash !== b.graph_hash
      ) {
        why8 = `${r}'s bids are for another round, graph or sender.`;
        break;
      }
    }
    push(
      8,
      why8 ? "fail" : "pass",
      why8 || `All ${sorted.length} bid sets are signed for this round and graph.`,
    );
    const sigs = sorted.map((r) => (sets[r] as Obj).sig);
    if (sigs.some((s) => typeof s !== "string")) push(9, "fail", "A bid set has no signature.");
    else {
      const digest = await sha256Hex(ascii.encode((sigs as string[]).join("")));
      push(
        9,
        digest === b.bids_digest ? "pass" : "fail",
        digest === b.bids_digest
          ? "The bid digest matches the signed bids."
          : "The bid digest does not match the signed bids.",
      );
    }
  }

  // 10. the block hash, recomputed, against the stored one
  const bh = await canonicalHash(fields);
  if ("why" in bh) {
    push(10, "unavailable", `Not recomputed: ${bh.why}.`);
    return null;
  }
  push(
    10,
    bh.hash === stored.hash ? "pass" : "fail",
    bh.hash === stored.hash
      ? "The stored block hash matches the block's contents."
      : "The stored block hash does not match the block's contents.",
  );
  return bh.hash;
}

// ---------------------------------------------------------------------------------------------- messages

async function checkMessages(ctx: Ctx, bundle: Bundle, blocks: Obj[]): Promise<void> {
  const raw = bundle.files["messages.jsonl"];
  if (!raw) {
    ctx.checks.push({
      key: "messages",
      group: "message",
      label: "Signed messages",
      status: "unavailable",
      detail: "This run has no messages.jsonl, so its messages cannot be checked.",
    });
    return;
  }
  let text: string;
  try {
    text = utf8.decode(raw);
  } catch {
    ctx.checks.push({
      key: "messages",
      group: "message",
      label: "Signed messages",
      status: "fail",
      detail: "messages.jsonl is not UTF-8 text.",
    });
    return;
  }
  let i = -1;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (!line.trim()) continue;
    i++;
    let rec: Obj;
    try {
      const v = JSON.parse(line);
      if (!isObj(v)) throw new Error();
      rec = v;
    } catch {
      ctx.checks.push({
        key: `msg-${i}`,
        group: "message",
        label: `Line ${i + 1}`,
        status: "fail",
        detail: "Not a message record.",
        line: i,
      });
      continue;
    }
    const message = { type: String(rec.type), sender: String(rec.sender), round: Number(rec.round) };
    const push = (status: Status, detail: string) =>
      ctx.checks.push({
        key: `msg-${i}`,
        group: "message",
        label: `${message.type} from ${message.sender}`,
        status,
        detail,
        line: i,
        message,
      });
    if (rec.payload_hex === undefined) {
      push("python_only", "Recorded before signed bytes were stored: checked by Python only.");
      continue;
    }
    const sender = String(rec.sender);
    if (!ctx.keys.has(sender)) {
      push("fail", `Unknown sender ${sender}: no public key.`);
      continue;
    }
    const bytes = fromHex(rec.payload_hex);
    if (!(await signed(fromHex(rec.sig), bytes, ctx.keys.get(sender) ?? null))) {
      push(
        "fail",
        "The signature does not hold over the stored bytes: the payload or the signature was altered.",
      );
      continue;
    }
    const p = payloadOf(bytes);
    if (!p) {
      push("fail", "The signed bytes are not a JSON message.");
      continue;
    }
    const differ = (["type", "sender", "round", "graph_hash", "body"] as const).filter(
      (k) => !deepEqual(p[k], rec[k]),
    );
    if (differ.length) {
      push("fail", `Signed, but the readable record differs from the signed bytes in: ${differ.join(", ")}.`);
      continue;
    }
    if (ctx.graphHash !== null && p.graph_hash !== ctx.graphHash) {
      push("fail", "Signed for a different task graph than the run's.");
      continue;
    }
    if (p.type === "ENDORSE") {
      const blk = blocks.find((b) => b.round === p.round);
      const body = isObj(p.body) ? p.body : {};
      if (!blk) {
        push(
          "unavailable",
          "Signed. No block was committed for this round, so its award hash cannot be compared.",
        );
        continue;
      }
      if (body.award_hash !== blk.award_hash || body.bids_digest !== blk.bids_digest) {
        push(
          "fail",
          `Signed, but it endorses a different ${body.award_hash !== blk.award_hash ? "award" : "set of bids"} than the round's block.`,
        );
        continue;
      }
      push("pass", `Signed by ${sender}; endorses the award and the bids in block ${String(blk.index)}.`);
      continue;
    }
    push("pass", `Signed by ${sender} over the stored bytes; the record matches them.`);
  }
}

// ---------------------------------------------------------------------------------------------- graph

async function checkGraph(ctx: Ctx, bundle: Bundle): Promise<void> {
  const canon = bundle.files["taskgraph.canonical.json"];
  const readable = bundle.files["taskgraph.json"];
  const push = (key: string, label: string, status: Status, detail: string) =>
    ctx.checks.push({ key, group: "graph", label, status, detail });
  const A = "graph-hash";
  const B = "graph-content";
  const LA = "Signed graph bytes";
  const LB = "Readable graph matches";
  if (ctx.graphHash === null) {
    push(A, LA, "unavailable", "The ledger names no task graph.");
    push(B, LB, "unavailable", "The ledger names no task graph.");
    return;
  }
  if (!canon) {
    const st: Status = bundle.legacy ? "python_only" : "unavailable";
    const why = bundle.legacy
      ? "Recorded before the graph's signed bytes were stored: checked by Python only."
      : "This run has no taskgraph.canonical.json.";
    push(A, LA, st, why);
    push(B, LB, st, why);
    return;
  }
  const h = await sha256Hex(canon);
  push(
    A,
    LA,
    h === ctx.graphHash ? "pass" : "fail",
    h === ctx.graphHash
      ? "The stored canonical graph hashes to the graph every robot signed."
      : "The stored canonical graph does not hash to the graph the robots signed: it was altered.",
  );
  if (!readable) {
    push(B, LB, "unavailable", "This run has no taskgraph.json.");
    return;
  }
  try {
    const c = JSON.parse(utf8.decode(canon)) as Obj;
    const r = JSON.parse(utf8.decode(readable)) as Obj;
    const same = deepEqual(
      { tasks: c.tasks ?? [], edges: c.edges ?? [] },
      { tasks: r.tasks ?? [], edges: r.edges ?? [] },
    );
    const stored = r.hash === undefined || r.hash === null || r.hash === ctx.graphHash;
    push(
      B,
      LB,
      same && stored ? "pass" : "fail",
      !same
        ? "taskgraph.json's tasks or edges differ from the signed bytes."
        : stored
          ? "taskgraph.json says exactly what was signed."
          : "taskgraph.json names another graph hash.",
    );
  } catch {
    push(B, LB, "fail", "A task graph file is not readable JSON.");
  }
}

// ---------------------------------------------------------------------------------------------- the run

export function countOf(checks: Check[]): Record<Status, number> {
  const c: Record<Status, number> = { pass: 0, fail: 0, unavailable: 0, python_only: 0 };
  for (const x of checks) c[x.status]++;
  return c;
}

function verdictOf(checks: Check[]): BrowserVerification {
  const counts = countOf(checks);
  const verdict: BrowserVerdict = counts.fail
    ? "not_verified"
    : counts.unavailable
      ? "incomplete"
      : "verified";
  return { verdict, checks, counts };
}

/** Every browser check of a run's signed records, in Python's order: the task graph, each block, each message. */
export async function verifyBundle(bundle: Bundle): Promise<BrowserVerification> {
  const lraw = bundle.files["ledger.json"];
  if (!lraw) return { verdict: "no_ledger", checks: [], counts: countOf([]) };
  let ledger: Obj;
  try {
    const v = parseIntJson(utf8.decode(lraw)) as IntJson;
    if (!isObj(v)) throw new Error();
    ledger = v as Obj;
  } catch {
    return verdictOf([
      {
        key: "ledger",
        group: "ledger",
        label: "Ledger",
        status: "fail",
        detail: "ledger.json is not readable JSON.",
      },
    ]);
  }
  const pk = ledger.public_keys;
  if (!isObj(pk) || !Object.keys(pk).length)
    return verdictOf([
      {
        key: "ledger",
        group: "ledger",
        label: "Public keys",
        status: "fail",
        detail: "This run was saved before public keys were recorded; it cannot be verified independently.",
      },
    ]);
  const ctx: Ctx = {
    keys: new Map(Object.entries(pk).map(([r, k]) => [r, fromHex(k)])),
    graphHash: typeof ledger.graph_hash === "string" ? ledger.graph_hash : null,
    checks: [],
  };
  await checkGraph(ctx, bundle);
  const blocks = Array.isArray(ledger.blocks) ? (ledger.blocks as unknown[]) : [];
  let prev: string | null = GENESIS;
  for (const [i, b] of blocks.entries()) prev = await checkBlock(ctx, i, b, prev);
  await checkMessages(ctx, bundle, blocks.filter(isObj));
  return verdictOf(ctx.checks);
}

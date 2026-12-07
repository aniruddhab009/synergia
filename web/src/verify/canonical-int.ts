// The integer-only canonical JSON the browser hashes (plan §9.3, items 5 and 10): the bytes of Python's
// `json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True)` for values made of strings, integers,
// booleans, null, lists and objects. Any float throws `FloatError`: JavaScript writes floats differently from
// Python, so a float must never be hashed with the wrong text. A check whose input holds one is "unavailable".
//
// `parseIntJson` reads JSON keeping what JSON.parse loses: whether a number was written as an integer. JSON.parse
// turns "1.0" into 1; Python's json.loads keeps 1.0 a float, and its canonical text is "1.0", not "1". Here a number
// written with a fraction or an exponent (or Python's NaN / Infinity) becomes a `JsonFloat`, which the encoder
// refuses, and an integer beyond 2^53 stays exact as a bigint.

export class FloatError extends Error {
  constructor(readonly text: string) {
    super(`a float (${text}) cannot be hashed by the integer-only encoder`);
    this.name = "FloatError";
  }
}

/** A number written as a float in the source text; `value` is what JSON.parse would have given. */
export class JsonFloat {
  constructor(readonly text: string) {}
  get value(): number {
    return Number(this.text);
  }
}

export type IntJson =
  | null
  | boolean
  | string
  | number
  | bigint
  | JsonFloat
  | IntJson[]
  | { [k: string]: IntJson };

/** Code-point order, as Python's sorted() on str (JavaScript's default sort compares UTF-16 code units). */
export function byCodePoint(a: string, b: string): number {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done || y.done) return x.done ? (y.done ? 0 : -1) : 1;
    const d = (x.value.codePointAt(0) as number) - (y.value.codePointAt(0) as number);
    if (d) return d;
  }
}

const SHORT: Record<string, string> = {
  '"': '\\"',
  "\\": "\\\\",
  "\b": "\\b",
  "\f": "\\f",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};

/** A string as Python's ensure_ascii writes it: printable ASCII as is, every other UTF-16 unit as \uxxxx. */
function str(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] as string;
    const u = s.charCodeAt(i);
    if (SHORT[ch]) out += SHORT[ch];
    else if (u < 0x20 || u > 0x7e) out += `\\u${u.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/** The canonical text. Throws FloatError on any float, TypeError on anything JSON cannot hold. */
export function canonicalInt(v: unknown): string {
  if (v === null) return "null";
  if (v === true) return "true";
  if (v === false) return "false";
  if (typeof v === "string") return str(v);
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "number") {
    if (!Number.isInteger(v)) throw new FloatError(String(v));
    // a JavaScript number above 2^53 may already have lost digits: only an exact bigint is trusted there
    if (!Number.isSafeInteger(v)) throw new FloatError(String(v));
    return String(v === 0 ? 0 : v);
  }
  if (v instanceof JsonFloat) throw new FloatError(v.text);
  if (Array.isArray(v)) return `[${v.map(canonicalInt).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).sort(byCodePoint);
    return `{${keys.map((k) => `${str(k)}:${canonicalInt(o[k])}`).join(",")}}`;
  }
  throw new TypeError(`cannot encode a ${typeof v}`);
}

const enc = new TextEncoder();
/** The canonical bytes (ASCII, so one byte per character). */
export const canonicalBytes = (v: unknown): Uint8Array => enc.encode(canonicalInt(v));

// ---------------------------------------------------------------------------------------------- the parser

/** JSON (as Python's json.loads reads it), keeping integers exact and marking floats. Throws SyntaxError. */
export function parseIntJson(text: string): IntJson {
  let i = 0;
  const fail = (what: string): never => {
    throw new SyntaxError(`${what} at offset ${i}`);
  };
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i] as string)) i++;
  };
  const NUM = /-?(?:0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/y;
  const value = (): IntJson => {
    ws();
    const c = text[i];
    if (c === "{") {
      i++;
      const o: { [k: string]: IntJson } = Object.create(null);
      ws();
      if (text[i] === "}") {
        i++;
        return o;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') fail("expected a key");
        const k = string();
        ws();
        if (text[i] !== ":") fail("expected ':'");
        i++;
        o[k] = value();
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === "}") {
          i++;
          return o;
        } else fail("expected ',' or '}'");
      }
    }
    if (c === "[") {
      i++;
      const a: IntJson[] = [];
      ws();
      if (text[i] === "]") {
        i++;
        return a;
      }
      for (;;) {
        a.push(value());
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === "]") {
          i++;
          return a;
        } else fail("expected ',' or ']'");
      }
    }
    if (c === '"') return string();
    for (const [lit, v] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const)
      if (text.startsWith(lit, i)) {
        i += lit.length;
        return v;
      }
    // Python's json.loads also reads these three, as floats
    for (const lit of ["NaN", "Infinity", "-Infinity"])
      if (text.startsWith(lit, i)) {
        i += lit.length;
        return new JsonFloat(lit);
      }
    NUM.lastIndex = i;
    const m = NUM.exec(text);
    if (!m) return fail("unexpected character");
    i = NUM.lastIndex;
    if (m[1] !== undefined || m[2] !== undefined) return new JsonFloat(m[0]);
    const n = Number(m[0]);
    return Number.isSafeInteger(n) ? (n === 0 ? 0 : n) : BigInt(m[0]);
  };
  // the string's extent (to the first unescaped quote); JSON.parse then reads it, and refuses a raw control
  // character or a bad escape as Python's strict json.loads does
  const string = (): string => {
    let j = i + 1;
    while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    if (j >= text.length) return fail("unterminated string");
    const lit = text.slice(i, j + 1);
    i = j + 1;
    try {
      return JSON.parse(lit) as string;
    } catch {
      return fail("bad string");
    }
  };
  const v = value();
  ws();
  if (i !== text.length) fail("extra data");
  return v;
}

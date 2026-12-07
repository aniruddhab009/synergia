import { defaultFilter } from "cmdk";

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How well a row matches what was typed, 0 to 1 (cmdk's `filter`). What a person types is usually a name, so
 *  the whole phrase at the start of a word ranks first, then the phrase anywhere, then every word somewhere in
 *  the row or its keywords; only then cmdk's fuzzy score, kept below all of those. */
export function rank(value: string, search: string, keywords: string[] = []): number {
  const q = search.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q) return 1;
  const v = value.toLowerCase();
  if (new RegExp(`(^|[\\s·_(/-])${literal(q)}`).test(v)) return 1;
  if (v.includes(q)) return 0.9;
  const words = q.split(" ");
  const kw = keywords.join(" ").toLowerCase();
  const inRow = words.filter((w) => v.includes(w)).length;
  if (words.every((w) => v.includes(w) || kw.includes(w))) return 0.6 + 0.2 * (inRow / words.length);
  return 0.5 * defaultFilter(value, search, keywords);
}

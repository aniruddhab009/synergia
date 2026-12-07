const cache = new Map<string, Intl.NumberFormat>();

function fmt(digits: number): Intl.NumberFormat {
  const key = String(digits);
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    cache.set(key, f);
  }
  return f;
}

/** Numbers through Intl.NumberFormat, with units after a thin space (plan §5.2). */
export const joules = (j: number) => `${fmt(1).format(j)} J`;
export const seconds = (s: number) => `${fmt(2).format(s)} s`;
export const kg = (k: number) =>
  `${fmt(k % 1 === 0 ? 0 : k * 10 === Math.round(k * 10) ? 1 : 3).format(k)} kg`;

/** First and last characters of a hash, for display; the full value is copied. */
export const shortHash = (h: string) => `${h.slice(0, 8)}…${h.slice(-6)}`;

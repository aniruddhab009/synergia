import { api } from "@/api/client";
import type { Verification } from "@/replay/load";
import { BUNDLE_FILES, type Bundle } from "./verify";

// The run's verification files fetched unparsed (`GET /api/runs/{id}/files/{name}`), and Python's check of a
// bundle's exact bytes (`POST /api/verify`) for the tamper demonstration (plan §9.3).

/** Every verification file the run has, as stored. A 404 means the run has no such file; anything else is an
 *  error, never taken for a missing file (that would show "unavailable" for the wrong reason). */
export async function fetchBundle(runId: string, legacy: boolean): Promise<Bundle> {
  const files: Bundle["files"] = {};
  await Promise.all(
    BUNDLE_FILES.map(async (name) => {
      const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/files/${name}`);
      if (res.status === 404) return;
      if (!res.ok) throw new Error(`The server did not send ${name} (HTTP ${res.status}).`);
      files[name] = new Uint8Array(await res.arrayBuffer());
    }),
  );
  return { files, legacy };
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Python's verification of exactly these bytes. */
export async function pythonVerify(bundle: Bundle): Promise<Verification> {
  const files = Object.fromEntries(
    Object.entries(bundle.files).map(([name, bytes]) => [name, toBase64(bytes as Uint8Array)]),
  ) as Record<(typeof BUNDLE_FILES)[number], string>;
  const { data, error } = await api.POST("/api/verify", { body: { files } });
  if (!data)
    throw new Error((error as { message?: string } | undefined)?.message ?? "Python's check did not answer.");
  return data;
}

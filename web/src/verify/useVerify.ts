import { useQuery } from "@tanstack/react-query";
import type { Verification } from "@/replay/load";
import type { AwardEdit } from "./tamper";
import type { BrowserVerification, Bundle } from "./verify";

const lazy = () => import("./index");

export interface Checked {
  bundle: Bundle;
  browser: BrowserVerification;
  blocks: { index: number; round: number; award: Record<string, string> }[];
}

/** The browser's check of the run as stored. Not while a live mission still writes its files. */
export function useBrowserCheck(runId: string, legacy: boolean, enabled: boolean) {
  return useQuery({
    queryKey: ["verify-browser", runId],
    enabled,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async (): Promise<Checked> => {
      const m = await lazy();
      const bundle = await m.fetchBundle(runId, legacy);
      return { bundle, browser: await m.verifyBundle(bundle), blocks: m.ledgerBlocks(bundle) };
    },
  });
}

export interface CopyChecked {
  browser: BrowserVerification;
  /** Python's check of the same edited bytes; null with `pythonError` when the server could not check them */
  python: Verification | null;
  pythonError?: string;
}

/** The edited copy, checked by the browser and, over the same bytes, by Python (`POST /api/verify`). */
export function useCopyCheck(runId: string, original: Checked | undefined, edit: AwardEdit | undefined) {
  return useQuery({
    queryKey: ["verify-copy", runId, edit],
    enabled: !!original && !!edit,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async (): Promise<CopyChecked> => {
      const m = await lazy();
      const bundle = await m.editAward((original as Checked).bundle, edit as AwardEdit);
      const [browser, python] = await Promise.all([
        m.verifyBundle(bundle),
        m.pythonVerify(bundle).then(
          (v) => ({ v, e: undefined }),
          (e: Error) => ({ v: null, e: e.message }),
        ),
      ]);
      return { browser, python: python.v, pythonError: python.e };
    },
  });
}

import { useQuery } from "@tanstack/react-query";
import { Component, lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo } from "react";
import { api } from "@/api/client";
import type { SceneManifest } from "@/stage3d/scene";
import { webgl2Available } from "@/stage3d/webgl";
import { PlanView } from "./PlanView";
import { RingBadge } from "./RingBadge";
import { useMission, useRun } from "./store";

const Stage3D = lazy(() => import("@/stage3d/Stage3D"));

/** The live session's scene query; dropped when the session changes (another model). */
export const SESSION_SCENE = ["scene", "session"] as const;

/** A render error inside the 3D stage falls back to the 2D plan instead of taking the mission view down. */
class Fallback extends Component<
  { onError(reason: string): void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onError(error instanceof Error ? error.message : "The 3D stage stopped.");
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The run's scene manifest, or the live session's (`id` null: the same model for every run it records); the
 *  first request for a model exports it on the server (a few seconds). */
function useSceneManifest(id: string | null, enabled: boolean) {
  return useQuery({
    queryKey: id === null ? SESSION_SCENE : ["scene", id],
    enabled,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async (): Promise<SceneManifest> => {
      const { data, error } =
        id === null
          ? await api.GET("/api/session/scene")
          : await api.GET("/api/runs/{run_id}/scene", { params: { path: { run_id: id } } });
      if (!data)
        throw new Error((error as { message?: string } | undefined)?.message ?? "3D model unavailable.");
      return data;
    },
  });
}

/** The plan view: the 3D stage when the browser and the run allow it, else the plan from above (§7.9). The 2D
 *  plan shows while the 3D scene loads, so the stage is never blank; it gives way once the scene is drawn. */
export function PlanStage({ width, height }: { width: number; height: number }) {
  const run = useRun();
  const dim = useMission((s) => s.dim);
  const scene3d = useMission((s) => s.scene3d);
  const setScene3d = useMission((s) => s.setScene3d);
  const gl = useMemo(webgl2Available, []);
  const want = dim === "3d";
  const live = useMission((s) => s.live);
  const manifest = useSceneManifest(live ? null : run.id, want && gl);

  useEffect(() => {
    if (!want) setScene3d({ state: "off" });
    else if (!gl) setScene3d({ state: "unavailable", reason: "This browser cannot draw 3D (no WebGL 2)." });
    else if (manifest.error) setScene3d({ state: "unavailable", reason: manifest.error.message });
    else setScene3d({ state: "loading" });
  }, [want, gl, manifest.error, setScene3d]);

  const onReady = useCallback(() => setScene3d({ state: "ready" }), [setScene3d]);
  const onFail = useCallback((reason: string) => setScene3d({ state: "unavailable", reason }), [setScene3d]);

  const show3d = want && gl && manifest.data && scene3d.state !== "unavailable";
  const ready = show3d && scene3d.state === "ready";
  return (
    <div className="relative" style={{ width, height }}>
      {ready ? null : <PlanView width={width} height={height} />}
      {show3d ? (
        <div className="absolute inset-0" style={{ visibility: ready ? "visible" : "hidden" }}>
          <Fallback onError={onFail}>
            <Suspense fallback={null}>
              <Stage3D
                width={width}
                height={height}
                manifest={manifest.data as SceneManifest}
                onReady={onReady}
                onFail={onFail}
              />
            </Suspense>
          </Fallback>
        </div>
      ) : null}
      <RingBadge className="absolute bottom-3 left-1/2 z-[1] -translate-x-1/2" />
    </div>
  );
}

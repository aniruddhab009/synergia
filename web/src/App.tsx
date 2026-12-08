import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";
import { MissionPage } from "./live/MissionPage";
import { PaletteHost } from "./palette/PaletteHost";
import { navigate, useLocation } from "./router";
import { RunPage } from "./runs/RunPage";
import { RunsPage } from "./runs/RunsPage";

// the design gallery is a development page: kept out of the main bundle
const ComparePage = lazy(() => import("./compare/ComparePage").then((m) => ({ default: m.ComparePage })));
const Gallery = lazy(() => import("./dev/Gallery").then((m) => ({ default: m.Gallery })));

function Routes() {
  const { path, search } = useLocation();
  // / opens the live mission (plan §7.1): the set-up when no session runs
  useEffect(() => {
    if (path === "/") navigate("/mission", { replace: true });
  }, [path]);
  if (path === "/mission") return <MissionPage />;
  if (path === "/compare")
    return (
      <Suspense fallback={null}>
        <ComparePage search={search} />
      </Suspense>
    );
  if (path === "/dev/gallery")
    return (
      <Suspense fallback={null}>
        <Gallery />
      </Suspense>
    );
  const run = /^\/runs\/([^/]+)$/.exec(path);
  if (run) return <RunPage id={decodeURIComponent(run[1] as string)} search={search} />;
  return <RunsPage />;
}

export function App() {
  const [client] = useState(
    () =>
      new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <Routes />
      <PaletteHost />
    </QueryClientProvider>
  );
}

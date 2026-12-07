import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";
import { navigate, useLocation } from "./router";
import { RunPage } from "./runs/RunPage";
import { RunsPage } from "./runs/RunsPage";

// the design gallery is a development page: kept out of the main bundle
const Gallery = lazy(() => import("./dev/Gallery").then((m) => ({ default: m.Gallery })));

function Routes() {
  const { path, search } = useLocation();
  // / opens the runs until live missions arrive (plan Phase 3: /mission)
  useEffect(() => {
    if (path === "/") navigate("/runs", { replace: true });
  }, [path]);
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
    </QueryClientProvider>
  );
}

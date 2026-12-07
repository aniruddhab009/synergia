import { Gallery } from "./dev/Gallery";

/** Phase 0 has one route. Phase 1 adds the router (/mission, /runs/<id>) and the query client. */
export function App() {
  const path = window.location.pathname.replace(/\/+$/, "");
  if (path === "/dev/gallery") return <Gallery />;
  return (
    <main className="grid min-h-screen place-items-center p-8">
      <div className="max-w-[60ch]">
        <h1 className="text-xl font-semibold">SYNERGIA</h1>
        <p className="mt-2 text-muted">
          The new interface is being built. Use <code>synergia ui</code> for the current one, or open the{" "}
          <a className="text-ink underline" href="/dev/gallery">
            design gallery
          </a>
          .
        </p>
      </div>
    </main>
  );
}

import { useSyncExternalStore } from "react";

// Three routes (/runs, /runs/<id>, /dev/gallery) need no router library: the History API and one event.

const EVENT = "synergia:navigate";

function subscribe(cb: () => void) {
  window.addEventListener("popstate", cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener("popstate", cb);
    window.removeEventListener(EVENT, cb);
  };
}

const snapshot = () => window.location.pathname + window.location.search;

/** The current path and query, re-rendering on navigation. */
export function useLocation(): { path: string; search: string } {
  const href = useSyncExternalStore(subscribe, snapshot);
  const at = href.indexOf("?");
  const path = (at < 0 ? href : href.slice(0, at)).replace(/\/+$/, "") || "/";
  return { path, search: at < 0 ? "" : href.slice(at) };
}

/** Go to `href` (a new history entry), or replace the current one, as a link would. */
export function navigate(href: string, { replace = false } = {}) {
  if (href === snapshot()) return;
  if (replace) window.history.replaceState(null, "", href);
  else window.history.pushState(null, "", href);
  window.dispatchEvent(new Event(EVENT));
}

/** Replace the query string without a navigation event: the view already shows that state. */
export function replaceSearch(search: string) {
  const href = window.location.pathname + search;
  if (href !== snapshot()) window.history.replaceState(null, "", href);
}

/** onClick for an in-app <a>: plain clicks navigate in place; modified clicks open a new tab as usual. */
export function linkClick(e: React.MouseEvent<HTMLAnchorElement>) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(e.currentTarget.getAttribute("href") ?? "/");
}

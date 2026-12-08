import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type WebSocketRoute } from "@playwright/test";

// The live session without a simulator (plan §11.4: e2e never runs a live simulation). A real session on
// uc2_ex2, captured once by scripts/make_live_fixture.py, answers GET /api/session, /api/session/view and
// /api/session/workspace; POST, PATCH and DELETE are answered as the server answers them; the socket is scripted
// by the test. A mission's records are a committed fixture run's, which the replay-only API serves as any run.

export const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/live_session.json", import.meta.url), "utf8"),
);

export type Json = Record<string, unknown>;

/** A fixture run's records, as the recorder streamed them. */
export function records(run: string): Json[] {
  return readFileSync(new URL(`../../tests/fixtures/runs/${run}/events.ndjson`, import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
    .filter((r) => typeof r.seq === "number"); // the closing {"kind": "end"} line is the file's, not a record
}

export interface Live {
  /** the session as GET /api/session answers it now; null with none */
  session: Json | null;
  /** what the page sent that changes something: POST, PATCH and DELETE bodies, in order */
  sent: { method: string; url: string; body: unknown }[];
  /** what the page sent on the socket */
  heard: Json[];
  /** every socket the page opened, the newest last */
  sockets: WebSocketRoute[];
  /** say something on the newest socket */
  say(m: Json): void;
}

export async function mockLive(
  page: Page,
  {
    session = fixture.session,
    workspace = fixture.workspace,
    hello = () => ({ run_id: null, last_seq: 0, ended: true, status: "idle" }),
    onMission,
  }: {
    session?: Json | null;
    workspace?: Json;
    /** the hello of each new connection (asked as it connects): run_id, last_seq, ended and status */
    hello?: () => Json;
    /** POST /api/missions: what the server accepts it as (status 202) */
    onMission?: (body: Json) => Json;
  } = {},
): Promise<Live> {
  const live: Live = {
    session: session ? { ...session } : null,
    sent: [],
    heard: [],
    sockets: [],
    say: (m) => live.sockets.at(-1)?.send(JSON.stringify(m)),
  };
  const epoch = fixture.session.session_epoch;
  const none = { status: 404, json: { code: "no_session", message: "No live session." } };
  await page.route("**/api/session", async (route) => {
    const req = route.request();
    const method = req.method();
    if (method !== "GET") live.sent.push({ method, url: req.url(), body: req.postDataJSON() });
    if (method === "DELETE") {
      live.session = null;
      return route.fulfill({ status: 204 });
    }
    if (method === "POST") {
      live.session = { ...fixture.session, history: [], speed: 1, stage_pause_s: 0 };
      return route.fulfill({ status: 201, json: live.session });
    }
    if (live.session === null) return route.fulfill(none);
    if (method === "PATCH") live.session = { ...live.session, ...req.postDataJSON() };
    return route.fulfill({ json: live.session });
  });
  // a server that runs sessions (the API under test is replay-only)
  await page.route("**/api/health", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), replay_only: false } });
  });
  await page.route("**/api/session/view", (route) =>
    live.session ? route.fulfill({ json: fixture.view }) : route.fulfill(none),
  );
  await page.route("**/api/session/workspace", (route) =>
    live.session ? route.fulfill({ json: workspace }) : route.fulfill(none),
  );
  await page.route("**/api/session/scene", (route) =>
    route.fulfill({ status: 503, json: { code: "unavailable", message: "No 3D in this test." } }),
  );
  await page.route("**/api/missions", async (route) => {
    const req = route.request();
    const body = req.postDataJSON();
    live.sent.push({ method: "POST", url: req.url(), body });
    const accepted = onMission?.(body) ?? { mission: 1, run_id: null, confirm: false };
    return route.fulfill({
      status: 202,
      json: {
        session_epoch: epoch,
        idempotency_key: req.headers()["idempotency-key"] ?? "",
        ...accepted,
      },
    });
  });
  await page.routeWebSocket("**/ws", (ws) => {
    live.sockets.push(ws);
    ws.onMessage((m) => {
      live.heard.push(JSON.parse(String(m)));
    });
    ws.send(
      JSON.stringify({
        kind: "hello",
        protocol: 1,
        session_epoch: live.session ? epoch : null,
        server_mono_ns: 0,
        ...hello(),
      }),
    );
  });
  return live;
}

export async function axe(page: Page) {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
    [],
  );
}

# SYNERGIA: UI Revamp Implementation Plan (final, v2.1)

**Date:** 7 Dec 2026 · **Baseline:** `main` at `f2d21aa` (v0.5.0) · **Status:** approved by the owner on 7 Dec 2026. v2.1 adds three verified corrections (Appendix B). **Amended 7 Dec for direction C**, the art direction the owner and team chose (Appendix C). The §15 questions are still open.

**Inputs:**
- my first draft (v1);
- the external review `docs/Synergia_UI_Revamp_Research_Review_ASTRA.md` (every recommendation checked; disposition in Appendix A);
- the team's *Workbench Working Reference* (`sources/Synergia_Workbench_Working_Reference_STE.pdf`, §§3.1–3.7);
- Anthropic's `frontend-design` guidance and Vercel's Web Interface Guidelines (both fetched 7 Dec);
- package registries (npm, PyPI, nodejs.org) queried 7 Dec;
- the code on `main`.

**Evidence labels used below:**
- **[code]** read in the repository;
- **[measured]** run or computed here;
- **[registry]** read from npm, PyPI or nodejs.org on 7 Dec;
- **[source]** stated in a cited document;
- **[proposal]** a design decision or target of this plan, not yet tested.

---

## 0. What changed from v1, in one paragraph

The architecture stands: one MuJoCo simulation in Python, FastAPI, React + TypeScript, and Three.js drawing streamed poses. What changed is **order, evidence and honesty**:

1. **The first thing built is the award inspector,** and it works on a **recorded run without 3D**. "Select an award → see why it won → see what physically happened" is the product's core argument, and it doubles as the no-WebGL fallback.
2. **Every decision gets a durable order (`seq`) and a declared time basis, written to the run as it happens,** not at the end.
3. **Claims are tightened:**
   - latency targets are split into intended delay and transport;
   - replay is "exact at recorded samples", not "pose-exact";
   - the browser verifies what it can verify byte-exactly, and says what it does not;
   - message animations no longer imply network latency the bus doesn't have.
4. **Fewer dependencies:**
   - Graphviz in the browser (`@viz-js/viz`) replaces React Flow + ELK, and reuses the existing Python DOT generators for both the screen and the report;
   - plain SVG + `d3-scale` replaces visx.
5. **Polish stays, but is gated:** post-processing, motion and video export each ship only after an on/off comparison on the demo laptop and projector.
6. **Run comparison** (required by the Workbench reference, §3.6) is added after replay works.

---

## 1. The product, stated once

**Subject:** a research instrument for decentralised multi-robot allocation.

**Audience:**
- faculty reviewers, live and on a projector;
- readers of the final report, through its figures;
- viewers of the final video.

**Primary job [proposal, from Workbench §3.1]:** let a person who did not build the system follow one argument end to end: *this task went to this robot, for this reason, every peer signed exactly that, and the physical outcome was this*.

**Principle from Workbench §3.2 [source]:** "UI: an observational projection of agent state. Does not own: all decisions." The UI never allocates, never changes controller timing, and every explanation **links to a real record, not generated text** (§3.1).

**The four views (Workbench §3.1 [source]), mapped to this plan:**

| Workbench view | Here | Notes |
|---|---|---|
| Scenario workspace | **Set-up** (§7.1) | Workspace, objects, team; YAML import with schema check |
| Mission preparation | **Instruction + Understanding + Decomposition** (§7.2–7.4) | The LLM proposes goals only; it never assigns robots |
| Run inspector | **Mission view: inspector, 3D stage, timeline** (§6, §7.5–7.8) | Bids, rejection reasons, commitments, resource occupancy. Force/tracking plots show **"unavailable"** because we record no forces [source §3.5] |
| Results and comparison | **Runs drawer, replay, compare** (§9, §10) | Open, replay, compare compatible runs, export figures |

---

## 2. Facts this plan rests on

| Fact | Status |
|---|---|
| `LiveSession` (`session.py`) owns a physics thread with `submit/snapshot/set_speed/set_stage_pause` and stage callbacks `start, team, understood, plan, bidding, message, commit, event, result` | [code] |
| `run.json`, `scene.json`, `team.json`, `goal.json`, `plan.json` and `taskgraph.json` are written **before** execution. `rounds/events/messages.jsonl`, `ledger.json` and `result.json` are written **after** it (`pipeline.py` ~L119–231). A crash mid-mission therefore keeps the set-up and the plan, but loses every bid, commitment, execution event and the result. There is no unified order across files, and v0.5 runs have no completeness marker. | [code] |
| One status hides several causes. `REJECTED` is used for an **LLM provider failure** (`pipeline.py:145`), an **instruction not understood or negated** (`:153`) and **no eligible robot** (`:213`). No structured cause is recorded. In legacy runs only the last one can be told apart afterwards: its message starts `no robot can do it:`. The other two share the prefix `goal not understood:`. | [code] |
| The commit callback carries no time. Ledger blocks have no time field. Messages carry mission-relative sim time `t`, rounded to 1 ms. Many messages share one `t`, because the bus delivers whole waves within one control tick. | [code] |
| The bus logs one record per broadcast envelope, then calls every subscriber synchronously. There are **no per-receiver arrival times**. The signed payload excludes `t`. | [code] `bus.py` |
| `rank_assignments` ranks whole-round assignments by (−tasks, energy, time, Σ robot index), returns the top 6, and returns `None` above 200,000 combinations. The Streamlit UI flags when the committed award ≠ the top of the ranking. | [code] `explain.py`, `app.py` L852–884 |
| `verify_run` checks ledger blocks, endorsements, bid sets, award re-derivation, message signatures and the graph hash. It **skips** the graph and message checks when those files are missing. | [code] `runs/verify.py` |
| Python canonical JSON = `json.dumps(sort_keys, separators=(",",":"), ensure_ascii=True)`. It writes `2.0` and `1e-05`; JavaScript `JSON.stringify` writes `2` and `0.00001`. Rebuilding Python's bytes from parsed JSON is therefore the hard part. **Hashing bytes that are stored exactly is not.** Ledger blocks already store each signed ENDORSE and BID_SET payload as hex. Block fields and the award-hash input contain only strings, integers and null. `messages.jsonl` stores parsed fields, not signed bytes, and the graph hash has no stored bytes either. | [code] + [measured] |
| The Python ledger check **differs by message type** (`ledger.verify_blocks`). BID_SET is checked for type, sender, round and graph hash. ENDORSE is checked for those **plus** `award_hash` and `bids_digest`. The bid digest is sha256 over the concatenated signature hex strings in robot order. | [code] |
| Scene size (`warehouse_picking`, 6 robots): 116 bodies; 444 geoms (273 visual); 196 visual mesh assets; 127 unique by vertex hash; 909k visual faces (568k unique). `uc2_ex2`, 3 robots: 60 bodies. Control rate 50 Hz. | [measured] |
| MuJoCo 4.1 exports OpenUSD, **not glTF**. MuJoCo uses quaternions in `w,x,y,z` order; glTF uses `x,y,z,w`. MuJoCo is Z-up; three.js is Y-up. | [registry/changelog] + [source glTF 2.0] |
| `@react-three/fiber` 9.8.x requires `react`/`react-dom >=19 <19.4`. `postprocessing` 6.39.6 requires `three >=0.168 <0.188`. | [registry] |
| Streamlit renders DOT in the browser; **no native Graphviz is installed** on this Mac, and none is a project dependency. | [measured] |
| Workbench release gates include: "a run opens again without a simulator process", "a restart of the UI does not cause damage to a run", "a duplicate start request makes one run", "keep live runs, replayed runs and cached task graphs visibly different", "video is an illustration, not evidence". | [source §3.5, §3.7, safeguards] |

---

## 3. Architecture

```
                 one Python process: synergia serve  (127.0.0.1:8600)
┌───────────────────────────────────────────────────────────────────────────────────────┐
│ sim thread (LiveSession, unchanged behaviour)                                         │
│   run_mission ──stage()──▶ MissionRecorder ──append+flush──▶ runs/<id>/events.ndjson  │
│        │                     assigns seq, t_sim                                       │
│        └─on_tick─▶ PoseRecorder ──append────▶ runs/<id>/frames.bin  (+ manifest.json) │
│                         │  (recorders exist with or without the API: CLI runs too)    │
│                         ▼ listener (call_soon_threadsafe, never blocks the sim)       │
│ asyncio (uvicorn)    EventHub ── ring buffer of the current run's events (by seq)     │
│                         │       latest pose slot per client                           │
│   REST /api/...  ◀──────┤                                                             │
│   WS   /ws       ◀──────┘  JSON events (never dropped) · binary poses (latest-wins)   │
│   static: packaged web build (no Node, no CDN at runtime)                             │
└───────────────────────────────────────────────────────────────────────────────────────┘
browser: Source = LiveSource(WS) | ReplaySource(run files) → event store (Zustand, by seq)
         selection {run, task, robot, round, seq} ⇄ URL · pose buffer → interpolator → Stage3D
```

### 3.1 Recording (`src/synergia/runs/recorder.py`, new; used by `pipeline.run_mission`)

**`MissionRecorder`** wraps the existing `stage` callback:
- every stage, message, commit, event and narration line gets `seq` (starting at 1 per run) and `t` (mission-relative sim seconds, read from the world clock at the callback);
- each record is appended to `events.ndjson` immediately and flushed;
- **record shape:** `{"seq", "t", "kind", "ref"?, "data"}`. `ref` points into the existing files (for example `{"file": "messages.jsonl", "i": 41}`) once they are written. Transient records (stage transitions, commit, narration) carry their payload in `data`;
- **ordering rule:** `seq` is the order of decisions. `t` is for positioning on the timeline. Equal `t` is normal; stepping goes by `seq`.

**Commit time:** the recorder stamps `t` when the commit callback fires. The timeline shows it and the record keeps it. Ledger blocks stay unchanged, so their hashes do not change.

**`run.json` gains** (needed for honest comparison, §10, and for reproducibility, Workbench §3.5):
- `shuffle_seed`, `max_sim_s`, physics `timestep`, `control_dt`;
- `team` (robot → profile);
- `graph_hash`, `scene_hash` (sha256 of `scene.json`), `model_hash` (sha256 of the compiled model; it also keys the GLB);
- `git_rev` (best effort);
- `recorder_version` (its presence marks a run as **recorded by this version or later**);
- `complete: false`, written at the start.

**Exact bytes for verification (file-format additions only; no change to agents, ledger or bus behaviour):**
- Each `messages.jsonl` record gains `payload_hex`: the exact bytes the sender signed (`Envelope.payload()`).
- The run gains `taskgraph.canonical.json`: the exact bytes whose sha256 is `graph_hash`.
- The browser then verifies new runs by hashing and signature-checking **stored bytes**, with no re-encoding (§9.3).

**Structured outcome cause:**
- `_finish` gains a `cause` argument, set at the branch where the cause is known. It is written to `result.json` and to the final `result` record. Status strings stay unchanged for compatibility.

| `cause` | Branch where it is set |
|---|---|
| `provider_failure` | `pipeline.py:145` (LLM call raised) |
| `instruction_rejected` | `:153` (not understood, negated or contradictory; the compiler's errors kept in `errors`) |
| `needs_confirmation` | `:158` |
| `unplannable` | `:166` |
| `no_eligible_robot` | `:213` |
| `partly_unassignable` | `:218` |
| `goal_not_met` | `:220` |
| `success` | SUCCESS |
| `internal_error` | `session.py` exception path |
| `cancelled` | the session is stopped mid-mission |

**Finalisation order (new runs).** `complete: true` is written **last**, only after everything it vouches for is durable:
1. write `rounds/events/messages.jsonl`, `ledger.json` and `result.json`;
2. gzip `frames.bin` → `frames.bin.gz.tmp`, fsync, rename, then delete `frames.bin`;
3. append the final `{"kind": "end", "last_seq": n}` record to `events.ndjson` and fsync;
4. rewrite `run.json` with `complete: true` **atomically** (write a temp file, then `os.replace`).

**Readers tolerate interruption:**
- The NDJSON reader stops at the first truncated or unparsable line and reports the last valid `seq`.
- The frame reader ignores a trailing partial frame.
- Neither ever raises on a damaged run.

**Recording state is a separate axis from mission outcome (§6.4):**

| Recording state | How it is detected | Shown as |
|---|---|---|
| `complete` | `recorder_version` present and `complete: true` | (no label) |
| `incomplete` | `recorder_version` present and `complete` not `true` | **"Recording incomplete: shown up to record *n*"** [source §3.7: a UI restart must not damage a run] |
| `legacy` | no `recorder_version` (every v0.5 and earlier run) | With `result.json`: **"Legacy run: result available, no 3D replay"**. Without it: **"Legacy run: no result recorded"**. A legacy run is **never** called interrupted. |

**`PoseRecorder`** (§3.3) appends frames to `frames.bin` during the mission. A crash leaves a readable `frames.bin`; finalisation gzips it (step 2).

### 3.2 API (`src/synergia/api/`, new)

| File | Responsibility |
|---|---|
| `app.py` | App factory. Binds 127.0.0.1 only. Serves the packaged web build with SPA fallback. `/api/health` reports versions and the current `model_hash`. |
| `hub.py` | `EventHub`: the recorders' listener. Holds a ring buffer of the current run's last 20,000 events. Each client has a bounded event queue (5,000); **if a client overflows, it is disconnected and resyncs** (below). Poses go to one *latest-only* slot per client. Events are never dropped silently. |
| `ws.py` | **Hello:** `{session_epoch, run_id, last_seq, server_mono_ns}`. The client sends `since`; the hub replays from the ring buffer. If `since` is older than the ring, the client is told `resync` and fetches `GET /api/runs/{id}/events?since=` from disk, then rejoins. Ping/echo every 2 s carries `server_mono_ns` for clock alignment (§3.4). |
| `schemas.py` | Pydantic v2 models for all REST payloads and one discriminated union for WS messages on `kind`. This is the source of the TypeScript types. |
| `views.py` | View-model builders **moved, not rewritten**, from `ui/app.py`, `ui/diagrams.py` and `ui/explain.py`: task titles, routes, edge reasons, waves, `task_status`, `progress`, `cost_breakdown`, `rank_assignments`, `why_winner`, `capability_text`, `can_handle`, phase text, the outcome mapping (§6.4), and the DOT generators in a theme-neutral, class-based form (§8.2). |
| `routes/workspaces.py` | Workspace index, load, import (field-specific errors [source §3.7]), object library, add/move/remove object, suggested tasks. Thin wrappers over `synergia.library`. |
| `routes/session.py` | `POST /api/session` (workspace + team), `GET` (snapshot + `last_seq` + epoch), `PATCH` (speed, stage pause), `DELETE`. |
| `routes/missions.py` | `POST /api/missions` with an **`Idempotency-Key`** header: a repeated key returns the same mission [source §3.7]. Returns **202** immediately with `run_id`; 409 while busy. A confirmation re-submit carries `confirm: true` and the original key's `run_id`. |
| `routes/runs.py` | `GET /api/runs` (from the filesystem: scene, status, `cause`, outcome, recording state, `last_seq`, duration, team, `has_frames`, `has_events`). Raw run files. `events?since=`. `frames`. `GET /api/runs/{id}/verify` → `verify_run`. `POST /api/verify` (an uploaded, possibly edited, bundle → `verify_run` on a temp copy, so both verifiers check **the same bytes**, §9.3). `GET /api/compare?a=&b=` (§10). |
| `routes/scene.py` | `GET /api/scene/manifest` (dynamic body list and order, names, robot/object/place metadata, colours, camera presets, `model_hash`). `GET /api/scene/{model_hash}.glb` (immutable, cacheable forever). |

**Threading:**
- `LiveSession` keeps its thread. It gains one optional `listener`; the hub registers it.
- The recorders call `loop.call_soon_threadsafe(hub.put, …)` and never wait.
- Streamlit and the CLI run unchanged with no listener.

**Errors:** every non-2xx response is `{code, message, field?, run_id?}` in plain words [Vercel: "No dead ends"].

### 3.3 Poses and geometry

**Pose frame (binary, little-endian):**

```
'SYNP' | u16 version=1 | u16 flags(bit0 = reset) | u32 session_epoch | u32 frame_no |
f64 t_sim (mission-relative; NaN between missions) | f64 world_time | u64 server_mono_ns |
u16 n | f32[n*7] = (x, y, z, qx, qy, qz, qw)   ← quaternion converted from MuJoCo w,x,y,z
```

- **Which bodies:** only *dynamic* bodies (bodies with a joint, plus their descendants). Static furniture and pads are in the GLB once. The manifest lists the body order.
- **Rate:** every control tick, **50 Hz of sim time**. At 116 bodies that is ≤ 3.3 KB per frame, about 160 KB/s at 1× [measured basis]. The same frames are recorded: a 60 s mission is about 9.9 MB raw at 116 bodies (less with dynamic bodies only); the gzipped size is measured in Phase 2.
- **`reset` flag:** set on a new session, a set-up edit, or any teleport. **The client never interpolates across a reset, an epoch change or a gap** [review §3].

**GLB export (`src/synergia/api/scene_export.py`):**

1. Read the *compiled* `MjModel`, visual geoms only (groups 0–2).
2. Deduplicate meshes by sha256 of **vertices + faces + normals** [review §3].
3. **Primitive geoms** (box, cylinder, capsule, sphere, ellipsoid, plane) become parameters in the manifest; the client builds them with three.js primitives. They cost no bytes and stay perfectly smooth.
4. **Flat hierarchy:** one root node with a fixed Z-up→Y-up rotation (−90° about X), and **every body node a direct child of the root**, named by its MuJoCo body name, holding its geoms at their local `geom_pos`/`geom_quat`. Because the stream sends *world* poses, a flat hierarchy needs no parent-relative conversion. One documented conversion function handles axes and quaternion order. Python and TypeScript have unit tests against each other on the shared fixtures.
5. **Simplify** only meshes above 20k faces, to ≤ 20k (`fast-simplification`). The total target is ≤ 250k drawn triangles for 6 robots [proposal]. Measure with `gltf-transform inspect` (a development tool, not shipped) and `renderer.info` (draw calls, triangles).
6. **Optional:** `gltfpack -cc -kn` (keep named nodes) only if the GLB exceeds 12 MB. Afterwards, **verify the decoded body map**: every manifest body name resolves to exactly one node.
7. Cache at `runs/.cache/scene/<model_hash>.glb`. Replays fetch the GLB by the run's recorded `model_hash`. If that file is missing (cache cleared, or the run was copied to another machine), the server re-exports it when the scene and team can be rebuilt; otherwise replay shows **"3D model unavailable"** and the 2D view still works.

**Geometry acceptance test [proposal]:**
- After setting a mid-motion arm configuration in MuJoCo, every gripper fingertip site's world position computed from (GLB node transform × streamed pose) is within **1 mm** of MuJoCo's `site_xpos`.
- This runs in pytest using a Python re-implementation of the client transform, plus one Playwright check that reads node matrices from the page.

### 3.4 Smooth motion and honest latency

- **Render clock:** `t_render = t_latest_estimate − D`. `t_latest_estimate` advances with the display clock between arrivals (it does not wait for the next frame). The interpolation delay `D` defaults to **50 ms at 1× sim speed** (2.5 frames at 50 Hz) and adapts between 40 and 120 ms to the measured jitter (p95 inter-arrival).
- **Interpolation:** linear for position, slerp for rotation. If the buffer runs dry, hold the last pose and show a subtle "stream paused" indicator after 300 ms; never extrapolate.
- **Clock alignment:** the WS ping/echo estimates `offset = server_mono − client_mono` using the minimum-RTT sample of the last 20; the uncertainty is ±RTT/2. `performance.now()` is only ever compared with the *aligned* server clock, never with wall time [review §3, MDN].

**Latency measurements, each reported separately, as median and p95, at 1× and 0.25× [proposal]:**

| Measure | Definition | Target |
|---|---|---|
| L1 transport | `server_mono_ns` at send → arrival (aligned) | p95 < 15 ms on localhost |
| L2 schedule | arrival → the frame that first draws it | p95 < 20 ms |
| L3 intended delay | `D` | reported as is |
| Motion-to-photon | L1 + L2 + `D` + sample age | **median < 110 ms, p95 < 160 ms** at 1× |

### 3.5 Types without drift

- Pydantic → OpenAPI → **openapi-typescript 7.13** → `web/src/api/schema.d.ts`; **openapi-fetch 0.17** for REST.
- The WS union is exposed as a typed schema endpoint so it lands in the same OpenAPI document.
- CI regenerates the types and fails on a non-empty `git diff`.
- The binary pose format is versioned (`version` field). It has one Python encoder and one TypeScript decoder, round-trip tested on a committed fixture.

---

## 4. Stack (checked 7 Dec 2026 [registry]; exact pins in `package.json`, lockfile committed)

| Layer | Package | Pin | Reason |
|---|---|---|---|
| Runtime for builds | Node | **26 LTS** (26.14.0) | Needed to *build* only; the packaged app needs no Node |
| Package manager | pnpm | 12.x, via the `packageManager` field | Deterministic installs |
| Build | Vite | 8.4 | — |
| Language | TypeScript | 7.0 | Native compiler, fast type-checking |
| UI | react, react-dom | **19.3.1 exactly** | R3F 9.8 requires `<19.4` |
| Compiler | babel-plugin-react-compiler | 1.0 | Fewer re-renders in dense panels |
| 3D | three | **0.187.0 exactly** | `postprocessing` 6.39.6 requires `<0.188` |
| 3D in React | @react-three/fiber | **9.8.2** | — |
| 3D helpers | @react-three/drei | 10.7.9 | CameraControls, Environment, ContactShadows, Html, Bvh, useGLTF |
| Effects (gated, §11) | postprocessing 6.39.6, @react-three/postprocessing 3.2.2, n8ao 2.1.1 | — | Only if they pass the on/off comparison |
| Graphs | **@viz-js/viz** | 3.31 | Graphviz in the browser (lazy-loaded). The same DOT drives the screen and the report figures; no native Graphviz install on Windows |
| Charts | d3-scale 4, d3-shape 3 + plain SVG | — | A few fixed charts; no chart framework |
| Styling | tailwindcss | 4.3 | `@theme` tokens in OKLCH |
| Components | shadcn/ui on `radix-ui` 1.8 | — | Accessible primitives, owned as source |
| Lists | @tanstack/react-virtual | 3.14 | Message logs run to hundreds of rows [Vercel: virtualise >50] |
| Pan/zoom for SVG | react-zoom-pan-pinch | 4.4 | DAG and allocation graphs |
| Motion | **CSS transitions first**; `motion` 15 only for the three named transitions (§5.4) | — | [Vercel: CSS > WAAPI > JS] |
| Command palette | cmdk 1.1 (shadcn Command) | — | Ctrl+K / ⌘K |
| Toasts | sonner 2.0 | — | Transient acknowledgements only |
| Icons | lucide-react | — | — |
| State | zustand 5.1, @tanstack/react-query 5.108 | — | — |
| Crypto | @noble/ed25519 3.2; SHA-256 via WebCrypto `subtle.digest` | — | Same results in every browser |
| PDF from SVG | svg2pdf.js 2.9 + jspdf 4.2 (lazy) | — | Report figures |
| Video (gated, §11) | mediabunny 1.66 | — | WebCodecs → MP4, deterministic frames |
| Fonts | @fontsource-variable/ibm-plex-sans, @fontsource/ibm-plex-mono | 5.3 | §5.2; bundled, no CDN |
| Lint and format | @biomejs/biome | 2.6 | One tool |
| Tests | vitest 5.1, @playwright/test 1.65 + @axe-core/playwright 4.14 | — | — |
| Python | fastapi 0.165, uvicorn[standard] 0.55, pydantic 2.14, trimesh 5.2, fast-simplification 0.2 | — | New extra `web`; `ui` (Streamlit) stays until it is retired |

**Peer-range check in CI:** `pnpm install --frozen-lockfile` must report no peer warnings for react, three or @react-three/*. A Renovate-style upgrade is a deliberate PR, never automatic.

**Removed from v1:** React Flow, elkjs, visx, Theatre.js. **Not adopted:** WebGPU, a Foxglove/Rerun integration (we borrow their interaction patterns, not a second viewer to maintain [review §4]).

---

## 5. Design system

### 5.1 Brief, answered per `frontend-design` (two passes: plan, then a check against generic defaults)

- **Subject:** a decentralised robot team proving its decisions.
- **Primary job:** make one allocation decision and its physical outcome inspectable.
- **Visual idea:** *"the signed record"*. The interface looks like a precise engineering instrument whose single moment of drama is **a commitment locking in**. All signatures align and the award becomes the immovable thing the scene then acts out.
- **Where the boldness goes (one place):** the award inspector's commitment moment (§7.6) and the matching highlight in the 3D scene. Everything else is quiet.

**Checked against the guide's list of generated-design defaults, and changed:**

| v1 choice | Problem | v2 |
|---|---|---|
| Geist font | A default reach | IBM Plex Sans + Plex Mono: engineering-instrument heritage, excellent tabular figures |
| Mono for small data labels | A known tell | Mono **only** for hashes, signatures and keys. Numbers use Plex Sans with `tabular-nums` |
| `A · B · C` meta strings in the top bar | A known tell | Separate labelled fields |
| Tinted near-black background with one acid accent | A known tell | A deep blue-graphite stage. **No brand accent at all:** colour belongs to robots and outcomes; selection is shown by a paper-white ring |
| — | — | No all-caps eyebrows. Sentence case everywhere. Numbered markers only for the eight pipeline stages, because they really are a sequence |

### 5.2 Tokens (Tailwind v4 `@theme`, OKLCH; contrast computed for achromatic pairs as luminance ≈ L³ [measured])

**Palette, dark "stage" theme:**

| Token | Value | Use |
|---|---|---|
| `graphite` | oklch(0.16 0.012 255) | Page background |
| `slate-1` | oklch(0.19 0.012 255) | Panels |
| `slate-2` | oklch(0.23 0.012 255) | Raised controls |
| `rule` | oklch(0.32 0.012 255) | Borders, gridlines (its own token, never used for text) |
| `paper` | oklch(0.96 0.005 255) | Primary text |
| `ink-muted` | oklch(0.72 0.01 255) | Secondary text |
| `ink-faint` | **oklch(0.66 0.01 255)** | Tertiary text: captions, timestamps. **Fixed from v1's 0.55**, which measured 4.00:1 on graphite and 3.48:1 on slate-2, below AA |

Contrast at L = 0.66: ≈ 6.2:1 on graphite and ≈ 5.4:1 on slate-2 (AA normal text). `ink-muted` ≈ 7.8 and 6.8; `paper` ≈ 17.3 and 15.0.

**Palette, light "paper" theme** (report figures, daylight rooms): white `oklch(0.995 0 0)`, ink `oklch(0.22 0.01 255)` ≈ 16.8:1, muted `0.45` ≈ 7.2:1, faint `0.52` ≥ 4.6:1 on every surface. **Not cream** (a generated-design default).

**Robots (at most 6, matching the team limit):** Okabe–Ito hues, re-balanced in OKLCH to equal lightness (L 0.74 on dark, 0.52 on light), each paired with a **shape marker**: R1 ● orange, R2 ▲ sky, R3 ■ bluish-green, R4 ◆ yellow, R5 ⬟ **reddish purple**, R6 ✚ vermilion. Identity = short ID + shape + colour, always together [review §2].

**R5 (amended 7 Dec, C1):** `oklch(0.74 0.14 340)` dark, `oklch(0.52 0.13 340)` light. Okabe–Ito blue at equal lightness sat 2.1 OKLab ΔE×100 from R2's sky under deuteranopia, which is all but identical. Hue 340 is 17.3 / 8.1 / 6.2 (normal / protanopia / deuteranopia) from its nearest neighbour in the dark theme and 15.0 / 7.6 / 5.5 in the light theme [measured: `web/src/design/tokens.test.ts`, Machado 2009 at severity 1]. R1 ● and R4 ◆ stay close under deuteranopia (an Okabe–Ito pair at equal lightness), and their shapes carry identity there.

**Outcomes** (icon + word, never colour alone):

| Outcome | Colour |
|---|---|
| success | green |
| failed execution | red |
| infeasible | amber |
| infrastructure error | magenta |
| cancelled | grey |
| instruction not accepted (nothing started) | neutral, with an info icon |
| unknown | dashed outline |

Recording state (incomplete, legacy) is shown as a **separate badge**, never as an outcome colour.

These match the Workbench's five-way split (§6.4).

**Planned vs observed:** planned routes, ghosts and targets are **dashed**; observed positions and paths are **solid** [review §2].

**Contrast policy:**
- WCAG 2.2 AA is the requirement, checked on the **composited** colours: text over 3D is placed on an opaque `slate-1` (or `graphite`) label backing.
- axe cannot parse OKLCH and reports colour contrast as incomplete, so the e2e suite resolves computed colours through a canvas and asserts ≥ 4.5:1 itself (C2).
- APCA is advisory [Vercel]: body Lc ≥ 75, secondary ≥ 60.

**Type:**
- Plex Sans, scale 12 / 13 / 14 / 16 / 20 / 24 / 32 / 44, line-height 1.45 (body) and 1.2 (display); weights 400 / 500 / 600 only.
- Line length ≤ 80 characters.
- `text-wrap: balance` on headings; `font-variant-numeric: tabular-nums` wherever numbers are compared; `Intl.NumberFormat` for all numbers and units.

**Space and shape:**
- 4 px base unit; panel padding 16; gaps 8 / 12 / 16 / 24.
- Radius: 6 for controls, 10 for panels, children ≤ parents [Vercel].
- Elevation by a surface step and a hairline border, no soft grey shadows (they muddy on projectors).

**Projector mode:** +2 steps on the type scale, +0.03 L on surfaces, 1.5× stroke widths, 3D labels +40%. **Tested on the actual room projector in Phase 3, not Phase 5** [review §6].

### 5.3 Layout: the mission view

```
┌ top bar: wordmark · Runs / run · instruction (goal phrases linked) · Explain|Expert · outcome   ┐
├ pipeline: ▔▔Set-up▔▔ ▔Instruction▔ ▔Understanding▔ ▔Decomposition▔ ▔Bidding▔ ▔Allocation▔ … ┤
├──────────────────────────────────────────────────────────┬─────────────────────────────────────┤
│                                                          │ Inspector                           │
│        3D stage  (or 2D plan view when                   │  a decision chain, driven by the    │
│        WebGL is off / unavailable)                       │  playhead: who got it and why ·     │
│        labels on opaque backings                         │  what peers signed · what           │
│                                                          │  physically happened                │
├──────────────────────────────────────────────────────────┤  (record peek opens beside it)      │
│ Timeline: ❚❚ time · rounds · robot lanes · message ticks · playhead                            │
│ shortcut strip: Space · ←/→ · ⇧←/→ · 1–8 · ⌘K · ?        │                                     │
└──────────────────────────────────────────────────────────┴─────────────────────────────────────┘
```

**Pipeline placement (amended 7 Dec, C3):** a thin progress bar of eight labelled segments under the top bar, not a left column: it keeps the stage's width at laptop sizes. Done stages are muted, the active one is ink. Each stage's one-line summary ("9 bids in 2 rounds") is a tooltip on hover and focus, never shown at rest. The inspector is 440 px wide at 1366 px and up, 400 px below; the frame is fluid from 1280 × 800.

**One focal point per stage [review §2]. Panel boundaries never move; emphasis does:**

| Stage | The focal point |
|---|---|
| Bidding / allocation | The decisive row in the inspector is accented; unrelated scene graphics fade (see the dimming rule below) |
| Execution | The selected object, its holder and its destination are emphasised |
| Check | The evaluator verdict and its reason lead |

**Linked views and the dimming rule (amended 7 Dec, C4).** Hovering or selecting a task anywhere (its phrase in the instruction, its span in the timeline, its label on the stage) lights up the same task everywhere: its object, its target, its robot and its span stay at full strength. The rest is quieted by **fading graphics only**: shapes to 45% opacity and timeline bars to a 12% tint of the robot colour. **Text never dims below `ink-faint`**, on an opaque backing. The old "dim to 40%" rule put text at 3.73:1 (muted) and 3.10:1 (faint), both below AA [measured]. Quieted text now measures 5.0–6.3:1 in the dark theme and 5.1–5.9:1 in the light theme, where quiet timeline labels use `ink-muted` because `ink-faint` on the light tint is 4.4:1 [measured, `web/e2e/gallery.spec.ts`].

**Mode is always visible.** LIVE, REPLAY (with the run ID) and EDITED COPY have different chip treatments, and REPLAY adds a thin frame around the stage [source: keep live, replayed and cached visibly different].

- Panels are resizable with keyboard-operable splitters; the layout is saved locally.
- `F` focuses a panel for the projector.

### 5.4 Motion

- **CSS transitions** (transform, opacity, `color`/`fill`) for everything except three named transitions, which use `motion`:
  1. set-up → mission (shared element: the workspace card becomes the stage);
  2. the inspector changing question;
  3. **the commitment lock-in** (the one orchestrated moment).
- Durations: 120 ms (micro), 200–280 ms (panels), a spring for the lock-in.
- **The lock-in, specified (amended 7 Dec, C5).** When the playhead crosses (or a live run receives) the COMMIT record: the Signed step's signer marks tick in about 80 ms apart; the shortened block hash settles from scrambled to final characters in about 400 ms (a fade under reduced motion); one paper-white ring closes around the signers on the stage, then fades. **Nothing of it stays on screen**: at rest the view is unchanged.
- Animations are interruptible.
- `prefers-reduced-motion` replaces movement with fades.
- **Nothing animates without a cause.**

**Messages in 3D, the honest form [review §3]:**
- The bus is a synchronous broadcast with no per-receiver timing, so a message is drawn as **one expanding ring from the sender** (a broadcast), coloured by type. Arcs to each receiver would imply delivery times that don't exist.
- A COMMIT draws a single ring around the named participants.
- The timeline shows **count ticks per type at each `t`**, so equal-`t` bursts read as counts.
- Rings are shown during the bidding stage and hidden during execution by default (a toggle).
- **Acceptance:** displayed counts equal record counts for every `t`, including shared-`t` bursts.
- **In direction C (amended 7 Dec, C6, accepted by the owner):** the timeline keeps C's calm. Each recorded instant is a short tick on the axis whose tooltip and accessible name give the counts per type; instants under 0.5 s apart share a tick and keep each count ("1+7"). The header shows the total ("2 rounds, 17 messages"). Visible per-instant numerals belong to the Bidding stage, next to the broadcast rings.

### 5.5 Interaction rules (from Vercel's guidelines and WCAG 2.2, adopted as acceptance criteria)

- **Keyboard:**
  - every action is reachable;
  - visible focus rings that are never covered;
  - focus is managed in dialogs and drawers;
  - autoscroll never steals focus.
- **Shortcuts:**
  - Ctrl+K and ⌘K;
  - single-key shortcuts (`1–8`, `F`, `P`, `Space`, `←`/`→`, `?`) are **active only when focus is not in an editable field**, and can be turned off or remapped in settings (WCAG 2.1.4);
  - typing an instruction never changes stage.
- **No drag-only operations (WCAG 2.5.7):**
  - objects move by *select object → choose place*;
  - splitters accept arrow keys;
  - the scrubber accepts a typed time and previous/next event.
- **URL state:** `/mission`, `/runs/<id>?seq=<n>&task=<id>&q=why|signed|outcome`. A reload or a shared link (on a machine holding that run) restores the same selection and record.
- **Forms:**
  - free text is accepted and validated afterwards;
  - errors appear inline next to the field (YAML import names the field);
  - Enter submits the instruction;
  - a loading button keeps its label and shows a spinner.
- **States:** empty, loading (skeletons that match the final layout), dense, error and disconnected are designed for every panel, and all appear in `/dev/gallery`.
- **Disconnected:** a banner shows the last received time, and the scene holds its last pose with a "paused display" treatment. A stopped mission is a different state, with different words.
- **Copy:** sentence case, active verbs, the same action name across the whole flow ("Send to robots" → "Sent to robots"), errors that say what happened and how to fix it [frontend-design writing guidance].

---

## 6. State model (front end)

### 6.1 Sources

`interface Source { events(since): AsyncIterable<Event>; poses(): PoseStream | null; meta: RunMeta }`

- `LiveSource` (WebSocket + resync).
- `ReplaySource` (`events.ndjson` + `frames.bin.gz`, or `frames.bin` for an incomplete run). What it shows depends on the run:
  - **Legacy run:** its files are shown as records, without timeline seek, under the §3.1 legacy label. The result and the ledger are fully viewable.
  - **Incomplete run:** shown through the last valid `seq`.
  - **No frames:** shows **"3D replay unavailable"** and offers the 2D plan with the final positions only if they are recorded.

### 6.2 Store

- An ordered event log keyed by `seq`. Selectors derive each panel's state *at cursor `seq`*.
- **Forward play, backward seek and reconnect give the same derived state for the same `seq`.** This is a property test in Vitest over the fixtures [review §1–3].

### 6.3 Selection and time are independent

- `selection = {task?, robot?, round?, block?, record_seq?}`; `cursor = {seq, t}`; `follow_live: boolean`.
- Clicking an *entity* (robot, task, object) selects it **without moving time**.
- Clicking an *event marker* or "Jump to outcome" **seeks**.
- Any manual inspection pauses `follow_live`; "Follow live" resumes it.
- The inspector stays pinned to the selection until it is released.

### 6.4 Outcome mapping (one place: `api/views.py`) [source: five outcomes kept separate]

Two independent axes, never merged: **mission outcome** (from `result.json` / `cause`) and **recording state** (§3.1). A complete recording can hold a failed mission; an incomplete recording has outcome *unknown*.

| `cause` (new runs) | Pipeline status | Workbench outcome | Shown as (the reason comes from the record) |
|---|---|---|---|
| `success` | SUCCESS | success | ✓ Goal reached |
| `goal_not_met` | FAILED | failed execution | ✗ Execution failed: *goal atom and evaluator reason* |
| `no_eligible_robot` | REJECTED | infeasible | ⊘ No robot in this team can do it: *task and capability reason* |
| `unplannable` | UNPLANNABLE | infeasible | ⊘ No plan reaches this goal: *planner reason* |
| `partly_unassignable` | PARTIAL | infeasible (partial) | ⊘ Partly done: *tasks no robot could take* |
| `instruction_rejected` | REJECTED | *(not started; outside the five execution outcomes)* | ⓘ Instruction not accepted: *what was not understood or why a prohibition cannot be a goal*. Nothing moved. |
| `provider_failure` | REJECTED | infrastructure error | ⚠ The language model could not be reached: *provider error*. Nothing moved. Try again, or use the built-in parser. |
| `internal_error` | ERROR | infrastructure error | ⚠ System error: *message*, with the run folder and "Copy details" |
| `cancelled` | — | cancelled | ■ Cancelled |
| `needs_confirmation` | NEEDS_CONFIRMATION | *(not terminal)* | ? Needs your confirmation (§7.2) |
| *(no result, recording incomplete)* | — | unknown | ◌ Outcome unknown |

**Legacy runs (no `cause`):**
- A `REJECTED` whose message starts `no robot can do it:` is mapped to `no_eligible_robot`, because that prefix comes only from `pipeline.py:214`.
- Any other legacy `REJECTED` is shown as **"Rejected: cause not recorded"**, with the recorded message verbatim. It is never guessed into "infeasible" or "provider failure".
- Other legacy statuses map as in the table.

**Fixtures:** one per row, including a provider failure (a stub provider that raises), a negated instruction, a no-eligible-robot run and an interrupted recording (Phase 0).

---

## 7. Screens

All panel content comes from `api/views.py` (Python). TypeScript renders it.

### 7.1 Set-up (Scenario workspace)

- A workspace gallery: cards with a rendered still from the 3D stage at load, falling back to the 2D plan.
- A 2D plan of the places with objects. Move an object with *select → choose place*.
- An object library and a "who can move it" column (`can_handle`).
- Robot cards (role, arm model, payload, gripper) with 0–3 steppers (at most 6).
- `layout_warnings`. YAML import with field-specific errors.
- **Start simulation** → the shared-element transition to the mission view.

### 7.2 Instruction

- A composer (a single input; Enter sends) with ready-made task chips (⭐ workspace, ✨ generated) and a provider/model picker. Keyword is the default, so it works with no network.
- **Confirmation for `NEEDS_CONFIRMATION`** [review §2] shows three things:
  - "Understood: *put the apple on tray 1*";
  - "Not understood: *and dance*";
  - "If you confirm, the robots will do exactly: *apple → tray 1*".
- Two buttons: "Run the understood part" and "Edit instruction".

### 7.3 Understanding

- The goal as sentences with object and place chips.
- The compiler used.
- The raw LLM JSON in a disclosure.
- Negated instructions show the rejection reason in plain words.
- 3D: goal objects get a dashed ghost at their target.

### 7.4 Decomposition

- The task DAG: the Python DOT generator (class-based form, §8.2) rendered by `@viz-js/viz`.
  - Status changes update **classes on the existing SVG**; the layout runs once per graph, so nothing jumps.
  - Pan and zoom.
  - Click or Enter on a node selects the task.
  - A **task list** gives the keyboard and screen-reader route to the same selection.
- 3D: hovering or selecting a task draws its src→dst route, dashed.

### 7.5 Bidding

- A sequence chart per round (plain SVG; one lifeline per robot with its shape marker): REQUEST → BID_SET → ENDORSE → COMMIT, with count badges for messages sharing a `t`.
- A bid matrix (energy in mJ per robot × task; ineligible cells show the logged reason, never a blank).
- A round selector.

### 7.6 Allocation: **the award inspector (the core slice)**

Select a task in the scene, the DAG, the task list or the timeline. All views keep the selection, and the inspector answers three questions [review §1]:

**1. Who got it, and why?**
- **Default:**
  - the robot (identity triplet) and the round;
  - the **first criterion that separates the committed assignment from the runner-up**, in this order: tasks started → total predicted energy → total predicted time → robot order;
  - ties are stated as ties ("tied on every criterion; the shared deterministic rule picks this one, and every robot computes the same pick").
- The view says it is about **whole-round assignments**, so it can explain the counter-intuitive case: "R2 bid less energy for this task, but giving it to R2 would leave task T3 unstarted."
- **On demand, "Compare bids":**
  - eligible and excluded robots with the logged exclusion reasons;
  - the committed and runner-up round assignments side by side;
  - the cost arithmetic (`cost_breakdown`), labelled **"predicted, uncalibrated"**;
  - "Top 6 shown", or "**Ranking unavailable: this round has more than 200,000 possible assignments**".
  - The **award re-check** is kept: if the committed award ≠ the top-ranked assignment, a red notice names both.

**2. What did the peers agree to?**
- **Default:** the full committed assignment of the round with the selected task highlighted, and the participants and their count. **The lock-in moment** plays when the commit record arrives (live) or is reached (replay).
- **On demand, "Inspect commitment":**
  - the ledger block (index, previous hash, award hash, bid digest) with signatures in Plex Mono, shortened and copyable;
  - each participant's ENDORSE record;
  - **separately**, "Signed records: checked in your browser" and "Award recomputed by Python from the signed bids" (§9.3).

**3. Did the physical action achieve the goal?**
- "**Jump to outcome**" seeks to the task's `done`/`failed` event if there is one, otherwise to the final evaluation. The button label says which one it will jump to.
- Shows the evaluator's recorded reason for the related goal atom (e.g. "fruit_1 is 1.6 cm from tray_1 centre: inside tolerance") and the pose at that moment when frames exist.
- **A valid signed commitment can sit next to a failed physical outcome,** and the view shows both without contradiction.

**Every sentence in the inspector links to the record behind it** (it sets `record_seq` and highlights the record) [source §3.1].

**The decision chain is driven by the playhead (amended 7 Dec, C7).** The three answers are steps on a rail. Steps the playhead has passed are settled (solid dot); steps ahead of it are quiet (dashed dot, "Goal check, ahead", with its Jump button). Replay then reads like the decision forming. Nothing after the playhead leaks: a round allocated later draws no route.

**Explain and Expert (amended 7 Dec, C8):** one switch in the top bar, the same three steps in both.
- **Explain** (default): sentences, values to 1 decimal place, records as `#seq` links. Hashes appear only in the record peek, shortened (`dcdb 5bc7 cbb5 844d … 0753`). Explain must fit without scrolling at 1280 × 800.
- **Expert:** adds ruled key/value rows with exact values. Award: criterion, both whole-round plans at 3 decimal places, margin ("predicted, uncalibrated"), the bids with their `seq`, and each exclusion reason verbatim. Signed: the block hash in 4-character groups, the previous block, each signature shortened with its ENDORSE `seq`, and the re-derivation. Outcome: the outcome event with its `seq`, and the goal atom. The inspector may scroll in Expert.
- **Record peek:** clicking a `#seq` opens the record beside the inspector, not over it: it may not cover any scene label or the HUD (12 px margin). Search right-aligned to the stage edge first, then left-aligned, taking the free position nearest the link. A dotted connector runs from the peek to the step's dot, never across heading text. It has previous/next, Copy ("Copied" inline), Open in records, and closes with Esc.

### 7.7 Execution

- Per-robot cards: phase in plain words, current task, energy so far (measured, motor work).
- Traffic waits show "waiting for R2 (route)" with a ⏸ badge in 3D.
- Reserved places outline in the holder's colour; held objects are outlined.
- An event log (virtualised).
- The timeline grows live.

### 7.8 Check

- The verdict first: the outcome icon and words, and the reason per goal atom.
- Metrics.
- Predicted vs measured energy (a dot plot, with predicted marked "uncalibrated" and kept visually separate from measured motor work [code: v0.5 semantics]).
- The ledger chain.
- The verification block (§9.3).
- Narration (`narration.txt`).
- Force and tracking plots: **"not measured in this build"** [source §3.5].

### 7.9 2D plan view (fallback and companion)

- A top-down SVG of places, objects and robots (identity triplets), planned routes dashed, reservations outlined.
- Driven by the same pose buffer, using x/y and yaw.
- Shown automatically when WebGL is unavailable or fails, and available as a toggle.
- **Acceptance:** a complete award inspection with WebGL disabled [review §3].
- **Metric precision (amended 7 Dec, C9):** distances in metres from the real coordinates (dimension lines such as "1.50 m, carry"), styled like the mission view. No pastel footprints, title block or heavy rulers: precision without decoration.

---

## 8. Report figures

### 8.1 Rule

Figures are made **from recorded runs**, in the light theme. Each carries a small run/round reference (`run 20261207T…_uc2_ex2 · round 2`) in the caption metadata, not in the artwork.

### 8.2 DOT generators, class-based

`task_dag_dot` and `allocation_dot` gain a `mode="classes"`:
- nodes and edges get `id` and `class` attributes (`task state-running robot-R2`);
- colours come from CSS (screen) or an embedded light stylesheet (export);
- the status line has a **fixed width**, so the layout does not change when the status text changes.

The existing colour mode stays for Streamlit until it is retired.

### 8.3 Export

- "Export figure" produces **SVG** (fonts embedded as subsets) and **PDF** (svg2pdf.js), at column width (8.5 cm) or full width (17.5 cm), using the robot markers + Okabe–Ito colours.
- 3D stills export as PNG at 2× or 4× from the replay renderer.
- **Acceptance:** each figure type is inserted into the actual report template at final width. Labels are readable at 100%, nothing is clipped, and it survives greyscale printing (markers carry identity) [review §2, §4].

---

## 9. Replay, verification, integrity

### 9.1 Replay

The scrubber, play/pause, speed (0.25–4×), previous/next event (by `seq`), a typed time, and jump-from-record.

**Acceptance [proposal]:**
- At recorded frame times, drawn body transforms equal the stored samples within float32 precision (≤ 1e-5 m, ≤ 1e-5 rad).
- Between samples, interpolation is deterministic (the same cursor gives the same pose on every machine).
- Forward play, backward seek and a reload to the same URL give identical inspector state.

**Tested on:**
- a normal run;
- a run with two missions in one session;
- a legacy v0.5 run (no index or frames);
- a truncated recording;
- a run whose GLB is missing.

### 9.2 Run opens with no simulator

`synergia serve --replay-only` (no session, no MuJoCo world built) serves runs and the UI [source §3.7].

### 9.3 Verification, three separate verdicts

| Verdict | Who checks it | What it covers |
|---|---|---|
| **Signed records** | the browser **and** Python, check-by-check mirroring `ledger.verify_blocks` and `runs/verify.py` | See "Browser checks" below |
| **Award recomputed** | Python only (`verify_run`), where the allocator lives | The award re-derived from the signed bids |
| **Physical goal** | the evaluator, at run end (recorded) | Records alone cannot establish it; that is said in the UI |

**Browser checks.** Every check runs over **stored bytes**; nothing is rebuilt from parsed JSON.

*Every message* (new runs, from `payload_hex` in `messages.jsonl`):
- the Ed25519 signature by the sender's public key over `payload_hex`;
- the parsed payload's `type`, `sender`, `round` and `graph_hash` equal the record's fields, and `graph_hash` equals the run's.

*By message type*, mirroring Python:
- **REQUEST and STATUS:** the checks above only. Who may send them is runtime policy; the browser does not re-check it.
- **BID_SET:** the checks above; its bids are extracted for display. **A BID_SET is never checked for an award hash, because it comes before the award.**
- **ENDORSE:** the checks above, plus `body.award_hash` = the block's `award_hash` and `body.bids_digest` = the block's `bids_digest`.

*Each ledger block*, in the order Python checks:
1. index;
2. `prev` link;
3. the block's graph hash = the run's;
4. participants = endorsement keys = endorse-payload keys;
5. `award_hash` recomputed;
6. awarded robots ⊆ participants;
7. per-participant ENDORSE checks (as above) over the block's stored `endorse_payloads`;
8. when `bid_sets` is present, per-participant BID_SET checks over its stored payloads;
9. `bids_digest` = sha256(concatenated signature hex in sorted robot order);
10. the block hash.

Items 5 and 10 hash canonical JSON of strings, integers and null only. That needs a **tiny integer-only canonical encoder** (`canonical-int.ts`) that **throws on any float**, so a float can never be hashed with the wrong text. If it throws, that check shows "unavailable".

*Graph:*
- sha256 of the stored `taskgraph.canonical.json` bytes = `graph_hash`;
- the parsed canonical content deep-equals `taskgraph.json` by value, so the readable file cannot drift from what was signed.

*Legacy runs:*
- Ledger checks work unchanged (blocks already store exact payloads).
- Message signatures and the graph hash have no stored bytes. They are shown **"checked by Python only"** unless the optional Python-compatible encoder (`pyjson.ts`: a lossless parser keeping number text, plus a serialiser matching `json.dumps(sort_keys=True, separators=(",",":"), ensure_ascii=True)`) passes byte-equality on **every** committed fixture. That encoder is an **optional Phase 4 stretch**; nothing depends on it.

**Canonical-byte fixtures are committed in Phase 0:** pytest writes the exact bytes for every legacy fixture message, its graph and every block's hash input, so both languages test against the same files.

- Missing files show **"unavailable"** per check, never a silent pass.
- **Tamper demonstration:**
  - the user edits an award in an in-memory **copy**; the mode chip changes to **EDITED COPY**;
  - the browser re-runs its checks on the edited bytes;
  - the edited bundle is POSTed to `/api/verify`, so **Python checks the same bytes**;
  - both verdicts appear side by side;
  - the original run's verdict stays labelled "original run".
- Fixtures shared by pytest and Vitest: clean, edited award, edited graph with the old hash, a tampered `payload_hex`, a missing messages file, a genuine failed-goal run with a clean ledger, and a legacy run.

---

## 10. Run comparison (after replay works)

Required by Workbench §3.1 and §3.6 [source].

- **Admission check:**
  - must match: `scene_hash`, `model_hash`, `graph_hash`, the goal (its atoms, hashed: two instructions can give the same task graph and still differ in what counts as done), team, `shuffle_seed`, `max_sim_s`, `timestep`, `control_dt`, `catalogue_version`, `energy_model`, evaluator version;
  - `git_rev` must match, unless it is the declared intervention;
  - the user names the intervention, and only it may differ.
- If anything else differs or is missing, the view is labelled **"Exploratory comparison"** and lists the mismatched or absent fields.
- **Table:**
  - declared intervention;
  - outcome (the five-way mapping);
  - goal atoms met;
  - rounds;
  - messages (counts by type; message cost [source §3.6]);
  - **first differing award** for a shared task and round context (a click opens that record in each run);
  - completion time **only when both runs succeeded**;
  - predicted energy (uncalibrated) separate from measured motor work.
- Performance claims are **not** made from one pair; the view says "2 runs: illustration, not evidence" [source §3.5–3.6].
- This feature becomes the UI side of the G3/G4 baselines later.

---

## 11. Quality, gated polish, video

### 11.1 Gated polish (Phase 6)

Every effect is compared **on vs off** on the demo laptop and the room projector with an identical camera path. It ships if it improves legibility or appeal (owner + 2 viewers) **and** keeps p95 frame time ≤ 22 ms at 1080p (≈ 45 fps floor, 55 fps median target).

Candidates, in order:
1. tone mapping (AgX vs ACES);
2. environment lighting + one shadowed key light;
3. contact shadows;
4. N8AO ambient occlusion;
5. SMAA;
6. a selection outline;
7. a subtle bloom on status glows.

Try a lower pixel ratio before simplifying identifiable robot parts [review §4].

### 11.2 Video (Phase 6)

**Video is an illustration, not evidence [source §3.5].**

- **Baseline:** a fixed-camera replay recorded with a normal screen recorder. It works from Phase 3.
- **Deterministic export** (only if the baseline is not good enough):
  1. probe `VideoEncoder` for H.264 1080p30 and 1080p60 on the target machine (mediabunny codec checks);
  2. render the replay at a fixed time step and mux to MP4;
  3. compose HTML overlays (stage rail, captions from `narration.txt`) into the frames explicitly, because canvas capture does not include HTML.
- **Accept** a 10 s clip: check the first and last frames, the overlay, and offline playback.
- A small *camera shot list* (overview, follow Rn, orbit a place, top-down, keyed on the timeline) comes after that. **No 4K and no free-form camera editor unless time remains.**

### 11.3 Performance budgets [proposal]

- 3D: **median ≥ 55 fps, p95 frame ≤ 22 ms** at 1080p, `warehouse_picking` with 6 robots, on the weakest team laptop. Record draw calls and triangles.
- Load:
  - first-ever load (cold, GLB export included) < 10 s;
  - warm load (GLB cached) < 3 s;
  - both reported separately [review §6].
- Initial JS ≤ 450 KB gzipped. viz-js, svg2pdf/jspdf, mediabunny and the effects are lazy-loaded.
- Idle in replay: `frameloop="demand"`.

### 11.4 Tests and CI

- **Python** (3.11 + 3.12):
  - `tests/api`: REST, WS backlog and resync, idempotency, recorder (seq/t, incremental flush, finalisation order, `cause` per branch, **interruption: truncate `events.ndjson`, `frames.bin` and `run.json` writes at arbitrary byte offsets, then reopen; every intact record through the last valid `seq` is returned, the state is `incomplete`, and nothing raises**; legacy runs are never labelled incomplete), pose codec, GLB transform (1 mm landmark), `verify` same-bytes;
  - canonical-bytes fixture generation.
- **Web:**
  - Biome, `tsc`, Vitest: pose codec, interpolator, clock alignment, the selector property test (forward/seek/reconnect), the per-type browser checks against the fixtures, `canonical-int` (throws on floats), optional `pyjson` byte-equality, the outcome mapping;
  - build;
  - the OpenAPI drift check.
- **Playwright** on fixtures (never a live simulation):
  - 8 flows:
    1. set-up → mission → check;
    2. confirmation;
    3. replay scrub;
    4. award inspector three questions;
    5. verify + tamper;
    6. WebGL-off inspection;
    7. reconnect + resync;
    8. figure export;
  - 14 screenshot baselines (dark + light);
  - an axe scan on every screen.
- **Manual (each phase that changes screens):** a keyboard-only pass, a projector pass, a greyscale screenshot pass.
- **Design reviews** (Phases 1 and 5) using the available skills:
  - `design:design-critique` on real fixture screens at 1280×720;
  - `design:accessibility-review`;
  - `design:ux-copy`.
  - Each finding must name the failing user task and one visible fix [review §2].

### 11.5 The comprehension check (formative, before switching the default UI)

- Five people who did not build it, each given an equivalent round in Streamlit and in the new UI; alternate which comes first.
- Each identifies the winning assignment and the deciding criterion, and distinguishes "verified commitment" from "successful physical outcome".
- **Go:** ≥ 4 of 5 answer both correctly without prompting.
- Median time is recorded and reported; the review's ≥ 25% faster target is tracked but **not** a gate, because five sessions are too few for a reliable timing comparison.
- If the go criterion fails, the next iteration spends its time on selection and wording, not effects.

---

## 12. Packaging and release (Windows-first, offline)

- CI builds `web/` and copies `dist/` into `src/synergia/api/static/` (git-ignored); setuptools `package-data` ships it inside the wheel. A release zip or wheel from CI needs **no Node, no CDN and no network**:
  - fonts, the HDRI (one small, low-contrast 1k studio image, CC0, licence recorded), viz-js WASM and the meshopt decoder are all bundled.
- **Developers:** `pnpm -C web dev` (Vite proxies `/api` and `/ws` to :8600) + `synergia serve --dev`.
- **Gate:** a **fresh Windows laptop** installs the release wheel, runs `synergia serve --replay-only`, opens a bundled demo run offline, then starts a live mission with the keyword parser and no API key [review §6, source §3.7].
- **Ports:**

  | Service | Port |
  |---|---|
  | New app | 8600 |
  | Streamlit (legacy) | 8501 |
  | MuJoCo viewer (legacy) | 8765 |
  | Showcase console | 8777 |

---

## 13. Phases (each ends with a PR, green CI and something a person can use)

Estimates are developer-days [proposal]. With three people working in parallel after Phase 1, this is about 3 calendar weeks.

### Phase 0: Evidence and foundations (4 days)

- [x] `runs/recorder.py`: *(#8, follow-ups #9)*
  - `events.ndjson` (seq, t, incremental flush);
  - the `run.json` additions;
  - the finalisation order and the `complete` flag written last;
  - recording-state detection (complete / incomplete / legacy);
  - `cause` at every `_finish` branch;
  - `payload_hex` in `messages.jsonl` and `taskgraph.canonical.json`;
  - `PoseRecorder` + `frames.bin(.gz)` + `manifest.json`;
  - tolerant readers;
  - pytest coverage, including the interruption test (§11.4).

  **This merges first; every later phase depends on it.**
- [x] Fixture runs committed under `tests/fixtures/runs/`: *(#10)*

  | Fixture | Purpose |
  |---|---|
  | `uc2_ex2` | Success, 3 robots, 2+ rounds |
  | `NEEDS_CONFIRMATION` | Confirmation flow |
  | Failed-execution run | Mission timeout |
  | Infeasible run | Rejected/unplannable |
  | Tampered copies | Award edited; graph edited with the old hash |
  | Legacy v0.5 run | No index, no frames; one `REJECTED` with the `no robot can do it:` prefix and one without |
  | Provider failure | A stub provider that raises |
  | Instruction rejected | A negated instruction |
  | No eligible robot | A heavy object with a light-robot team |
  | Interrupted recording | Truncated mid-mission |

  Plus the **canonical-byte fixtures** (§9.3), committed now.
- [x] `web/` scaffold: *(#11)*
  - Node 26 / pnpm 12;
  - Vite 8, React 19.3.1 + compiler, TypeScript 7;
  - Tailwind 4 tokens (§5.2), Plex fonts, shadcn init;
  - Biome, Vitest, Playwright;
  - the `/dev/gallery` route.
- [x] `api/` skeleton: app factory, health, schemas, OpenAPI → TypeScript with the drift check; CI `web` job. *(#11)*
- [ ] **Design slice:** *(the mock is built: direction C in `/dev/gallery`, #12. The two-reader gate below is not recorded as run.)*
  - the §5.1 brief reviewed against `frontend-design`;
  - a **static 1280×720 mock of the award inspector filled with the real `uc2_ex2` fixture data**, in the gallery, dark and light.
  - **Gate:** two non-authors, given the mock, can name the agreeing peers, the deciding criterion and where the outcome evidence is. Wording is fixed here.

### Phase 1: The award inspector on a recording, no 3D (5 days)

- [x] `ReplaySource`, the event store, selectors, the `selection`/`cursor` model, URL state. *(1B. The URL adds `t`, the playhead between records, and `rec`, the record open in the peek: `seq` alone cannot place a playhead at 10.42 s when the records around it are at 0 and 13.36 s.)*
- [x] Mission view shell (§5.3), timeline (lanes, markers, count ticks, ◀ ▶, typed time). *(1B)*
- [x] Panels ③ to ⑧ from `api/views.py`, as views in the stage (a switch at its top-left, in pipeline order: Plan · Goal · Tasks · Messages · Bids · Robots · Check; the inspector and timeline never move):
  - understanding (§7.3); *(1D, the Goal view. The raw LLM reply is not recorded in this build, so the disclosure holds the compiler's recorded output and says so. The 3D goal ghost is Phase 2.)*
  - DAG via viz-js (class mode); *(1C. States are set as attributes on the laid-out SVG; the DOT has no status line, so the robot marker and a done/failed badge sit on the node's corners.)*
  - sequence chart; *(1C)*
  - bid matrix; *(1C. Energy in J, as the API gives it, not mJ.)*
  - [x] **the award inspector** (§7.6); *(1B)*
  - execution (§7.7); *(1D, the Robots view: cards and the event log, latest first. Measured energy is recorded once per run, not over time, so a card shows it from the end of the run; traffic waits are not recorded in this build and the view says so. The log is short enough that `content-visibility` stands in for a virtualised list. Live growth is Phase 3.)*
  - check panel. *(1C)*
- [x] 2D plan view (§7.9). *(1B)*
- [x] The outcome mapping, mode chip, empty/error states. *(1B)*
- [x] **Exit:** on the fixture, from a committed task, the deciding criterion and the outcome evidence are each **one explicit action** away. The property test (forward = seek = reload) passes. Keyboard-only inspection works. *(1B: `web/e2e/replay.spec.ts` and `web/src/replay/replay.test.ts`.)*

### Phase 2: The 3D stage (5 days)

- [x] `scene_export.py` + the manifest + GLB routes + cache; the 1 mm landmark test; the size and triangle report. *(#17: worst landmark error 0.0001 mm in Python, 0.0007 mm in the browser.)*
- [x] Pose decode, interpolator, clock alignment, the latency instrumentation (§3.4). *(#17 for replay; the live clock and buffers in #19.)*
- [x] Stage3D: *(#17)*
  - camera presets (overview, top-down, follow Rn), double-click to focus;
  - identity labels on opaque backing;
  - selection synced with the inspector;
  - planned (dashed) vs observed (solid);
  - reservation outlines;
  - a baseline look of environment + one key light + contact shadows.
- [x] WebGL detection → automatic 2D fallback. *(#17)*
- [x] **Exit:** a replay of the fixture shows correct geometry, verified side by side with the MuJoCo viewer. The fps and triangle numbers are recorded on the weakest laptop. *(Geometry is checked numerically, within 1 mm, rather than by eye; the fps on the weakest laptop was waived by the owner on 7 Dec. `?perf` shows it.)*

### Phase 3: Live missions (5 days)

- [x] `EventHub`, `/ws` (hello, backlog, resync, ping/echo), the session and mission routes with an idempotency key, `LiveSession.listener`. *(#18)*
- [x] `LiveSource`; follow-live; the disconnected and paused states. *(#19; its resync has unit tests from 3D.)*
- [x] Set-up (§7.1), instruction + confirmation (§7.2), live stage panels. *(#19, and 3D for the set-up's editing: the plan, who can move each object, the object library and YAML import. The gallery's 3D stills and the Start transition move to Phase 6: cards show the 2D plan, the stills' own fallback.)*
- [x] Presenter mode + projector tokens, **tested on the room projector now**. *(#20. The room-projector test was waived by the owner on 7 Dec.)*
- [x] Message broadcast rings (§5.4) with the count acceptance check. *(#20)*
- [x] **Exit:** one session with two consecutive missions in the same world runs live and replays identically. Reconnect after a forced overflow resyncs correctly. A screen-recorded fixed-camera demo is possible from here (the video baseline). *(`tests/test_api_live.py` for the first two, with the client's half in `web/src/live/live.test.ts`; a live mission was screen-checked at 1920×1080.)*

### Phase 4: Verification, figures, comparison (4.5 days)

- [x] Browser verification by message type over stored bytes (§9.3), `canonical-int.ts`, `/api/verify` same-bytes, the tamper demonstration, the three verdicts (Phase 4A). *Optional stretch:* `pyjson.ts` for legacy message and graph checks, shipped only if byte-exact on every fixture (not attempted: legacy messages and graphs stay "checked by Python only").
- [x] Figure export (§8) + the insertion test in the report template. *(Phase 4B: "Export figure" (E) for the task graph, a round's allocation, the 2D plan and a 3D still; SVG with Plex embedded and PDF at 8.5 or 17.5 cm, PNG at 2× or 4×; a light-theme switch in every top bar. The report template is not in the repository, so the insertion test stands in for it: `web/e2e/figures.spec.ts` checks every figure as it prints (labels ≥ 7 pt, nothing clipped, robot markers, no missing glyph) and sets them into an A4 proof at final width, `web/test-results/figures/proof.pdf`.)*
- [x] Runs drawer, ⌘K "Open run…", `--replay-only`. *(Phase 4C: cmdk palette with "Open run…" and every view, stage, task, round and action; the runs drawer from the run ID; `--replay-only` builds no world, held by `tests/test_api_replay_only.py`.)*
- [x] Run comparison (§10) on a matched fixture pair (two `shuffle_seed`s as a placeholder intervention) and a mismatched pair. *(Phase 4D: `/compare`, `GET /api/compare`; fixtures `compare_seed3`, `compare_seed11` (matched) and `compare_seed11_short` (also `max_sim_s`); the recorder now writes `evaluator_version`, so older runs list it as not recorded.)*
- [x] **Exit:**
  - the verification fixtures all give the expected verdicts in both languages; *(`tests/test_api_verify.py` and `web/e2e/verify.spec.ts`, on every fixture including the comparison runs)*
  - one figure is in the report; *(the A4 proof stands in for the owner's report template, which is not in the repository)*
  - the comparison shows a matched pair's single declared change and names the conflicting field for a mismatched pair. *(`tests/test_api_compare.py`, `web/e2e/compare.spec.ts`)*

### Phase 5: Parity, release, switch-over (3.5 days)

- [x] **Parity checklist** vs Streamlit: *(every item mapped to the web interface and its test in [`docs/UI_PARITY_CHECKLIST.md`](UI_PARITY_CHECKLIST.md))*
  - workspace pick and import;
  - object add/move/remove;
  - team choice;
  - ready-made tasks, free text, provider choice;
  - confirmation;
  - all eight stages;
  - mission history, past runs;
  - stage pause, speed;
  - ledger, messages, narration.
- [x] Packaging (§12). *(`scripts/build_release.py`; CI builds `synergia-<version>-offline.zip` on `main`; `web/e2e/offline.spec.ts` fails on any request that leaves the machine.)*
- [ ] The fresh-Windows gate. *(Owner: the steps are in `docs/UI_PARITY_CHECKLIST.md`, "Owner-only gates".)*
- [x] Playwright suite complete (§11.4); the axe and manual passes; the design-critique, accessibility-review and ux-copy passes with their fixes. *(Flows 1, 2 and 7 on a scripted live session in `web/e2e/flows.spec.ts`; axe on fifteen screens and overlays in both themes and fourteen baselines in `web/e2e/screens.spec.ts`; the keyboard, projector and greyscale passes and the three review passes, with what they found and fixed, are in the Phase 5 pull request.)*
- [x] ~~The comprehension check (§11.5).~~ *Waived by the owner on 8 Dec 2026 for lack of time: the owner and colleagues review the interface instead. The protocol stays in [`docs/COMPREHENSION_CHECK.md`](COMPREHENSION_CHECK.md) for later.*
- [x] `synergia ui` → the new UI; `synergia ui --legacy` keeps Streamlit for one release. README (install, screenshots), CHANGELOG 0.6.0. *(`tests/test_cli_ui.py`)*
- [ ] **Exit:** the parity checklist is complete, the fresh-Windows gate passes, and the owner's review accepts it (in place of the comprehension go criterion, waived on 8 Dec 2026).

### Phase 6: Gated polish and video (4 days)

- [ ] Effects on/off comparisons (§11.1); keep the ones that pass.
- [ ] Motion pass: the three named transitions, especially the commitment lock-in.
- [ ] Deterministic video export (§11.2) if the screen-recorded baseline is not good enough; then the camera shot list.
- [ ] **Three consecutive demo rehearsals pass without undocumented repair** [source §3.7].

**Total: 31 days**:

| Phase | Days |
|---|---|
| 0 | 4 |
| 1 | 5 |
| 2 | 5 |
| 3 | 5 |
| 4 | 4.5 |
| 5 | 3.5 |
| 6 | 4 |

**Stopping points that still leave a complete product:**
- after Phase 3 (live + replay + inspector + 3D);
- after Phase 5 (release quality).

**Parallel tracks after Phase 1:** 3D (Phase 2 → effects in 6); backend/live (Phase 3); verification, figures and comparison (Phase 4).

---

## 14. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| The UI work crowds out G1/G2 (due 10 Jan and 31 Jan) | **High** | Stopping points; Streamlit stays usable; recording (Phase 0) also serves G2's replay requirement |
| Browser and Python verification disagree | Low | New runs are checked over stored bytes only; checks mirror `verify_blocks` by message type; shared fixtures; the legacy-run encoder is optional |
| GLB too heavy or a wrong transform | Medium | Dedupe, simplify, measure; the 1 mm landmark test; the 2D fallback |
| Live and replay show different state | Medium | One store, `seq`-ordered; the property test; the same selectors |
| The sim thread is slowed by the listener | Low | Enqueue only via `call_soon_threadsafe`; the recorder writes are append-only with one flush per record (measure; batch per tick if needed) |
| Projector washes out colours | Medium | Projector tokens, tested in Phase 3 |
| A peer-dependency upgrade breaks R3F/postprocessing | Low | Exact pins, lockfile, a peer check in CI, deliberate upgrades |
| A frame recording's disk size grows | Low | 50 Hz × dynamic bodies only; gzip; measured in Phase 2; record at 25 Hz if a gzipped minute exceeds 10 MB |

---

## 15. Decisions for the owner before Phase 0

1. Approve v2: the stack, port 8600, the phase order, and the stopping points.
2. Which laptop is the **demo laptop**, and which is the **weakest team laptop** (both are performance targets)? Is the room projector available for a test in Phase 3?
3. The report template (LaTeX or Word?), for the figure insertion test.
4. Track owners for 3D / backend-live / verification-figures-comparison.
5. Five non-authors for the comprehension check (classmates are fine).
6. Whether Streamlit is deleted after one release or kept until submission.

---

## 16. Starting execution

New conversation, from `main`:

> Execute Phase 0 of `docs/UI_REVAMP_PLAN.md` (v2) on branch `feat/ui-phase0`. Merge the recorder work first as its own PR. Use the pinned versions in §4 with a committed lockfile and the peer check. Do not change planning, allocation, agents, ledger or physics. Keep `synergia ui` (Streamlit) working. Finish with CI green, the fixtures committed and the award-inspector mock in `/dev/gallery`.

One phase per conversation, one or two PRs per phase, in order.

---

## Appendix A: Disposition of the external review (ASTRA, 7 Dec)

| # | Review recommendation | Verified? | Decision | Where |
|---|---|---|---|---|
| 1 | Make "select award → why → what happened" the defining interaction, built first | Logic **verified** [code: `rank_assignments` order, top-6, 200k cap, award re-check in `app.py`] | **Accepted**; built first, on a recording, without 3D | §7.6, Phase 1 |
| 2 | Shared selection across scene, timeline and inspector; selection independent of time; follow-live; URL state | Design proposal | **Accepted** | §6.3, §5.5 |
| 3 | Durable decision order + time basis persisted in the run; resync from disk | **Verified**: files written after the mission; no unified order; commit has no time [code] | **Accepted**; written incrementally with `complete` flag | §3.1, §3.2 |
| 4 | "< 120 ms" latency is inconsistent with a 100 ms buffer; `performance.now()` origin | **Verified** by arithmetic and MDN semantics | **Accepted**; split L1/L2/D; clock alignment; stream at 50 Hz with D ≈ 50 ms | §3.4 |
| 5 | "Pose-exact at t" overclaims; legacy, truncated and missing-asset states | **Verified**: the draft had no pose recording for legacy runs | **Accepted** | §6.1, §9.1 |
| 6 | Message pulses imply latency the bus doesn't have | **Verified**: synchronous delivery, no per-receiver times, signature excludes `t` [code] | **Adapted**: broadcast rings + count ticks; arcs dropped; counts must match records | §5.4 |
| 7 | Separate verdicts: signed records / recomputed award / physical goal; same-bytes tamper | **Verified**: Python skips checks on missing files [code] | **Accepted**, and **extended**: the review missed that browser re-hashing needs Python-compatible canonical JSON (`2.0` vs `2`) [measured]. Refined in v2.1 (B3): new runs store exact signed bytes instead | §9.3 |
| 8 | glTF: XYZW order, parent-relative transforms, hash indices too, `gltfpack -kn` | **Verified** against the glTF 2.0 semantics and gltfpack options | **Accepted**; flat hierarchy avoids parent-relative conversion | §3.3 |
| 9 | One focal point per stage; identity vs state; dashed planned vs solid observed; opaque label backing | Design proposal; consistent with Carbon/WCAG guidance | **Accepted** | §5.2, §5.3 |
| 10 | Faint text 0.55 fails contrast (4.00 / 3.48) | **Verified** exactly [measured] | **Accepted**; 0.66 | §5.2 |
| 11 | Shortcut scoping, Ctrl+K, no drag-only, previous/next event, typed time | **Verified** against WCAG 2.1.4 / 2.5.7 | **Accepted** | §5.5 |
| 12 | Errors explained where the decision is made; confirmation preview; disconnected ≠ stopped | Design proposal | **Accepted** | §7.2, §5.5 |
| 13 | Canvas-optional fallback | Design proposal | **Accepted**; it is also Phase 1's form | §7.9 |
| 14 | Pin React 19.3.x for R3F `<19.4` | **Verified** [registry]; latest patch is 9.8.2, not 9.8.0 | **Accepted** | §4 |
| 15 | `postprocessing` 6.39.6 needs three `<0.188` | **Verified** [registry: 6.39.0 `<0.184`, 6.39.5 `<0.187`, 6.39.6 `<0.188`] | **Accepted**; three pinned to 0.187.0 | §4 |
| 16 | Defer ambient occlusion, cinematic export, 4K, always-on message arcs | Partly a priority judgement | **Adapted**: kept in scope (the owner asked for maximum polish) but **gated** by on/off tests and moved last; 4K and a free camera editor only if time remains | §11, Phase 6 |
| 17 | Reuse Graphviz for figures; ELK only if needed | **Verified** that DOT generators exist [code]; **found** that native Graphviz is not installed [measured] | **Adapted, improved**: `@viz-js/viz` renders the same DOT in the browser for both screen and report; React Flow and ELK removed | §4, §7.4, §8 |
| 18 | Dependency budget: semantic HTML, CSS transitions, SVG charts | Consistent with Vercel's guidelines | **Accepted**: visx removed; motion limited to 3 transitions | §4, §5.4 |
| 19 | `gltf-transform inspect` as a development tool | Tool exists [registry 4.5.1] | **Accepted** | §3.3 |
| 20 | Mediabunny optional; probe codecs; screen-recorded baseline first; compose overlays explicitly | Design proposal; sound | **Accepted** | §11.2 |
| 21 | Compare two compatible runs with an admission rule; exploratory label | **Verified** in Workbench §3.1, §3.6 [source] | **Accepted**; `run.json` fields added to make admission checkable | §10, §3.1 |
| 22 | Phase 0 = evidence + design slice with real data; move recording earlier; projector early | Design proposal | **Accepted** | §13 |
| 23 | Offline Windows bundle without Node/CDN/LLM | Consistent with Workbench §3.7 | **Accepted** | §12 |
| 24 | Five-person comparison with ≥ 4/5 correct and ≥ 25% faster | Design proposal | **Adapted**: correctness is the gate; timing is reported, not a gate (n = 5) | §11.5 |
| 25 | Use the frontend-design and Vercel guidance early | **Verified**: both fetched and read | **Accepted**; they drove §5.1–5.5 | §5 |
| 26 | Replace "follow versions exactly" with a tested lockfile + peer validation | Sound | **Accepted** | §4 |
| 27 | Foxglove/Open MCT/Rerun precedents; HRI 2026 cobot study | **Not verifiable here**: web search was unavailable in this session. Nothing in the plan depends on them | Noted only | — |

---

## Appendix B: Corrections in v2.1 (from the owner's follow-up review, each verified on `main`)

| # | Where | Finding | Verified | Change |
|---|---|---|---|---|
| B1 | §3.1, §6.1, §6.4 | v0.5 already writes `run.json`, `scene.json`, `team.json`, `goal.json`, `plan.json` and `taskgraph.json` before execution; a crash loses only the later records. Finished v0.5 runs have no `complete` flag, so v2's rule would have called them interrupted. | **Yes** (`pipeline.py` L119–170 write before execution, L200–231 after) | A version-aware reader (`recorder_version`). Legacy runs are labelled "Legacy run: result available, no 3D replay", never interrupted. New runs write `complete: true` last, after a fixed finalisation order with an atomic replace. An interruption test truncates the writes and reopens through the last valid `seq`. Recording state is its own axis. |
| B2 | §6.4 | `REJECTED` covers an LLM provider failure, a rejected instruction and no eligible robot. Mapping them all to "infeasible" would tell faculty the team lacked capability when the provider failed. | **Yes** (`pipeline.py:145`, `:153`, `:213`) | A structured `cause` is recorded at each branch, and each cause has its own explanation and fixture. Legacy runs are mapped only where unambiguous (the `no robot can do it:` prefix); otherwise "Rejected: cause not recorded". A rejected instruction is shown as *not started*; a provider failure as an *infrastructure error*. |
| B3 | §9.3 | v2 said *each* signed payload names the award hash, which would have made the browser reject valid BID_SETs. Rebuilding Python's bytes from parsed JSON is the hard part; hashing stored bytes is not. | **Yes** (`ledger.verify_blocks`: BID_SET is checked for type/sender/round/graph; ENDORSE also for award hash and bid digest; the bid digest is over signature hex) | Checks are specified by message type, mirroring Python. New runs store the exact signed bytes (`payload_hex`, `taskgraph.canonical.json`), so the browser hashes bytes and never re-encodes. The canonical-byte fixtures are committed in Phase 0; the Python-compatible encoder is an optional Phase 4 stretch used only for legacy runs. |

## Appendix C: Amendments for direction C (7 Dec 2026)

Three art directions were built as static 1440 × 900 frames (`docs/explorations/2026-12-07/`). The owner and team chose **C, "Linked"**, unanimously; its frame `c-linked.html` is the reference for the build. **The bar is C's calm: nothing may add density at rest.**

| # | Where | Amendment |
|---|---|---|
| C1 | §5.2 | R5 becomes reddish purple, hue 340, at the same lightness; measured under colour-vision simulation. |
| C2 | §5.2 | Contrast over OKLCH is asserted from computed colours in the e2e suite, because axe cannot read OKLCH. |
| C3 | §5.3 | The pipeline is a thin top progress bar, not a left column; stage summaries are tooltips. |
| C4 | §5.3 | Linked views; quieting fades graphics only, and text never drops below `ink-faint` (replaces "dim to 40%"). |
| C5 | §5.4 | The commitment lock-in is transient: signer ticks, the hash settling and one ring, then nothing at rest. |
| C6 | §5.4 | Message counts per instant sit in the timeline's tooltips and accessible names, with the total shown. Accepted by the owner, 7 Dec. |
| C7 | §7.6 | The inspector's decision chain is driven by the playhead (settled vs ahead); no future leaks. |
| C8 | §7.6 | Explain/Expert defined; the record peek and its placement rule. |
| C9 | §7.9 | The 2D plan view carries metric precision, in the mission view's style. |

Decided against, to keep C calm: a hero number at display size, floor base rings, a distance gauge, a visible ⌘K field, 1-second minor ticks. Robot materials on the Phase 2 stage stay the original model colours.

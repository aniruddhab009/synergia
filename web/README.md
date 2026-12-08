# SYNERGIA web interface

The React + TypeScript front end from `docs/UI_REVAMP_PLAN.md`, opened by `synergia ui` since 0.6.0 (`synergia ui --legacy` keeps the Streamlit dashboard for this release).

## Set up

Node 26 (see `.node-version`) and pnpm 12 (see `packageManager` in `package.json`). With mise, nothing is installed globally:

```bash
mise exec node@26.14.0 npm:pnpm@12.26.0 -- pnpm install --frozen-lockfile
```

The commands below assume `pnpm` and `node` are those versions, for example through the same `mise exec ... --` prefix.

## Commands

| Command        | What it does                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------- |
| `pnpm dev`     | Dev server on http://127.0.0.1:5173. `/api` and `/ws` go to `synergia serve` on port 8600     |
| `pnpm check`   | Biome, TypeScript and the Vitest unit tests                                                   |
| `pnpm build`   | Type-check and build into `dist/`                                                             |
| `pnpm e2e`     | Playwright on the fixture runs through the API, with axe (`playwright install chromium` once) |
| `pnpm gen:api` | Regenerate `src/api/schema.d.ts` from `openapi.json`                                          |

After changing the API, regenerate both files and commit them; CI fails if they differ:

```bash
python -m synergia.api.openapi web/openapi.json
pnpm --dir web gen:api
```

## Run it

**The whole app, built:** build once, then the API serves it on http://127.0.0.1:8600 (`/runs` lists the recorded runs in `runs/`):

```bash
pnpm --dir web build
synergia serve
```

**While developing:** run the API on the committed fixture runs, and the dev server beside it:

```bash
synergia serve --replay-only --runs tests/fixtures/runs
pnpm --dir web dev
```

Then open http://127.0.0.1:5173/runs. `pnpm e2e` starts both by itself; set `SYNERGIA_PY` to the Python that has Synergia installed if it is not `python`.

**Replay only:** `synergia serve --replay-only` serves every recorded run (replay, 3D, verification, figures, comparison) with no simulator: no session starts and no MuJoCo world is built; a run's 3D scene is compiled for its geometry only and never stepped. Starting a live session or a mission answers 409 `replay_only`, and the set-up page says so before anyone fills it in. `tests/test_api_replay_only.py` holds this: every endpoint is called with world building and `mj_step` made to fail.

## End-to-end tests

`pnpm e2e` runs Playwright against the replay-only API on `tests/fixtures/runs`; a live simulation never runs (plan §11.4).

- **The live session** is scripted in `e2e/liveMock.ts`: the session's routes answer as the server does, and the test drives the socket (hello, run, events, resync, end). The mission's records are a committed fixture run's. `e2e/flows.spec.ts` holds flows 1 (set-up → mission → check), 2 (confirmation) and 7 (reconnect and resync).
- **Every screen** (`e2e/screens.spec.ts`): fifteen screens and overlays, dark and light, each scanned with axe; seven of them are compared with a screenshot baseline in `e2e/__screenshots__/<platform>/`. A platform with no baselines yet writes them to `test-results/screens/<platform>/` instead (CI uploads them as the `screens` artifact) for a person to look at and commit. `--update-snapshots` rewrites them after a deliberate change.

## Comparing runs

`/compare?a=<run>&b=<run>&intervention=<field>` (from "Compare runs" on the runs page, or ⌘K) puts two recorded runs side by side (plan §10, `src/compare/`, `GET /api/compare`).

- **The admission check comes first.** It reads twelve fields from each `run.json`: the workspace, compiled model and task graph hashes, the team, `shuffle_seed`, `max_sim_s`, the timestep and control period, the catalogue version, the energy model, `evaluator_version` and `git_rev`. The comparison is **controlled** only when the one declared intervention is the only difference; a **repeat** when nothing differs; otherwise **exploratory**, listing what else differs or was not recorded (runs recorded before 0.6 have no `evaluator_version`). A declared team change lets the workspace and model hashes differ only when the workspace files are otherwise identical.
- **The table:** outcome, goal atoms met, rounds, messages by type with their signed bytes, the first award both runs made in the same round to different robots (each side opens that commit record), completion time only when both succeeded, the allocator's predicted energy (uncalibrated) apart from the measured motor work.
- Always: "2 runs: illustration, not evidence".
- Fixtures: `compare_seed3` and `compare_seed11` (matched, `shuffle_seed` declared), `compare_seed11_short` (also `max_sim_s`).

## Finding things

- **⌘K** (Ctrl+K elsewhere), or the search button in every top bar, opens the command palette (`src/palette/`, cmdk 1.1, styled with the app's tokens in the manner of shadcn's Command). "Open run…" lists every recorded run; in a mission, the palette also offers each stage view, pipeline stage, task and committed round, and the bars' actions (play, the stage alone, export, switch run, Explain/Expert, the shortcut list), each with the key that does the same.
- **The runs drawer:** the run ID in the mission's top bar opens every recorded run from the left, filtered by typing, the open one marked.
- Single-key shortcuts wait while a modal (the palette, a dialog, the drawer) has the keyboard.

## The replay

- `src/replay/`: the event log and the state derived from it at a cursor (`log.ts`), the pose frames (`frames.ts`), URL state (`url.ts`), loading (`load.ts`) and the run's lookups (`run.ts`). `replay.test.ts` holds the property test of plan §6.2: forward play, backward seek and a reload give the same derived state at every `seq` of every fixture.
- `src/mission/`: the mission view (top bar, pipeline, stage, inspector, record peek, timeline) and its store. Selection and time are independent (§6.3). The stage shows one of seven views, in pipeline order: the plan (`PlanView`), the goal as understood (`GoalView`), the task graph (`TasksView`, Graphviz through `@viz-js/viz`, lazy-loaded), the messages (`MessagesView`), the bids (`BidsView`), the robots with the event log (`RobotsView`) and the check (`CheckView`).
- URL: `/runs/<id>?seq=<n>&t=<s>&task=<id>&q=why|signed|outcome&rec=<n>&view=goal|tasks|messages|bids|robots|check`. `t` places the playhead between records, `rec` is the record open in the peek, and `view` is the stage view (the plan when absent).

## Report figures

"Export figure" in the stage bar (or E) makes a figure of the stage at the playhead, in the light theme: the task graph, a round's allocation, the 2D plan, or a still of the 3D stage. It is shown at print size with its check: the smallest label in points (at least 7), labels cut off at the edge, robot markers (shape and colour, so it survives greyscale), and any character the embedded fonts lack. Graphs and the plan save as SVG (IBM Plex embedded) or PDF (`svg2pdf.js` + `jsPDF`, loaded on demand), at 8.5 cm (one column) or 17.5 cm (full width); the still saves as PNG at 2× or 4× the stage, with its caption and print resolution in the file. The run, round and time go in the file's metadata and the caption, never in the artwork.

- `src/figures/`: `bake.ts` turns themed SVG and HTML labels into plain SVG (colours as sRGB, no classes or CSS variables), draws the marks the Plex Latin subsets lack (→ ✓ ✗ ≥) as paths, and checks the result; `build.ts` makes each figure type; `fonts.ts` and `woff.ts` load the fonts and convert them for the PDF; `png.ts` writes the PNG's tags.
- `e2e/figures.spec.ts` (flow 8) exports every type at both widths and sets the figures into an A4 proof, `test-results/figures/proof.pdf`.

The light theme is a switch in every top bar (saved in the browser; `?theme=light` or `?theme=dark` sets it from a link). Dark stays the default.

## Design gallery

`/dev/gallery` shows the mission view mock in direction C (the art direction chosen on 7 Dec; reference frame and notes in `docs/explorations/2026-12-07/`). It is the Allocation stage of the `uc2_ex2_success` run at the recorded 10.42 s playhead, in four frames: dark and light at 1440×900, dark at 1280×800, and dark at 1440×900 in Expert mode. Below the frames are the design tokens with their computed contrast. `/dev/gallery?frame=dark-1440` (or `light-1440`, `dark-1280`, `dark-1440-expert`) shows one frame alone. The Explain/Expert switch and the record peek (Esc closes it) work; other controls are inert. The mock is built for laptop and desktop screens. Phone and projector layouts come later.

`python scripts/make_inspector_mock.py` generates the mock's data from the committed fixture. The same script makes the stage stills (`src/dev/stage-*.jpg`): offscreen MuJoCo renders of the run's scene with every body posed from `frames.bin.gz` at the playhead, the overlay points and observed trails projected to pixels, converted to JPEG with macOS `sips`. Phase 2's three.js stage replaces them.

## Pins

Every dependency is pinned exactly, and `strictPeerDependencies` is on. One exception is handled in `.pnpmfile.cjs`: `openapi-typescript` 7.13 needs the TypeScript 5 compiler API, which TypeScript 7 (the native compiler) does not provide, so it gets its own `typescript@5.9.3`. The project itself is type-checked by TypeScript 7.

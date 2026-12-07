# SYNERGIA web interface (in progress)

The React + TypeScript front end from `docs/UI_REVAMP_PLAN.md`. `synergia ui` (Streamlit) is still the interface to use until Phase 5.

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

## The replay

- `src/replay/`: the event log and the state derived from it at a cursor (`log.ts`), the pose frames (`frames.ts`), URL state (`url.ts`), loading (`load.ts`) and the run's lookups (`run.ts`). `replay.test.ts` holds the property test of plan §6.2: forward play, backward seek and a reload give the same derived state at every `seq` of every fixture.
- `src/mission/`: the mission view (top bar, pipeline, stage, inspector, record peek, timeline) and its store. Selection and time are independent (§6.3). The stage shows one of seven views, in pipeline order: the plan (`PlanView`), the goal as understood (`GoalView`), the task graph (`TasksView`, Graphviz through `@viz-js/viz`, lazy-loaded), the messages (`MessagesView`), the bids (`BidsView`), the robots with the event log (`RobotsView`) and the check (`CheckView`).
- URL: `/runs/<id>?seq=<n>&t=<s>&task=<id>&q=why|signed|outcome&rec=<n>&view=goal|tasks|messages|bids|robots|check`. `t` places the playhead between records, `rec` is the record open in the peek, and `view` is the stage view (the plan when absent).

## Design gallery

`/dev/gallery` shows the mission view mock in direction C (the art direction chosen on 7 Dec; reference frame and notes in `docs/explorations/2026-12-07/`). It is the Allocation stage of the `uc2_ex2_success` run at the recorded 10.42 s playhead, in four frames: dark and light at 1440×900, dark at 1280×800, and dark at 1440×900 in Expert mode. Below the frames are the design tokens with their computed contrast. `/dev/gallery?frame=dark-1440` (or `light-1440`, `dark-1280`, `dark-1440-expert`) shows one frame alone. The Explain/Expert switch and the record peek (Esc closes it) work; other controls are inert. The mock is built for laptop and desktop screens. Phone and projector layouts come later.

`python scripts/make_inspector_mock.py` generates the mock's data from the committed fixture. The same script makes the stage stills (`src/dev/stage-*.jpg`): offscreen MuJoCo renders of the run's scene with every body posed from `frames.bin.gz` at the playhead, the overlay points and observed trails projected to pixels, converted to JPEG with macOS `sips`. Phase 2's three.js stage replaces them.

## Pins

Every dependency is pinned exactly, and `strictPeerDependencies` is on. One exception is handled in `.pnpmfile.cjs`: `openapi-typescript` 7.13 needs the TypeScript 5 compiler API, which TypeScript 7 (the native compiler) does not provide, so it gets its own `typescript@5.9.3`. The project itself is type-checked by TypeScript 7.

# SYNERGIA web interface (in progress)

The React + TypeScript front end from `docs/UI_REVAMP_PLAN.md`. `synergia ui` (Streamlit) is still the interface to use until Phase 5.

## Set up

Node 26 (see `.node-version`) and pnpm 12 (see `packageManager` in `package.json`). With mise, nothing is installed globally:

```bash
mise exec node@26.14.0 npm:pnpm@12.26.0 -- pnpm install --frozen-lockfile
```

The commands below assume `pnpm` and `node` are those versions, for example through the same `mise exec ... --` prefix.

## Commands

| Command        | What it does                                                                              |
| -------------- | ----------------------------------------------------------------------------------------- |
| `pnpm dev`     | Dev server on http://127.0.0.1:5173. `/api` and `/ws` go to `synergia serve` on port 8600 |
| `pnpm check`   | Biome, TypeScript and the Vitest unit tests                                               |
| `pnpm build`   | Type-check and build into `dist/`                                                         |
| `pnpm e2e`     | Playwright on fixtures, with an axe scan (`pnpm exec playwright install chromium` once)   |
| `pnpm gen:api` | Regenerate `src/api/schema.d.ts` from `openapi.json`                                      |

After changing the API, regenerate both files and commit them; CI fails if they differ:

```bash
python -m synergia.api.openapi web/openapi.json
pnpm --dir web gen:api
```

## Design gallery

`/dev/gallery` shows the design tokens with their computed contrast and the award-inspector mock at 1280×720 in four frames. `/dev/gallery?frame=dark-why` (or `light-why`, `dark-signed`, `light-outcome`) shows one frame alone. The mock's data is generated from the committed `uc2_ex2_success` fixture by `python scripts/make_inspector_mock.py`.

## Pins

Every dependency is pinned exactly, and `strictPeerDependencies` is on. One exception is handled in `.pnpmfile.cjs`: `openapi-typescript` 7.13 needs the TypeScript 5 compiler API, which TypeScript 7 (the native compiler) does not provide, so it gets its own `typescript@5.9.3`. The project itself is type-checked by TypeScript 7.

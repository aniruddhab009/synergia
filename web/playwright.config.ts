import { defineConfig, devices } from "@playwright/test";

// Runs against the dev server and the API on the fixture runs only, never a live simulation (plan §11.4).
// SYNERGIA_WEB_PORT and SYNERGIA_API_PORT move both servers (a second checkout's servers may hold the defaults).
const WEB = Number(process.env.SYNERGIA_WEB_PORT ?? 5173);
const API = Number(process.env.SYNERGIA_API_PORT ?? 8600);

export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  reporter: [["list"], ["html", { open: "never" }]],
  // one retry on CI only, for the shared runner's hiccups (a browser context lost, a slow first compile); a test
  // that passes only on its retry is still reported as flaky, never as passed
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  // screenshot baselines (e2e/screens.spec.ts) per platform: type rasterises differently on macOS and Linux.
  // A mismatch never rewrites one; `--update-snapshots` does, on purpose.
  snapshotPathTemplate: "{testDir}/__screenshots__/{platform}/{arg}{ext}",
  updateSnapshots: "none",
  // on one platform the screens render identically run to run; a changed word must not pass as noise
  expect: { toHaveScreenshot: { maxDiffPixels: 150 } },
  use: { baseURL: `http://127.0.0.1:${WEB}`, trace: "retain-on-failure" },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        // WebGL 2 in headless Chromium on any machine (CI has no GPU): the 3D stage runs on SwiftShader
        launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
      },
    },
  ],
  webServer: [
    {
      command: `pnpm exec vite --port ${WEB} --strictPort${WEB === 5173 ? "" : " --bypass-lock"}`,
      url: `http://127.0.0.1:${WEB}`,
      reuseExistingServer: !process.env.CI,
      env: { SYNERGIA_API: `http://127.0.0.1:${API}` },
    },
    // the API on the committed fixture runs, never a live simulation; SYNERGIA_PY picks the interpreter
    {
      command: `${process.env.SYNERGIA_PY ?? "python"} -m synergia.cli serve --replay-only --port ${API} --runs ../tests/fixtures/runs`,
      url: `http://127.0.0.1:${API}/api/health`,
      reuseExistingServer: !process.env.CI,
      // the first open of a run's 3D scene exports its model (a few seconds)
      timeout: 120_000,
    },
  ],
});

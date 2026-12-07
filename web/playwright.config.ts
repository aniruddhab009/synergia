import { defineConfig, devices } from "@playwright/test";

// Runs against the dev server and the API on the fixture runs only, never a live simulation (plan §11.4).
export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  reporter: [["list"], ["html", { open: "never" }]],
  use: { baseURL: "http://127.0.0.1:5173", trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: [
    { command: "pnpm dev", url: "http://127.0.0.1:5173", reuseExistingServer: !process.env.CI },
    // the API on the committed fixture runs, never a live simulation; SYNERGIA_PY picks the interpreter
    {
      command: `${process.env.SYNERGIA_PY ?? "python"} -m synergia.cli serve --replay-only --runs ../tests/fixtures/runs`,
      url: "http://127.0.0.1:8600/api/health",
      reuseExistingServer: !process.env.CI,
    },
  ],
});

import { defineConfig, devices } from "@playwright/test";
import { christmasSeason } from "./src/legacy/season";

// E2E runs the real Svelte frontend in a real browser via `vite`'s dev
// server (plain browser mode — IN_TAURI is false until e2e/fixtures/tauriMock.ts
// patches it in per-test), NOT the packaged Tauri app. See tauriMock.ts's file
// header for why (Playwright can't drive Tauri's native webview) and for the
// scope this does and doesn't cover.
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // On CI, both: "github" annotates the failing line in the PR diff, "html"
  // writes playwright-report/ for ci.yml's failure-only artifact upload (which
  // is where the traces below actually become readable). Locally, just "list" —
  // `pnpm exec playwright show-report` is on demand.
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://localhost:1420",
    trace: "on-first-retry",
    // Tama's Christmas invitation depends on today's date. Answer it up front
    // so December runs match the rest of the year; e2e/winter.spec.ts opts out.
    storageState: {
      cookies: [],
      origins: [{
        origin: "http://localhost:1420",
        localStorage: [{ name: "gitcat.winter", value: JSON.stringify({ answered: christmasSeason() ?? "" }) }],
      }],
    },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm exec vite --port 1420 --strictPort",
    url: "http://localhost:1420",
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});

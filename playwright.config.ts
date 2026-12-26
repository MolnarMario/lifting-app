import { defineConfig } from "@playwright/test";

/** Browser tests against the production build. `npm run test:e2e` builds it first. */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 3,
  // Generous, because a busy machine is not a bug.
  timeout: 90_000,
  expect: { timeout: 20_000 },
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: {
    baseURL: "http://localhost:4183",
    // Locally the installed Chrome will do; CI downloads Playwright's own.
    channel: process.env.CI ? undefined : "chrome",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npx vite preview --outDir dist --port 4183 --strictPort",
    url: "http://localhost:4183",
    // A preview left running saves its start-up time on every run.
    reuseExistingServer: !process.env.CI,
  },
});

import { defineConfig } from "@playwright/test";

// Backend and frontend must already be running (start the app first; see README).
// The suite RESETS the database of that backend before every test: local demo DB only.
export default defineConfig({
  testDir: "tests/e2e",
  workers: 1,                 // tests share one database
  retries: process.env.CI ? 1 : 0,   // on CI a pass on retry is reported as "flaky", not hidden
  timeout: 40_000,
  expect: { timeout: 6_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    viewport: { width: 390, height: 844 },   // the product is used on a phone
    locale: "he-IL",
    timezoneId: "Asia/Jerusalem",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME, args: ["--no-sandbox"] } : {},
  },
});

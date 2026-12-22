import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  outputDir: ".artifacts/test-results",
  // Every run is a real round of 5 minutes plus the way in and out.
  timeout: 12 * 60_000,
  expect: { timeout: 10_000 },
  // Each run takes a payout from a shared faucet, and a retry would hide a broken game.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: true,
  reportSlowTests: null,
  reporter: [["list"], ["html", { outputFolder: ".artifacts/report", open: "never" }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "https://playsnatchers.vercel.app",
    channel: "chrome",
    headless: process.env.E2E_HEADED !== "1",
    viewport: { width: 1280, height: 800 },
    actionTimeout: 10_000,
    navigationTimeout: 45_000,
    screenshot: "only-on-failure",
    // The test records its own trace, because the built-in one would save the guest's secret key.
    trace: "off",
    launchOptions: {
      args: [
        // Without these a covered window stops drawing, and the player with it.
        "--disable-backgrounding-occluded-windows",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
      ],
    },
  },
});

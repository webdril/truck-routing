import { defineConfig } from "@playwright/test";

// Runs against the e2e build (`npm run build:e2e`) served by `vite preview`. Every API call is
// answered from saved responses in e2e/fixtures, so tests use no provider quota.
export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results/output",
  timeout: 45_000,
  workers: 2,
  // Headless Chromium hides scrollbars unless told not to; draw them, as desktop browsers do.
  use: { baseURL: "http://127.0.0.1:4173", trace: "off", launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    { name: "laptop", use: { viewport: { width: 1366, height: 650 } } },
    { name: "phone", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
  ],
  webServer: {
    command: "npx vite preview --outDir dist-e2e --port 4173 --strictPort --host 127.0.0.1",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: true,
  },
});

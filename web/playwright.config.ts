// Browser tests of the built app against a mocked Supabase (no real data, no network):
//   NEXT_PUBLIC_SUPABASE_URL=https://mock.supabase.co NEXT_PUBLIC_SUPABASE_ANON_KEY=mock npm run build
//   npx playwright test
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: "http://127.0.0.1:4321",
    ...devices["Pixel 7"],
    locale: "ar",
    serviceWorkers: "block",
    trace: "retain-on-failure",
    // Chromium's built-in fake camera: the barcode itself comes from a BarcodeDetector stand-in.
    launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  },
  webServer: {
    command: "node e2e/serve.mjs",
    url: "http://127.0.0.1:4321/",
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});

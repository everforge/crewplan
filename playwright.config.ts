import { defineConfig, devices } from "@playwright/test";

// Needs a database: run `npm run db` in another terminal (or set DATABASE_URL).
// The config builds the web app and starts the server on port 3100.
// Uses Playwright's bundled Chromium; set CHROME_PATH to use an installed
// Chrome instead (for example CHROME_PATH=/usr/bin/google-chrome).
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  use: { baseURL: "http://127.0.0.1:3100", trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {} } }],
  webServer: {
    command: "npm run build && npm start",
    url: "http://127.0.0.1:3100/api/health",
    env: { PORT: "3100" },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});

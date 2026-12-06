// End-to-end tests: the production build of the app against the real
// backend and a fresh demo database. See e2e/README.md.
import { defineConfig, devices } from '@playwright/test'

const CI = Boolean(process.env.CI)

export default defineConfig({
  testDir: './e2e',
  // The tests share one demo database and each works on its own orders,
  // but the stock count and the billing queue are company-wide: one at a
  // time, in file order.
  fullyParallel: false,
  workers: 1,
  forbidOnly: CI,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:4173',
    screenshot: 'only-on-failure',
    trace: 'off',
    locale: 'sv-SE',
    timezoneId: 'Europe/Stockholm',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'sh e2e/start-backend.sh',
      url: 'http://127.0.0.1:8000/health',
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: 'pipe',
    },
    {
      command: 'vite build --config e2e/vite.e2e.config.ts && vite preview --config e2e/vite.e2e.config.ts',
      url: 'http://localhost:4173',
      timeout: 120_000,
      reuseExistingServer: false,
      env: { VITE_API_URL: '/api' },
    },
  ],
})

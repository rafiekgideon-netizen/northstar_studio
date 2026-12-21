import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './e2e',
  timeout: 70000,
  expect: { timeout: 10000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    screenshot: 'off',
    trace: 'off',
    video: 'off',
    baseURL: 'http://127.0.0.1:3200',
    locale: 'en-ZA',
    timezoneId: 'Africa/Johannesburg',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    launchOptions: {
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ['--disable-dev-shm-usage', ...(process.env.NS27_LOW_MEMORY === '1' ?
        ['--disable-gpu','--renderer-process-limit=2','--js-flags=--max-old-space-size=192'] : [])],
    },
  },
  webServer: {
    command: 'npx tsx server.ts',
    env: {
      PORT: '3200',
      HOST: '127.0.0.1',
      NODE_ENV: 'development',
    },
    url: 'http://127.0.0.1:3200',
    reuseExistingServer: false,
    timeout: 60000,
  },
})

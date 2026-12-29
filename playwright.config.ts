import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  use: {
    baseURL: 'http://127.0.0.1:1433',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chrome', use: { browserName: 'chromium', channel: 'chrome' } },
    {
      name: 'webkit',
      testMatch: ['**/mouse-keyboard.e2e.ts', '**/unified-workflows.e2e.ts', '**/menu-activation.e2e.ts', '**/status-neighbor.e2e.ts',
        '**/history-toolbar.e2e.ts', '**/trigger-toggles.e2e.ts'],
      use: { browserName: 'webkit' },
    },
  ],
  webServer: {
    command: 'pnpm dev --port 1433',
    url: 'http://127.0.0.1:1433',
  },
});

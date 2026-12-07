import { defineConfig } from '@playwright/test';

// A fresh production bundle, separate from both the app's dist/ and the developer's port 1420.
const buildDir = 'test-results/desktop-build';
const vite = 'node node_modules/vite/bin/vite.js';
const url = 'http://127.0.0.1:1421';
function screen(width: number, height: number, scale: number) {
  // Windows reports fewer logical pixels at 125%; DPR alone doesn't exercise the reflow.
  const viewport = { width: Math.round(width / scale), height: Math.round(height / scale) };
  return { name: `${width}x${height}-${scale === 1 ? '100' : '125'}pct`,
    use: { viewport, screen: viewport, deviceScaleFactor: scale } };
}
export default defineConfig({
  testDir: './tests', testMatch: 'desktop.spec.ts', outputDir: 'test-results/desktop-edge',
  workers: 2, retries: 0, reporter: 'list', timeout: 35_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL: url, browserName: 'chromium', locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    serviceWorkers: 'block', reducedMotion: 'reduce', screenshot: 'only-on-failure',
    launchOptions: { executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] },
  },
  webServer: {
    command: `${vite} build --outDir ${buildDir} && ${vite} preview --host 127.0.0.1 --port 1421 --strictPort --outDir ${buildDir}`,
    url, reuseExistingServer: false, timeout: 90_000,
  },
  projects: [screen(1366, 768, 1), screen(1920, 1080, 1), screen(1366, 768, 1.25), screen(1920, 1080, 1.25)],
});

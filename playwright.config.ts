import { defineConfig } from '@playwright/test';

// Separate from the app build and from concurrent offline acceptance runs.
const port = Number(process.env.WEIHUDA_E2E_PORT ?? 1421);
const runDir = `artifacts/tmp/desktop-edge-${port}`;
const buildDir = `${runDir}/bundle`;
const vite = 'node node_modules/vite/bin/vite.js';
const url = `http://127.0.0.1:${port}`;
function screen(width: number, height: number, scale: number) {
  // Windows reports fewer logical pixels at 125%; DPR alone doesn't exercise the reflow.
  const viewport = { width: Math.round(width / scale), height: Math.round(height / scale) };
  return { name: `${width}x${height}-${scale === 1 ? '100' : '125'}pct`,
    use: { viewport, screen: viewport, deviceScaleFactor: scale } };
}
export default defineConfig({
  testDir: './tests', testMatch: '*.spec.ts', outputDir: `${runDir}/results`,
  workers: 2, retries: 0, reporter: 'list', timeout: 35_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL: url, browserName: 'chromium', locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    serviceWorkers: 'block', reducedMotion: 'reduce', screenshot: 'only-on-failure',
    launchOptions: { executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] },
  },
  webServer: {
    command: `${vite} build --outDir ${buildDir} && ${vite} preview --host 127.0.0.1 --port ${port} --strictPort --outDir ${buildDir}`,
    url, reuseExistingServer: false, timeout: 90_000,
  },
  projects: [screen(1366, 768, 1), screen(1920, 1080, 1), screen(1366, 768, 1.25), screen(1920, 1080, 1.25)],
});

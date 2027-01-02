import { expect, test, type Locator, type Page } from '@playwright/test';

const plugin = {
  id: 'fixture-update-plugin', name: '离线更新插件', version: '1.0.0', enabled: true,
  installedAt: '2026-12-07T00:00:00Z', grantedPermissions: ['ui'],
};
const catalogEntry = {
  ...plugin, version: '1.2.0', summary: '离线更新测试', publisher: '离线测试',
  category: '测试', permissions: [], signature: 'fixture-only',
};
const programUpdate = {version: '99.0.0', canInstall: true};

async function openDesktop(page: Page, baseURL: string | undefined, {
  program, catalog,
}: {program: Promise<typeof programUpdate | null>; catalog: Promise<Array<typeof catalogEntry>>}) {
  const commands: string[] = [], unexpected: string[] = [], external: string[] = [], errors: string[] = [];
  await page.context().route('**/*', route => {
    const origin = new URL(route.request().url()).origin;
    if (origin === baseURL) return route.continue();
    external.push(origin);
    return route.abort('blockedbyclient');
  });
  await page.context().routeWebSocket('**/*', socket => {external.push(socket.url()); socket.close();});
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install();
  await page.exposeFunction('updateTestInvoke', (cmd: string) => {
    commands.push(cmd);
    switch (cmd) {
      case 'auth_status': return {state: 'guest', account: ''};
      case 'plugin_preview_read_only': return false;
      case 'plugin_evaluation_preview_mode': return 'normal';
      case 'plugin_list_installed': return [plugin];
      case 'plugin_catalog': return catalog;
      case 'check_for_update': return program;
      default: unexpected.push(cmd); throw new Error(`Unexpected desktop command: ${cmd}`);
    }
  });
  await page.addInitScript(() => {
    const mock = window as Window & {updateTestInvoke: (cmd: string) => Promise<unknown>};
    Object.defineProperty(window, 'isTauri', {value: true});
    Object.defineProperty(window, '__TAURI_INTERNALS__', {value: {invoke: (cmd: string) => mock.updateTestInvoke(cmd)}});
  });
  await page.goto('/');
  // Both check commands must have started before either pending test result is released.
  await expect.poll(() => commands).toEqual(expect.arrayContaining(['check_for_update', 'plugin_catalog', 'plugin_list_installed']));
  return () => {
    expect(external, 'No external requests').toEqual([]);
    expect(errors, 'No uncaught browser errors').toEqual([]);
    expect(unexpected, 'No installation or other side-effect IPC').toEqual([]);
  };
}

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 40; ++i) {
    if (await target.evaluate(element => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

const notices = (p: Page) => p.locator('[aria-label="更新通知"]');
const pluginNav = (p: Page) => p.getByRole('navigation', {name: '主导航'}).getByRole('button', {name: '插件中心', exact: true});
const settingsNav = (p: Page) => p.getByRole('button', {name: '设置', exact: true});
const updateHeading = (p: Page) => p.getByRole('heading', {name: '软件更新', exact: true});
const pluginHeading = (p: Page) => p.getByRole('heading', {name: '插件中心', level: 1});
const pluginUpdate = (p: Page) => p.getByRole('region', {name: '发现 / 更新'}).getByRole('button', {name: '更新', exact: true});

test('program notifies while plugin directory is pending; plugin badge survives timed dismissal', async ({page, baseURL}) => {
  const catalog = Promise.withResolvers<Array<typeof catalogEntry>>();
  const verify = await openDesktop(page, baseURL, {program: Promise.resolve(programUpdate), catalog: catalog.promise});
  const programAction = notices(page).getByRole('button', {name: '前往软件更新'});
  await expect(programAction).toBeVisible();
  await expect(notices(page).getByRole('button', {name: '前往插件中心'})).toHaveCount(0);
  await expect(settingsNav(page)).toHaveAccessibleDescription('微湖大有新版');
  await tabTo(page, programAction);
  await page.keyboard.press('Enter');
  await expect(updateHeading(page)).toBeFocused();
  await expect(page.getByRole('region', {name: '软件更新'})).toContainText('v99.0.0');

  catalog.resolve([catalogEntry]);
  await expect(notices(page)).toContainText('插件更新：离线更新插件');
  await page.clock.runFor(5400);
  await expect(notices(page)).toHaveCount(0);
  await expect(pluginNav(page)).toHaveAccessibleDescription('有插件更新');
  await expect(pluginNav(page)).toContainText('有更新');
  await tabTo(page, pluginNav(page));
  await page.keyboard.press('Enter');
  await expect(pluginHeading(page)).toBeFocused();
  await expect(pluginUpdate(page)).toBeVisible();
  verify();
});

test('plugins notify while program check is pending; program badge survives keyboard dismissal', async ({page, baseURL}) => {
  const program = Promise.withResolvers<typeof programUpdate | null>();
  const verify = await openDesktop(page, baseURL, {program: program.promise, catalog: Promise.resolve([catalogEntry])});
  const pluginAction = notices(page).getByRole('button', {name: '前往插件中心'});
  await expect(pluginAction).toBeVisible();
  await expect(notices(page).getByRole('button', {name: '前往软件更新'})).toHaveCount(0);
  await tabTo(page, pluginAction);
  await page.keyboard.press('Enter');
  await expect(pluginHeading(page)).toBeFocused();
  await expect(pluginUpdate(page)).toBeVisible();

  program.resolve(programUpdate);
  const close = notices(page).getByRole('button', {name: '关闭：微湖大有新版'});
  await expect(close).toBeVisible();
  await tabTo(page, close);
  await page.clock.runFor(5400);
  await expect(close).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(notices(page)).toHaveCount(0);
  await expect(settingsNav(page)).toHaveAccessibleDescription('微湖大有新版');
  await expect(settingsNav(page)).toContainText('有新版');
  await tabTo(page, settingsNav(page));
  await page.keyboard.press('Enter');
  const shortcut = page.getByRole('button', {name: '软件更新 · 有新版'});
  await tabTo(page, shortcut);
  await page.keyboard.press('Enter');
  await expect(updateHeading(page)).toBeFocused();
  verify();
});

test('no newer versions means no toast and no update badges', async ({page, baseURL}) => {
  const verify = await openDesktop(page, baseURL, {program: Promise.resolve(null), catalog: Promise.resolve([{...catalogEntry, version: plugin.version}])});
  await tabTo(page, settingsNav(page));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', {name: '软件更新'})).toContainText('未发现新版。');
  await expect(notices(page)).toHaveCount(0);
  await expect(settingsNav(page)).not.toContainText('有新版');
  await expect(pluginNav(page)).not.toContainText('有更新');
  verify();
});

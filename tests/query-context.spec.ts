import {A, B, EXPIRED, account, enterCampus, expect, go, httpCalls, httpSwitch, openSettings, resultFor, serviceButton, settleReplies, signIn, test} from './desktop-fixture';

for (const mode of ['manual', 'automatic', 'different account'] as const) {
  test(`expired bill: ${mode} sign-in only restores the matching account`, async ({page:p, desktop:d}) => {
    d.autoRelogin = mode === 'automatic';
    const inFlight = Promise.withResolvers<never>();
    await d.open(A);
    await openSettings(p);
    await httpSwitch(p).check();
    await enterCampus(p);
    const bill = serviceButton(p, '网络账单');
    await bill.click();
    const result = resultFor(p, '网络账单');
    await expect(result).toContainText('2026-12');
    const mark = d.seen.length;
    d.hooks.set('net_orders', args => args.year === 2024 ? inFlight.promise : []);
    await p.getByLabel('账单年份').fill('2024');
    await serviceButton(p, '查询').press('Enter');
    await expect.poll(() => httpCalls(d,mark).map(x => x.args)).toEqual([{year:2024}]);
    d.hooks.set('net_orders', () => [{time:'2024-11',should_pay:0,total_usage_bytes:1024}]);
    inFlight.reject(EXPIRED);

    if (mode === 'manual') {
      await expect(p.getByRole('heading', {name:'登录后查看生活服务'})).toBeVisible();
      await openSettings(p);
      await signIn(p,A);
    } else if (mode === 'different account') {
      await expect(p.getByRole('heading', {name:'登录后查看生活服务'})).toBeVisible();
      await signIn(p,B);
      await expect(account(p,B)).toBeVisible();
      await expect(result).toHaveCount(0);
      await expect(p.getByLabel('账单年份')).toHaveCount(0);
      await serviceButton(p,'校园网').click();
      await bill.click();
      await expect(p.getByText('此项查询需要 HTTP。可在设置中开启。')).toBeVisible();
      expect(httpCalls(d,mark).map(x => [x.owner,x.args])).toEqual([[A,{year:2024}]]);
      return;
    }

    await expect(account(p,A)).toBeVisible();
    await expect(bill).toHaveAttribute('aria-pressed','true');
    await expect(p.getByLabel('账单年份')).toHaveValue('2024');
    await expect(result).toContainText('2024-11');
    await expect(result).not.toContainText('2026-12');
    await settleReplies(p);
    expect(httpCalls(d,mark).map(x => [x.op,x.owner,x.args])).toEqual([
      ['net_orders',A,{year:2024}], ['net_orders',A,{year:2024}],
    ]);
    expect(d.seen.filter(x => x.cmd === 'resume_login')).toHaveLength(mode === 'automatic' ? 1 : 0);
  });
}

test('a second expiry during the one replay restores the form without another automatic query', async ({page:p,desktop:d}) => {
  await d.open(A);
  await openSettings(p);
  await httpSwitch(p).check();
  await enterCampus(p);
  const bill = serviceButton(p,'网络账单');
  await bill.click();
  await expect(resultFor(p,'网络账单')).toBeVisible();
  const mark = d.seen.length;
  d.hooks.set('net_orders', () => {throw EXPIRED;});
  await p.getByLabel('账单年份').fill('2025');
  await serviceButton(p,'查询').press('Enter');
  const locked = p.getByRole('heading', {name:'登录后查看生活服务'});
  await expect(locked).toBeVisible();
  await signIn(p,A);
  await expect.poll(() => httpCalls(d,mark).length).toBe(2);
  await expect(locked).toBeVisible();
  d.hooks.set('net_orders', () => []);
  await signIn(p,A);
  await expect(bill).toHaveAttribute('aria-pressed','true');
  await expect(p.getByLabel('账单年份')).toHaveValue('2025');
  await settleReplies(p);
  expect(httpCalls(d,mark).map(x => x.args)).toEqual([{year:2025},{year:2025}]);
  await serviceButton(p,'查询').press('Enter');
  await expect(resultFor(p,'网络账单')).toContainText('0 条记录');
  expect(httpCalls(d,mark).map(x => x.args)).toEqual([{year:2025},{year:2025},{year:2025}]);
});

test('network settings return preserves the exact view and waits for explicit HTTP consent', async ({page:p, desktop:d}) => {
  await d.open(A);
  await enterCampus(p);
  await serviceButton(p,'网络账单').click();
  const toSettings = serviceButton(p,'前往设置');
  await toSettings.press('Enter');
  const heading = p.getByRole('heading', {name:'网络查询',exact:true});
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect(httpSwitch(p)).not.toBeChecked();
  await serviceButton(p,'返回网络账单').press('Enter');
  await expect(serviceButton(p,'网络账单')).toBeFocused();
  await expect(serviceButton(p,'网络账单')).toHaveAttribute('aria-pressed','true');
  await expect(toSettings).toBeVisible();
  expect(httpCalls(d)).toEqual([]);

  await serviceButton(p,'按日用量').click();
  await toSettings.press('Enter');
  await expect(heading).toBeFocused();
  const approval = Promise.withResolvers<boolean>();
  d.hooks.set('net_http_enable', () => approval.promise);
  await p.keyboard.press('Tab');
  await expect(httpSwitch(p)).toBeFocused();
  await p.keyboard.press('Space');
  await expect.poll(() => d.seen.filter(x => x.op === 'net_http_enable').map(x => x.args)).toEqual([{confirmed:true}]);
  await serviceButton(p,'返回按日用量').press('Enter');
  await expect(serviceButton(p,'按日用量')).toHaveAttribute('aria-pressed','true');
  await expect(p.getByText('正在应用 HTTP 查询设置…')).toBeVisible();
  expect(httpCalls(d)).toEqual([]);
  approval.resolve(true);
  await expect(resultFor(p,'按日用量')).toContainText('离线日度应用');
  await settleReplies(p);
  expect(httpCalls(d).map(x => [x.op,x.args])).toEqual([['net_day_detail',{year:2026,month:12,day:7}]]);
  await go(p,'今日总览');
  await openSettings(p);
  await expect(serviceButton(p,'返回按日用量')).toHaveCount(0);
});

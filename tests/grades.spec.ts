import { enterCampus, expect, go, httpSwitch, openSettings, test } from './desktop-fixture';

const grades = Array.from({length: 55}, (_, i) => ({
  course_id: `G-${i + 1}`, course_name: i === 54 ? '离线选修课' : `离线必修课 ${i + 1}`,
  credit: 2, score: 88, jx0404id: `fixture-grade-${i + 1}`,
}));

test('filtered grade list retains its second page and row on keyboard return and refresh', async ({page, desktop}) => {
  desktop.hooks.set('grades', () => grades);
  desktop.hooks.set('grade_detail', () => [{name: '离线期末分项', score: '88', percentage: '100%'}]);
  await desktop.open('fixture-alpha');
  await go(page, '学业中心');

  const results = page.getByRole('region', {name: '课程成绩查询结果', exact: true});
  const filter = results.getByRole('searchbox', {name: '筛选'});
  await filter.fill('必修');
  await results.getByRole('button', {name: '下一页', exact: true}).press('Enter');
  const secondPage = results.getByText('第 2 / 3 页', {exact: true});
  await expect(secondPage).toBeVisible();

  const row = results.getByRole('row').filter({has: page.getByRole('cell', {name: '离线必修课 26', exact: true})});
  const components = row.getByRole('button', {name: '成绩构成', exact: true});
  const details = row.getByRole('button', {name: '详情：离线必修课 26', exact: true});
  const back = page.getByRole('navigation', {name: '查询路径'}).getByRole('button', {name: '课程成绩', exact: true});
  await components.press('Enter');
  await expect(page.getByRole('cell', {name: '离线期末分项', exact: true})).toBeVisible();
  expect(desktop.seen.filter(entry => entry.op === 'grade_detail').map(entry => entry.args)).toEqual([{jx0404id: 'fixture-grade-26'}]);
  await expect(filter).toHaveCount(0); // hidden parent is not exposed as a second results table
  await back.press('Enter');
  await expect(components).toBeFocused();
  await expect(filter).toHaveValue('必修');
  await expect(secondPage).toBeVisible();

  await details.press('Enter');
  await page.getByRole('dialog').getByRole('button', {name: '成绩构成', exact: true}).press('Enter');
  await expect(back).toBeVisible();
  await back.press('Enter');
  await expect(details).toBeFocused();

  desktop.hooks.set('grades', () => grades.map(grade => grade.jx0404id === 'fixture-grade-26' ? {...grade, score: 97} : grade));
  const refresh = page.getByRole('button', {name: '刷新', exact: true});
  await page.clock.setFixedTime(new Date('2026-12-07T08:00:00+08:00'));
  await refresh.press('Enter');
  await expect(row.getByRole('cell', {name: '97', exact: true})).toBeVisible();
  await expect(filter).toHaveValue('必修');
  await expect(secondPage).toBeVisible();
  expect(desktop.seen.filter(entry => entry.op === 'grades').map(entry => entry.args)).toEqual([{xn: 2026, xq: 1}, {xn: 2026, xq: 1}]);

  let release!: (data: typeof grades) => void;
  desktop.hooks.set('grades', () => new Promise(resolve => { release = resolve; }));
  await page.clock.setFixedTime(new Date('2026-12-07T08:01:00+08:00'));
  await refresh.press('Enter');
  await expect(page.getByRole('button', {name: '刷新中…', exact: true})).toBeDisabled();
  await expect.poll(() => typeof release).toBe('function');
  await components.focus();
  release(grades.slice(0, 25));
  await expect(secondPage).toHaveCount(0);
  await expect(filter).toHaveValue('必修');
  await expect(results.getByRole('button', {name: '详情：离线必修课 1', exact: true})).toBeFocused();
});

test('traffic sorting survives a successful refresh with the same conditions', async ({page, desktop}) => {
  const items = Array.from({length: 30}, (_, i) => ({app: `离线应用 ${i + 1}`, total: i + 1}));
  desktop.hooks.set('net_day_detail', () => ({total: 1024, download: 1, upload: 0, items}));
  await desktop.open('fixture-alpha');
  await openSettings(page);
  await httpSwitch(page).press('Space');
  await expect(httpSwitch(page)).toBeChecked();
  await enterCampus(page);
  await page.getByRole('button', {name: '按日用量', exact: true}).press('Enter');
  const results = page.getByRole('region', {name: '按日用量查询结果', exact: true});
  const sortButton = page.getByRole('button', {name: '按合计排序', exact: true});
  await sortButton.press('Enter');
  await results.getByRole('button', {name: '下一页', exact: true}).press('Enter');
  const pageNumber = results.getByText('第 2 / 2 页', {exact: true});
  const top = results.getByRole('row').nth(1);
  await expect(top.getByRole('cell', {name: '离线应用 5', exact: true})).toBeVisible();
  desktop.hooks.set('net_day_detail', () => ({total: 1024, download: 1, upload: 0,
    items: items.map(item => item.total === 5 ? {...item, app: '离线应用 5（刷新）'} : item)}));
  await page.clock.setFixedTime(new Date('2026-12-07T08:00:00+08:00'));
  await page.getByRole('button', {name: '刷新', exact: true}).press('Enter');
  await expect(top.getByRole('cell', {name: '离线应用 5（刷新）', exact: true})).toBeVisible();
  await expect(pageNumber).toBeVisible();
  await expect(results.getByRole('columnheader').filter({has: sortButton})).toHaveAttribute('aria-sort', 'descending');
});

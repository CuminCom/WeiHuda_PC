import type {Page} from '@playwright/test';
import {A, expect, go, serviceButton, test, type Desktop} from './desktop-fixture';

const autumn={year:'2026-2027',term:'Autumn',start_date:'2026-09-06T00:00:00',end_date:'2027-01-16T23:59:59'};
const getRoomCalls=(d:Desktop)=>d.seen.filter(entry=>entry.op==='empty_classrooms').map(entry=>entry.args);
const submit=(p:Page)=>p.getByRole('button',{name:/^(查询|刷新)$/});

async function openRooms(p:Page,d:Desktop,dateTime:string) {
  await p.clock.setFixedTime(new Date(dateTime));
  d.hooks.set('empty_classrooms',()=>[]);
  await d.open(A);
  await go(p,'学业中心');
  await serviceButton(p,'考试与教室').click();
  await serviceButton(p,'空教室').click();
}

test('room dates: today in Beijing is Wednesday and only complete conditions are submitted',async({page:p,desktop:d})=>{
  d.hooks.set('get_term_info',()=>({...autumn,week:14}));
  await openRooms(p,d,'2026-12-08T16:05:00Z');
  const today=serviceButton(p,'今天');
  await today.focus();
  await p.keyboard.press('Tab');
  await expect(serviceButton(p,'明天')).toBeFocused();
  await p.keyboard.press('Shift+Tab');
  await p.keyboard.press('Enter');
  await expect(today).toHaveAttribute('aria-pressed','true');
  await expect(p.getByText(/将查询：2026-12-09 · 星期三 · 第 14 教学周.*北京时间/)).toBeVisible();
  await submit(p).click(); // Missing building and periods.
  expect(getRoomCalls(d)).toEqual([]);
  await p.getByLabel('教学楼').selectOption('106');
  await submit(p).click(); // Missing periods.
  await expect(p.getByRole('alert')).toContainText('至少一个大节次');
  expect(getRoomCalls(d)).toEqual([]);
  await p.getByLabel('1–2 节',{exact:true}).check();
  await submit(p).press('Enter');
  await expect.poll(()=>getRoomCalls(d)).toEqual([{xn:2026,xq:1,week:14,day:3,building_id:'106',time:[1]}]);
});

test('room dates: tomorrow crosses into the next teaching week without resetting building or periods',async({page:p,desktop:d})=>{
  d.hooks.set('get_term_info',({date})=>({...autumn,week:date==='2026-12-13'?15:14}));
  await openRooms(p,d,'2026-12-12T12:15:00+08:00');
  await serviceButton(p,'今天').press('Enter');
  await expect(p.getByText(/2026-12-12 · 星期六 · 第 14 教学周/)).toBeVisible();
  await p.getByLabel('教学楼').selectOption('106');
  await p.getByLabel('3–4 节',{exact:true}).check();
  await p.getByLabel('9–11 节',{exact:true}).check();
  await serviceButton(p,'明天').press('Enter');
  await expect(p.getByText(/2026-12-13 · 星期日 · 第 15 教学周/)).toBeVisible();
  await expect(p.getByLabel('教学楼')).toHaveValue('106');
  await expect(p.getByLabel('3–4 节',{exact:true})).toBeChecked();
  await expect(p.getByLabel('9–11 节',{exact:true})).toBeChecked();
  expect(getRoomCalls(d)).toEqual([]);
  await submit(p).press('Enter');
  await expect.poll(()=>getRoomCalls(d)).toEqual([{xn:2026,xq:1,week:15,day:7,building_id:'106',time:[2,5]}]);
});

test('room dates: late calendar replies cannot override a changed date, and unconfirmed days do not query rooms',async({page:p,desktop:d})=>{
  const late=Promise.withResolvers<unknown>();
  d.hooks.set('get_term_info',({date})=>{
    if (date==='2026-12-10') return late.promise;
    if (date==='2027-01-18') return {...autumn,term:'WinterVacation',start_date:`${date}T00:00:00`,end_date:`${date}T23:59:59`,week:0};
    if (date==='2027-01-20') throw 'network: synthetic calendar unavailable';
    return {...autumn,week:15};
  });
  await openRooms(p,d,'2026-12-09T12:15:00+08:00');
  await serviceButton(p,'选日期').press('Enter');
  const date=p.getByLabel('查询日期',{exact:true});
  await date.fill('2026-12-10');
  await expect(p.getByText('2026-12-10 · 正在读取该日校历…',{exact:true})).toBeVisible();
  await expect.poll(()=>d.seen.some(entry=>entry.op==='get_term_info' && entry.args?.date==='2026-12-10')).toBe(true);
  await date.fill('2026-12-14');
  const current=p.getByText(/2026-12-14 · 星期一 · 第 15 教学周/);
  await expect(current).toBeVisible();
  const delivered=await d.delivered('get_term_info');
  late.resolve({...autumn,week:14});
  await expect.poll(()=>d.delivered('get_term_info')).toBeGreaterThan(delivered);
  await expect(current).toBeVisible();
  await expect(date).toHaveValue('2026-12-14');
  await p.getByLabel('教学楼').selectOption('106');
  await p.getByLabel('5–6 节',{exact:true}).check();
  await submit(p).press('Enter');
  const selected={xn:2026,xq:1,week:15,day:1,building_id:'106',time:[3]};
  await expect.poll(()=>getRoomCalls(d)).toEqual([selected]);
  for (const [invalid,reason] of [['2027-01-18',/寒假.*没有教学周/],['2027-01-19',/超出已确认的学校校历/],['2027-01-20',/无法读取学校校历/]] as const) {
    await date.fill(invalid);
    await expect(p.getByText(reason)).toBeVisible();
    await expect(submit(p)).toBeDisabled();
    expect(getRoomCalls(d)).toEqual([selected]);
  }
  await serviceButton(p,'手动填写').press('Enter');
  await p.getByLabel('教学周').fill('6');
  await expect(p.getByLabel('星期')).toHaveValue('');
  await submit(p).press('Enter');
  expect(getRoomCalls(d)).toEqual([selected]);
  await p.getByLabel('星期').selectOption('4');
  await submit(p).press('Enter');
  await expect.poll(()=>getRoomCalls(d)).toEqual([selected,{...selected,week:6,day:4}]);
});

// No dev server, network access, screenshot or persistent account data is required.
import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {build} from 'esbuild';
const here=fileURLToPath(new URL('.',import.meta.url));
const scratch=resolve(here,'../../../artifacts/tmp/planner-edge');mkdirSync(scratch,{recursive:true});
for(const k of ['TMPDIR','TMP','TEMP']) process.env[k]=scratch;
const {chromium,expect}=await import('@playwright/test');
const edge='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath=process.env.PLANNER_BROWSER || (existsSync(edge)?edge:undefined);
let browser,bundle,css;
before(async()=>{
  const output=await build({entryPoints:[resolve(here,'host.jsx')],bundle:true,format:'iife',jsx:'automatic',write:false,outdir:'unused',define:{'process.env.NODE_ENV':'"production"'}});
  bundle=output.outputFiles.find(f=>f.path.endsWith('.js')).text;
  css=output.outputFiles.find(f=>f.path.endsWith('.css')).text;
  browser=await chromium.launch({executablePath,headless:true,args:['--disable-background-networking','--disable-component-update','--no-first-run','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND'],env:{...process.env}});
});
after(async()=>{await browser?.close();});
const prefs={tomorrow:true,exams:true,labs:true}, current={page:'today',account:'A',prefs};
const c={course_id:'TEST1',course_name:'组件测试课程',course_type:'必修',class_name:'测试班',teacher:null,extra:null,credit:2.5,people:30,area:'测试校区',schedule:[{week:14,day:1,time:[4,3],place:'测试楼 101'}]};
const t={term:'Autumn',year:'2026-2027',week:14,start_date:'2026-09-06T00:00:00',end_date:'2027-01-09T00:00:00'};
const replies={get_term_info:t,get_class_table:[c],get_class_table_extra:[],get_exam_schedule:[],get_lab_schedule:[],calendar_source:{title:'教学周历',version:'2026-2027',publisher:'湖南大学教务处',url:'https://jwc.hnu.edu.cn/info/1172/14651.htm',scope:'仅限该学年'}};
async function open(ctx,props=current,overrides={},size={width:1366,height:768},deviceScaleFactor=1) {
  const page=await browser.newPage({viewport:size,deviceScaleFactor,timezoneId:'America/New_York'});ctx.after(()=>page.close());
  page.on('pageerror',err=>assert.fail(err.message));
  await page.clock.setFixedTime(new Date('2026-12-07T01:10:00Z'));
  await page.route('**/*',route=>route.request().url()==='https://planner.invalid/' ? route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><div id="root"></div>'}) : route.abort());
  await page.goto('https://planner.invalid/');await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});
  await page.evaluate(({data,props})=>{window.replies=data;window.mount(props);},{data:{...replies,...overrides},props});return page;
}
test('今日：下一节优先、独立错误、未公布考试、偏好关闭不查询',async ctx=>{
  const page=await open(ctx,current,{get_lab_schedule:{failure:'restricted: 实验平台使用独立认证'},get_exam_schedule:[{course_name:'未定测试考试',course_id:'T',date:null,time:null,area:null,classroom:null,seat:null}]});
  const hero=page.getByRole('region',{name:'下一节课'});await expect(hero).toContainText('组件测试课程');await expect(hero).toContainText('10:00–11:40');await expect(hero).toContainText('测试楼 101');
  await expect(page.getByText('大物实验需单独登录，请到学校实验平台查看。',{exact:false}).first()).toBeVisible();await expect(hero.getByText(/部分来源待确认/)).toHaveCount(1);await page.getByText('日期待公布（1）').click();await expect(page.getByRole('button',{name:/未定测试考试/})).toBeVisible();
  await hero.getByRole('button').click();await expect(page.getByRole('dialog')).toContainText('第 14 周 · 周一');await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
  const disabled={...current,account:'B',prefs:{tomorrow:false,exams:false,labs:false}};await page.evaluate(p=>{window.calls=[];window.mount(p);},disabled);
  await expect(hero).toContainText('组件测试课程');await expect(page.getByRole('heading',{name:'大物实验'})).toHaveCount(0);await expect(page.getByRole('heading',{name:'明日预览'})).toHaveCount(0);
  const calls=await page.evaluate(()=>window.calls);assert.equal(calls.some(x=>['get_lab_schedule','get_exam_schedule'].includes(x.op)),false);assert.deepEqual(calls.find(x=>x.op==='get_term_info').args,{date:'2026-12-07'});
});
test('今日和明日的紧凑刷新按钮支持键盘操作，失败时保留日程',async ctx=>{
  const course = {...c, schedule:[...c.schedule,{...c.schedule[0],day:2}]};
  const page = await open(ctx,current,{
    get_class_table:[course], get_lab_schedule:{failure:'restricted: 实验平台使用独立认证'},
  },{width:826,height:768});
  const panel = title => page.locator('section.pl-panel').filter({has:page.getByRole('heading',{name:title,exact:true})});
  const today = panel('今日安排'), tomorrow = panel('明日预览');
  for (const [card,title,prefix] of [[today,'今日安排',''],[tomorrow,'明日预览','明日']]) {
    const controls = card.locator('.pl-panel-head').getByRole('group',{name:title+'刷新选项'});
    for (const name of ['校历','课表','考试']) {
      await expect(controls.getByRole('button',{name:'刷新'+prefix+name,exact:true})).toBeEnabled();
    }
    await expect(controls.getByRole('button')).toHaveCount(3);
    await expect(card.getByRole('button',{name:/组件测试课程/})).toBeVisible();
    await expect(card.getByRole('status')).toContainText('大物实验需单独登录');
    await expect(card).not.toContainText(/最近更新|上次成功|北京时间/);
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  await page.evaluate(()=>{window.calls.length=0;window.holdOp='get_class_table';});
  const refresh = tomorrow.getByRole('button',{name:'刷新明日课表',exact:true});
  await refresh.press('Enter');
  await expect(refresh).toBeDisabled();
  await expect(today.getByRole('button',{name:'刷新课表',exact:true})).toBeDisabled();
  await page.waitForFunction(()=>Boolean(window.release));
  await page.evaluate(()=>{
    window.replies.get_class_table={failure:'network: 超时'};
    window.release();
  });
  await expect(tomorrow.getByRole('status')).toContainText('显示上次结果');
  await expect(tomorrow.getByRole('button',{name:/组件测试课程/})).toBeVisible();
  const retry = tomorrow.getByRole('button',{name:'重试明日课表',exact:true});
  await expect(retry).toBeFocused();
  assert.deepEqual(await page.evaluate(()=>window.calls),[{op:'get_class_table',args:{xn:2026,xq:1}}]);
  await page.evaluate(data=>{window.holdOp=null;window.replies.get_class_table=data;},[course]);
  await retry.click();
  await expect(refresh).toBeEnabled();
  await expect(tomorrow.getByRole('status')).not.toContainText('显示上次结果');
});

test('今日和明日分别判断空结果、未知来源与假期',async ctx=>{
  const page=await open(ctx,{...current,prefs:{tomorrow:true,labs:false,exams:false}}, {
    get_term_info:{byDate:{'2026-12-07':{...t,end_date:'2026-12-07T23:59:59'},'2026-12-08':{failure:'network: 超时'}}},
    get_class_table:[],
  });
  const panel=title=>page.locator('section.pl-panel').filter({has:page.getByRole('heading',{name:title,exact:true})});
  const today=panel('今日安排'), tomorrow=panel('明日预览');
  await expect(today).toContainText('今天暂无安排。');
  await expect(tomorrow).toContainText('暂无已确认的安排。');
  await expect(tomorrow).toContainText('待校历确认学期。');
  await expect(tomorrow).not.toContainText('明天是假期。');
  await expect(page.getByRole('region',{name:'下一节课'})).toContainText('下一节待确认');
  await page.evaluate(()=>{window.replies.get_term_info.byDate['2026-12-08']={term:'WinterVacation',year:'2026-2027',week:0,start_date:'2026-12-08T00:00:00',end_date:'2026-12-12T23:59:59'};});
  await tomorrow.getByRole('button',{name:'重试明日校历'}).click();
  await expect(tomorrow).toContainText('明天是假期。');
  await expect(tomorrow).toContainText('明天暂无安排。');
  await expect(tomorrow).not.toContainText('暂无已确认的安排。');
  await expect(today).not.toContainText('今天是假期。');
});

test('周课表七列、可键盘查看冲突、手选历史学期不推算公历日期',async ctx=>{
  const page=await open(ctx,{...current,page:'week'},{get_class_table:[c,{...c,course_name:'重叠测试课'}]},{width:1092,height:614});
  const grid=page.getByRole('region',{name:'七天课表，可横向滚动'});await expect(grid.getByRole('heading',{level:3})).toHaveCount(7);await expect(grid.getByText('时间冲突')).toHaveCount(2);
  const button=grid.getByRole('button',{name:/组件测试课程/});await button.focus();await page.keyboard.press('Enter');await expect(page.getByRole('dialog')).toContainText('测试楼 101');await page.keyboard.press('Escape');await expect(button).toBeFocused();
  await page.getByRole('button',{name:'下一教学周'}).click();await expect(page.getByRole('heading',{name:'第 15 周'})).toBeVisible();await expect(grid.getByText('无已排课程')).toHaveCount(7);
  await page.getByText('手动选择学期',{exact:true}).click();await page.getByLabel('学年起始年').fill('2023');await page.getByRole('button',{name:'查看学期'}).click();await expect(grid.getByText('日期未核实')).toHaveCount(7);await expect(page.getByText(/该学期校历待确认.*不含本机日程/)).toBeVisible();
});

const scaledViewport={width:Math.round(1366/1.25),height:Math.round(768/1.25)};

test('1366×768 125%：冲突小卡教室优先，鼠标和键盘可查完整课程、地点与时段',async ctx=>{
  const title='合成课程：计算机通信网络与跨学科工程实践专题研讨', place='测试校区实验楼北区302';
  const longTitle='合成课程：并行分布式系统及应用数据处理专题研讨', longPlace='测试校区计算机信息学院工程实训实验楼北区多功能实验教室A区301';
  const make=(key,course_name,room)=>({...c,course_id:key,course_name,schedule:[{week:14,day:1,time:[3],place:room}]});
  const page=await open(ctx,{...current,page:'week'},{get_class_table:[make('a',title,place),make('b',longTitle,longPlace)]},scaledViewport,1.25);
  assert.equal(await page.evaluate(()=>window.devicePixelRatio),1.25);
  const grid=weeklyGrid(page);
  await expect(grid.getByRole('heading',{level:3})).toHaveCount(7);
  await expect(grid.getByText('时间冲突',{exact:true})).toHaveCount(2);
  const first=grid.getByRole('button',{name:new RegExp(title)});
  const second=grid.getByRole('button',{name:new RegExp(longTitle)});
  await expect(first).toHaveAccessibleName(new RegExp(`${place}.*10:00–10:45`));
  const firstRoom=first.getByText(place,{exact:true});
  assert.ok(await firstRoom.evaluate(e=>e.scrollHeight<=e.clientHeight+1),'两栏卡片中的完整常见长教室应可直接阅读');
  assert.ok((await firstRoom.boundingBox()).y < (await first.getByText(title,{exact:true}).boundingBox()).y,'教室应排列在课程名前');
  assert.ok(await second.getByText(longPlace,{exact:true}).evaluate(e=>e.scrollHeight>e.clientHeight),'极长地点应通过提示展开');
  const tip=page.locator('.pl-entry-peek:popover-open');
  await second.hover();
  await expect(tip).toBeVisible();
  for(const text of [longTitle,longPlace,'10:00–10:45']) await expect(tip).toContainText(text);
  assert.ok(await tip.evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight;}));
  await tip.hover();
  await expect(tip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
  await grid.focus();
  await page.keyboard.press('Tab');
  const focused=grid.locator('button:focus');
  await expect(focused).toHaveCount(1);
  const accessibleName=await focused.innerText();
  const focusedText=accessibleName.includes(title)?[title,place]:[longTitle,longPlace];
  for(const text of [...focusedText,'10:00–10:45']) await expect(tip).toContainText(text);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveAccessibleName(focusedText[0]);
  await page.keyboard.press('Escape');
  await expect(grid.getByRole('button',{name:new RegExp(focusedText[0])})).toBeFocused();
});

const firstSuccess='2026-12-07T01:10:00.000Z';
const stale='显示上次结果 · 上次成功时间（北京时间）';
const cacheNote=section=>section.getByText(stale,{exact:false});
const weekPanel=page=>page.locator('section.pl-panel').filter({has:page.getByRole('heading',{name:'第 14 周',exact:true})});

async function assertCacheNote(section) {
  const note=cacheNote(section);
  await expect(note).toBeVisible();
  await expect(note.locator('time')).toHaveAttribute('datetime',firstSuccess);
  await expect(note.locator('time')).toContainText('09:10:00');
}

test('1366×768 125%：首页和周课表的慢响应、失败与成功使用真实缓存时间',async ctx=>{
  for(const view of ['today','week']) {
    const page=await open(ctx,{...current,page:view,prefs:{tomorrow:false,exams:false,labs:false}}, {},scaledViewport,1.25);
    const summary=view==='week' ? weekPanel(page) : page.getByRole('region',{name:'下一节课'});
    const refresh=page.getByRole('button',{name:view==='week'?'刷新本科课表':'刷新课表',exact:true});
    const retry=page.getByRole('button',{name:view==='week'?'重试本科课表':'重试课表',exact:true});
    await expect(summary).toContainText(c.course_name);
    await expect(cacheNote(summary)).toHaveCount(0);
    await page.clock.setFixedTime(new Date('2026-12-07T01:11:12Z'));
    await page.evaluate(()=>{window.holdOp='get_class_table';});
    await refresh.press('Enter');
    await expect(refresh).toBeDisabled();
    await assertCacheNote(summary);
    await expect(summary).toContainText(c.course_name);
    await page.waitForFunction(()=>Boolean(window.release));
    await page.evaluate(()=>{window.replies.get_class_table={failure:'network: 超时'};window.release();});
    await expect(retry).toBeEnabled();
    await assertCacheNote(summary);
    await expect(summary).toContainText(c.course_name);
    await page.evaluate(course=>{window.holdOp=null;window.replies.get_class_table=[{...course,course_name:'刷新成功课程'}];},c);
    await retry.press('Enter');
    await expect(summary).toContainText('刷新成功课程');
    await expect(cacheNote(summary)).toHaveCount(0);
  }
});

test('无课表缓存的失败不冒充空课表，下一节课不把其他来源的缓存贴给当前卡片',async ctx=>{
  const failed=await open(ctx,{...current,page:'week'},{get_class_table:{failure:'network: 超时'}});
  const week=weekPanel(failed);
  await expect(week.getByRole('status')).toContainText('学校系统响应超时');
  await expect(week).not.toContainText('无已排课程');
  await expect(cacheNote(week)).toHaveCount(0);
  const lab={seat:'1',name:'先到的独立实验',course:'实验课',teacher:'教师',week:14,day:1,date_time:'2026-12-07T09:30:00',place:'实验室',phone:null,email:null};
  const page=await open(ctx,{...current,prefs:{tomorrow:false,exams:false,labs:true}},{get_lab_schedule:[lab]});
  const summary=page.getByRole('region',{name:'下一节课'});
  await expect(summary).toContainText(lab.name);
  const refresh=page.getByRole('button',{name:'刷新课表',exact:true});
  await expect(refresh).toBeEnabled();
  await page.evaluate(()=>{window.holdOp='get_class_table';});
  await refresh.press('Enter');
  await expect(refresh).toBeDisabled();
  await expect(cacheNote(summary)).toHaveCount(0);
  await expect(summary).toContainText(lab.name);
});

test('周课表范围外的列不重复提示，假期不查询教务课表',async ctx=>{
  const vacation={term:'WinterVacation',year:'2026-2027',week:0,start_date:'2026-12-07T00:00:00',end_date:'2026-12-07T23:59:59'};
  const page=await open(ctx,{...current,page:'week'},{get_term_info:vacation});
  const grid=weeklyGrid(page);
  await expect(grid.getByText('校历范围外',{exact:true})).toHaveCount(6);
  await expect(grid.getByText('日期未确认',{exact:true})).toHaveCount(0);
  await expect(grid.getByText('无本机安排',{exact:true})).toHaveCount(1);
  await expect(page.getByText('假期不按教学周查询课程。',{exact:true})).toHaveCount(1);
  assert.equal((await page.evaluate(()=>window.calls)).some(x=>['get_class_table','get_class_table_extra'].includes(x.op)),false);
});

const weeklyGrid = page => page.getByRole('region', {name:'七天课表，可横向滚动'});
const periodLabels = grid => grid.locator('.pl-period-axis [data-period]');
const periodLabel = (grid, period) => grid.locator(`.pl-period-axis [data-period="${period}"]`);
const courseFor = (title, week, day, time) => ({
  ...c, course_id:title, course_name:title, schedule:[{...c.schedule[0], week, day, time}],
});

async function assertPeriods(grid, lastPeriod) {
  const expected = Array.from({length:lastPeriod}, (_, index) => String(index + 1));
  await expect(periodLabels(grid)).toHaveCount(lastPeriod);
  const periods = await periodLabels(grid).evaluateAll(labels => labels.map(label => label.dataset.period));
  assert.deepEqual(periods, expected);
}

async function bounds(locator) {
  await expect(locator).toBeVisible();
  const rect = await locator.boundingBox();
  assert.ok(rect, '可见的课表元素应有布局尺寸');
  return rect;
}

function assertSamePosition(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) <= 2, `${message}（${actual} 与 ${expected} 像素）`);
}

test('周课表按节次对齐、跨节占行，切换教学周时从第一节保留至最晚一节', async ctx => {
  const page = await open(ctx, {...current, page:'week'}, {get_class_table:[
    courseFor('周日跨节课', 14, 7, [3, 4]),
    courseFor('周一第三节', 14, 1, [3]),
    courseFor('周一第四节', 14, 1, [4]),
    courseFor('周六晚课', 14, 6, [11, 12]),
    courseFor('次周末节课', 15, 2, [7, 8]),
  ]});
  const grid = weeklyGrid(page);
  const days = grid.getByRole('region', {name:/^周[日一二三四五六]( |$)/});
  await expect(days).toHaveCount(7);
  for (const [index, weekday] of ['周日', '周一', '周二', '周三', '周四', '周五', '周六'].entries()) {
    await expect(days.nth(index)).toHaveAccessibleName(new RegExp(`^${weekday}( |$)`));
  }

  await assertPeriods(grid, 12);
  const last = periodLabel(grid, 12);
  await expect(last).toBeVisible();
  await expect(last).toContainText('21:35');
  await expect(last).toContainText('22:20');

  const across = await bounds(days.nth(0).getByRole('button', {name:/周日跨节课/}));
  const third = await bounds(days.nth(1).getByRole('button', {name:/周一第三节/}));
  const fourth = await bounds(days.nth(1).getByRole('button', {name:/周一第四节/}));
  const evening = await bounds(days.nth(6).getByRole('button', {name:/周六晚课/}));
  const firstLabel = await bounds(periodLabel(grid, 1));
  const thirdLabel = await bounds(periodLabel(grid, 3));
  const fourthLabel = await bounds(periodLabel(grid, 4));
  const eleventhLabel = await bounds(periodLabel(grid, 11));
  const twelfthLabel = await bounds(last);

  assert.ok(across.x < third.x && third.x < evening.x, '课程应分别位于对应的星期列');
  assert.ok(third.y >= firstLabel.y + firstLabel.height, '第三节之前应为第一、二节留出位置');
  assertSamePosition(across.y, third.y, '不同日期的第三节应从同一高度开始');
  assertSamePosition(fourth.y - third.y, fourthLabel.y - thirdLabel.y, '单节课程应按节次逐行排列');
  assert.ok(third.y + third.height <= fourth.y + 2, '第三节的单节课程应在第四节开始前结束');
  assertSamePosition(across.y + across.height, fourth.y + fourth.height, '跨节课程应占满第三、四节');
  assertSamePosition(evening.y - third.y, eleventhLabel.y - thirdLabel.y, '晚课应从第十一节开始');
  assert.ok(Math.abs(evening.y - eleventhLabel.y) <= 5, '晚课顶部应贴合第十一节行的顶部');
  assert.ok(Math.abs(evening.y + evening.height - twelfthLabel.y - twelfthLabel.height) <= 5, '晚课底部应贴合第十二节行的底部');

  await page.getByRole('button', {name:'下一教学周'}).click();
  await expect(page.getByRole('heading', {name:'第 15 周'})).toBeVisible();
  await expect(days.nth(2).getByRole('button', {name:/次周末节课/})).toBeVisible();
  await expect(grid.getByRole('button', {name:/周六晚课/})).toHaveCount(0);
  await assertPeriods(grid, 8);
  await expect(periodLabel(grid, 1)).toBeVisible();
  await expect(periodLabel(grid, 8)).toBeVisible();

  await page.getByRole('button', {name:'下一教学周'}).click();
  await expect(page.getByRole('heading', {name:'第 16 周'})).toBeVisible();
  await assertPeriods(grid, 1);
  await expect(periodLabel(grid, 1)).toBeVisible();
  await expect(days.getByRole('heading', {level:3})).toHaveCount(7);
});

test('周课表对齐落在节次内的本机日程，节次外的日程仍可查看', async ctx => {
  const page = await open(ctx, {...current, page:'week'}, {get_class_table:[
    courseFor('第一节教务课', 14, 2, [1]),
    courseFor('第三节教务课', 14, 2, [3]),
  ]});
  const grid = weeklyGrid(page);
  const monday = grid.getByRole('region', {name:/^周一 /});
  const dialog = page.getByRole('dialog');
  const addPlan = async (title, start, end) => {
    await page.getByRole('button', {name:'＋ 新建日程'}).click();
    await dialog.getByLabel('名称').fill(title);
    await dialog.getByLabel('日期').fill('2026-12-07');
    await dialog.getByLabel('开始时间').fill(start);
    await dialog.getByLabel('结束时间（可选）').fill(end);
    await dialog.getByRole('button', {name:'保存日程'}).click();
  };
  await assertPeriods(grid, 3);
  await addPlan('第三节本机计划', '10:05', '10:30');
  await addPlan('第八节本机计划', '17:00', '17:30');
  await addPlan('节次外本机计划', '18:00', '18:30');
  const local = await bounds(monday.getByRole('button', {name:/第三节本机计划/}));
  const course = await bounds(grid.getByRole('button', {name:/第三节教务课/}));
  assertSamePosition(local.y, course.y, '落在第三节内的本机日程应与第三节教务课对齐');
  await assertPeriods(grid, 3);
  const latePlan = await bounds(monday.getByRole('button', {name:/第八节本机计划/}));
  const lastLabel = await bounds(periodLabel(grid, 3));
  const axisEnd = lastLabel.y + lastLabel.height;
  assert.ok(latePlan.y >= axisEnd, '较晚的本机日程应显示在当天第三节下方');
  const offGridPlan = monday.getByRole('button', {name:/节次外本机计划/});
  const offGrid = await bounds(offGridPlan);
  assert.ok(offGrid.y >= axisEnd, '节次外日程应显示在当天的节次轴下方');
  await offGridPlan.click();
  await expect(dialog).toContainText('18:00');
});

test('门户失败仍可查询实验、编辑本地日程；切号后不泄露，删除需二次确认',async ctx=>{
  const page=await open(ctx,current,{get_term_info:{failure:'network: 超时'},get_lab_schedule:[{seat:'1',name:'独立实验',course:'实验课',teacher:'教师',week:14,day:1,date_time:'2026-12-07T13:00:00',place:'实验室',phone:null,email:null}]});
  await expect(page.getByRole('region',{name:'下一节课'})).toContainText('独立实验');await expect(page.getByText(/校历 · 学校系统响应超时/).first()).toBeVisible();
  await page.getByRole('button',{name:'＋ 新建日程'}).click();let dialog=page.getByRole('dialog');await dialog.getByLabel('类型').selectOption('todo');await dialog.getByLabel('名称').fill('账号 A 私人待办');await dialog.getByRole('button',{name:'保存日程'}).click();
  const local=page.locator('section.pl-panel').filter({has:page.getByRole('heading',{name:'本机日程'})});await expect(local.getByRole('button',{name:/账号 A 私人待办/})).toBeVisible();
  await local.getByRole('button',{name:/账号 A 私人待办/}).click();await dialog.getByRole('button',{name:'编辑本机日程'}).click();await dialog.getByLabel('名称').fill('已编辑待办');await dialog.getByRole('button',{name:'保存日程'}).click();
  await page.evaluate(p=>window.mount(p),{...current,account:'B'});await expect(page.getByText('已编辑待办')).toHaveCount(0);
  await page.evaluate(p=>window.mount(p),current);await local.getByRole('button',{name:/已编辑待办/}).click();await dialog.getByRole('button',{name:'编辑本机日程'}).click();await dialog.getByRole('button',{name:'删除日程',exact:true}).click();await expect(dialog).toContainText('此操作不能撤销。');await dialog.getByRole('button',{name:'保留日程'}).click();await expect(dialog.getByLabel('名称')).toHaveValue('已编辑待办');await dialog.getByRole('button',{name:'删除日程',exact:true}).click();await dialog.getByRole('button',{name:'确认删除'}).click();await expect(local.getByText('暂无日程。',{exact:true})).toBeVisible();
});
test('未登录不读网络或本地；登出前启动的慢查询不可覆盖其他账号',async ctx=>{
  const page=await open(ctx,{...current,account:''});await expect(page.getByRole('status')).toContainText('请先登录学校账号');assert.deepEqual(await page.evaluate(()=>window.calls),[]);
  await page.evaluate(p=>{window.holdOp='get_class_table';window.mount(p);},current);await page.waitForFunction(()=>!!window.release);
  await page.evaluate(p=>{window.holdOp=null;window.replies.get_class_table=[];window.mount(p);},{...current,account:'B'});await expect(page.getByRole('region',{name:'下一节课'})).toContainText('暂无已知后续课程');
  await page.evaluate(()=>{window.replies.get_class_table=[{...window.replies.get_exam_schedule}];window.release();});await expect(page.getByRole('region',{name:'下一节课'})).toContainText('暂无已知后续课程');await expect(page.getByText('返回的数据或日期无效',{exact:false})).toHaveCount(0);
});

// No dev server, network access, screenshot or persistent account data is required.
import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {build} from 'esbuild';
const here=fileURLToPath(new URL('.',import.meta.url));
const scratch=resolve(here,'.browser-tmp');mkdirSync(scratch,{recursive:true});
for(const k of ['TMPDIR','TMP','TEMP']) process.env[k]=scratch;
const {chromium,expect}=await import('@playwright/test');
const edge='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath=process.env.PLANNER_BROWSER || (existsSync(edge)?edge:undefined);
let browser,bundle,css;
before(async()=>{
  const output=await build({entryPoints:[resolve(here,'host.jsx')],bundle:true,format:'iife',jsx:'automatic',write:false,outdir:'unused',define:{'process.env.NODE_ENV':'"production"'}});
  bundle=output.outputFiles.find(f=>f.path.endsWith('.js')).text;
  css=output.outputFiles.find(f=>f.path.endsWith('.css')).text;
  browser=await chromium.launch({executablePath,headless:true,args:['--disable-background-networking','--disable-component-update','--no-first-run'],env:{...process.env}});
});
after(async()=>{await browser?.close();});
const prefs={tomorrow:true,exams:true,labs:true}, current={page:'today',account:'A',prefs};
const c={course_id:'TEST1',course_name:'组件测试课程',course_type:'必修',class_name:'测试班',teacher:null,extra:null,credit:2.5,people:30,area:'测试校区',schedule:[{week:14,day:1,time:[4,3],place:'测试楼 101'}]};
const t={term:'Autumn',year:'2026-2027',week:14,start_date:'2026-09-06T00:00:00',end_date:'2027-01-09T00:00:00'};
const replies={get_term_info:t,get_class_table:[c],get_class_table_extra:[],get_exam_schedule:[],get_lab_schedule:[],calendar_source:{title:'教学周历',version:'2026-2027',publisher:'湖南大学教务处',url:'https://jwc.hnu.edu.cn/info/1172/14651.htm',scope:'仅限该学年'}};
async function open(ctx,props=current,overrides={},size={width:1366,height:768}) {
  const page=await browser.newPage({viewport:size,timezoneId:'America/New_York'});ctx.after(()=>page.close());
  page.on('pageerror',err=>assert.fail(err.message));
  await page.clock.setFixedTime(new Date('2026-12-07T01:10:00Z'));
  await page.route('**/*',route=>route.request().url()==='https://planner.invalid/' ? route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><div id="root"></div>'}) : route.abort());
  await page.goto('https://planner.invalid/');await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});
  await page.evaluate(({data,props})=>{window.replies=data;window.mount(props);},{data:{...replies,...overrides},props});return page;
}
test('今日：下一节优先、独立错误、未公布考试、偏好关闭不查询',async ctx=>{
  const page=await open(ctx,current,{get_lab_schedule:{failure:'restricted: 实验平台使用独立认证'},get_exam_schedule:[{course_name:'未定测试考试',course_id:'T',date:null,time:null,area:null,classroom:null,seat:null}]});
  const hero=page.getByRole('region',{name:'下一节课'});await expect(hero).toContainText('组件测试课程');await expect(hero).toContainText('10:00–11:40');await expect(hero).toContainText('测试楼 101');
  await expect(page.getByText('本版不能读取独立认证的实验平台',{exact:false}).first()).toBeVisible();await page.getByText('日期待公布（1）').click();await expect(page.getByRole('button',{name:/未定测试考试/})).toBeVisible();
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
    await expect(card.getByRole('status')).toContainText('本版不能读取独立认证的实验平台');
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
  await expect(tomorrow.getByRole('status')).toContainText('当前显示上次取得的结果');
  await expect(tomorrow.getByRole('button',{name:/组件测试课程/})).toBeVisible();
  const retry = tomorrow.getByRole('button',{name:'重试明日课表',exact:true});
  await expect(retry).toBeFocused();
  assert.deepEqual(await page.evaluate(()=>window.calls),[{op:'get_class_table',args:{xn:2026,xq:1}}]);
  await page.evaluate(data=>{window.holdOp=null;window.replies.get_class_table=data;},[course]);
  await retry.click();
  await expect(refresh).toBeEnabled();
  await expect(tomorrow.getByRole('status')).not.toContainText('上次取得');
});

test('周课表七列、可键盘查看冲突、手选历史学期不推算公历日期',async ctx=>{
  const page=await open(ctx,{...current,page:'week'},{get_class_table:[c,{...c,course_name:'重叠测试课'}]},{width:1092,height:614});
  const grid=page.getByRole('region',{name:'七天课表，可横向滚动'});await expect(grid.getByRole('heading',{level:3})).toHaveCount(7);await expect(grid.getByText('时间冲突')).toHaveCount(2);
  const button=grid.getByRole('button',{name:/组件测试课程/});await button.focus();await page.keyboard.press('Enter');await expect(page.getByRole('dialog')).toContainText('测试楼 101');await page.keyboard.press('Escape');await expect(button).toBeFocused();
  await page.getByRole('button',{name:'下一教学周'}).click();await expect(page.getByRole('heading',{name:'第 15 周'})).toBeVisible();await expect(grid.getByText('无已排课程')).toHaveCount(7);
  await page.getByText('手动选择学期',{exact:true}).click();await page.getByLabel('学年起始年').fill('2023');await page.getByRole('button',{name:'查看学期'}).click();await expect(grid.getByText('日期未核实')).toHaveCount(7);await expect(page.getByText('手选学期的校历未核实。',{exact:false})).toBeVisible();
});
test('门户失败仍可查询实验、编辑本地日程；切号后不泄露，删除需二次确认',async ctx=>{
  const page=await open(ctx,current,{get_term_info:{failure:'network: 超时'},get_lab_schedule:[{seat:'1',name:'独立实验',course:'实验课',teacher:'教师',week:14,day:1,date_time:'2026-12-07T13:00:00',place:'实验室',phone:null,email:null}]});
  await expect(page.getByRole('region',{name:'下一节课'})).toContainText('独立实验');await expect(page.getByText(/校历 · 学校网络不可达/).first()).toBeVisible();
  await page.getByRole('button',{name:'＋ 新建日程'}).click();let dialog=page.getByRole('dialog');await dialog.getByLabel('类型').selectOption('todo');await dialog.getByLabel('名称').fill('账号 A 私人待办');await dialog.getByRole('button',{name:'保存日程'}).click();
  const local=page.locator('section.pl-panel').filter({has:page.getByRole('heading',{name:'本机日程'})});await expect(local.getByRole('button',{name:/账号 A 私人待办/})).toBeVisible();
  await local.getByRole('button',{name:/账号 A 私人待办/}).click();await dialog.getByRole('button',{name:'编辑本机日程'}).click();await dialog.getByLabel('名称').fill('已编辑待办');await dialog.getByRole('button',{name:'保存日程'}).click();
  await page.evaluate(p=>window.mount(p),{...current,account:'B'});await expect(page.getByText('已编辑待办')).toHaveCount(0);
  await page.evaluate(p=>window.mount(p),current);await local.getByRole('button',{name:/已编辑待办/}).click();await dialog.getByRole('button',{name:'编辑本机日程'}).click();await dialog.getByRole('button',{name:'删除日程',exact:true}).click();await dialog.getByRole('button',{name:'保留日程'}).click();await expect(dialog.getByLabel('名称')).toHaveValue('已编辑待办');await dialog.getByRole('button',{name:'删除日程',exact:true}).click();await dialog.getByRole('button',{name:'确认删除'}).click();await expect(local.getByText('还没有本机日程。',{exact:false})).toBeVisible();
});
test('未登录不读网络或本地；登出前启动的慢查询不可覆盖其他账号',async ctx=>{
  const page=await open(ctx,{...current,account:''});await expect(page.getByRole('status')).toContainText('尚未登录');assert.deepEqual(await page.evaluate(()=>window.calls),[]);
  await page.evaluate(p=>{window.holdOp='get_class_table';window.mount(p);},current);await page.waitForFunction(()=>!!window.release);
  await page.evaluate(p=>{window.holdOp=null;window.replies.get_class_table=[];window.mount(p);},{...current,account:'B'});await expect(page.getByRole('region',{name:'下一节课'})).toContainText('暂无已知后续课程');
  await page.evaluate(()=>{window.replies.get_class_table=[{...window.replies.get_exam_schedule}];window.release();});await expect(page.getByRole('region',{name:'下一节课'})).toContainText('暂无已知后续课程');await expect(page.getByText('来源返回的数据格式或日期不符',{exact:false})).toHaveCount(0);
});

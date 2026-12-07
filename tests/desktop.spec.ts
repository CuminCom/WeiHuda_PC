import { test as base, expect, type Page, type TestInfo } from '@playwright/test';

// Synthetic identifiers only. No campus HTTP client, mock React component or production fallback.
const A = 'fixture-alpha', B = 'fixture-bravo', PASSWORD = 'OFFLINE-ONLY-password', SMS = '413829';
const DATE = '2026-12-07', CLOCK = `${DATE}T07:40:00+08:00`;
const LONG = '离线甲 · 通信系统设计与跨学科工程实践专题课程', SECOND = '离线甲 · 冲突课程';
const ROOM = '测试楼 101', LOCAL = '仅甲可见的离线待办', OLD = '甲的延迟考试结果';
const EXPIRED = 'auth-expired: 学校统一认证票据已失效，请重新登录。';
const RESTRICTED = 'restricted: 大物实验平台使用独立认证，本版不接收实验平台口令，请到学校官方实验平台人工查看。';
type Args = Record<string, unknown>;
type Hook = (args: Args, owner: string) => unknown | Promise<unknown>;
const common = {course_id:'F-001', course_name:LONG, course_type:'必修', class_name:'测试班', area:'测试校区', teacher:'离线教师', credit:2, extra:null, people:20};
function queryData(op: string, args: Args, owner: string) {
  const autumn = args.xn === 2026 && args.xq === 1;
  switch (op) {
    case 'calendar_source':
      if (args.xn !== 2026) throw 'restricted: 本版未核实该学年的教学周历，请到教务处查阅。';
      return {title:'湖南大学教学周历',version:'2026-2027',publisher:'湖南大学教务处',url:'https://jwc.hnu.edu.cn/info/1172/14651.htm',scope:'仅适用于所列学年；具体周次使用该日期的学校门户查询结果。'};
    case 'get_term_info': return {start_date:'2026-08-30T00:00:00', end_date:'2027-01-16T23:59:59', year:'2026-2027', term:'Autumn', week:15};
    case 'get_class_table': return autumn && owner === A ? [
      {...common, schedule:[{week:15, day:1, time:[1,2], place:ROOM}]},
      {...common, course_id:'F-002', course_name:SECOND, schedule:[{week:15, day:1, time:[2], place:'测试楼 102'}]},
      {...common, course_id:'F-003', course_name:'离线甲 · 明日课', schedule:[{week:15, day:2, time:[3,4], place:'测试楼 103'}]},
    ] : [];
    case 'get_class_table_extra': return autumn && owner === A ? [{...common,course_id:'X-000',course_name:'离线自主研读'}] : [];
    case 'grades':case 'exams':case 'get_exam_schedule':case 'net_orders':return [];
    case 'card_balance':return {id:'test',balance:0,source:'pt'};case 'net_portal_usage':return {value:'0',unit:'GB'};case 'email_portal_unread':return null;
    case 'get_lab_schedule': throw RESTRICTED; // restricted at the real adapter; do not invent accessible lab records
    default: throw new Error(`Missing query fixture: ${op}`);
  }
}
class Desktop {
  owner = ''; pending = ''; requireSMS = false;
  seen: {cmd: string; op?: string; args?: Args; owner: string; remember?: boolean}[] = [];
  savedReport='';
  hooks = new Map<string, Hook>();
  unexpected: string[] = [];
  constructor(readonly page: Page) {}
  private async invoke(cmd: string, data: Args) {
    const op = String(data.op), args = data.args as Args;
    this.seen.push({cmd, owner:this.owner, ...(cmd === 'query' && {op,args}), ...(cmd === 'login' && {remember:data.remember === true})});
    const auth = {state:'authenticated',account:this.owner};
    switch (cmd) {
      case 'save_diagnostics':this.savedReport=String(data.text);return true;
      case 'auth_status': return this.owner ? auth : {state:'guest',account:''};
      case 'login': {
        if (![A,B].includes(String(data.account)) || data.password !== PASSWORD) throw '学号或密码不正确。';
        if (this.requireSMS) {this.pending = String(data.account); return {state:'sms',account:this.pending,message:'验证码已发送至学校绑定手机。'};}
        this.owner = String(data.account); return {...auth,account:this.owner};
      }
      case 'verify':
        if (!this.pending || data.code !== SMS) throw '验证码不正确，请重新输入。';
        this.owner = this.pending; this.pending = ''; return {...auth,account:this.owner};
      case 'logout': this.owner = this.pending = ''; return null;
      case 'query': {
        if (!this.owner) throw new Error('Unexpected query without authenticated fixture');
        const hook = this.hooks.get(op);
        return hook ? hook(args,this.owner) : queryData(op,args,this.owner);
      }
      default: throw new Error(`Unexpected command: ${cmd}`);
    }
  }
  delivered(op:string) {
    return this.page.evaluate(key=>(window as Window & {desktopReplyCounts: Record<string,number>}).desktopReplyCounts[key] ?? 0, op);
  }
  async open(owner = '') {
    this.owner = owner;
    await this.page.exposeFunction('desktopTestInvoke', async (cmd: string, data: Args) => {
      try { return {ok:true, value:await this.invoke(cmd,data)}; }
      catch (err) {
        if (err instanceof Error) this.unexpected.push(err.message);
        return {ok:false,error:String(err)};
      }
    });
    // Mirror the installed @tauri-apps/api core transport, including bare string rejections.
    await this.page.addInitScript(() => {
      type Reply = {ok:boolean; value?:unknown; error?:string};
      const w = window as Window & {desktopTestInvoke:(cmd:string,args:Args)=>Promise<Reply>};
      const replies: Record<string,number> = {};
      Object.defineProperty(window, 'desktopReplyCounts', {value:replies});
      Object.defineProperty(window, 'isTauri', {value:true});
      Object.defineProperty(window, '__TAURI_INTERNALS__', {value:{invoke:async (cmd:string,args:Args = {}) => {
        const reply = await w.desktopTestInvoke(cmd,args);
        if (cmd === 'query') {const op = String(args.op); replies[op] = (replies[op] ?? 0) + 1;} 
        if (!reply.ok) throw reply.error;
        return reply.value;
      }}});
    });
    await this.page.goto('/');
  }
}
const test = base.extend<{desktop: Desktop; offlineGuard: void}>({
  offlineGuard: [async ({context,page,baseURL}, use) => {
    const blocked: string[] = [], errors: string[] = [];
    await context.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.origin === baseURL) return route.continue();
      blocked.push(u.origin); return route.abort('blockedbyclient');
    });
    await context.routeWebSocket('**/*', socket => {blocked.push(new URL(socket.url()).origin); socket.close();});
    page.on('pageerror', err => errors.push(err.message));
    await page.clock.setFixedTime(new Date(CLOCK));
    await use();
    expect(blocked, 'No external HTTP or WebSocket attempts').toEqual([]);
    expect(errors, 'No uncaught browser errors').toEqual([]);
  }, {auto:true}],
  desktop: async ({page}, use) => {const d = new Desktop(page); await use(d); expect(d.unexpected).toEqual([]);},
});
const nav = (p:Page, name:string) => p.getByRole('navigation',{name:'主导航'}).getByRole('button',{name,exact:true});
async function go(p: Page, name: string) {
  await nav(p,name).click();
  await expect(nav(p,name)).toHaveAttribute('aria-current','page');
  await expect(p.getByRole('heading',{name,level:1})).toBeVisible();
}
async function signIn(p:Page, name:string, password = PASSWORD) {
  await p.getByRole('main').getByRole('button',{name:'登录学校账号',exact:true}).click();
  const dialog = p.getByRole('dialog',{name:'登录学校账号'});
  await dialog.getByLabel('学校账号',{exact:true}).fill(name);
  await dialog.getByLabel('密码',{exact:true}).fill(password);
  await dialog.getByRole('button',{name:'登录',exact:true}).click();
}
const account = (p:Page, name:string) => p.getByRole('button',{name:`管理账号 ${name}`,exact:true});
async function signOut(p:Page) {
  await go(p,'设置'); await p.getByRole('button',{name:'退出登录',exact:true}).click();
  await expect(p.getByText('已退出登录，并清除保存的会话。',{exact:true})).toBeVisible();
}
async function layout(p:Page) {
  const widths = await p.evaluate(() => [document.documentElement, document.querySelector('main')!].map(e=>e.scrollWidth-e.clientWidth));
  expect(widths, 'No page-wide horizontal scroll (inner timetable/table may scroll)').toEqual([0,0]);
}
async function capture(p:Page, info:TestInfo, name:string) {
  await layout(p); await p.evaluate(()=>document.fonts.ready.then(()=>undefined));
  await p.screenshot({path:info.outputPath(`${name}.png`), animations:'disabled', scale:'device'});
}
const nextClass = (p:Page) => p.getByRole('region',{name:'下一节课',exact:true});
const panel = (p:Page, heading:string) => p.locator('section').filter({has:p.getByRole('heading',{name:heading,exact:true})});

test('guest navigation, shortcuts and keyboard', async ({page:p,desktop:d}, info) => {
  await d.open();
  const {viewport,deviceScaleFactor} = info.project.use;
  expect(await p.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([viewport!.width,viewport!.height,deviceScaleFactor]);
  await expect(p.getByRole('heading',{name:'你好，湖大人。'})).toBeInViewport();
  await capture(p,info,'guest');
  await p.keyboard.press('Tab'); await expect(p.getByRole('link',{name:'跳到主要内容'})).toBeFocused();
  await p.keyboard.press('Enter'); await expect(p.getByRole('heading',{level:1})).toBeFocused();
  // The next tab from the section heading reaches the guest hero login, without a mouse.
  await p.keyboard.press('Tab'); const trigger = p.getByRole('main').getByRole('button',{name:'登录学校账号'});
  await expect(trigger).toBeFocused(); await p.keyboard.press('Enter');
  const dialog = p.getByRole('dialog'); await expect(dialog.getByLabel('学校账号',{exact:true})).toBeFocused();
  await p.keyboard.press('Tab'); await expect(dialog.getByLabel('密码',{exact:true})).toBeFocused();
  await p.keyboard.press('Escape'); await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused();
  for (const [pageName, locked] of [['周课表','个人课表'],['学业中心','学业记录'],['校园生活','生活服务']]) {
    await p.getByRole('main').getByRole('button',{name:new RegExp(pageName)}).click();
    await expect(nav(p,pageName)).toHaveAttribute('aria-current','page');
    await expect(p.getByRole('heading',{name:`登录后查看${locked}`})).toBeVisible();
    await go(p,'今日总览');
  }
  await go(p,'设置'); await expect(p.getByRole('switch',{name:'明日安排'})).toBeDisabled();
  expect(d.seen.map(x=>x.cmd)).toEqual(['auth_status']);
});

test('plain browser cannot submit credentials to a school system', async ({page:p}) => {
  await p.goto('/'); await signIn(p,A);
  await expect(p.getByRole('alert')).toContainText('浏览器预览');
  await expect(p.getByLabel('密码',{exact:true})).toHaveValue('');
});

test('password and SMS errors, keyboard verification, cancel and logout', async ({page:p,desktop:d}, info) => {
  d.requireSMS = true; await d.open(); await signIn(p,A,'fixture-intentionally-wrong');
  const dialog = p.getByRole('dialog'); await expect(dialog.getByRole('alert')).toContainText('学号或密码不正确');
  await expect(dialog.getByLabel('密码',{exact:true})).toHaveValue('');
  await dialog.getByRole('checkbox').check(); await dialog.getByLabel('密码',{exact:true}).fill(PASSWORD);
  await p.keyboard.press('Enter'); const code = dialog.getByLabel('验证码',{exact:true});
  await expect(code).toBeFocused(); await capture(p,info,'sms');
  await code.fill('000000'); await p.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('验证码不正确'); await expect(code).toHaveValue('');
  await p.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  await expect.poll(()=>d.seen.filter(x=>x.cmd==='logout').length).toBe(1);
  expect(d.seen.some(x=>x.cmd==='query')).toBe(false);
  await signIn(p,A); await code.fill(SMS); await p.keyboard.press('Enter');
  await expect(account(p,A)).toBeVisible(); await expect(nextClass(p)).toContainText(LONG);
  expect(d.seen.filter(x=>x.cmd==='login').map(x=>x.remember)).toEqual([false,true,false]);
  await signOut(p); await expect(account(p,A)).toHaveCount(0);
  const stored = await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
  for (const secret of [PASSWORD,SMS]) expect(stored).not.toContain(secret);
});

test('next class, seven columns, conflicts, keyboard details, week and semester', async ({page:p,desktop:d}, info) => {
  await d.open(A); const next = nextClass(p);
  await expect(next.getByRole('heading')).toHaveText(LONG); await expect(next).toContainText('08:00–09:40'); await expect(next).toContainText(ROOM);
  await expect(panel(p,'明日预览')).toContainText('离线甲 · 明日课'); await capture(p,info,'today');
  await go(p,'周课表'); const grid = p.getByRole('region',{name:/七天课表/});
  const days = grid.getByRole('region'); await expect(days).toHaveCount(7);
  const names = ['周日','周一','周二','周三','周四','周五','周六'];
  for (let i=0;i<7;i++) await expect(days.nth(i).getByRole('heading')).toContainText(names[i]);
  const rects = await days.evaluateAll(els=>els.map(e=>{const r=e.getBoundingClientRect();return [r.top,r.left];}));
  expect(new Set(rects.map(r=>r[0])).size).toBe(1);
  for(let i=1;i<7;i++) expect(rects[i][1]).toBeGreaterThan(rects[i-1][1]);
  const mon = grid.getByRole('region',{name:`周一 ${DATE}`});
  await expect(mon.getByText('时间冲突',{exact:true})).toHaveCount(2); await expect(days.nth(6)).toContainText('无已排课程');
  await expect(panel(p,'无课表课程')).toContainText('离线自主研读');
  await grid.evaluate(e=>e.scrollIntoView({block:'start'})); await capture(p,info,'week');
  await grid.focus(); await p.keyboard.press('Tab'); const entry = mon.getByRole('button',{name:new RegExp(LONG)});
  await expect(entry).toBeFocused(); await p.keyboard.press('Enter');
  const detail = p.getByRole('dialog',{name:LONG}); await expect(detail).toContainText('F-001'); await expect(detail).toContainText(ROOM);
  await capture(p,info,'course-detail'); await p.keyboard.press('Escape'); await expect(detail).toHaveCount(0); await expect(entry).toBeFocused();
  await p.getByRole('button',{name:'下一教学周'}).click(); await expect(p.getByRole('spinbutton',{name:'教学周'})).toHaveValue('16');
  await expect(grid.getByText('无已排课程',{exact:true})).toHaveCount(7);
  await p.getByRole('button',{name:'上一教学周'}).click(); await expect(entry).toBeVisible();
  await p.getByText('手动选择学期',{exact:true}).click(); await p.getByLabel('学年起始年').fill('2025');
  await p.getByRole('combobox',{name:'学期',exact:true}).selectOption('2'); await p.getByRole('button',{name:'查看学期'}).click();
  await expect(grid.getByText('无已排课程',{exact:true})).toHaveCount(7);
  await expect(p.getByText('该学期没有无课表课程。',{exact:true})).toBeVisible();
  expect(d.seen.filter(x=>x.op==='get_class_table').map(x=>x.args)).toContainEqual({xn:2025,xq:2});
});

test('account isolation includes local events, preferences and late replies', async ({page:p,desktop:d}) => {
  let release!: (v:unknown)=>void;
  const late = new Promise(resolve=>{release=resolve;});
  d.hooks.set('get_exam_schedule', (_args,owner)=>owner===A ? late : []);
  await d.open(); await signIn(p,A); await expect(account(p,A)).toBeVisible();
  await expect.poll(()=>d.seen.some(x=>x.op==='get_exam_schedule' && x.owner===A)).toBe(true);
  await p.getByRole('button',{name:/新建日程/}).click(); const form = p.getByRole('dialog',{name:'新建本机日程'});
  await form.getByLabel('名称').fill(LOCAL); await form.getByRole('combobox').selectOption('todo');
  await form.getByRole('button',{name:'保存日程'}).click(); await expect(panel(p,'本机日程')).toContainText(LOCAL);
  await go(p,'设置'); await p.getByRole('switch',{name:'明日安排'}).uncheck();
  await signOut(p); await signIn(p,B); await expect(account(p,B)).toBeVisible();
  await expect(p.getByRole('switch',{name:'明日安排'})).toBeChecked(); await go(p,'今日总览');
  await expect(panel(p,'本机日程')).toContainText('还没有本机日程'); await expect(p.getByRole('main')).not.toContainText(LOCAL);
  await expect(panel(p,'近期考试')).toContainText('未来七天没有已排定的考试');
  const before = await d.delivered('get_exam_schedule');
  release([{course_id:'LATE-001',course_name:OLD,date:DATE,time:'17:00-18:00',area:null,classroom:null,seat:null}]);
  // Round-trip the old result through the real bridge before checking B. On A's next visit the
  // same resolved response is intentionally visible, proving the marker was a valid exam record.
  await expect.poll(()=>d.delivered('get_exam_schedule')).toBeGreaterThan(before);
  await p.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await expect(p.getByRole('main')).not.toContainText(OLD); await expect(p.getByRole('main')).not.toContainText(LONG);
  await signOut(p); await signIn(p,A); await expect(p.getByRole('switch',{name:'明日安排'})).not.toBeChecked();
  await go(p,'今日总览'); await expect(panel(p,'本机日程')).toContainText(LOCAL);
  await expect(panel(p,'近期考试')).toContainText(OLD); await expect(p.getByRole('heading',{name:'明日预览'})).toHaveCount(0);
});

test('independent source failure, retry and unconfirmed versus empty week', async ({page:p,desktop:d}, info) => {
  d.hooks.set('get_exam_schedule',()=>{throw 'network: 无法连接学校服务，请检查校园网或学校 VPN 后重试。';});
  await d.open(A); const exams = panel(p,'近期考试');
  await expect(exams.getByRole('status')).toContainText(/网络不可达|无法连接/);
  await expect(exams).not.toContainText('未来七天没有已排定的考试');
  await expect(nextClass(p)).toContainText(ROOM); await expect(panel(p,'本机日程')).toContainText('还没有本机日程');
  await exams.evaluate(e=>e.scrollIntoView({block:'center'})); await capture(p,info,'partial-error');
  d.hooks.delete('get_exam_schedule'); await exams.getByRole('button',{name:'重试考试'}).click();
  await expect(exams).toContainText('未来七天没有已排定的考试'); await expect(exams.getByRole('button',{name:'重试考试'})).toHaveCount(0);
  d.hooks.set('get_class_table',()=>null); await go(p,'周课表'); const grid = p.getByRole('region',{name:/七天课表/});
  await expect(p.getByRole('status').filter({hasText:'本科课表'})).toContainText('格式');
  await expect(grid.getByRole('button',{name:new RegExp(LONG)})).toBeVisible(); await expect(p.getByRole('status').filter({hasText:'本科课表'})).toContainText('上次成功'); await expect(grid).not.toContainText('无已排课程');
  d.hooks.set('get_class_table',()=>[]); await p.getByRole('button',{name:'重试本科课表'}).click();
  await expect(grid.getByText('无已排课程',{exact:true})).toHaveCount(7);
});

async function openGrades(p:Page,d:Desktop) {
  const grade = {course_id:'E-01',credit:2,course_type1:'必修',course_type2:'专业核心',gpa:3.5,score:88,grade_tag:null,grade_type:'主修',jx0404id:'grade-fixture-01'};
  d.hooks.set('grades',()=>[{...grade,course_name:'离线成绩甲'},{...grade,course_id:'E-02',course_name:'离线成绩乙',jx0404id:null}]);
  d.hooks.set('grade_detail',()=>[{name:'期末分项',score:'88',percentage:'100%'}]);
  await d.open(A); await go(p,'学业中心'); await p.getByLabel('学年起始年',{exact:true}).fill('2026');
  await p.getByRole('button',{name:/^(查询|手动刷新)$/}).click();
  return p.getByRole('table',{name:'课程成绩'});
}
test('keyboard focus returns to grade row after Escape', async ({page:p,desktop:d}, info) => {
  const table = await openGrades(p,d), row = table.getByRole('button',{name:'详情：离线成绩甲'});
  await row.focus(); await expect(row).toBeFocused(); await p.keyboard.press('Enter');
  const drawer = p.getByRole('dialog',{name:'离线成绩甲'});
  await expect(drawer.getByRole('button',{name:'关闭'})).toBeFocused(); await capture(p,info,'grade-detail');
  await p.keyboard.press('Escape'); await expect(drawer).toHaveCount(0); await expect(row).toBeFocused();
  await capture(p,info,'grade-return-focus');
});
test('academic results filter, detail drawer and component scores', async ({page:p,desktop:d}) => {
  const table = await openGrades(p,d);
  await expect(table.getByRole('row')).toHaveCount(3); expect(d.seen.find(x=>x.op==='grades')?.args).toEqual({xn:2026,xq:1});
  const filter = p.getByRole('searchbox',{name:'筛选'}); await filter.fill('离线成绩乙'); await expect(table.getByRole('row')).toHaveCount(2);
  await filter.fill('无匹配关键字'); await expect(p.getByText('没有匹配的记录',{exact:true})).toBeVisible();
  await p.getByRole('button',{name:'清除筛选'}).click(); const row = table.getByRole('button',{name:'详情：离线成绩甲'});
  await row.focus(); await p.keyboard.press('Enter'); const drawer = p.getByRole('dialog',{name:'离线成绩甲'});
  await expect(drawer).toContainText('E-01');
  await drawer.getByRole('button',{name:'成绩构成'}).click(); await expect(p.getByRole('table',{name:'成绩构成'})).toContainText('期末分项');
  expect(d.seen.find(x=>x.op==='grade_detail')?.args).toEqual({jx0404id:'grade-fixture-01'});
  const stored = await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
  for(const marker of ['离线成绩甲','grade-fixture-01','期末分项']) expect(stored).not.toContain(marker);
});

test('empty bill, upstream and service errors, global session expiry', async ({page:p,desktop:d}, info) => {
  await d.open(A); await go(p,'校园生活'); await p.getByRole('button',{name:'校园网',exact:true}).click();
  await p.getByRole('button',{name:'网络账单',exact:true}).click();
  const results = p.getByRole('region',{name:'网络账单查询结果'}); await expect(results).toContainText('0 条记录');
  await expect(results.getByText('暂无记录',{exact:true})).toBeVisible(); await expect(p.getByRole('alert')).toHaveCount(0);
  await results.evaluate(e=>e.scrollIntoView({block:'center'})); await capture(p,info,'empty-bill');
  d.hooks.set('net_orders',()=>{throw 'upstream-unavailable: 学校服务暂不可用或返回的数据无法解析，请稍后重试。';});
  await p.getByRole('button',{name:'手动刷新',exact:true}).click(); await expect(p.getByRole('alert')).toContainText('上游服务暂不可用'); await expect(results).toContainText('0 条记录');await expect(p.getByText(/刷新失败，保留上次成功结果/)).toBeVisible();
  d.hooks.set('net_orders',()=>{throw 'service-expired: 本项服务的票据已失效，请单独重试此项查询。';});
  await p.getByRole('button',{name:'重试本次查询'}).click(); await expect(p.getByRole('alert')).toContainText('本项服务会话已失效'); await expect(account(p,A)).toBeVisible();
  d.hooks.set('net_orders',()=>{throw EXPIRED;}); await p.getByRole('button',{name:'重试本次查询'}).click();
  await expect(p.getByText(/登录已过期，个人查询已收起/)).toBeVisible(); await expect(p.getByRole('heading',{name:'登录后查看生活服务'})).toBeVisible();
  await expect(account(p,A)).toHaveCount(0); await expect(results).toHaveCount(0);
  expect(d.seen.filter(x=>x.cmd==='logout')).toHaveLength(1);
});

test('academic query dates: automatic academic lookups wait until their required options are ready',async({page:p,desktop:d})=>{
  await d.open(A); await go(p,'设置');
  // 16:05 UTC on the preceding day is already August 3 in Changsha.
  await p.clock.setFixedTime(new Date('2027-08-02T16:05:00Z'));
  d.hooks.set('get_term_info',()=>({year:'2026-2027',term:'SummerVacation',week:0,start_date:'2027-08-03T00:00:00',end_date:'2027-08-03T23:59:59'}));
  d.hooks.set('grades',()=>[]); d.hooks.set('exams',()=>[]); d.hooks.set('empty_classrooms',()=>[]);
  const start=d.seen.length; await go(p,'学业中心');
  const year=p.getByLabel('学年起始年',{exact:true}), term=p.getByRole('combobox',{name:'学期',exact:true}), button=(s:string)=>p.getByRole('button',{name:s,exact:true});
  for(const op of ['grades','exams','empty_classrooms']){
    if(op==='exams')await button('考试与教室').click(); if(op==='empty_classrooms')await button('空教室').click();
    await expect(year).toHaveValue('2026');await expect(term).toHaveValue('3');if(op==='empty_classrooms')expect(d.seen.slice(start).some(x=>x.op===op)).toBe(false);
    if(op==='empty_classrooms'){await p.getByLabel('教学楼').selectOption('106');await p.getByLabel('教学周').fill('2');await p.getByLabel('1–2 节',{exact:true}).check();}
    if(op==='empty_classrooms')await button('查询').click(); await expect.poll(()=>d.seen.findLast(x=>x.op===op)?.args).toMatchObject({xn:2026,xq:3});
  }
  expect(d.seen.slice(start).filter(x=>x.op==='get_term_info').map(x=>x.args)).toEqual([{date:'2027-08-03'}]);
});

test('academic query dates: offline manual fallback and a late calendar response respect user edits',async({page:p,desktop:d})=>{
  await d.open(A); await go(p,'设置'); d.hooks.set('get_term_info',()=>{throw 'network: 校园网不可达';});d.hooks.set('grades',()=>[]);
  await go(p,'学业中心'); const year=p.getByLabel('学年起始年',{exact:true}),term=p.getByRole('combobox',{name:'学期',exact:true});
  await expect(p.getByText('暂时无法读取学校校历，请手动选择学年和学期。')).toBeVisible();await expect(year).toHaveValue('');await expect(term).toHaveValue('');
  await year.fill('2024');await term.selectOption('2');await p.getByRole('button',{name:/^(查询|手动刷新)$/}).click();await expect.poll(()=>d.seen.findLast(x=>x.op==='grades')?.args).toEqual({xn:2024,xq:2});
  const request=Promise.withResolvers<unknown>(); d.hooks.set('get_term_info',()=>request.promise);
  await p.getByRole('button',{name:'考试与教室',exact:true}).click();await expect(p.getByText('正在读取今日校历，也可手动选择学年和学期。')).toBeVisible();await term.selectOption('3');
  request.resolve({year:'2026-2027',term:'WinterVacation',week:0,start_date:`${DATE}T00:00:00`,end_date:`${DATE}T23:59:59`});
  await expect(year).toHaveValue('2026');await expect(term).toHaveValue('3');
  await p.getByRole('button',{name:'空教室',exact:true}).click();await expect(term).toHaveValue('1');await expect(year).toHaveValue('2026');
});

test('campus usage and unread count reuse the signed-in desktop session without opening a browser',async({page:p,desktop:d})=>{
  d.hooks.set('net_portal_usage',()=>({value:'8.50',unit:'GB'}));d.hooks.set('email_portal_unread',()=>0);
  await d.open(A);await go(p,'校园生活');await expect(p.getByRole('region',{name:'校园卡余额查询结果'})).toBeVisible();const button=(name:string)=>p.getByRole('button',{name,exact:true});const mark=d.seen.length;
  await button('校园网').click();await expect(p.getByRole('heading',{name:'已用流量（门户）',exact:true})).toBeVisible();await expect(p.getByText('8.50 GB',{exact:true})).toBeVisible();
  await button('校园邮箱').click();await expect(p.getByText('0 封',{exact:true})).toBeVisible();await expect(account(p,A)).toBeVisible();
  expect(d.seen.slice(mark).filter(x=>x.cmd==='query').map(x=>x.op)).toEqual(['net_portal_usage','email_portal_unread']);expect(d.seen.slice(mark).map(x=>x.cmd)).not.toContain('login');expect(p.context().pages()).toHaveLength(1);
});

test('visit refresh preserves the last reading, manual retry updates it, logs are shareable only on demand',async({page:p,desktop:d})=>{
  const button=(name:string)=>p.getByRole('button',{name,exact:true}); const wait=Promise.withResolvers<unknown>();let reads=0;
  d.hooks.set('net_portal_usage',()=>++reads===1?{value:'12.345',unit:'GB'}:reads===2?wait.promise:{value:'17.25',unit:'GB'});
  await d.open(A);await go(p,'校园生活');await button('校园网').click();await expect(p.getByText('12.345 GB',{exact:true})).toBeVisible();expect(reads).toBe(1);
  await go(p,'设置');await go(p,'校园生活');await button('校园网').click();await expect(p.getByText(/刷新中，显示上次成功结果/)).toBeVisible();await expect(p.getByText('12.345 GB',{exact:true})).toBeVisible();expect(reads).toBe(2);
  wait.reject('life:summary-network:connect');await expect(p.getByText(/刷新失败，保留上次成功结果/)).toBeVisible();await expect(p.getByText('12.345 GB',{exact:true})).toBeVisible();await button('手动刷新').click();await expect(p.getByText('17.25 GB',{exact:true})).toBeVisible();expect(reads).toBe(3);
  await go(p,'设置');const log=p.getByRole('region',{name:'脱敏诊断日志'}), preview=log.getByRole('textbox');const report=await preview.inputValue();expect(report).toContain('summary-network');expect(report).not.toContain(A);expect(report).not.toContain('17.25');expect(report).not.toContain('12.345');expect(d.savedReport).toBe('');await log.getByRole('button',{name:'另存为 .txt'}).click();await expect(log.getByRole('status')).toContainText('已保存');expect(d.savedReport).toBe(report);
  await signOut(p);await expect(p.getByRole('textbox',{name:/导出文本预览/})).not.toHaveValue(/summary-network/);
});
test('plaintext dorm read never runs on entry, retry or revisit; requires fresh informed click',async({page:p,desktop:d})=>{
  const b=(name:string)=>p.getByRole('button',{name,exact:true});d.hooks.set('electricity',()=>{throw 'life:dorm-power:request'});d.hooks.set('electricity_http_once',()=> '42.5度');
  await d.open(A);await go(p,'校园生活');await b('宿舍水电').click();await expect(p.getByRole('alert')).toContainText('dorm-power');const count=()=>d.seen.filter(x=>x.op==='electricity_http_once').length;
  expect(count()).toBe(0);await p.getByText('备用方式：单次 HTTP 电量查询',{exact:true}).click();await expect(p.getByText(/明文 HTTP 发送本人的园区/)).toBeVisible();expect(count()).toBe(0);await b('我接受上述风险，仅本次用 HTTP 查询').click();await expect(p.getByText(/HTTP 兼容结果.*42.5度/)).toBeVisible();expect(count()).toBe(1);expect(d.seen.find(x=>x.op==='electricity_http_once')?.args).toEqual({confirmed:true});await b('重试本次查询').click();await expect(p.getByRole('alert')).toContainText('dorm-power');expect(count()).toBe(1);await b('校园卡').click();await b('宿舍水电').click();await expect(p.getByRole('alert')).toContainText('dorm-power');expect(count()).toBe(1);
});
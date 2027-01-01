import { test as base, expect, type Page, type TestInfo } from '@playwright/test';

// Synthetic identifiers only. No campus HTTP client, mock React component or production fallback.
const A = 'fixture-alpha', B = 'fixture-bravo', PASSWORD = 'OFFLINE-ONLY-password', SMS = '413829';
const DATE = '2026-12-07', CLOCK = `${DATE}T07:40:00+08:00`;
const LONG = '离线甲 · 通信系统设计与跨学科工程实践专题课程', SECOND = '离线甲 · 冲突课程';
const ROOM = '测试楼 101', LOCAL = '仅甲可见的离线待办', OLD = '甲的延迟考试结果';
const EXPIRED = 'auth-expired: 学校统一认证票据已失效，请重新登录。';
const RESTRICTED = 'restricted: 大物实验平台使用独立认证，本版不接收实验平台口令，请到学校官方实验平台人工查看。';
const PRIVACY_POLICY = '2026-12-20';
type Args = Record<string, unknown>;
type Hook = (args: Args, owner: string) => unknown | Promise<unknown>;
const HTTP_QUERIES: Record<string, Args> = {
  net_usage: {}, net_month_detail: {year:2026,month:12},
  net_day_detail: {year:2026,month:12,day:7}, net_orders: {year:2026},
  net_overdue: {}, net_lock: {}, electricity_compatible: {},
};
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
    case 'grades':case 'exams':case 'get_exam_schedule':return [];
    case 'net_month_detail':case 'net_day_detail': return {total:1024 ** 2,download:768,upload:256 * 1024,items:[{app:op==='net_month_detail'?'离线月度应用':'离线日度应用',total:1024,download:768,upload:256,percentage:1}]};
    case 'net_orders': return [{time:'2026-12',should_pay:0,total_usage_bytes:1073741824}];
    case 'net_overdue': return 3.75; case 'net_lock': return 'Unlocked';
    case 'electricity': return '31.25度'; case 'electricity_compatible': return {value:'42.5度',transport:'http'};
    case 'net_usage': return {total_usage:'6GB',upload_usage:'1GB',download_usage:'5GB',base_package_surplus:14};
    case 'card_balance':return {id:'test',balance:0,source:'pt'};case 'net_portal_usage':return {value:'0',unit:'GB'};case 'email_portal_unread':return null;
    case 'get_lab_schedule': throw RESTRICTED; // restricted at the real adapter; do not invent accessible lab records
    default: throw new Error(`Missing query fixture: ${op}`);
  }
}
class Desktop {
  owner = ''; pending = ''; requireSMS = false;
  autoRelogin = false; autoReloginRetention = 'until_logout'; startupAuth: {state:string;account:string;message?:string;autoRelogin?:boolean;autoReloginRetention?:string} | null = null;
  resumeAuth: {state:string;account:string;message?:string;autoRelogin?:boolean;autoReloginRetention?:string} | null = null;
  private netHttpAllowed = false;
  offlinePreview = false;
  pluginInstalled = false;
  pluginReadGranted = false;
  seen: {cmd: string; op?: string; args?: Args; owner: string; remember?: boolean}[] = [];
  savedReport='';
  update: {version: string; canInstall: boolean} | null = null;
  checkUpdateError = '';
  openedRelease = '';
  downloadUpdate?: (send: (message: Args) => Promise<void>) => Promise<void>;
  private snapshots = new Map<string, Map<string, {key: string; time: number; value: unknown}>>();
  hooks = new Map<string, Hook>();
  unexpected: string[] = [];
  constructor(readonly page: Page) {}
  private async invoke(cmd: string, data: Args) {
    const op = String(data.op), args = data.args as Args;
    this.seen.push({cmd, owner:this.owner, ...(cmd === 'query' && {op,args}), ...(cmd === 'login' && {remember:data.remember === true})});
    const auth = {state:'authenticated',account:this.owner,autoRelogin:this.autoRelogin,autoReloginRetention:this.autoReloginRetention};
    switch (cmd) {
      case 'check_for_update':
        if (Object.keys(data).length) throw new Error('Update checks must have no payload');
        if (this.checkUpdateError) throw this.checkUpdateError;
        return this.update;
      case 'open_reference':
        if (data.url !== 'https://github.com/CuminCom/WeiHuda_PC/releases/latest') throw new Error('Unexpected release URL');
        this.openedRelease = data.url;
        return null;
      case 'install_update': {
        const channelId = data.progress as number;
        if (!this.downloadUpdate || data.version !== this.update?.version || typeof channelId !== 'number') {
          throw new Error('Unexpected update install');
        }
        let index = 0;
        const send = (value: Args) => this.page.evaluate(({id, value}) => {
          (window as Window & {desktopChannel:(id:number,value:Args)=>void}).desktopChannel(id, value);
        }, {id: channelId, value});
        try {await this.downloadUpdate(message => send({index: index++, message}));}
        finally {await send({index, end: true});}
        return null;
      }
      case 'save_diagnostics':this.savedReport=String(data.text);return true;
      case 'query_snapshot_read':
        if (!this.owner || Object.keys(data).length) throw new Error('Invalid fixture snapshot read');
        return [...(this.snapshots.get(this.owner)?.values() ?? [])];
      case 'query_snapshot_write': {
        const {key,time,value}=data;
        if (!this.owner || typeof key !== 'string' || typeof time !== 'number' || !Number.isFinite(time)) throw new Error('Invalid fixture snapshot write');
        const snapshots=this.snapshots.get(this.owner) ?? new Map();
        snapshots.set(key,{key,time,value}); this.snapshots.set(this.owner,snapshots);
        return null;
      }
      case 'clear_query_snapshots':
        if (data.expectedAccount === null && !this.owner) this.snapshots.clear();
        else if (this.owner && data.expectedAccount === this.owner) this.snapshots.delete(this.owner);
        else throw new Error('Invalid fixture snapshot clear');
        return null;
      case 'plugin_preview_read_only': return this.offlinePreview;
      case 'plugin_evaluation_preview_mode': return 'normal';
      case 'plugin_catalog': return [];
      case 'plugin_list_installed': return this.pluginInstalled ? [{id:'hnu-course-evaluation',name:'离线教学评价插件',version:'1.0.0',enabled:true,grantedPermissions:['ui',...(this.pluginReadGranted?['evaluation_read']:[])]}] : [];
      case 'plugin_runtime_context':
        if (data.pluginId !== 'hnu-course-evaluation' || !this.pluginInstalled) throw new Error('Unexpected plugin runtime context');
        return {pluginId:'hnu-course-evaluation',enabled:true,grantedPermissions:['ui',...(this.pluginReadGranted?['evaluation_read']:[])],wasmBase64:''};
      case 'plugin_capability': throw new Error('Unexpected plugin capability invocation in permission entry regression');
      case 'auth_status':
        if (!this.startupAuth) return this.owner ? auth : {state:'guest',account:'',autoRelogin:this.autoRelogin};
        this.owner = this.startupAuth.state === 'authenticated' ? this.startupAuth.account : '';
        this.pending = this.startupAuth.state === 'sms' ? this.startupAuth.account : '';
        return this.startupAuth;
      case 'enable_auto_relogin':
        if (!this.owner || data.password !== PASSWORD || !['until_logout','days_30','days_90'].includes(String(data.retention)) || data.privacyPolicyVersion !== PRIVACY_POLICY) throw new Error('Unexpected credential settings payload');
        this.autoRelogin = true; this.autoReloginRetention = String(data.retention); return {...auth,autoRelogin:true,autoReloginRetention:this.autoReloginRetention};
      case 'set_auto_relogin_retention':
        if (!this.owner || !['until_logout','days_30','days_90'].includes(String(data.retention)) || data.privacyPolicyVersion !== PRIVACY_POLICY) throw new Error('Unexpected retention payload');
        this.autoReloginRetention = String(data.retention); return {...auth,autoRelogin:true,autoReloginRetention:this.autoReloginRetention};
      case 'disable_auto_relogin':
        if (Object.keys(data).length) throw new Error('Credential removal IPC must have no payload');
        this.autoRelogin = false; return {...auth,autoRelogin:false};
      case 'resume_login':
        if (!this.autoRelogin) return {state:'guest',account:'',message:'自动登录未开启。'};
        if (Object.keys(data).length) throw new Error('Recovery IPC must have no payload');
        if (this.resumeAuth) {
          const next = this.resumeAuth;
          this.owner = next.state === 'authenticated' ? next.account : '';
          this.pending = next.state === 'sms' ? next.account : '';
          this.autoRelogin = next.autoRelogin === true;
          return next;
        }
        return {...auth,autoRelogin:true};
      case 'clear_session': this.owner=this.pending=''; this.netHttpAllowed=false; return {state:'guest',account:'',autoRelogin:this.autoRelogin};
      case 'login': {
        if (![A,B].includes(String(data.account)) || data.password !== PASSWORD) throw '学号或密码不正确。';
        if (this.requireSMS) {this.pending = String(data.account); return {state:'sms',account:this.pending,message:'验证码已发送至学校绑定手机。'};}
        this.netHttpAllowed = false;
        this.owner = String(data.account); return {...auth,account:this.owner};
      }
      case 'verify':
        if (!this.pending || data.code !== SMS) throw '验证码不正确，请重新输入。';
        this.netHttpAllowed = false;
        this.owner = this.pending; this.pending = ''; return {...auth,account:this.owner};
      case 'logout': this.netHttpAllowed = false; this.owner = this.pending = ''; this.autoRelogin=false; return null;
      case 'query': {
        if (!this.owner && (op === 'net_http_status' || op === 'net_http_disable')) return false;
        if (!this.owner) throw new Error('Unexpected query without authenticated fixture');
        if (op === 'net_http_status') return this.netHttpAllowed;
        const hook = this.hooks.get(op);
        if (op === 'net_http_enable') {
          if (args?.confirmed !== true) throw new Error('Missing explicit consent');
          const allowed = hook ? await hook(args,this.owner) : true;
          this.netHttpAllowed = allowed === true;
          return this.netHttpAllowed;
        }
        if (op === 'net_http_disable') {
          this.netHttpAllowed = false;
          return false;
        }
        if ((Object.hasOwn(HTTP_QUERIES,op) || op==='gym_grade_compatible') && !this.netHttpAllowed) {
          throw new Error(`Unexpected HTTP query while disabled: ${op}`);
        }
        return hook ? hook(args,this.owner) : queryData(op,args,this.owner);
      }
      default: throw new Error(`Unexpected command: ${cmd}`);
    }
  }
  delivered(op:string) {
    return this.page.evaluate(key=>(window as Window & {desktopReplyCounts: Record<string,number>}).desktopReplyCounts[key] ?? 0, op);
  }
  async restart() {
    this.netHttpAllowed = false;
    await this.page.reload();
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
      const callbacks = new Map<number, (value: Args) => void>();
      let nextCallback = 0;
      Object.defineProperty(window, 'desktopChannel', {value: (id: number, value: Args) => callbacks.get(id)?.(value)});
      Object.defineProperty(window, '__TAURI_INTERNALS__', {value:{
        transformCallback(callback: (value: Args) => void) {
          const id = ++nextCallback;
          callbacks.set(id, callback);
          return id;
        },
        unregisterCallback(id: number) {callbacks.delete(id);},
        invoke:async (cmd:string,args:Args = {}) => {
        if (cmd === 'install_update') {
          const channel = args.progress as { toJSON: () => string };
          args = {...args, progress: Number(channel.toJSON().replace('__CHANNEL__:', ''))};
        }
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
  await dialog.getByLabel('学校账号（学号）',{exact:true}).fill(name);
  await dialog.getByLabel('统一认证密码',{exact:true}).fill(password);
  await dialog.getByRole('button',{name:'登录',exact:true}).click();
}
const account = (p:Page, name:string) => p.getByRole('button',{name:`管理账号 ${name}`,exact:true});
async function openSettings(p:Page) {
  await p.locator('.wh-account').click();
  await expect(p.getByRole('heading',{name:'设置',level:1})).toBeVisible();
}
async function signOut(p:Page) {
  await openSettings(p); await p.getByRole('button',{name:'退出登录',exact:true}).click();
  await expect(p.getByText('已退出登录，并清除保存的会话与自动登录密码。',{exact:true})).toBeVisible();
}
const serviceButton = (p:Page, name:string) => p.getByRole('button',{name,exact:true});
const httpSwitch = (p:Page) => p.getByRole('switch',{name:'允许通过 HTTP 查询',exact:true});
const resultFor = (p:Page, name:string) => p.getByRole('region',{name:`${name}查询结果`,exact:true});
const httpCalls = (d:Desktop, from=0) => d.seen.slice(from).filter(x=>x.op && Object.hasOwn(HTTP_QUERIES,x.op));
async function expectConsentOnly(d:Desktop, from:number, owner:string) {
  await expect.poll(()=>d.seen.slice(from).filter(x=>x.op==='net_http_enable')).toEqual([
    {cmd:'query',op:'net_http_enable',args:{confirmed:true},owner},
  ]);
  await expect.poll(()=>httpCalls(d,from)).toHaveLength(0);
}
async function enterCampus(p:Page) {
  await go(p,'校园生活');
  await serviceButton(p,'校园网').click();
}
async function settleReplies(p:Page) {
  await p.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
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

async function expectPageHeader(p: Page, title: string, eyebrow: string) {
  const label = p.locator('.wh-page-head .wh-eyebrow');
  await expect(label).toBeVisible();
  await expect(label).toHaveText(eyebrow);
  await expect(p.locator('.wh-topbar .wh-crumb')).toHaveText(new RegExp(`^校园工作台\\s*/\\s*${title}$`));
  await expect(p.getByRole('heading',{name:title,level:1})).toBeVisible();
}

test('guest navigation, shortcuts and keyboard', async ({page:p,desktop:d}, info) => {
  await d.open();
  const {viewport,deviceScaleFactor} = info.project.use;
  expect(await p.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([viewport!.width,viewport!.height,deviceScaleFactor]);
  await expect(p.getByRole('heading',{name:'你好，湖大人。'})).toBeInViewport();
  await expectPageHeader(p,'今日总览','DAILY OVERVIEW');
  await expect(p.getByText('从这里开始，安排你的校园一天。',{exact:true})).toBeVisible();
  await expect(p.getByText('仅本人可见',{exact:true})).toHaveCount(0);
  await capture(p,info,'guest');
  await p.keyboard.press('Tab'); await expect(p.getByRole('link',{name:'跳到主要内容'})).toBeFocused();
  await p.keyboard.press('Enter'); await expect(p.getByRole('heading',{level:1})).toBeFocused();
  // The next tab from the section heading reaches the guest hero login, without a mouse.
  await p.keyboard.press('Tab'); const trigger = p.getByRole('main').getByRole('button',{name:'登录学校账号'});
  await expect(trigger).toBeFocused(); await p.keyboard.press('Enter');
  const dialog = p.getByRole('dialog'); await expect(dialog.getByLabel('学校账号（学号）',{exact:true})).toBeFocused();
  await p.keyboard.press('Tab'); await expect(dialog.getByLabel('统一认证密码',{exact:true})).toBeFocused();
  await p.keyboard.press('Escape'); await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused();
  for (const [pageName, locked, eyebrow] of [['周课表','个人课表','WEEKLY PLANNER'],['学业中心','学业记录','ACADEMIC DESK'],['校园生活','生活服务','CAMPUS LIFE']]) {
    await p.getByRole('main').getByRole('button',{name:new RegExp(pageName)}).click();
    await expect(nav(p,pageName)).toHaveAttribute('aria-current','page');
    await expect(p.getByRole('heading',{name:`登录后查看${locked}`})).toBeVisible();
    await expectPageHeader(p,pageName,eyebrow);
    await go(p,'今日总览');
  }
  await expect(p.locator('.wh-account')).toHaveAttribute('aria-label','设置');
  for (const cmd of ['auth_status','check_for_update','plugin_list_installed']) {
    expect(d.seen.filter(x=>x.cmd===cmd), 'offline fixture command: ' + cmd).toHaveLength(1);
  }
  const catalogReads=d.seen.filter(x=>x.cmd==='plugin_catalog').length;
  await go(p,'插件中心');
  await expectPageHeader(p,'插件中心','PLUGIN DIRECTORY');
  await expect(p.getByText('暂无可安装插件',{exact:true})).toBeVisible();
  await expect(p.getByText('按需安装校园工具，查看每个插件需要的权限。',{exact:true})).toHaveCount(0);
  expect(d.seen.filter(x=>x.cmd==='plugin_catalog'), 'opening the plugin center reads the catalog').toHaveLength(catalogReads+1);
  expect(d.seen.filter(x=>x.cmd==='query'), 'guest startup must not query campus services').toHaveLength(0);
  await openSettings(p);
  await expectPageHeader(p,'设置','PREFERENCES');
});

test('installed evaluation plugin entry requires read permission and auto-opens after grant', async ({page:p,desktop:d}) => {
  d.pluginInstalled = true;
  await d.open(A);
  const runtimeCalls = () => d.seen.filter(x => x.cmd === 'plugin_runtime_context');
  const capabilityCalls = () => d.seen.filter(x => x.cmd === 'plugin_capability');

  await expect(p.getByRole('button',{name:'离线教学评价插件'})).toBeVisible();
  await p.getByRole('button',{name:'离线教学评价插件'}).click();
  await expectPageHeader(p,'离线教学评价插件','PLUGIN WORKSPACE');
  await expect(p.getByText('缺少评教读取权限',{exact:true})).toBeVisible();
  await expect(p.getByText(/尚未启动插件，也没有发起查询/)).toHaveCount(0);
  await expect(p.getByRole('button',{name:'前往插件中心授权'})).toBeVisible();
  expect(runtimeCalls()).toHaveLength(1);
  expect(capabilityCalls()).toHaveLength(0);

  d.pluginReadGranted = true;
  await p.getByRole('button',{name:'前往插件中心授权'}).click();
  await expect(p.getByRole('heading',{name:'插件中心'})).toBeVisible();
  await p.getByRole('button',{name:'离线教学评价插件'}).click();
  await expect.poll(()=>runtimeCalls().length).toBe(2);
  await expect(p.getByText('缺少评教读取权限',{exact:true})).toHaveCount(0);
  await expect(p.getByRole('button',{name:'启动插件',exact:true})).toHaveCount(0);
  await expect(p.getByText('插件尚未运行',{exact:true})).toHaveCount(0);
  expect(capabilityCalls()).toHaveLength(0);
});

test('startup update check offers signed in-app installation and the GitHub download', async ({page:p,desktop:d}, info) => {
  d.update = {version: '1.0.2', canInstall: true};
  const allowFailure = Promise.withResolvers<void>();
  const allowInstall = Promise.withResolvers<void>();
  let attempts = 0;
  d.downloadUpdate = async send => {
    await send({stage: 'downloading', percent: 37});
    if (++attempts === 1) {
      await allowFailure.promise;
      throw '下载失败，请稍后重试。';
    }
    await allowInstall.promise;
    await send({stage: 'verifying'});
    await send({stage: 'installing'});
  };
  await d.open();
  const notices=p.locator('[aria-label="更新通知"]');
  await expect(notices).toContainText('微湖大有新版');
  await expect(notices).toContainText('v1.0.2');
  expect(d.seen.filter(x => x.cmd === 'check_for_update')).toHaveLength(1);
  expect(d.seen.filter(x => x.cmd === 'install_update')).toHaveLength(0);
  await notices.getByRole('button',{name:'关闭：微湖大有新版'}).click();
  await expect(notices).toHaveCount(0);
  await openSettings(p);
  const updates = p.getByRole('region', {name: '软件更新'});
  const github = updates.getByRole('link', {name: 'GitHub 下载'});
  await github.click();
  await expect.poll(() => d.openedRelease).toBe('https://github.com/CuminCom/WeiHuda_PC/releases/latest');
  await expect(updates).toContainText('下载后将关闭程序并安装。');
  await capture(p, info, 'update-available');
  await updates.getByRole('button', {name: '下载并安装'}).click();
  await expect(updates.getByRole('progressbar')).toHaveAttribute('value', '37');
  await expect(updates.getByRole('button', {name: '检查更新'})).toBeDisabled();
  allowFailure.resolve();
  await expect(updates.getByRole('status')).toHaveText('安装未完成。');
  await expect(github).toBeVisible();
  await updates.getByRole('button', {name: '重试安装'}).click();
  await expect(updates.getByRole('progressbar')).toHaveAttribute('value', '37');
  allowInstall.resolve();
  await expect(updates.getByRole('status')).toHaveText('正在启动安装程序…');
  expect(d.seen.filter(x => x.cmd === 'install_update')).toHaveLength(2);
});

test('updates fall back to GitHub and a failed background check can be retried', async ({page:p,desktop:d}) => {
  d.checkUpdateError = '暂时无法检查更新。';
  await d.open(A);
  await expect(p.getByRole('heading', {name: '今日总览'})).toBeVisible();
  await openSettings(p);
  const updates = p.getByRole('region', {name: '软件更新'});
  await expect(updates.getByRole('status')).toHaveText('检查更新失败，请重试。');
  await expect(updates.getByRole('link', {name: 'GitHub 下载'})).toBeVisible();
  d.checkUpdateError = '';
  d.update = {version: '1.0.2', canInstall: false};
  await updates.getByRole('button', {name: '检查更新'}).click();
  await expect(updates.getByRole('status')).toHaveText('v1.0.2 可在 GitHub 下载。');
  await expect(updates.getByRole('button', {name: '下载并安装'})).toHaveCount(0);
  await expect(p.locator('[aria-label="更新通知"]')).toHaveCount(0);
  await expect(updates.getByRole('status')).toContainText('v1.0.2');
  expect(d.seen.filter(x => x.cmd === 'check_for_update')).toHaveLength(2);
  expect(d.seen.filter(x => x.cmd === 'install_update')).toHaveLength(0);
});

test('offline preview does not report an update check it never ran', async ({page:p,desktop:d}) => {
  d.offlinePreview = true;
  await d.open(); await openSettings(p);
  const updates = p.getByRole('region', {name: '软件更新'});
  await expect(updates).toContainText('离线预览不检查更新。');
  await expect(updates).not.toContainText('未发现新版。');
  expect(d.seen.some(x => x.cmd === 'check_for_update')).toBe(false);
});

test('plain browser cannot submit credentials to a school system', async ({page:p}) => {
  await p.goto('/'); await signIn(p,A);
  await expect(p.getByRole('alert')).toContainText('浏览器预览');
  await expect(p.getByLabel('统一认证密码',{exact:true})).toHaveValue('');
});

test('password and SMS errors, keyboard verification, cancel and logout', async ({page:p,desktop:d}, info) => {
  d.requireSMS = true; await d.open(); await signIn(p,A,'fixture-intentionally-wrong');
  const dialog = p.getByRole('dialog'); await expect(dialog.getByRole('alert')).toContainText('学号或密码不正确');
  await expect(dialog.getByLabel('统一认证密码',{exact:true})).toHaveValue('');
  await dialog.getByRole('checkbox').check(); await dialog.getByLabel('统一认证密码',{exact:true}).fill(PASSWORD);
  await p.keyboard.press('Enter'); const code = dialog.getByLabel('验证码',{exact:true});
  await expect(code).toBeFocused(); await capture(p,info,'sms');
  await code.fill('000000'); await p.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('验证码不正确'); await expect(code).toHaveValue('');
  await p.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  await expect.poll(()=>d.seen.filter(x=>x.cmd==='clear_session').length).toBe(1);
  expect(d.seen.some(x=>x.cmd==='query')).toBe(false);
  await signIn(p,A); await code.fill(SMS); await p.keyboard.press('Enter');
  await expect(account(p,A)).toBeVisible(); await expect(nextClass(p)).toContainText(LONG);
  expect(d.seen.filter(x=>x.cmd==='login').map(x=>x.remember)).toEqual([false,true,false]);
  await signOut(p); await expect(account(p,A)).toHaveCount(0);
  const stored = await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
  for (const secret of [PASSWORD,SMS]) expect(stored).not.toContain(secret);
});

test('auto re-login settings save only on demand and remove stored credentials',async({page:p,desktop:d})=>{
  await d.open(A); await openSettings(p);
  await p.getByRole('button',{name:'开启自动重新登录'}).click();
  const dlg=p.getByRole('dialog',{name:'开启自动重新登录'});
  await expect(dlg).toContainText('当前 Windows 用户的凭据管理器');
  await dlg.getByLabel('学校密码').fill(PASSWORD); await dlg.getByRole('checkbox').check(); await dlg.getByRole('button',{name:'确认并开启自动登录'}).click();
  await expect(p.getByRole('button',{name:'关闭并删除密码'})).toBeVisible();
  expect(d.seen.filter(x=>x.cmd==='enable_auto_relogin')).toHaveLength(1);
  expect(d.seen.some(x=>x.cmd==='login')).toBe(false);
  expect(JSON.stringify(await p.evaluate(()=>[localStorage,sessionStorage]))).not.toContain(PASSWORD);
  expect(JSON.stringify(d.seen.filter(x=>x.cmd==='query'))).not.toContain(PASSWORD);
  await expect(p.getByRole('textbox',{name:/日志预览/})).not.toHaveValue(new RegExp(PASSWORD));
  await p.getByRole('button',{name:'关闭并删除密码'}).click();
  await expect(p.getByRole('button',{name:'开启自动重新登录'})).toBeVisible();
  expect(d.seen.filter(x=>x.cmd==='disable_auto_relogin')).toHaveLength(1);
});

test('startup auth status can finish auto-login or surface SMS challenge',async({page:p,desktop:d})=>{
  d.owner=A; d.autoRelogin=true; d.startupAuth={state:'authenticated',account:A,autoRelogin:true};
  await d.open(A); await expect(account(p,A)).toBeVisible(); await openSettings(p);
  await expect(p.getByRole('button',{name:'关闭并删除密码'})).toBeVisible();
  expect(d.seen.filter(x=>x.cmd==='auth_status')).toHaveLength(1);
  expect(d.seen.filter(x=>x.cmd==='resume_login')).toHaveLength(0);

  d.startupAuth={state:'sms',account:A,message:'自动登录需要短信验证码。',autoRelogin:true}; await p.reload();
  await expect(p.getByRole('dialog',{name:'验证学校账号'})).toBeVisible();
  await expect(p.getByText('自动登录需要短信验证码。')).toBeVisible();
  await p.getByLabel('验证码',{exact:true}).fill(SMS); await p.getByRole('button',{name:'提交验证'}).click();
  await expect(account(p,A)).toBeVisible();
  expect(d.seen.filter(x=>x.cmd==='verify')).toHaveLength(1);
});

test('CAS expiry resumes once and reloads the account workspace',async({page:p,desktop:d})=>{
  d.autoRelogin=true;
  let reads=0;
  d.hooks.set('get_class_table', (args,owner) => {
    if (++reads === 1) throw EXPIRED;
    return queryData('get_class_table',args,owner);
  });
  d.resumeAuth={state:'authenticated',account:A,autoRelogin:true};
  await d.open(A);
  await expect(nextClass(p)).toContainText(LONG);
  await expect(p.getByText('已重新登录。')).toBeVisible();
  expect(d.seen.filter(x=>x.cmd==='resume_login')).toHaveLength(1);
  expect(d.seen.filter(x=>x.cmd==='logout')).toHaveLength(0);
});

test('CAS expiry can require SMS and cancel preserves the credential',async({page:p,desktop:d})=>{
  d.autoRelogin=true;
  d.resumeAuth={state:'sms',account:A,message:'自动登录需要短信验证码。',autoRelogin:true};
  d.hooks.set('get_class_table',()=>{throw EXPIRED;});
  await d.open(A);
  const dialog = p.getByRole('dialog',{name:'验证学校账号'});
  await expect(dialog).toContainText('自动登录需要短信验证码。');
  await dialog.getByRole('button',{name:'取消本次验证'}).click();
  await expect(p.getByText('已取消验证。')).toBeVisible();
  await openSettings(p);
  await expect(p.getByRole('button',{name:'关闭并删除密码'})).toBeVisible();
  expect(d.seen.filter(x=>x.cmd==='resume_login')).toHaveLength(1);
  expect(d.seen.filter(x=>x.cmd==='clear_session')).toHaveLength(1);
  expect(d.seen.filter(x=>x.cmd==='logout')).toHaveLength(0);
});

test('CAS expiry with persistent errors does not loop after recovery',async({page:p,desktop:d})=>{
  d.autoRelogin=true;
  d.resumeAuth={state:'authenticated',account:A,autoRelogin:true};
  d.hooks.set('get_class_table',()=>{throw EXPIRED;});
  await d.open(A);
  await expect(p.getByText('登录已过期，请重新登录。',{exact:true})).toBeVisible();
  await expect(account(p,A)).toHaveCount(0);
  expect(d.seen.filter(x=>x.cmd==='resume_login')).toHaveLength(1);
});

test('temporary recovery failure permits guest credential removal',async({page:p,desktop:d})=>{
  d.autoRelogin=true;
  d.resumeAuth={state:'guest',account:'',message:'校园网暂时不可用，请稍后再试。',autoRelogin:true};
  d.hooks.set('get_class_table',()=>{throw EXPIRED;});
  await d.open(A);
  await expect(p.getByText('校园网暂时不可用，请稍后再试。')).toBeVisible();
  await openSettings(p);
  await p.getByRole('button',{name:'关闭并删除密码'}).click();
  await expect(p.getByRole('region',{name:'自动重新登录'})).toContainText('已关闭');
  expect(d.seen.filter(x=>x.cmd==='logout')).toHaveLength(0);
  expect(d.seen.filter(x=>x.cmd==='resume_login')).toHaveLength(1);
});

test('rejected saved password prompts manual login without a second attempt',async({page:p,desktop:d})=>{
  d.autoRelogin=true;
  d.resumeAuth={state:'guest',account:'',message:'保存的密码已失效，请手动登录。',autoRelogin:false};
  let reads=0;
  d.hooks.set('get_class_table',(args,owner)=>{if (++reads===1) throw EXPIRED; return queryData('get_class_table',args,owner);});
  await d.open(A);
  await expect(p.getByText('保存的密码已失效，请手动登录。')).toBeVisible();
  await signIn(p,A);
  await expect(nextClass(p)).toContainText(LONG);
  await openSettings(p);
  await expect(p.getByRole('button',{name:'开启自动重新登录'})).toBeVisible();
  expect(d.seen.filter(x=>x.cmd==='resume_login')).toHaveLength(1);
});

test('explicit logout clears the auto-login opt-in across restart',async({page:p,desktop:d})=>{
  d.autoRelogin=true;
  await d.open(A);
  await expect(account(p,A)).toBeVisible();
  await signOut(p);
  expect(d.autoRelogin).toBe(false);
  await d.restart();
  await expect(p.getByRole('main').getByRole('button',{name:'登录学校账号',exact:true})).toBeEnabled();
  await openSettings(p);
  await expect(p.getByRole('region',{name:'自动重新登录'})).toContainText('已关闭');
  expect(d.seen.filter(x=>x.cmd==='logout')).toHaveLength(1);
  expect(d.seen.filter(x=>x.cmd==='resume_login')).toHaveLength(0);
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
  for (const [title, name] of [
    ['2026–2027 · 秋季学期', '刷新校历'], ['第 15 周', '刷新本科课表'], ['无课表课程', '刷新无课表课程'],
  ]) {
    const refresh = panel(p,title).locator('.pl-panel-head').getByRole('button',{name,exact:true});
    await expect(refresh).toBeEnabled();
    await expect(refresh).toHaveClass('pl-refresh');
  }
  await expect(panel(p,'2026–2027 · 秋季学期').locator('.pl-panel-head').getByRole('button',{name:'回到本周'})).toBeVisible();
  const sourceDetails = p.locator('details.pl-sources');
  const sourceSummary = sourceDetails.getByText('校历、节次与数据来源',{exact:true});
  const sourceRefresh = sourceDetails.getByRole('button',{name:'刷新官方校历来源',exact:true});
  await expect(sourceRefresh).toBeHidden();
  await sourceSummary.click();
  await expect(sourceRefresh).toBeEnabled();
  await expect(sourceRefresh).toHaveClass('pl-refresh');
  await expect(sourceDetails.getByRole('link',{name:/湖南大学教学周历/})).toBeVisible();
  await expect(p.getByRole('main')).not.toContainText(/最近更新|上次成功/);
  await sourceSummary.click();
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
  await expect(p.getByText('暂无未排课课程',{exact:false})).toBeVisible();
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
  await openSettings(p); await p.getByRole('switch',{name:'明日安排'}).uncheck();
  await signOut(p); await signIn(p,B); await expect(account(p,B)).toBeVisible();
  await expect(p.getByRole('switch',{name:'明日安排'})).toBeChecked(); await go(p,'今日总览');
  await expect(panel(p,'本机日程')).toContainText('暂无日程。'); await expect(p.getByRole('main')).not.toContainText(LOCAL);
  await expect(panel(p,'近期考试')).toContainText('暂无已排定的考试');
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

test('HDJW gateway after SMS leaves the account signed in and allows a course retry', async ({page:p,desktop:d}) => {
  d.requireSMS = true;
  d.autoRelogin = true;
  d.hooks.set('get_class_table',()=>{throw 'life:hdjw-login:access-gateway';});
  await d.open(); await signIn(p,A);
  await p.getByLabel('验证码',{exact:true}).fill(SMS);
  await p.getByRole('button',{name:'提交验证'}).click();
  await expect(account(p,A)).toBeVisible();
  const today = panel(p,'今日安排');
  const note = today.getByRole('status');
  await expect(note).toContainText('教务系统要求通过学校 WebVPN 验证');
  await expect(note).toContainText('在浏览器中通过学校 WebVPN 查看教务');
  await expect(note).toContainText('浏览器会话不会同步给客户端');
  await expect(note).toContainText('life:hdjw-login:access-gateway');
  d.hooks.delete('get_class_table');
  await today.getByRole('button',{name:'重试课表',exact:true}).click();
  await expect(nextClass(p)).toContainText(LONG);
  await expect(today.getByText('life:hdjw-login:access-gateway',{exact:false})).toHaveCount(0);
  await expect(account(p,A)).toBeVisible();
  expect(d.seen.filter(x=>x.cmd==='verify')).toHaveLength(1);
  expect(d.seen.filter(x=>x.cmd==='query' && x.op==='get_class_table')).toHaveLength(2);
  expect(d.seen.filter(x=>['resume_login','clear_session','logout'].includes(x.cmd))).toHaveLength(0);
});

test('independent source failure, retry and unconfirmed versus empty week', async ({page:p,desktop:d}, info) => {
  d.hooks.set('get_exam_schedule',()=>{throw 'network: 无法连接学校服务，请检查校园网或学校 VPN 后重试。';});
  await d.open(A); const exams = panel(p,'近期考试');
  await expect(exams.getByRole('status')).toContainText(/网络不可达|无法连接/);
  await expect(exams).not.toContainText('暂无已排定的考试');
  await expect(nextClass(p)).toContainText(ROOM); await expect(panel(p,'本机日程')).toContainText('暂无日程。');
  await exams.evaluate(e=>e.scrollIntoView({block:'center'})); await capture(p,info,'partial-error');
  d.hooks.set('get_exam_schedule',()=>{throw 'upstream-unavailable: 学校服务暂不可用或返回的数据无法解析，请稍后重试。';});
  await exams.getByRole('button',{name:'重试考试'}).click();
  await expect(exams.getByRole('status')).toContainText('学校服务暂不可用');
  await expect(exams.getByRole('status')).not.toContainText('返回的数据或日期无效');
  d.hooks.delete('get_exam_schedule'); await exams.getByRole('button',{name:'重试考试'}).click();
  await expect(exams).toContainText('暂无已排定的考试'); await expect(exams.getByRole('button',{name:'重试考试'})).toHaveCount(0);
  d.hooks.set('get_class_table',()=>{throw 'life:hdjw-read:format';});
  await go(p,'周课表'); const grid = p.getByRole('region',{name:/七天课表/});
  const weekCard = panel(p,'第 15 周');
  const note = weekCard.getByRole('status');
  await expect(note).toContainText('life:hdjw-read:format');
  await expect(note).toContainText('显示上次结果');
  await expect(note).not.toContainText('北京时间');
  await expect(grid.getByRole('button',{name:new RegExp(LONG)})).toBeVisible();
  await expect(grid).not.toContainText('无已排课程');
  d.hooks.set('get_class_table',()=>null);
  await weekCard.getByRole('button',{name:'重试本科课表',exact:true}).press('Enter');
  await expect(note).toContainText('返回的数据或日期无效。');
  await expect(grid.getByRole('button',{name:new RegExp(LONG)})).toBeVisible();
  d.hooks.set('get_class_table',()=>[]);
  await weekCard.locator('.pl-panel-head').getByRole('button',{name:'重试本科课表',exact:true}).press('Enter');
  await expect(grid.getByText('无已排课程',{exact:true})).toHaveCount(7);
  await expect(weekCard.getByRole('button',{name:'刷新本科课表',exact:true})).toBeFocused();
  await expect(note).toHaveCount(0);
});

async function openGrades(p:Page,d:Desktop) {
  const grade = {course_id:'E-01',credit:2,course_type1:'必修',course_type2:'专业核心',gpa:3.5,score:88,grade_tag:null,grade_type:'主修',jx0404id:'grade-fixture-01'};
  d.hooks.set('grades',()=>[{...grade,course_name:'离线成绩甲'},{...grade,course_id:'E-02',course_name:'离线成绩乙',jx0404id:null}]);
  d.hooks.set('grade_detail',()=>[{name:'期末分项',score:'88',percentage:'100%'}]);
  await d.open(A); await go(p,'学业中心'); await p.getByLabel('学年起始年',{exact:true}).fill('2026');
  await p.getByRole('button',{name:/^(查询|刷新)$/}).click();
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
  d.hooks.set('net_orders',()=>[]);
  await d.open(A); await openSettings(p);
  const consentStart=d.seen.length;
  await httpSwitch(p).click(); await expectConsentOnly(d,consentStart,A);
  await enterCampus(p); await serviceButton(p,'网络账单').click();
  await expect.poll(()=>d.delivered('net_orders')).toBe(1);
  const results = resultFor(p,'网络账单');
  await expect(results).toContainText('0 条记录');
  expect(d.seen.filter(x=>x.op==='net_orders').map(x=>x.args)).toEqual([{year:2026}]);
  await expect(results.getByText('本次查询没有记录',{exact:false})).toBeVisible(); await expect(p.getByRole('alert')).toHaveCount(0);
  await results.evaluate(e=>e.scrollIntoView({block:'center'})); await capture(p,info,'empty-bill');
  d.hooks.set('net_orders',()=>{throw 'upstream-unavailable: 学校服务暂不可用或返回的数据无法解析，请稍后重试。';});
  await p.getByRole('button',{name:'刷新',exact:true}).click(); await expect(p.getByRole('alert')).toContainText('学校服务暂不可用'); await expect(results).toContainText('0 条记录');await expect(p.getByText(/刷新失败 · 显示上次结果/)).toBeVisible();
  d.hooks.set('net_orders',()=>{throw 'service-expired: 本项服务的票据已失效，请单独重试此项查询。';});
  await p.getByRole('button',{name:'重试',exact:true}).click(); await expect(p.getByRole('alert')).toContainText('本项服务会话已失效'); await expect(account(p,A)).toBeVisible();
  d.hooks.set('net_orders',()=>{throw EXPIRED;}); await p.getByRole('button',{name:'重试',exact:true}).click();
  await expect(p.getByText('登录已过期，请重新登录。',{exact:true})).toBeVisible(); await expect(p.getByRole('heading',{name:'登录后查看生活服务'})).toBeVisible();
  await expect(account(p,A)).toHaveCount(0); await expect(results).toHaveCount(0);
  expect(d.seen.filter(x=>x.cmd==='clear_session')).toHaveLength(1);
});

test('academic query dates: automatic academic lookups wait until their required options are ready',async({page:p,desktop:d})=>{
  await d.open(A); await openSettings(p);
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
  await d.open(A); await openSettings(p); d.hooks.set('get_term_info',()=>{throw 'network: 校园网不可达';});d.hooks.set('grades',()=>[]);
  await go(p,'学业中心'); const year=p.getByLabel('学年起始年',{exact:true}),term=p.getByRole('combobox',{name:'学期',exact:true});
  await expect(p.getByText('暂时无法读取学校校历，请手动选择学年和学期。')).toBeVisible();await expect(year).toHaveValue('');await expect(term).toHaveValue('');
  await year.fill('2024');await term.selectOption('2');await p.getByRole('button',{name:/^(查询|刷新)$/}).click();await expect.poll(()=>d.seen.findLast(x=>x.op==='grades')?.args).toEqual({xn:2024,xq:2});
  const request=Promise.withResolvers<unknown>(); d.hooks.set('get_term_info',()=>request.promise);
  await p.getByRole('button',{name:'考试与教室',exact:true}).click();await expect(p.getByText('正在读取校历…',{exact:true})).toBeVisible();await term.selectOption('3');
  request.resolve({year:'2026-2027',term:'WinterVacation',week:0,start_date:`${DATE}T00:00:00`,end_date:`${DATE}T23:59:59`});
  await expect(year).toHaveValue('2026');await expect(term).toHaveValue('3');
  await p.getByRole('button',{name:'空教室',exact:true}).click();await expect(term).toHaveValue('1');await expect(year).toHaveValue('2026');
});

test('campus usage and unread count reuse the signed-in desktop session without opening a browser',async({page:p,desktop:d})=>{
  d.hooks.set('net_portal_usage',()=>({value:'8.50',unit:'GB'}));d.hooks.set('email_portal_unread',()=>0);
  await d.open(A);await go(p,'校园生活');await expect(p.getByRole('region',{name:'校园卡余额查询结果'})).toBeVisible();const button=(name:string)=>p.getByRole('button',{name,exact:true});const mark=d.seen.length;
  await button('校园网').click();await expect(p.getByRole('heading',{name:'已用流量（门户）',exact:true})).toBeVisible();await expect(p.getByText('8.50 GB',{exact:true})).toBeVisible();
  await expect(button('本次登录允许 HTTP 查询')).toHaveCount(0);
  await button('校园邮箱').click();await expect(p.getByText('0 封',{exact:true})).toBeVisible();await expect(account(p,A)).toBeVisible();
  await expect(p.getByRole('navigation',{name:'校园邮箱查询项目'}).getByRole('button')).toHaveText(['未读邮件数（门户）']);
  const queries=d.seen.slice(mark).filter(x=>x.cmd==='query');
  expect(queries.map(x=>[x.op,x.args])).toEqual([['net_portal_usage',{}],['email_portal_unread',{}]]);
  expect(httpCalls(d)).toHaveLength(0);
  expect(d.seen.slice(mark).map(x=>x.cmd)).not.toContain('login');expect(p.context().pages()).toHaveLength(1);
});

test('older profiles keep HTTP off and portal usage and dorm HTTPS still work',async({page:p,desktop:d})=>{
  await p.addInitScript(owner=>{
    localStorage.setItem(`weihuda.desktop:profile:v1:${encodeURIComponent(owner)}`,
      JSON.stringify({prefs:{tomorrow:false,exams:true,labs:true},events:[]}));
  },A);
  d.hooks.set('net_portal_usage',()=>({value:'8.50',unit:'GB'}));
  await d.open(A); await openSettings(p);
  await expect(httpSwitch(p)).not.toBeChecked();
  await expect(p.getByRole('switch',{name:'明日安排',exact:true})).not.toBeChecked();
  await enterCampus(p);
  await expect(resultFor(p,'已用流量（门户）')).toContainText('8.50 GB');
  for (const name of ['按月用量','按日用量','网络账单','网络欠费','网络锁定状态']) {
    await serviceButton(p,name).click();
    await expect(p.getByText(/此项查询需要 HTTP/).first()).toBeVisible();
    await expect(resultFor(p,name)).toHaveCount(0);
    await expect(serviceButton(p,'本次登录允许 HTTP 查询')).toHaveCount(0);
  }
  await serviceButton(p,'宿舍电量').click();
  await expect(resultFor(p,'宿舍剩余电量')).toContainText('31.25度');
  await serviceButton(p,'刷新').click();
  await expect.poll(()=>d.delivered('electricity')).toBe(2);
  await expect(p.getByText(/单次 HTTP 电量查询/)).toHaveCount(0);
  expect(d.seen.filter(x=>x.op==='electricity').map(x=>x.args)).toEqual([{},{}]);
  expect(d.seen.filter(x=>x.op==='net_http_enable')).toHaveLength(0);
  expect(httpCalls(d)).toHaveLength(0);
});

test('HTTP waits for native approval and queries only the services the user opens',async({page:p,desktop:d})=>{
  const approval = Promise.withResolvers<boolean>();
  d.hooks.set('net_http_enable',()=>approval.promise);
  await d.open(A); await openSettings(p);
  const start = d.seen.length;
  await httpSwitch(p).click();
  await expect.poll(()=>d.seen.slice(start).filter(x=>x.op==='net_http_enable')).toEqual([
    {cmd:'query',op:'net_http_enable',args:{confirmed:true},owner:A},
  ]);
  await settleReplies(p);
  expect(httpCalls(d)).toHaveLength(0);
  approval.resolve(true);
  await expect(httpSwitch(p)).toBeChecked();
  await expectConsentOnly(d,start,A);
  await enterCampus(p);
  await expect(resultFor(p,'本月套餐')).toContainText('6GB');
  expect(d.seen.filter(x=>x.op==='net_usage').map(x=>x.args)).toEqual([{}]);
  for (const [name,op,reading] of [
    ['按月用量','net_month_detail','离线月度应用'],['按日用量','net_day_detail','离线日度应用'],['网络账单','net_orders','2026-12'],
    ['网络欠费','net_overdue','3.75'],['网络锁定状态','net_lock','未锁定'],
  ]) {
    const before=d.seen.length;
    await serviceButton(p,name).click();
    await expect(resultFor(p,name)).toContainText(reading);
    expect(d.seen.slice(before).filter(x=>x.op).map(x=>x.op)).toEqual([op]);
  }
  const dormStart=d.seen.length;
  await serviceButton(p,'宿舍电量').click();
  await expect(resultFor(p,'宿舍剩余电量')).toContainText('42.5度');
  expect(d.seen.slice(dormStart).filter(x=>x.op).map(x=>x.op)).toEqual(['electricity_compatible']);
  await settleReplies(p);
  expect(httpCalls(d)).toHaveLength(Object.keys(HTTP_QUERIES).length);
  expect(d.seen.filter(x=>x.op==='electricity')).toHaveLength(0);
  d.hooks.set('electricity_compatible',()=>({value:'43.5度',transport:'https'}));
  await serviceButton(p,'刷新').click();
  await expect(resultFor(p,'宿舍剩余电量')).toContainText('43.5度');
  expect(d.seen.filter(x=>x.op==='electricity_compatible').map(x=>x.args)).toEqual([{},{}]);

  d.hooks.set('net_day_detail',()=>({total:512 * 1024,download:384,upload:128 * 1024,items:[{
    app:'离线日度刷新应用',total:512,download:384,upload:128,percentage:1,
  }]}));
  await enterCampus(p);
  await serviceButton(p,'按日用量').click();
  await expect(resultFor(p,'按日用量')).toContainText('离线日度刷新应用');
  expect(d.seen.filter(x=>x.op==='net_day_detail').map(x=>x.args)).toEqual([
    HTTP_QUERIES.net_day_detail,HTTP_QUERIES.net_day_detail,
  ]);
});

test('fitness uses the settings permission and displays interactive weighted scores',async({page:p,desktop:d},info)=>{
  const approval=Promise.withResolvers<boolean>();
  const item=(base_score:number)=>({base_score,bonus_score:0,score:base_score,grade:'合成数据',rank:'模拟等级',color:'Green'});
  const report={score:64.4,grade:'及格',transport:'http',
    report_status:'正常',report_desc:'离线测试报告',report_type:'正常',
    eye:{eyesight_left:'4.9',eyesight_right:'5.0'},
    bmi:item(96),vc:item(80),short_run:item(50),sit_and_reach:item(40),jump:item(70),pull_and_sit:item(40),run:item(65)};
  d.hooks.set('net_http_enable',()=>approval.promise);
  d.hooks.set('gym_grade',()=>{throw 'gym-http-required';});
  d.hooks.set('gym_grade_compatible',()=>report);
  await d.open(A); await openSettings(p);
  const start=d.seen.length;
  await httpSwitch(p).click();
  await go(p,'学业中心'); await serviceButton(p,'体育测试').click();
  await expect(p.getByText('正在应用 HTTP 查询设置…',{exact:true})).toBeVisible();
  expect(d.seen.filter(x=>x.op?.startsWith('gym_grade'))).toHaveLength(0);
  approval.resolve(true);
  await expectConsentOnly(d,start,A);
  const result=resultFor(p,'体测成绩');
  const bar=result.getByRole('region',{name:'体测加权得分构成'});
  await expect(bar).toBeVisible();
  await expect(result.getByText('通过明文 HTTP 读取。',{exact:true})).toBeVisible();
  await expect(serviceButton(p,'本次使用 HTTP 查询')).toHaveCount(0);
  expect(d.seen.filter(x=>x.op?.startsWith('gym_grade')).map(x=>[x.op,x.args])).toEqual([['gym_grade_compatible',{xn:2026}]]);
  await expect(bar.getByText('64.4',{exact:true})).toBeVisible();
  await expect(bar.locator('.sv-fit-segment')).toHaveCount(7);

  const main=p.getByRole('main');
  const sidebar=p.getByRole('complementary');
  const table=result.getByRole('table',{name:'体测成绩',exact:true});
  const lastItem=table.getByRole('row').last().getByRole('cell',{name:'视力',exact:true});
  await expect(table).toBeVisible();
  await expect(lastItem).not.toBeInViewport();
  const sidebarEdges=()=>sidebar.evaluate(e=>{
    const {top,bottom}=e.getBoundingClientRect();
    return {top,bottom};
  });
  const initialSidebar=await sidebarEdges();
  const mainBounds=(await main.boundingBox())!;
  await p.mouse.move(mainBounds.x+mainBounds.width-24,mainBounds.y+mainBounds.height/2);
  await p.mouse.wheel(0,mainBounds.height*4);
  await expect.poll(()=>main.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
  await expect.poll(()=>main.evaluate(e=>Math.abs(e.scrollHeight-e.clientHeight-e.scrollTop))).toBeLessThan(2);
  await expect(lastItem).toBeInViewport({ratio:1});

  await p.mouse.wheel(0,mainBounds.height);
  await settleReplies(p);
  expect(await p.evaluate(()=>{
    const root=document.scrollingElement!;
    return {documentY:root.scrollTop,windowY:window.scrollY,outerOverflow:root.scrollHeight-root.clientHeight};
  })).toEqual({documentY:0,windowY:0,outerOverflow:0});
  expect(await sidebarEdges()).toEqual(initialSidebar);
  await expect(lastItem).toBeInViewport({ratio:1});

  const bmi=bar.locator('.sv-fit-segment').first();
  await bmi.hover();
  await expect(bar.getByRole('tooltip')).toContainText('权重 15%');
  await expect(bar.getByRole('tooltip')).toContainText('加权得分 14.4 分');
  await layout(p);
  if (info.project.name==='1366x768-100pct') await bar.screenshot({path:info.outputPath('fitness-progress.png'),animations:'disabled'});
  await serviceButton(p,'详情：50 米跑').click();
  await expect(p.getByRole('dialog').getByText('系统标记',{exact:true})).toHaveCount(0);
  await p.keyboard.press('Escape');
  const late=Promise.withResolvers<unknown>();
  d.hooks.set('gym_grade_compatible',()=>late.promise);
  await serviceButton(p,'刷新').click();
  await expect.poll(()=>d.seen.filter(x=>x.op==='gym_grade_compatible').length).toBe(2);
  await openSettings(p); await httpSwitch(p).click();
  await expect(httpSwitch(p)).not.toBeChecked();
  await go(p,'学业中心'); await serviceButton(p,'体育测试').click();
  await expect(serviceButton(p,'本次使用 HTTP 查询')).toBeVisible();
  late.resolve(report);
  await expect.poll(()=>d.delivered('gym_grade_compatible')).toBe(2);
  await settleReplies(p);
  await expect(result).toHaveCount(0);
  expect(d.seen.filter(x=>x.op==='gym_grade').map(x=>x.args)).toEqual([{xn:2026}]);
});

test('turning off HTTP drops a late reply and restores dorm HTTPS',async({page:p,desktop:d})=>{
  const late=Promise.withResolvers<unknown>();
  d.hooks.set('electricity_compatible',()=>late.promise);
  await d.open(A); await openSettings(p);
  const enableStart=d.seen.length;
  await httpSwitch(p).click(); await expectConsentOnly(d,enableStart,A);
  await enterCampus(p); await serviceButton(p,'宿舍电量').click();
  const dorm=resultFor(p,'宿舍剩余电量');
  await expect.poll(()=>d.seen.filter(x=>x.op==='electricity_compatible').length).toBe(1);

  const off=d.seen.length;
  const previousDisableReplies=await d.delivered('net_http_disable');
  await openSettings(p); await httpSwitch(p).click();
  await expect.poll(()=>d.delivered('net_http_disable')).toBeGreaterThan(previousDisableReplies);
  expect(d.seen.slice(off).filter(x=>x.op==='net_http_disable')).toEqual([
    {cmd:'query',op:'net_http_disable',args:{},owner:A},
  ]);
  await expect(httpSwitch(p)).not.toBeChecked();
  await go(p,'校园生活'); await serviceButton(p,'宿舍电量').click();
  await expect(dorm).toContainText('31.25度');
  late.resolve({value:'99.75度',transport:'http'});
  await expect.poll(()=>d.delivered('electricity_compatible')).toBe(1);
  await settleReplies(p);
  await expect(dorm).toContainText('31.25度');
  await expect(p.getByRole('main')).not.toContainText('99.75度');

  const next=Promise.withResolvers<unknown>();
  d.hooks.set('electricity_compatible',()=>next.promise);
  const reenableStart=d.seen.length;
  await openSettings(p); await httpSwitch(p).click(); await expectConsentOnly(d,reenableStart,A);
  await go(p,'校园生活'); await serviceButton(p,'宿舍电量').click();
  await expect.poll(()=>d.seen.filter(x=>x.op==='electricity_compatible').length).toBe(2);
  next.resolve({value:'42.5度',transport:'http'});
  await expect(dorm).toContainText('42.5度');
});test('HTTP preference is account-specific and restores on sign-in and desktop restart',async({page:p,desktop:d})=>{
  await d.open(A); await openSettings(p);
  await expect(httpSwitch(p)).not.toBeChecked();
  await httpSwitch(p).click(); await expectConsentOnly(d,0,A);
  await signOut(p);

  const bravoStart = d.seen.length;
  await signIn(p,B); await expect(account(p,B)).toBeVisible();
  await openSettings(p); await expect(httpSwitch(p)).not.toBeChecked();
  await enterCampus(p); await serviceButton(p,'网络锁定状态').click();
  await expect(p.getByText(/此项查询需要 HTTP/).first()).toBeVisible();
  expect(d.seen.slice(bravoStart).filter(x=>x.op==='net_http_enable')).toHaveLength(0);
  expect(httpCalls(d,bravoStart)).toHaveLength(0);
  await signOut(p);

  const signInStart = d.seen.length;
  await signIn(p,A); await expect(account(p,A)).toBeVisible();
  await openSettings(p); await expect(httpSwitch(p)).toBeChecked();
  await expectConsentOnly(d,signInStart,A);
  expect(d.seen.slice(signInStart).filter(x=>x.op==='net_http_enable')).toEqual([
    {cmd:'query',op:'net_http_enable',args:{confirmed:true},owner:A},
  ]);

  const restartStart = d.seen.length;
  await d.restart(); await expect(account(p,A)).toBeVisible();
  await openSettings(p); await expect(httpSwitch(p)).toBeChecked();
  await expectConsentOnly(d,restartStart,A);
  expect(d.seen.slice(restartStart).filter(x=>x.op==='net_http_enable')).toEqual([
    {cmd:'query',op:'net_http_enable',args:{confirmed:true},owner:A},
  ]);

  const disableStart = d.seen.length;
  await httpSwitch(p).click();
  await expect.poll(()=>d.seen.slice(disableStart).some(x=>x.op==='net_http_disable')).toBe(true);
  await expect(httpSwitch(p)).not.toBeChecked();
  const restartDisabled = d.seen.length;
  await d.restart(); await expect(account(p,A)).toBeVisible();
  await openSettings(p); await expect(httpSwitch(p)).not.toBeChecked();
  await enterCampus(p); await serviceButton(p,'宿舍电量').click();
  await expect(resultFor(p,'宿舍剩余电量')).toContainText('31.25度');
  expect(d.seen.slice(restartDisabled).filter(x=>x.op==='net_http_enable')).toHaveLength(0);
  expect(httpCalls(d,restartDisabled)).toHaveLength(0);
});

test('visit refresh preserves the last reading, manual retry updates it, logs are shareable only on demand',async({page:p,desktop:d})=>{
  const button=(name:string)=>p.getByRole('button',{name,exact:true}); const wait=Promise.withResolvers<unknown>();let reads=0;
  d.hooks.set('net_portal_usage',()=>++reads===1?{value:'12.345',unit:'GB'}:reads===2?wait.promise:{value:'17.25',unit:'GB'});
  await d.open(A);await go(p,'校园生活');await button('校园网').click();await expect(p.getByText('12.345 GB',{exact:true})).toBeVisible();expect(reads).toBe(1);
  await openSettings(p);await go(p,'校园生活');await button('校园网').click();await expect(p.getByText(/刷新中 · 显示上次结果/)).toBeVisible();await expect(p.getByText('12.345 GB',{exact:true})).toBeVisible();expect(reads).toBe(2);
  wait.reject('life:summary-network:connect');await expect(p.getByText(/刷新失败 · 显示上次结果/)).toBeVisible();await expect(p.getByText('12.345 GB',{exact:true})).toBeVisible();await button('刷新').click();await expect(p.getByText('17.25 GB',{exact:true})).toBeVisible();expect(reads).toBe(3);
  await openSettings(p);const log=p.getByRole('region',{name:'脱敏诊断日志'}), preview=log.getByRole('textbox');const report=await preview.inputValue();expect(report).toContain('summary-network');expect(report).not.toContain(A);expect(report).not.toContain('17.25');expect(report).not.toContain('12.345');expect(d.savedReport).toBe('');await log.getByRole('button',{name:'另存为 .txt'}).click();await expect(log.getByRole('status')).toContainText('已保存');expect(d.savedReport).toBe(report);
  await signOut(p);await expect(p.getByRole('textbox',{name:/日志预览/})).not.toHaveValue(/summary-network/);
});

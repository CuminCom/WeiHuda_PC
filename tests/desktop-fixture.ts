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
  commandHooks = new Map<string, Hook>();
  hooks = new Map<string, Hook>();
  unexpected: string[] = [];
  constructor(readonly page: Page) {}
  private async invoke(cmd: string, data: Args) {
    const op = String(data.op), args = data.args as Args;
    this.seen.push({cmd, owner:this.owner, ...(cmd === 'query' && {op,args}), ...(cmd === 'login' && {remember:data.remember === true})});
    const commandHook = this.commandHooks.get(cmd);
    if (commandHook) return commandHook(data, this.owner);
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

export {
  expect, test, Desktop, queryData, A, B, PASSWORD, SMS, DATE, CLOCK, LONG, SECOND, ROOM, LOCAL, OLD, EXPIRED, RESTRICTED, PRIVACY_POLICY, HTTP_QUERIES,
  account, capture, enterCampus, expectConsentOnly, expectPageHeader, go, httpCalls, httpSwitch, layout, nav, nextClass, openSettings, panel, resultFor, serviceButton, settleReplies, signIn, signOut,
};
export type {Args, Hook};

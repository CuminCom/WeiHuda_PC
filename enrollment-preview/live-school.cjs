'use strict';

const path = require('node:path');
const readline = require('node:readline');
const navigation = typeof embeddedNavigation==='undefined' ? require('./live-navigation.cjs') : embeddedNavigation;

const ORIGIN = 'http://hdjw.hnu.edu.cn';
const SCHOOL = new Set([ORIGIN, 'https://hdjw.hnu.edu.cn', 'https://hdjw-hnu-edu-cn.hnu.edu.cn']);
const CALLBACK = '/jsxsd/sso.jsp';
const BOTTOM = '/jsxsd/xsxk/selectBottom';
const SCHOOL_HOME = '/jsxsd/framework/xsMainV.htmlx';
const READ_PAGES = new Set([
  CALLBACK, SCHOOL_HOME, '/jsxsd/framework/xsrkxz.htmlx',
  '/jsxsd/xsxk/xklc_list', '/jsxsd/xsxk/xklc_list_data', '/jsxsd/xsxk/newXsxkzx',
  BOTTOM, '/jsxsd/xsxkjg/comeXkjglb', '/jsxsd/xsxk/selectTable',
  '/jsxsd/xsxkkc/getBxqjxk', '/jsxsd/xsxkkc/getGgxxk', '/jsxsd/xsxkkc/getKcbxk',
  '/jsxsd/xsxkkc/getKzyxk', '/jsxsd/xsxkkc/comeInCxxk', '/jsxsd/xsxkkc/getFxzy',
  '/jsxsd/xsxkkc/xsxkXkgzview',
]);
const READ_POSTS = new Set(
  ['Bxqjhxk','Ggxxkxk','Kcbxk','Fawxk','Cxxk','Fxxk'].map(name=>'/jsxsd/xsxkkc/xsxk'+name)
);
const STATIC = new Set(['stylesheet','script','image','font','media']);
const SUBMIT_WINDOW_MS = 30_000;

const SECTION = /^[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*-[0-9]+$/u;
const LISTS = new Map([
  ['/jsxsd/xsxkkc/getBxqjxk', '/jsxsd/xsxkkc/bxqjhxkOper'],
  ['/jsxsd/xsxkkc/getGgxxk', '/jsxsd/xsxkkc/ggxxkxkOper'],
  ['/jsxsd/xsxkkc/getKcbxk', '/jsxsd/xsxkkc/kcbxkOper'],
]);
const OPERATIONS = new Set([...LISTS.values(), '/jsxsd/xsxkkc/bxqjhxkOper']);

function parseAuthorization(value) {
  const account = value?.account;
  if (typeof account !== 'string' || !/^\d{10,16}$/.test(account) ||
      typeof value?.ticketUrl !== 'string' || value.ticketUrl.length > 4096) return null;
  let url;
  try { url = new URL(value.ticketUrl); } catch { return null; }
  const pairs = [...url.searchParams];
  if (url.origin !== ORIGIN || url.pathname !== CALLBACK || url.username || url.password ||
      url.hash || pairs.length !== 1 || pairs[0][0] !== 'ticket') return null;
  const ticket = pairs[0][1];
  if (!/^ST-[A-Za-z0-9._-]{4,1024}$/.test(ticket)) return null;
  return { url, account, ticket };
}

function isSchool(url) {
  return SCHOOL.has(url.origin) && !url.username && !url.password;
}

function isExactSelection(request, frame, section, operation) {
  try {
    const url = new URL(request.url());
    return isSchool(url) && url.pathname === operation && request.method() === 'GET' &&
      request.frame() === frame && request.resourceType() === 'xhr' &&
      url.searchParams.getAll('jx0404id').length === 1 &&
      url.searchParams.get('jx0404id') === section &&
      ['kcid', 'cfbs', 'xkzy', 'trjf'].every(key => url.searchParams.has(key));
  } catch {
    return false;
  }
}

function inspectReply(reply) {
  const unknown = { kind:'unknown', code:'response-unknown' };
  const msg = typeof reply?.message === 'string' && reply.message.length <= 250 ? reply.message.trim() : '';
  if (reply?.success === true && /^选课成功[！!。]?$/.test(msg)) {
    return { kind:'success', code:'school-selected', message:'学校返回选课成功。' };
  }
  if (reply?.success !== false || !msg.includes('选课失败') || msg.includes('成功')) return unknown;
  const limit = msg.match(/学分不能超过\s*(\d{1,3}(?:\.\d{1,3})?)\s*学分/);
  if (limit) {
    return { kind:'credit-limit', code:'school-credit-limit', creditLimit:Number(limit[1]), message:'学校返回学分超限（'+limit[1]+' 学分）。' };
  }
  if (msg.includes('人数') && msg.includes('已满')) {
    return { kind:'rejected', code:'school-full', message:'学校返回人数已满。' };
  }
  return { kind:'rejected', code:'school-rejected', message:'学校返回选课失败，请核对官方页面。' };
}

async function selectionOutcome(response) {
  const httpStatus=response.status();
  if (httpStatus<200 || httpStatus>=300) {
    return {kind:'unknown',code:'submission-http-error',httpStatus};
  }
  try {
    const body=await response.text();
    if (body.length<24000) return inspectReply(JSON.parse(body.trimStart()));
  } catch {}
  return {kind:'unknown',code:'response-unknown'};
}

function recordOutcome(slot,outcome) {
  slot.outcome=outcome;
  slot.onOutcome?.(outcome);
}

async function primeSchoolSession(context) {
  for (const pathname of [SCHOOL_HOME, CALLBACK]) {
    const response = await context.request.get(new URL(pathname,ORIGIN).href,{
      maxRedirects:0,maxRetries:0,timeout:5000
    });
    try {
      if (response.status()>=400) {
        throw new Error('school session initialization failed');
      }
    } finally {
      await response.dispose();
    }
  }
}

function requestControl(auth, slot) {
  // CAS runs over HTTPS. Its one-time HDJW ticket may go only to the
  // exact registered school callback in this browser session.
  let sentTicket = false;
  return async route => {
    const request = route.request();
    let url;
    try { url = new URL(request.url()); } catch { return route.abort(); }
    const containsTicket = [...url.searchParams].some(([key,value])=>
      key.toLowerCase() === 'ticket' || value.includes(auth.ticket));
    if (containsTicket) {
      if (sentTicket || url.href !== auth.url.href || request.method() !== 'GET' || !request.isNavigationRequest()) {
        slot.transportBlocked = true;
        return route.abort();
      }
      sentTicket = true;
    }
    if (!isSchool(url)) {
      if (request.isNavigationRequest()) {
        if (url.protocol !== 'https:') slot.transportBlocked = true;
        else slot.navigationBlocked = true;
      }
      return route.abort();
    }
    // Prevent any ticket-bearing document URL going out as a referrer.
    const headers = request.headers();
    if (typeof headers.referer === 'string' &&
        (headers.referer.includes(auth.ticket) || /[?&]ticket=/i.test(headers.referer))) {
      delete headers.referer;
    }
    const selecting=slot.dispatch===true;
    if (selecting) {
      if (!isExactSelection(request, slot.frame, slot.section, slot.operation) || slot.writing ||
          (slot.canDispatch && !slot.canDispatch())) {
        return route.abort();
      }
      slot.writing = request;
      slot.onDispatch?.();
    } else {
      const safeRead = request.method()==='GET' &&
        (READ_PAGES.has(url.pathname) || STATIC.has(request.resourceType()));
      const safeList = request.method()==='POST' && READ_POSTS.has(url.pathname) &&
        request.resourceType()==='xhr';
      if (!(safeRead || safeList) || OPERATIONS.has(url.pathname) ||
          url.searchParams.has('jx0404id') || /(?:Oper|delete|drop|cancel)(?:\.[a-z]+)?$/i.test(url.pathname)) {
        return route.abort();
      }
    }

    // Never allow Chromium to chain a redirect that routing has not inspected.
    // The only requests forwarded are the browser's approved original requests.
    let response;
    try {
      response=await route.fetch({headers,maxRedirects:0,maxRetries:0,timeout:10000});
    } catch(error) {
      if (!selecting) throw error;
      recordOutcome(slot,{kind:'unknown',code:'submission-network-error'});
      return route.abort();
    }
    const status = response.status();
    if (selecting) {
      recordOutcome(slot,await selectionOutcome(response));
      if (status>=300 && status<400) return route.abort();
      return route.fulfill({response});
    }
    if (containsTicket) {
      if (status>=400) {
        slot.callbackStatus=status;
        return route.abort();
      }
      if (status===200 && /text\/html/i.test(response.headers()['content-type']||'')) {
        const body=await response.text();
        if (/<title>\s*500\s*<\/title>/i.test(body) || body.includes('抱歉，服务器出错了')) {
          slot.callbackErrorPage=true;
          return route.abort();
        }
      }
    }
    if ([301,302,303,307,308].includes(status)) {
      const location = response.headers().location;
      let next;
      try { if (location) next = new URL(location,url); } catch {}
      if (!next || !isSchool(next) || [...next.searchParams].some(([key,value])=>
          key.toLowerCase()==='ticket'||value.includes(auth.ticket))) {
        if (request.isNavigationRequest()) {
          slot.transportBlocked = !next || next.protocol!=='https:' ||
            [...(next?.searchParams || [])].some(([key,value])=>
              key.toLowerCase()==='ticket'||value.includes(auth.ticket));
          slot.navigationBlocked = !slot.transportBlocked;
        }
        return route.abort();
      }
      if (slot.dispatch || !request.isNavigationRequest() || !READ_PAGES.has(next.pathname)) {
        return route.abort();
      }
      // This starts a fresh inspected navigation, retaining the school's cookie
      // jar while never exposing the ticket URL in the outgoing referrer.
      const target = JSON.stringify(next.href).replace(/</g,'\\u003c');
      const hops = (slot.navigationHops||0)+1;
      slot.navigationHops=hops;
      if (hops>6) {
        slot.navigationBlocked=true;
        return route.abort();
      }
      return route.fulfill({status:200,contentType:'text/html; charset=utf-8',
        headers:{'referrer-policy':'no-referrer'},
        body:'<!doctype html><meta name="referrer" content="no-referrer"><script>location.replace('+target+')</script>'});
    }
    return route.fulfill({response});
  };
}

function frameUrl(frame) {
  try { return new URL(frame.url()); } catch { return null; }
}

async function verifiedPages(context, account) {
  const pages = [];
  for (const page of context.pages()) {
    for (const frame of page.frames()) {
      const current = frameUrl(frame);
      if (!current || !isSchool(current) || current.pathname !== BOTTOM) continue;
      try {
        const authenticated = await frame.locator('body').evaluate((body, student) => {
          const text = body.innerText;
          return text.includes('安全退出选课') && text.includes('['+student+']');
        }, account, {timeout:300});
        if (authenticated) { pages.push(page); break; }
      } catch {}
    }
  }
  return pages;
}

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

async function exactRow(page, section) {
  const candidates = [];
  const pattern = new RegExp('^\\s*'+escapeRegex(section)+'\\s*$','u');
  for (const frame of page.frames()) {
    const url = frameUrl(frame);
    const operation = url && isSchool(url) ? LISTS.get(url.pathname) : undefined;
    if (!operation) continue;
    const rows = frame.locator('table tr').filter({has:frame.locator('td:first-child').filter({hasText:pattern})});
    if (await rows.count() !== 1) continue;
    const row = rows.first();
    if (!await row.isVisible()) continue;
    const target = row.locator('button, a, [role=button]').filter({hasText:/^\s*选课\s*$/u});
    if (await target.count() !== 1 || !await target.isVisible() || !await target.isEnabled()) continue;
    candidates.push({frame,target,operation});
  }
  return candidates.length === 1 ? candidates[0] : null;
}

async function findSchoolConfirmation(page) {
  const choices=[];
  for (const frame of page.frames()) {
    const url=frameUrl(frame);
    if (!url||!isSchool(url)) continue;
    const modals=frame.locator('.layui-layer.qz-message-box.confirm');
    const promptText=/^\s*提示\s*[：:]\s*你确认选择当前课程班级[？?]\s*$/u;
    for (let index=0;index<await modals.count();index++) {
      const modal=modals.nth(index);
      if (!await modal.isVisible()) continue;
      const content=modal.locator('.layui-layer-content');
      if (await content.count()!==1 || !promptText.test(await content.innerText({timeout:500}))) continue;
      const confirm=modal.locator('.layui-layer-btn').getByText('确认',{exact:true});
      if (await confirm.count()!==1 || !await confirm.isVisible() || !await confirm.isEnabled()) {
        return {button:null,ambiguous:true};
      }
      choices.push(confirm);
    }
  }
  return {button:choices.length===1?choices[0]:null,ambiguous:choices.length>1};
}

async function clickSchoolSelection(target,page,slot,interrupted) {
  const existing=await findSchoolConfirmation(page);
  if (existing.button || existing.ambiguous) {
    return {code:'school-confirmation-ambiguous'};
  }
  if (interrupted()) return {code:'target-click-interrupted'};
  let clickFailure;
  try {
    // Center the control in the school's scrollable table before using a normal click.
    await target.evaluate(element=>element.scrollIntoView({block:'center',inline:'center',behavior:'instant'}),undefined,{timeout:1000});
    if (interrupted()) return {code:'target-click-interrupted'};
    await target.click({timeout:3500});
  } catch (error) {
    const message=error instanceof Error?error.message:'';
    clickFailure=message.includes('intercepts pointer events')
      ?'target-click-obstructed':'target-click-failed';
  }
  // The official page either submits immediately or presents its own course confirmation.
  const until=Date.now()+2000;
  while (!slot.writing && !interrupted() && Date.now()<until) {
    const confirmation=await findSchoolConfirmation(page);
    if (confirmation.ambiguous) return {code:'school-confirmation-ambiguous'};
    if (confirmation.button) {
      if (slot.writing||interrupted()) break;
      try { await confirmation.button.click({timeout:1500}); } catch {}
      const requestDeadline=Date.now()+1500;
      while (!slot.writing && !interrupted() && Date.now()<requestDeadline) await wait(60);
      return slot.writing ? null : {code:'school-confirmation-no-request'};
    }
    await wait(65);
  }
  if (slot.writing) return null;
  if (interrupted()) return {code:'target-click-interrupted'};
  return {code:clickFailure??'school-confirmation-not-found'};
}

function receiveAuthorization(channel) {
  return new Promise(resolve => {
    const finish = line => {
      channel.removeListener('close', closed);
      try { resolve(line.length <= 8192 ? parseAuthorization(JSON.parse(line)) : null); }
      catch { resolve(null); }
    };
    const closed = () => resolve(null);
    channel.once('line', finish);
    channel.once('close', closed);
  });
}

const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
function phase(phase, detail={}) {
  process.stdout.write(JSON.stringify({phase,...detail})+'\n');
}

function startupFailure(slot) {
  if (slot.callbackStatus===500) return 'school-callback-500';
  if (slot.callbackStatus || slot.callbackErrorPage) return 'school-callback-error-page';
  if (slot.transportBlocked) return 'school-redirect-unsafe';
  if (slot.navigationBlocked) return 'school-login-incomplete';
  return 'school-unreachable';
}

async function main(args) {
  const [section,startRaw] = args;
  const probe = section === '' && startRaw === '0';
  const start = Number(startRaw);
  if ((!probe && (!section || section.length>128 || !SECTION.test(section) ||
      !Number.isSafeInteger(start) || start+SUBMIT_WINDOW_MS <= Date.now())) || !path.isAbsolute(process.env.WEIHUDA_PLAYWRIGHT||'')) {
    return phase('blocked',{code:'plan-invalid'});
  }
  const channel = readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  let browser, cancelled = false, permit = 'idle', clickStarted = false;
  const slot = {};
  try {
    const input = receiveAuthorization(channel);
    channel.on('line', line=>{
      if (line === 'cancel' && !slot.writing) { cancelled=true; permit='cancel'; }
      if (line === 'permit' && permit === 'requested' && !cancelled) permit='yes';
    });
    channel.on('close',()=>{ if(!slot.writing) {cancelled=true;permit='cancel';} });
    const auth = await input;
    if (!auth || cancelled) return phase('blocked',{code:'authorization-invalid'});
    const {chromium} = require(process.env.WEIHUDA_PLAYWRIGHT);
    browser = await chromium.launch({channel:'msedge',headless:true,timeout:10000});
    const context = await browser.newContext({
      viewport:{width:1600,height:1000},serviceWorkers:'block',acceptDownloads:false
    });
    await context.route('**/*',requestControl(auth,slot));
    if (context.routeWebSocket) await context.routeWebSocket('**/*',socket=>socket.close());
    const page = await context.newPage();
    phase('waiting',{code:'school-session-prime'});
    try {
      await primeSchoolSession(context);
    } catch {
      return phase('blocked',{code:'school-session-prime-failed'});
    }
    if (cancelled) return phase('blocked',{code:'cancelled'});
    phase('waiting',{code:'opening-school'});
    await page.goto(auth.url.href,{waitUntil:'domcontentloaded',timeout:12000});
    const deadline = probe ? Date.now()+20000 : start+SUBMIT_WINDOW_MS;
    const navigator=navigation.createLiveNavigation({isSchool,exactRow,verifiedPages});
    const interrupted=()=>cancelled||!!slot.transportBlocked||!!slot.navigationBlocked;
    const stopped=()=>interrupted()||Date.now()>=deadline;
    const failure=code=>phase('blocked',{code:cancelled?'cancelled':
      slot.transportBlocked||slot.navigationBlocked?startupFailure(slot):code});
    phase('waiting',{code:'school-home'});
    const round=await navigator.enterRound(page,auth.account,{
      until:deadline,opening:probe?undefined:start,cancelled:interrupted
    });
    if (!round.page || stopped()) return failure(round.code||'school-not-ready');
    phase('ready',{code:'school-account-verified'});
    if (probe) return;

    phase('waiting',{code:'finding-target'});
    const target=await navigator.findTarget(round.page,section,{until:deadline,cancelled:interrupted});
    if (!target.chosen || stopped()) return failure(target.code||'target-not-found');

    phase('ready',{code:'target-verified'});
    while (Date.now()<start && !stopped()) await wait(Math.min(200,start-Date.now()));
    if (stopped()) return failure('school-not-ready');
    const verified = await verifiedPages(context,auth.account);
    if (verified.length !== 1 || verified[0]!==round.page) {
      return phase('blocked',{code:'school-account-unverified'});
    }
    const chosen = await exactRow(verified[0],section);
    if (!chosen || chosen.frame!==target.chosen.frame || chosen.operation!==target.chosen.operation) {
      return phase('blocked',{code:'target-not-found'});
    }
    if (stopped()) return failure('school-not-ready');

    permit = 'requested';
    phase('authorize');
    const permitUntil = Date.now()+2000;
    while (permit === 'requested' && Date.now()<permitUntil) await wait(20);
    if (permit!=='yes'||cancelled||Date.now()>permitUntil) return phase('blocked',{code:'permit-unavailable'});
    const clickPage = verified[0];
    const receipt = new Promise(resolve => { slot.onOutcome=resolve; });
    Object.assign(slot,{dispatch:true,frame:chosen.frame,operation:chosen.operation,section,
      canDispatch:()=>!stopped(),onDispatch:()=>phase('dispatching',{code:'sent-to-school'})});
    clickStarted=true;
    phase('dispatching',{code:'school-confirmation'});
    const early=await clickSchoolSelection(chosen.target,clickPage,slot,stopped)
      .catch(()=>({code:'school-confirmation-no-request'}));
    if (early && !slot.writing) {
      slot.dispatch=false;
      return phase('blocked',cancelled?{code:'cancelled'}:early);
    }
    let timeout;
    try {
      const outcome=slot.outcome||await Promise.race([
        receipt,new Promise(resolve=>{timeout=setTimeout(()=>resolve(null),11000);})
      ]);
      return phase('done',outcome||{kind:'unknown',code:'submission-no-response'});
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    return phase(slot.writing?'done':'blocked',slot.writing
      ?{kind:'unknown',code:'submission-no-response'}
      :{code:clickStarted?'school-confirmation-no-request':startupFailure(slot)});
  } finally {
    channel.close();
    process.stdin.pause();
    if (browser) await browser.close().catch(()=>{});
  }
}

module.exports={parseAuthorization,inspectReply,isExactSelection,requestControl,exactRow,primeSchoolSession,findSchoolConfirmation,clickSchoolSelection};
if (__filename==='[eval]' || require.main===module) {
  void main(process.argv.slice(__filename==='[eval]'?1:2));
}

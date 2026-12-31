'use strict';

const ENTRY = '/jsxsd/framework/xsrkxz.htmlx';
const ROUND_LIST = '/jsxsd/xsxk/xklc_list';
const ROUND_DATA = '/jsxsd/xsxk/xklc_list_data';
const CENTER = '/jsxsd/xsxk/newXsxkzx';
const BOTTOM = '/jsxsd/xsxk/selectBottom';
const CATEGORIES = [
  {tab:'#bxqxksfkf', page:'/jsxsd/xsxkkc/getBxqjxk', data:'/jsxsd/xsxkkc/xsxkBxqjhxk'},
  {tab:'#kcbxksfkf', page:'/jsxsd/xsxkkc/getKcbxk', data:'/jsxsd/xsxkkc/xsxkKcbxk'},
  {tab:'#ggksfkf', page:'/jsxsd/xsxkkc/getGgxxk', data:'/jsxsd/xsxkkc/xsxkGgxxkxk'},
];

function schoolTime(value) {
  if (typeof value!=='string') return NaN;
  const match=value.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return NaN;
  const [year,month,day,hour,minute,second=0]=match.slice(1).map(value=>value===undefined?undefined:Number(value));
  const wallTime=Date.UTC(year,month-1,day,hour,minute,second);
  const roundTrip=new Date(wallTime);
  if (roundTrip.getUTCFullYear()!==year || roundTrip.getUTCMonth()!==month-1 ||
      roundTrip.getUTCDate()!==day || roundTrip.getUTCHours()!==hour ||
      roundTrip.getUTCMinutes()!==minute || roundTrip.getUTCSeconds()!==second) return NaN;
  return wallTime-8*60*60*1000;
}

function selectOpenRound(payload,now) {
  if (!payload || String(payload.code)!=='0' || !Array.isArray(payload.data) ||
      !((typeof payload.count==='number' && Number.isSafeInteger(payload.count) && payload.count>=0) ||
        (typeof payload.count==='string' && /^[0-9]+$/.test(payload.count))) ||
      !Number.isFinite(now)) {
    return {code:'school-round-unverified'};
  }
  if (Number(payload.count)!==payload.data.length) return {code:'school-round-ambiguous'};
  const open=[];
  for (const row of payload.data) {
    if (!row || !['0','1'].includes(String(row.xkzt))) return {code:'school-round-unverified'};
    if (String(row.xkzt)!=='1') continue;
    const begins=schoolTime(row.xkkssj), ends=schoolTime(row.xkjzsj);
    if (!Number.isFinite(begins) || !Number.isFinite(ends) || ends<=begins ||
        typeof row.jx0502zbid!=='string' || !/^[A-Za-z0-9_-]{1,96}$/.test(row.jx0502zbid)) {
      return {code:'school-round-unverified'};
    }
    if (now>=begins && now<ends) open.push(row.jx0502zbid);
  }
  if (open.length>1) return {code:'school-round-ambiguous'};
  return open.length===1?{id:open[0]}:{code:'school-round-not-open'};
}

function courseCode(section) {
  const match=typeof section==='string'&&section.match(/^([\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*)-[0-9]+$/u);
  return match?match[1]:null;
}

function matchesQuery(encoded, expected) {
  for (let attempt=0;attempt<3 && typeof encoded==='string';attempt++) {
    if (encoded===expected) return true;
    try { encoded=decodeURIComponent(encoded); } catch { return false; }
  }
  return false;
}

function openRoundDestination(href,pageUrl,isSchool) {
  if (typeof href!=='string' || !href.trim()) return null;
  try {
    const from=new URL(pageUrl);
    const to=new URL(href,from);
    if (!isSchool(from) || !isSchool(to) || from.origin!==to.origin || to.pathname!==ROUND_LIST ||
        [...to.searchParams.keys()].some(key=>key.toLowerCase()==='ticket')) return null;
    return to;
  } catch { return null; }
}

const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));

function createLiveNavigation({isSchool,exactRow,verifiedPages}) {
  function schoolUrl(raw) {
    try {
      const url=new URL(raw);
      return isSchool(url)?url:null;
    } catch { return null; }
  }

  const at = (page,pathname) => schoolUrl(page.url())?.pathname===pathname;
  const remaining = (until,limit) => Math.max(1,Math.min(limit,until-Date.now()));
  const aborted = ({until,cancelled}) => cancelled() || Date.now()>=until;
  const unmet = (options,fallback) => ({code:options.cancelled()?'cancelled':fallback});

  function hasReachedEntry(context) {
    return context.pages().some(page=>[ENTRY,ROUND_LIST,CENTER].includes(schoolUrl(page.url())?.pathname));
  }

  async function waitForValue(read,options,until=options.until) {
    while (!aborted(options) && Date.now()<until) {
      const value=await read();
      if (value) return value;
      await wait(Math.min(120,Math.max(1,until-Date.now())));
    }
    return null;
  }

  async function roundData(page,action,options) {
    const context=page.context();
    const alreadyOpen=new Set(context.pages());
    const result=context.waitForEvent('response',{predicate:response=>{
      const request=response.request();
      const frame=request.frame();
      const source=frame.page();
      return response.ok() && request.method()==='GET' && request.resourceType()==='xhr' &&
        (source===page || !alreadyOpen.has(source)) && frame===source.mainFrame() &&
        at(source,ROUND_LIST) && schoolUrl(response.url())?.pathname===ROUND_DATA;
    },timeout:remaining(options.until,6000)}).catch(()=>null);
    try { await action(); } catch { return null; }
    const response=await result;
    if (!response) return null;
    try { return {payload:await response.json(),page:response.request().frame().page(),url:response.url()}; }
    catch { return null; }
  }

  async function enterRound(page,account,options) {
    const context=page.context();
    const entry=await waitForValue(async()=>{
      const verified=await verifiedPages(context,account);
      if (verified.length>1) return {code:'school-account-unverified'};
      if (verified.length===1) return {page:verified[0],verified:true};
      const candidates=context.pages().filter(item=>at(item,ENTRY)||at(item,ROUND_LIST));
      if (candidates.length>1) return {code:'school-round-ambiguous'};
      return candidates.length===1?{page:candidates[0]}:null;
    },options);
    if (!entry) return unmet(options,'school-entry-not-found');
    if (entry.code) return entry;
    if (entry.verified) return options.requireRound ? {code:'school-round-unverified'} : {page:entry.page};
    let entryPage=entry.page;
    const refresh=()=>entryPage.reload({waitUntil:'domcontentloaded',timeout:remaining(options.until,4000)});
    let entryLink;
    if (at(entryPage,ENTRY)) {
      entryLink=await waitForValue(async()=>{
        const links=entryPage.locator('a[href]').filter({hasText:/^\s*进入选课\s*$/u});
        const eligible=[];
        const count=await links.count();
        for(let i=0;i<count;i++){
          const link=links.nth(i);
          if(!await link.isVisible()) continue;
          const href=await link.getAttribute('href',{timeout:remaining(options.until,500)});
          if(openRoundDestination(href,entryPage.url(),isSchool))eligible.push(link);
        }
        return eligible.length===1?eligible[0]:null;
      },options,Date.now()+2000);
      if (!entryLink || aborted(options)) return unmet(options,'school-entry-link-unmatched');
    }
    const firstReadAt=Date.now();
    let data=await roundData(entryPage,at(entryPage,ROUND_LIST)?refresh:
      ()=>entryLink.click({timeout:remaining(options.until,3000)}),options);
    if (data) entryPage=data.page;
    let round=selectOpenRound(data?.payload,Date.now());
    const opening=options.opening;
    if (round.code==='school-round-not-open' && firstReadAt<opening && !aborted(options)) {
      await waitForValue(()=>Date.now()>=opening,options);
      if (aborted(options)) return unmet(options,round.code);
      if (!at(entryPage,ROUND_LIST)) return {code:'school-round-unverified'};
      data=await roundData(entryPage,refresh,options);
      if (data) entryPage=data.page;
      round=selectOpenRound(data?.payload,Date.now());
    }
    if (!round.id) return unmet(options,round.code);
    if (aborted(options)||!at(entryPage,ROUND_LIST)) return unmet(options,'school-round-unverified');

    // The captured school table can duplicate the button in a fixed column.
    // When present, only the school's fixed right-hand column is actionable.
    const candidateSelector=`button[onclick^="jrxk('1','${round.id}',"]`;
    const visibleButton=await waitForValue(async()=>{
      const fixed=entryPage.locator('.layui-table-fixed-r '+candidateSelector).filter({hasText:/^\s*进入选课\s*$/u});
      if (await fixed.count()===1 && await fixed.isVisible() && await fixed.isEnabled()) return fixed;
      const standard=entryPage.locator(candidateSelector).filter({hasText:/^\s*进入选课\s*$/u});
      return await standard.count()===1 && await standard.isVisible() && await standard.isEnabled()?standard:null;
    },options,Date.now()+1500);
    if (!visibleButton || aborted(options)) return unmet(options,'school-round-unverified');
    const alreadyOpen=new Set(context.pages());
    try { await visibleButton.click({timeout:remaining(options.until,3000)}); }
    catch { return unmet(options,'school-round-unverified'); }
    const verified=await waitForValue(async()=>{
      const pages=await verifiedPages(context,account);
      if (pages.length>1) return {code:'school-account-unverified'};
      const center=pages[0];
      return center && (center===entryPage || !alreadyOpen.has(center)) && at(center,CENTER)?{page:center}:null;
    },options,Date.now()+7000);
    if (verified?.page) {
      const limit = schoolTime(data.payload.data.find(row=>row.jx0502zbid===round.id)?.xkjzsj);
      if (!Number.isFinite(limit)) return {code:'school-round-unverified'};
      return {page:verified.page,limit,roundId:round.id,roundUrl:data.url};
    }
    return verified??unmet(options,'school-account-unverified');
  }

  async function checkRound(context, round, deadline) {
    const url = schoolUrl(round.roundUrl);
    if (!url || url.pathname !== ROUND_DATA || [...url.searchParams.keys()].some(key=>key.toLowerCase()==='ticket')) {
      return 'school-round-unverified';
    }
    try {
      const response = await context.request.get(url.href, {maxRedirects:0, timeout:remaining(deadline,3000)});
      try {
        if (!response.ok()) return 'school-round-unverified';
        const latest = selectOpenRound(await response.json(),Date.now());
        return latest.id === round.roundId ? null : latest.code ?? 'school-round-unverified';
      } finally { await response.dispose(); }
    } catch { return 'school-round-unverified'; }
  }

  async function findTarget(page,section,options) {
    const code=courseCode(section);
    if (!code) return {code:'target-not-found'};
    const atCategory = pathname => page.frames().find(frame=>schoolUrl(frame.url())?.pathname===pathname);
    for (const category of CATEGORIES) {
      if (aborted(options)) break;
      const known=await exactRow(page,section);
      if (known) return {chosen:known};
      let frame=atCategory(category.page);
      if (!frame) {
        const bottom=atCategory(BOTTOM);
        if (!bottom) return {code:'school-account-unverified'};
        const tab=bottom.locator(category.tab);
        if (await tab.count()!==1 || !await tab.isVisible()) continue;
        try { await tab.click({timeout:remaining(options.until,1500)}); } catch { continue; }
        frame=await waitForValue(()=>atCategory(category.page),options,Date.now()+2500);
      }
      if (!frame || aborted(options)) continue;
      const search=frame.locator('input#kcxx');
      const submit=frame.locator('button[onclick="queryKxkcList()"]').filter({hasText:/^\s*查询\s*$/u});
      if (await search.count()!==1 || await submit.count()!==1) continue;
      try {
        await search.fill(code,{timeout:remaining(options.until,1300)});
        if (aborted(options)) break;
        const reply=page.waitForResponse(response=>{
          const request=response.request();
          const url=schoolUrl(response.url());
          return response.ok() && request.frame()===frame && request.method()==='POST' &&
            url?.pathname===category.data && matchesQuery(url.searchParams.get('kcxx'),code);
        },{timeout:remaining(options.until,3300)}).catch(()=>null);
        await submit.click({timeout:remaining(options.until,1300)});
        if (!await reply) continue;
        const chosen=await waitForValue(()=>exactRow(page,section),options,Date.now()+800);
        if (chosen) return {chosen};
      } catch {}
    }
    return unmet(options,'target-not-found');
  }

  return {enterRound,checkRound,findTarget,hasReachedEntry};
}

module.exports={createLiveNavigation,courseCode,matchesQuery,openRoundDestination,schoolTime,selectOpenRound};

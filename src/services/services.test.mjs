// Run with Node 24+: node --test src/services/services.test.mjs. Test-only values never enter the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalog,groups,query} from './catalog.ts';
import {buildings} from './buildings.ts';
import {present,text,filterRows,ResultFormatError} from './presentation.ts';
import {problem,queryProblem} from './errors.ts';

test('all query IDs agree with the native contract; query forwards exact argument object once',async()=>{
  const rust=readFileSync(new URL('../../src-tauri/src/queries.rs',import.meta.url),'utf8');
  for(const key of Object.keys(catalog)) assert.ok(rust.includes(`"${key}"`),key);
  for(const group of Object.values(groups).flat()) for(const v of group.views) assert.ok(v==='standards'||Object.hasOwn(catalog,v));
  const calls=[],args={xn:2024,xq:2}; await query(async(...a)=>calls.push(a),'grades',args); assert.deepEqual(calls,[['grades',args]]);
});
test('building selector matches pinned vendor IDs (never send the display name)',()=>{
  const md=readFileSync(new URL('../../vendor/hnu_query/docs/hdjw/building.md',import.meta.url),'utf8');
  const entries=md.split('\n').map(l=>l.trim().split('|').map(v=>v.trim())).filter(p=>/^[A-Za-z\d]+$/.test(p[2]||'')).map(p=>[p[2],p[1]]);
  assert.deepEqual(buildings,entries);assert.equal(new Set(buildings.map(b=>b[0])).size,entries.length);
});
test('zero, no mail count, unknown status, electricity with upstream units',()=>{
  for(const [op,v,out] of [['email_unread',0,'0 封'],['electricity','0.00元','0.00元'],['electricity','5度','5度'],['net_lock','Unknown','状态未知'],['net_overdue',0,'¥0.00']]) {
    assert.equal(present(op,v).summaryOnly,true);assert.equal(text(op,'value',v),out);
  }
  assert.match(present('email_unread',null).empty,/未提供/);assert.throws(()=>present('email_unread',-1),ResultFormatError);
});
test('empty card statement keeps totals; unsupported shape and failed result never become empty lists',()=>{
  assert.deepEqual(present('card_history',{total:0,count:0,items:[]}),{rows:[],summary:{total:0,count:0}});
  assert.equal(text('card_history','amount',-1.2),'-¥1.20');
  for (const [k,v] of [['grades',null],['grades',{}],['grades',[{}]],['rank',{}],['card_history',{error:'e'}],['card_history',{total:0,count:0,items:{}}]]) assert.throws(()=>present(k,v),ResultFormatError);
});
test('both rankings preserve scopes, missing fields, and upstream rank text',()=>{
  assert.deepEqual(present('rank',{all:null,must:null,core:null}).rows,[]);
  const [r]=present('rank',{all:null,must:{gpa:'3.14',gpa_rank:'2/5'},core:null}).rows;assert.equal(r.scope,'必修课程');assert.equal(r.gpa_rank,'2/5');
  const [all,must,core]=present('credential_rank',{all_gpa:'3.14',must_gpa:'3',core_gpa_rank:'2/5'}).rows;
  assert.equal(all.scope,'全部课程');assert.equal(text('credential_rank','gpa_rank',must.gpa_rank),'—');assert.equal(core.gpa_rank,'2/5');
});
test('network app traffic and billing units stay independent',()=>{
  for (const op of ['net_month_detail','net_day_detail']){
    const result=present(op,{total:8,upload:3,download:5,items:[{app:'/A',total:8,percentage:.125}]});
    assert.equal(text(op,'total',result.summary.total),'8 KB');assert.equal(text(op,'percentage',result.rows[0].percentage),'12.5%');
  }
  assert.equal(text('net_orders','download_usage',1024),'1,024 B');assert.equal(text('net_usage','base_package_surplus',0),'0 GB');
});
test('fitness eyes, absent lab scores, and appointment status remain distinguishable',()=>{
  const item={rank:'等级',grade:'实测',score:0}, r={score:0,grade:'等级',eye:{eyesight_left:'4.9',eyesight_right:'5.0'}};
  for(const k of ['short_run','bmi','jump','pull_and_sit','run','sit_and_reach','vc'])r[k]=item;
  const gym=present('gym_grade',r);assert.equal(gym.summary.score,0);assert.equal(gym.rows.length,8);assert.equal(gym.rows.at(-1).eyesight_left,'4.9');
  assert.equal(text('lab_grades','score',null),'—'); assert.equal(text('gym_appointments','status',0),'未预约');assert.equal(text('gym_appointments','status',99),'其他（99）');
});
test('filter considers hidden detailed fields and translated text, without mutating results',()=>{
  const rows=[{name:'编译',details:[{name:'报告',score:0}]},{name:'另一条'}];assert.deepEqual(filterRows('lab_grades',rows,'报告 0'),[rows[0]]);assert.equal(rows.length,2);
  assert.equal(filterRows('gym_appointments',[{status:1}],'已预约').length,1);
});
test('native error classifications are distinct and never expose upstream response text',()=>{
  const cases={'service-expired':'本项服务会话已失效','auth-expired':'会话已失效','not-logged-in':'未登录学校账号','network':'无法连接学校系统','upstream-unavailable':'上游服务暂不可用','invalid-args':'查询条件无效','no-record':'暂无记录','restricted: 大物实验平台使用独立认证':'实验平台需独立认证'};
  for(const [code,title] of Object.entries(cases)) assert.equal(problem(new Error(`${code}: private detail`)).title,title);
  assert.doesNotMatch(JSON.stringify(problem({message:'unexpected private detail'})),/private detail/);
});

test('each life stage and cause has a readable diagnosis and an exact reportable code',()=>{
  const stages={
    'summary-login':/个人门户/,'summary-network':/已用流量/,'summary-mail':/未读邮件/,
    'card-record-login':/流水.*登录/, 'card-record-account':/流水.*本人/, 'card-record-page':/流水.*明细/,
    'card-iportal-login':/余额来源/, 'card-iportal-balance':/校园卡余额/, 'net-sso':/统一认证票据/, 'net-validate':/流量平台/,
    'portal-login':/登录.*门户/, 'card-balance':/校园卡余额/, 'card-history':/校园卡流水/, 'mail-count':/门户.*未读/,
    'dorm-login':/登录.*学工/, 'dorm-record':/宿舍登记/, 'dorm-power':/宿舍电量/, 'net-login':/登录.*校园网/,
    'net-usage':/本月.*用量/, 'net-orders':/账单/, 'net-month':/按月.*明细/, 'net-day':/按日.*明细/,
    'net-overdue':/欠费/, 'net-lock':/锁定/,
  };
  const causes={timeout:/超时/,connect:/连接/,network:/网络传输/,redirect:/转到/,html:/网页/,format:/数据格式/,
    protocol:/协议/,policy:/策略/,rejected:/明确拒绝.*业务/};
  for(let n=400;n<=599;n++) causes[`http-${n}`]=new RegExp(`${n===401||n===403?'拒绝访问':n<500?'未接受查询请求':'处理请求时出错'}.*HTTP ${n}`);
  for(const [stage,step] of Object.entries(stages)) for(const [cause,reason] of Object.entries(causes)) {
    const code=`life:${stage}:${cause}`, issue=problem(code);
    assert.equal(issue.diagnostic?.code,code);assert.match(issue.diagnostic.step,step);
    assert.match(issue.title,reason);assert.match(issue.help,/请/);assert.equal(issue.kind,undefined);
  }
  const code='life:mail-count:http-403';
  for(const err of [new Error(code),{message:code},{code,message:'Cookie=PRIVATE'}]) assert.deepEqual(problem(err),problem(code));
});
test('untrusted messages cannot supply suffixes, spoof stages or smuggle a reportable code',()=>{
  const fallback=problem('unclassified');
  for(const raw of [
    'life::timeout','life:__proto__:timeout','life:constructor:network','life:mail-count:toString',
    'life:mail-count:http-399','life:mail-count:http-600','life:mail-count:http-0403','life:mail-count:http-4e2',
    'LIFE:mail-count:timeout','life:MAIL-COUNT:timeout','life:mail-count:TIMEOUT','prefix life:mail-count:timeout',
    'life:mail-count:timeout:', 'life:mail-count:rejected:no-record', 'life:mail-count:http-403\n',
    'life:mail-count:http-403\u0000','life:mail-count:http-403?ticket=PRIVATE','life:mail-count:network Cookie=PRIVATE',
    'life:mail-count:html\n<script>PRIVATE</script>', 'life:mail-count:auth-expired', 'life:PRIVATE:format',
  ]) {
    for(const error of [raw,new Error(raw),{message:raw}]) assert.deepEqual(problem(error),fallback);
  }
  for(const error of [new Error('https://example.invalid/?ticket=PRIVATE'),{message:'no-record: PRIVATE',stack:'PRIVATE'}])
    assert.doesNotMatch(JSON.stringify(problem(error)),/PRIVATE|example\.invalid/);
});

// The date ranges here are synthetic, not a local calendar bundled in the product.
test('current query semester follows campus calendar, including both vacations and cross-year start',async()=>{
  const {termLoader}=await import('./termDefaults.ts');
  for(const [date,term,xq] of [['2026-10-12','Autumn','1'],['2027-01-21','WinterVacation','1'],['2027-04-04','Spring','2'],['2027-08-03','SummerVacation','3']]) {
    const calls=[];
    const load=termLoader(async(op,args)=>{calls.push([op,args]);return {year:'2026-2027',term,week:0,start_date:`${date}T00:00:00`,end_date:`${date}T23:59:59`};});
    const pair=await Promise.all([load(date),load(date)]);
    assert.deepEqual(pair,[{xn:'2026',xq},{xn:'2026',xq}]);assert.deepEqual(calls,[['get_term_info',{date}]]);
  }
});
test('invalid calendar date is not cached; new campus date triggers fresh lookup',async()=>{
  const {termLoader}=await import('./termDefaults.ts'); let calls=0;
  const load=termLoader(async(_op,{date})=>{calls++; const start=calls===1?'2030-01-01':date;return {year:'2026-2027',term:'Spring',week:1,start_date:`${start}T00:00:00`,end_date:`${start}T23:59:59`};});
  await assert.rejects(load('2027-03-02'));assert.deepEqual(await load('2027-03-02'),{xn:'2026',xq:'2'});await load('2027-03-03');assert.equal(calls,3);
});

test('current balance has a verified source, yuan units and preserves string account IDs',()=>{
  const r=present('card_balance',{id:'00042',balance:7.25,source:'iportal'});assert.equal(r.summary.id,'00042');assert.equal(text('card_balance','balance',r.summary.balance),'¥7.25');assert.match(r.balanceSource,/iPortal/);
  assert.equal(present('card_balance',{id:42,balance:0,source:'pt'}).summary.balance,0);
  for(const raw of [{id:1,balance:null,source:'pt'},{id:'1',balance:'125',source:'iportal'},{id:'',balance:0,source:'pt'},{id:1,balance:0,source:'untrusted'}])assert.throws(()=>present('card_balance',raw),ResultFormatError);
});

test('electricity transfer codes are strictly stage-scoped, no certificate or balance guess',()=>{
  for(const [cause,signal] of [['body',/正文/],['decode',/解码/],['request',/请求/]]){const code=`life:dorm-power:${cause}`;const r=problem(new Error(code));assert.equal(r.diagnostic.code,code);assert.match(r.title,signal);assert.equal(problem(`life:net-sso:${cause}`).diagnostic,undefined);assert.equal(problem(`${code}:private`).diagnostic,undefined);}
});

test('statement source is explicit; known out-of-scope errors are not attributed to the card system',()=>{
  const wrong=queryProblem('card_history','iportal','life:net-login:timeout');assert.match(wrong.title,/不匹配/);assert.equal(wrong.diagnostic.code,'life:net-login:timeout');
  for(const [source,stage] of [['iportal','card-record-page'],['pt','card-history']]){assert.doesNotMatch(queryProblem('card_history',source,`life:${stage}:timeout`).title,/不匹配/);}
  for(const source of ['iportal','pt']){const result=present('card_history',{source,total:0,count:0,items:[]});assert.ok(result.historySource);}
  assert.equal(queryProblem('card_history','iportal','life:net-login:timeout:private').diagnostic,undefined);
});
test('native portal defaults present a single scoped metric, never invented account or zero values',()=>{
  assert.equal(groups.life.find(g=>g.name==='校园网').views[0],'net_portal_usage');assert.equal(groups.life.find(g=>g.name==='校园邮箱').views[0],'email_portal_unread');
  for(const v of ['0','7.25']){const r=present('net_portal_usage',{value:v,unit:'G'});assert.deepEqual(r.summary,{total_usage:`${v} G`});assert.equal(r.summaryOnly,true);}
  for(const bad of [{value:'NaN',unit:'G'},{value:'−2',unit:'G'},{value:'2',unit:'元'},{value:'',unit:'M'},{value:'-2',unit:'GB'},{value:'0x10',unit:'G'},{value:'01 ',unit:'GB'}])assert.throws(()=>present('net_portal_usage',bad));
  assert.equal(present('net_portal_usage',null).summary,undefined);assert.equal(present('email_portal_unread',null).summary,undefined);assert.equal(present('email_portal_unread',0).summary.value,0);assert.equal(text('email_portal_unread','value',18),'18 封');assert.throws(()=>present('email_portal_unread','0'));
});
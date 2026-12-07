// Run with Node 24+: node --test src/services/services.test.mjs. Test-only values never enter the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalog,groups,query} from './catalog.ts';
import {buildings} from './buildings.ts';
import {present,text,filterRows,ResultFormatError} from './presentation.ts';
import {problem} from './errors.ts';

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

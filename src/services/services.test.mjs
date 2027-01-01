// Run with Node 24+: node --test src/services/services.test.mjs. Test-only values never enter the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalog,groups,query} from './catalog.ts';
import {buildings} from './buildings.ts';
import {present,text,filterRows,sortTrafficRows,ResultFormatError} from './presentation.ts';
import {problem,queryProblem} from './errors.ts';

test('all query IDs agree with the native contract; query forwards exact argument object once',async()=>{
  const rust=readFileSync(new URL('../../src-tauri/src/queries.rs',import.meta.url),'utf8');
  const legacy=readFileSync(new URL('../../src-tauri/src/netflow_data.rs',import.meta.url),'utf8');
  const dispatch=readFileSync(new URL('../../src-tauri/src/netflow_native.rs',import.meta.url),'utf8');
  for(const key of Object.keys(catalog)) assert.ok(rust.includes(`"${key}"`) || (legacy.includes(`"${key}"`) && dispatch.includes(`"${key}"`)),key);
  for(const group of Object.values(groups).flat()) for(const v of group.views) assert.ok(v==='standards'||Object.hasOwn(catalog,v));
  const calls=[],args={xn:2024,xq:2}; await query(async(...a)=>calls.push(a),'grades',args); assert.deepEqual(calls,[['grades',args]]);
});
test('building selector matches pinned vendor IDs (never send the display name)',()=>{
  const md=readFileSync(new URL('../../vendor/hnu_query/docs/hdjw/building.md',import.meta.url),'utf8');
  const entries=md.split('\n').map(l=>l.trim().split('|').map(v=>v.trim())).filter(p=>/^[A-Za-z\d]+$/.test(p[2]||'')).map(p=>[p[2],p[1]]);
  assert.deepEqual(buildings,entries);assert.equal(new Set(buildings.map(b=>b[0])).size,entries.length);
});
test('zero, no mail count, unknown status, electricity with upstream units',()=>{
  for(const [op,v,out] of [['email_portal_unread',0,'0 封'],['electricity','0.00元','0.00元'],['electricity','5度','5度'],['net_lock','Unknown','状态未知'],['net_overdue',0,'¥0.00']]) {
    assert.equal(present(op,v).summaryOnly,true);assert.equal(text(op,'value',v),out);
  }
  for (const transport of ['http','https']) {
    const result=present('electricity',{value:'0.00元',transport});
    assert.deepEqual(result.summary,{value:'0.00元'});
    assert.equal(result.transport,transport);
  }
  for (const raw of [{value:'5度'},{value:'',transport:'http'},{value:'5度',transport:'unknown'}]) {
    assert.throws(()=>present('electricity',raw),ResultFormatError);
  }
  assert.equal(present('email_portal_unread',null).empty,'门户未提供未读数');assert.throws(()=>present('email_portal_unread',-1),ResultFormatError);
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
test('daily and monthly aggregate byte fields normalize before G/M formatting',()=>{
  for (const op of ['net_month_detail','net_day_detail']) {
    const raw={total:1_948_767_711,upload:155_597_061,download:1_751_143.21,items:[]};
    const result=present(op,raw);
    assert.equal(result.summary.total,raw.total/1024);
    assert.equal(result.summary.upload,raw.upload/1024);
    assert.equal(result.summary.download,raw.download);
    assert.equal(text(op,'total',result.summary.total),'1.81 G');
    assert.equal(text(op,'upload',result.summary.upload),'148.39 M');
    assert.equal(text(op,'download',result.summary.download),'1.67 G');
    assert.ok(Math.abs(result.summary.total - (result.summary.download + result.summary.upload)) < 0.005);
    assert.equal(raw.total,1_948_767_711);
    assert.equal(raw.upload,155_597_061);
  }
});
test('daily and monthly traffic convert detail KB to G or M at the 1 G boundary',()=>{
  for (const op of ['net_month_detail','net_day_detail']) {
    const oneG = 1024 ** 2;
    const result = present(op, {
      total: 1.5 * 1024 ** 3, download: oneG, upload: 0.5 * 1024 ** 3,
      items: [{app:'/A', total:512, download:512, upload:0, percentage:.125}],
    });
    assert.equal(text(op,'total',result.summary.total),'1.5 G');
    assert.equal(text(op,'download',result.summary.download),'1 G');
    assert.equal(text(op,'upload',result.summary.upload),'512 M');
    assert.equal(text(op,'total',result.rows[0].total),'0.5 M');
    assert.equal(text(op,'upload',result.rows[0].upload),'0 M');
    assert.equal(text(op,'total',oneG - 1024),'1,023 M');
    assert.equal(text(op,'total',oneG - 1),'1,024 M');
    assert.equal(text(op,'total',1),'小于 0.01 M');
    assert.equal(text(op,'percentage',result.rows[0].percentage),'12.5%');
  }
  assert.equal(text('net_usage','base_package_surplus',0),'0 GB');
});
test('traffic row sorting is numeric, stable, reversible and keeps missing values last',()=>{
  const rows=[{app:'middle',total:900 * 1024,percentage:.5},{app:'high',total:1024 ** 2,percentage:.9},
    {app:'tie',total:900 * 1024,percentage:.2},{app:'missing'},{app:'zero',total:0,percentage:0}];
  assert.deepEqual(sortTrafficRows(rows,'total','ascending').map(row=>row.app),['zero','middle','tie','high','missing']);
  assert.deepEqual(sortTrafficRows(rows,'total','descending').map(row=>row.app),['high','middle','tie','zero','missing']);
  assert.deepEqual(sortTrafficRows(rows,'percentage','ascending').map(row=>row.app),['zero','tie','middle','high','missing']);
  assert.deepEqual(rows.map(row=>row.app),['middle','high','tie','missing','zero']);
});
test('campus-network menu keeps the overview and individual legacy pages',()=>{
  const network=groups.life.find(group=>group.name==='校园网');
  assert.deepEqual(network.views,['net_portal_usage','net_month_detail','net_day_detail','net_orders','net_overdue','net_lock']);
  assert.equal(catalog.net_usage.title,'本月套餐');
});
test('monthly package exposes totals and both packages without a duplicate data table',()=>{
  const payload={total_usage:'小于0.01GB',upload_usage:'0GB',download_usage:'小于0.01GB',
    base_package_amount:20,base_package_usage:0,base_package_usage_percentage:.125,base_package_surplus:20,
    extend_package_amount:0,extend_package_usage:0,extend_package_usage_percentage:0,extend_package_surplus:5};
  assert.deepEqual(present('net_usage',payload),{summary:payload,rows:[],summaryOnly:true});
  assert.equal(text('net_usage','base_package_usage_percentage',.125),'12.5%');
  assert.equal(text('net_usage','total_usage',payload.total_usage),payload.total_usage);
});
test('school bills preserve actual zeros and omit unavailable fields without deriving totals',()=>{
  const legacy={time:'2026-10',should_pay:0,over_usage:0.25,upload_usage:0,download_usage:512 * 1024 ** 2};
  const school={time:'2026-11',total_usage_bytes:7.25 * 1024 ** 3};
  const {rows}=present('net_orders',[legacy,{...school,over_usage:null,upload_usage:undefined,download_usage:'',ignored:'extra'}]);
  assert.deepEqual(rows,[legacy,school]);
  assert.equal(text('net_orders','total_usage_bytes',rows[1].total_usage_bytes),'7.25 G');
  assert.equal(text('net_orders','download_usage',rows[0].download_usage),'512 M');
  assert.equal(text('net_orders','upload_usage',rows[0].upload_usage),'0 M');
  assert.equal(text('net_orders','over_usage',rows[0].over_usage),'256 M');
  assert.equal(text('net_orders','over_usage',1),'1 G');
  assert.equal(text('net_orders','total_usage_bytes',0),'0 M');
  assert.equal(text('net_orders','total_usage_bytes',null),'—');
  assert.equal(text('net_orders','total_usage_bytes',1),'小于 0.01 M');
  assert.equal(text('net_orders','should_pay',rows[0].should_pay),'¥0.00');
  assert.equal(text('net_orders','should_pay',rows[1].should_pay),'—');
});
test('fitness eyes, absent lab scores, and appointment status remain distinguishable',()=>{
  const item={rank:'等级',grade:'实测',score:0}, r={score:0,grade:'等级',eye:{eyesight_left:'4.9',eyesight_right:'5.0'}};
  for(const k of ['short_run','bmi','jump','pull_and_sit','run','sit_and_reach','vc'])r[k]=item;
  const gym=present('gym_grade',r);assert.equal(gym.summary.score,0);assert.equal(gym.rows.length,8);assert.equal(gym.rows.at(-1).eyesight_left,'4.9');
  const missingItem={rank:null,grade:null,score:null};
  const incomplete=present('gym_grade',{...r,score:null,grade:null,eye:null,short_run:missingItem,transport:'http'});
  assert.deepEqual(incomplete.summary,{score:null,grade:null});
  assert.equal(incomplete.transport,'http');
  assert.equal(incomplete.gymEyeUnavailable,true);
  assert.equal(incomplete.rows.length,7);
  assert.deepEqual(incomplete.rows[0],{item:'50 米跑',...missingItem});
  assert.equal(text('gym_grade','score',incomplete.rows[0].score),'—');
  assert.equal(text('gym_grade','score',incomplete.rows[1].score),'0');
  assert.equal(text('lab_grades','score',null),'—'); assert.equal(text('gym_appointments','status',0),'未预约');assert.equal(text('gym_appointments','status',99),'其他（99）');
});
test('filter considers hidden detailed fields and translated text, without mutating results',()=>{
  const rows=[{name:'编译',details:[{name:'报告',score:0}]},{name:'另一条'}];assert.deepEqual(filterRows('lab_grades',rows,'报告 0'),[rows[0]]);assert.equal(rows.length,2);
  assert.equal(filterRows('gym_appointments',[{status:1}],'已预约').length,1);
});
test('native error classifications are distinct and never expose upstream response text',()=>{
  const cases={'service-expired':'本项服务会话已失效','auth-expired':'会话已失效','not-logged-in':'未登录学校账号','network':'无法连接学校系统','upstream-unavailable':'学校服务暂不可用','invalid-args':'查询条件无效','no-record':'本次查询没有记录','restricted: 大物实验平台使用独立认证':'大物实验需单独登录，请到学校实验平台查看。'};
  for(const [code,title] of Object.entries(cases)) assert.equal(problem(new Error(`${code}: private detail`)).title,title);
  assert.equal(problem('no-record: 学工系统未登记宿舍').title,'学工系统未登记宿舍');
  assert.equal(problem('restricted: 暂不能识别学校登记的宿舍').title,'未能识别学校登记的宿舍');
  assert.equal(problem('restricted: 暂不支持宿舍查询').title,'当前版本不支持此查询');
  assert.equal(problem('network: 系统超时').title,'学校系统响应超时');
  assert.doesNotMatch(problem('unknown').help,/登录/);
  assert.doesNotMatch(JSON.stringify(problem({message:'unexpected private detail'})),/private detail/);
});

test('fitness appointments preserve transport, school labels and optional read-only details',()=>{
  const op='gym_appointments';
  const item={name:'离线预约记录',date:null,show_date:'模拟日期',time:null,test_type:'学校返回的项目文字',status:0};
  assert.deepEqual(present(op,{transport:'http',items:[{...item,internal_id:'not-a-detail'}]}),{transport:'http',rows:[{...item,date:item.show_date}]});
  assert.deepEqual(present(op,{transport:'https',items:[]}),{transport:'https',rows:[]});
  assert.deepEqual(present(op,[{name:item.name}]),{rows:[{name:item.name}]});
  assert.equal(present(op,{transport:'https',items:[{...item,desc:'合成说明'}]}).rows[0].desc,'合成说明');
  assert.equal(text(op,'test_type',item.test_type),item.test_type);
  assert.equal(text(op,'test_type','4'),'4');
  assert.equal(text(op,'test_type',4),'坐位体前屈');
  assert.equal(text(op,'status',99),'其他（99）');
  assert.equal(text(op,'status',null),'—');
  for (const invalid of [{transport:'ftp',items:[]},{transport:'http',items:[{name:item.name}]},
    {transport:'https',items:[{...item,status:'1'}]},{transport:'https',items:[{...item,desc:42}]}]) {
    assert.throws(()=>present(op,invalid),/数据格式/);
  }
});
test('each life stage and cause has a readable diagnosis and an exact reportable code',()=>{
  const stages={
    'gym-sso':/统一认证.*授权/, 'gym-login':/建立体测平台会话/, 'gym-score':/读取体测成绩/, 'gym-appointments':/读取体测预约记录/,
    'hdjw-login':/建立教务系统会话/, 'hdjw-read':/读取教务系统数据/,
    'summary-login':/个人门户/,'summary-network':/已用流量/,'summary-mail':/未读邮件/,
    'card-record-login':/流水.*登录/, 'card-record-account':/流水.*本人/, 'card-record-page':/流水.*明细/,
    'card-iportal-login':/余额来源/, 'card-iportal-balance':/校园卡余额/, 'net-sso':/统一认证.*授权/, 'net-validate':/流量平台/,
    'portal-login':/登录.*门户/, 'card-balance':/校园卡余额/, 'card-history':/校园卡流水/,
    'dorm-login':/登录.*学工/, 'dorm-record':/宿舍登记/, 'dorm-power':/宿舍电量/, 'net-login':/登录.*校园网/,
    'net-usage':/本月.*用量/, 'net-orders':/账单/, 'net-month':/按月.*明细/, 'net-day':/按日.*明细/,
    'net-overdue':/欠费/, 'net-lock':/锁定/,
  };
  const causes={timeout:/超时/,connect:/连接/,network:/网络传输/,redirect:/转到/,html:/网页/,format:/数据格式/,
    protocol:/响应不符合预期/,policy:/策略/,rejected:/学校拒绝本次查询/};
  for(let n=400;n<=599;n++) causes[`http-${n}`]=new RegExp(`${n===401||n===403?'拒绝访问':n<500?'未接受查询请求':'处理请求时出错'}.*HTTP ${n}`);
  for(const [stage,step] of Object.entries(stages)) for(const [cause,reason] of Object.entries(causes)) {
    const code=`life:${stage}:${cause}`, issue=problem(code);
    assert.equal(issue.diagnostic?.code,code);assert.match(issue.diagnostic.step,step);
    assert.match(issue.title,reason);assert.match(issue.help,/请/);assert.equal(issue.kind,undefined);
  }
  const code='life:summary-mail:http-403';
  for(const err of [new Error(code),{message:code},{code,message:'Cookie=PRIVATE'}]) assert.deepEqual(problem(err),problem(code));
});
test('fitness consent, missing records, and school-reported statuses are distinct',()=>{
  for(const raw of ['gym-http-required',new Error('gym-http-required: life:gym-score:timeout PRIVATE')]) {
    const issue=queryProblem('gym_grade',undefined,raw);
    assert.equal(issue.kind,'gym-http-required');
    assert.match(issue.help,/明文 HTTP.*体测票据、会话、学号和成绩.*读取或篡改.*统一认证仍走 HTTPS.*仅授权本次/);
    assert.doesNotMatch(JSON.stringify(issue),/PRIVATE/);
  }
  for(const raw of ['gym-http-required-extra','gym-http-required:PRIVATE',' gym-http-required','network: gym-http-required']) {
    assert.notEqual(queryProblem('gym_grade',undefined,raw).kind,'gym-http-required');
  }
  const appointments=queryProblem('gym_appointments',undefined,'gym-http-required: PRIVATE');
  assert.equal(appointments.kind,'gym-http-required');
  assert.match(appointments.help,/明文 HTTP.*体测票据、会话、学号和预约记录.*读取或篡改.*统一认证仍走 HTTPS.*仅授权本次/);
  assert.doesNotMatch(appointments.help,/PRIVATE/);
  assert.equal(queryProblem('gym_appointments',undefined,'gym-http-required-extra').kind,undefined);
  assert.deepEqual(queryProblem('gym_appointments',undefined,'no-record'),{kind:'empty',title:'暂无体测预约记录',help:''});
  assert.deepEqual(queryProblem('gym_grade',undefined,'no-record: life:gym-score:format'),{kind:'empty',title:'该学年无成绩记录',help:''});
  for(const [cause,title] of [['exempt','学校平台标记该学年免测'],['incomplete-profile','学籍资料不完整']]) {
    const code=`life:gym-score:${cause}`;
    const issue=queryProblem('gym_grade',undefined,code);
    assert.equal(issue.title,title);
    assert.equal(issue.diagnostic.code,code);
    assert.equal(problem(`life:gym-login:${cause}`).diagnostic,undefined);
    assert.equal(problem(code+': private').diagnostic,undefined);
  }
  for(const stage of ['gym-login','gym-score','gym-appointments']) {
    const issue=problem(`life:${stage}:connect`);
    assert.equal(issue.title,'无法连接学校体测平台');
    assert.match(issue.help,/当前电脑接入校园网/);
  }
  assert.equal(problem('life:gym-sso:connect').title,'无法连接学校统一认证');
});
test('HDJW gateway guidance is scoped and distinguishes browser access from desktop reachability',()=>{
  for (const stage of ['hdjw-login','hdjw-read']) {
    const code=`life:${stage}:access-gateway`;
    const issue=problem(new Error(code));
    assert.equal(issue.diagnostic?.code,code);
    assert.match(issue.title,/教务系统.*WebVPN.*验证/);
    assert.match(issue.help,/校园网.*浏览器.*学校 WebVPN.*教务/);
    assert.match(issue.help,/浏览器会话不会同步给客户端/);
    assert.equal(issue.kind,undefined);
    assert.equal(problem(`${code}:private`).diagnostic,undefined);
  }
  assert.equal(problem('life:net-validate:access-gateway').diagnostic,undefined);
});
test('traffic authorization, session and paging errors have scoped diagnostics',()=>{
  for(const [code,title] of [['life:net-sso:interactive','学校要求重新验证登录'],
    ['life:net-lock:flow-expired','流量平台会话已失效'],['life:net-orders:pagination','无法确认账单是否完整']]) {
    assert.equal(problem(code).title,title);
    assert.equal(problem(code).diagnostic.code,code);
    assert.equal(problem(code+':private').diagnostic,undefined);
  }
  assert.equal(problem('life:net-month:pagination').diagnostic,undefined);
  assert.equal(problem('life:summary-mail:interactive').diagnostic,undefined);
});
test('untrusted messages cannot supply suffixes, spoof stages or smuggle a reportable code',()=>{
  const fallback=problem('unclassified');
  for(const raw of [
    'life::timeout','life:__proto__:timeout','life:constructor:network','life:summary-mail:toString',
    'life:summary-mail:http-399','life:summary-mail:http-600','life:summary-mail:http-0403','life:summary-mail:http-4e2',
    'LIFE:summary-mail:timeout','life:SUMMARY-MAIL:timeout','life:summary-mail:TIMEOUT','prefix life:summary-mail:timeout',
    'life:summary-mail:timeout:', 'life:summary-mail:rejected:no-record', 'life:summary-mail:http-403\n',
    'life:summary-mail:http-403\u0000','life:summary-mail:http-403?ticket=PRIVATE','life:summary-mail:network Cookie=PRIVATE',
    'life:summary-mail:html\n<script>PRIVATE</script>', 'life:summary-mail:auth-expired', 'life:PRIVATE:format',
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
  for(const [cause,title] of [['body','未能读取电量响应'],['decode','无法解析电量响应'],['request','电量请求失败']]){const code=`life:dorm-power:${cause}`;const r=problem(new Error(code));assert.equal(r.diagnostic.code,code);assert.equal(r.title,title);assert.match(r.help,/购电.*无需付款/);assert.equal(problem(`life:net-sso:${cause}`).diagnostic,undefined);assert.equal(problem(`${code}:private`).diagnostic,undefined);}
});

test('statement source is explicit; known out-of-scope errors are not attributed to the card system',()=>{
  const wrong=queryProblem('card_history','iportal','life:net-login:timeout');assert.match(wrong.title,/不匹配/);assert.equal(wrong.diagnostic.code,'life:net-login:timeout');
  for(const [source,stage] of [['iportal','card-record-page'],['pt','card-history']]){assert.doesNotMatch(queryProblem('card_history',source,`life:${stage}:timeout`).title,/不匹配/);}
  for(const source of ['iportal','pt']){const result=present('card_history',{source,total:0,count:0,items:[]});assert.ok(result.historySource);}
  assert.equal(queryProblem('card_history','iportal','life:net-login:timeout:private').diagnostic,undefined);
});
test('native portal defaults present a single scoped metric, never invented account or zero values',()=>{
  assert.equal(groups.life.find(g=>g.name==='校园网').views[0],'net_portal_usage');assert.deepEqual(groups.life.find(g=>g.name==='校园邮箱').views,['email_portal_unread']);
  for(const v of ['0','7.25']){const r=present('net_portal_usage',{value:v,unit:'G'});assert.deepEqual(r.summary,{total_usage:`${v} G`});assert.equal(r.summaryOnly,true);}
  for(const bad of [{value:'NaN',unit:'G'},{value:'−2',unit:'G'},{value:'2',unit:'元'},{value:'',unit:'M'},{value:'-2',unit:'GB'},{value:'0x10',unit:'G'},{value:'01 ',unit:'GB'}])assert.throws(()=>present('net_portal_usage',bad));
  assert.equal(present('net_portal_usage',null).summary,undefined);assert.equal(present('email_portal_unread',null).summary,undefined);assert.equal(present('email_portal_unread',0).summary.value,0);assert.equal(text('email_portal_unread','value',18),'18 封');assert.throws(()=>present('email_portal_unread','0'));
});

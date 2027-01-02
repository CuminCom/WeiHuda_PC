// Windows/offline: node src/services/services.browser.mjs (uses installed Edge, no server or account).
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium,expect} from '@playwright/test';

const css = await readFile(new URL('./services.css',import.meta.url),'utf8');
const {outputFiles} = await build({stdin:{contents:`import {createRoot} from 'react-dom/client';import {Services} from './src/services/Services';import {useHttpQueries} from './src/services/httpQueries';import {StrictMode} from 'react';
 const root=createRoot(document.getElementById('root'));window.calls=[];window.answers={};window.writes=[];
 Storage.prototype.setItem=(k)=>window.writes.push(k);
 window.answers.get_term_info={year:'2026-2027',term:'Autumn',week:10,start_date:'2026-09-01T00:00:00',end_date:'2027-01-15T00:00:00'};
 let loginKey, call;
 function ServicesHarness({page,call,allowed}) {
   const http=useHttpQueries(true,allowed,call);
   return <Services page={page} call={call} http={http.queries} httpPending={allowed&&http.pending} httpFailed={allowed&&http.failed}/>;
 }
 window.mountServices=(page,key='session',allowed=false)=>{
   if (key!==loginKey) {
     loginKey=key;
     let httpAllowed=false;
     call=async(op,args)=>{
       window.calls.push([op,args]);
       if(op==='net_http_enable' && args?.confirmed===true) {
         if (window.waitForHttpEnable) await window.waitForHttpEnable;
         return (httpAllowed=true);
       }
       if(op==='net_http_disable') return (httpAllowed=false);
       if((op.startsWith('net_') && op!=='net_portal_usage' || op==='electricity_compatible' || op==='gym_grade_compatible' || op==='gym_appointments_compatible') && !httpAllowed) throw new Error('unexpected HTTP query');
       if(op==='restricted') throw new Error('restricted');
       const answer=window.answers[op];
       if(typeof answer==='function') return answer(args);
       if(answer===undefined) throw new Error('unexpected operation: '+op);
       return answer;
     };
   }
   root.render(<StrictMode><ServicesHarness key={key} page={page} call={call} allowed={allowed}/></StrictMode>);
 };
 window.mountServices('academic');`,loader:'tsx',resolveDir:process.cwd()},bundle:true,format:'iife',jsx:'automatic',write:false,loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'}});
const browser=await chromium.launch({channel:process.env.WH_TEST_BROWSER||'msedge',headless:true});
try {
  const page=await browser.newPage({offline:true,viewport:{width:1366,height:768}});page.setDefaultTimeout(4500);
  await page.clock.setFixedTime(new Date('2026-12-07T04:00:00Z'));
  const errors=[];page.on('pageerror',e=>errors.push(String(e)));
  await page.setContent('<html lang="zh"><head><meta charset="utf-8"></head><body style="margin:0"><main id="root" style="padding:16px;margin-left:18%"></main></body></html>');
  await page.addStyleTag({content:`* {box-sizing:border-box} ${css}`});await page.addScriptTag({content:outputFiles[0].text});
   const btn=n=>page.getByRole('button',{name:n,exact:true});const activeQuery=()=>page.getByRole('button',{name:/^(查询|刷新)$/}).click();
  const calls=()=>page.evaluate(()=>window.calls);const answer=(op,a)=>page.evaluate(([op,a])=>{window.answers[op]=a},[op,a]);
  // Test fixtures are constructed only in this test harness; the production component is unchanged.
  const course='浏览器测试 · 长名称'.repeat(12);
  await answer('grades',[{course_name:course,score:0,credit:2,gpa:null,grade_tag:null,course_id:'test-A',jx0404id:'opaque-A'},{course_name:'另一条记录',score:83,jx0404id:null}]);
  await answer('grade_detail',[{name:'测试项',score:'0',percentage:'50%'}]);
  await page.getByLabel('学年起始年',{exact:true}).fill('2025');await activeQuery();await expect(page.getByRole('cell',{name:course,exact:true})).toBeVisible();
  assert.deepEqual((await calls()).findLast(([op])=>op==='grades'),['grades',{xn:2025,xq:1}]);
   await page.getByRole('searchbox').fill('无匹配数据');await expect(page.getByText('没有匹配的记录',{exact:true})).toBeVisible();await expect(page.getByText('本次查询没有记录',{exact:true})).toHaveCount(0);await btn('清除筛选').click();
   await btn('详情：另一条记录').click();await expect(page.getByRole('dialog')).toContainText('该课程暂无成绩构成。');await page.keyboard.press('Escape');
   await page.getByRole('searchbox').fill('test-A');await expect(page.getByRole('cell',{name:'另一条记录'})).toHaveCount(0);
  const details=btn(`详情：${course}`);await details.focus();await page.keyboard.press('Enter');await expect(page.getByRole('dialog')).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(details).toBeFocused();
  await btn('成绩构成').click();await expect(page.getByRole('cell',{name:'测试项',exact:true})).toBeVisible();assert.deepEqual((await calls()).at(-1),['grade_detail',{jx0404id:'opaque-A'}]);await page.getByRole('navigation',{name:'查询路径'}).getByRole('button',{name:'课程成绩'}).click();await expect(page.getByRole('cell',{name:course,exact:true})).toBeVisible();
  for(const [w,h,zoom] of [[1366,768,1],[1366,768,1.25],[1920,1080,1.25]]){await page.setViewportSize({width:w,height:h});await page.evaluate(z=>{document.body.style.zoom=String(z)},zoom);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),`document overflow at ${w}/${zoom}`)}
  await page.evaluate(()=>{document.body.style.zoom='1'});
   await btn('教务排名').click();await answer('rank',{all:null,must:null,core:null});await page.getByLabel('学期范围').selectOption('selected');await page.getByLabel('学年起始年',{exact:true}).fill('2024');await btn('加入学期').click();await page.getByLabel('学年起始年',{exact:true}).fill('2025');await activeQuery();await expect(page.getByText('本次查询没有记录',{exact:true})).toBeVisible();assert.deepEqual((await calls()).at(-1)[1].selection,[[2024,1],[2025,1]]);
   await btn('考试与教室').click();await btn('空教室').click();await answer('empty_classrooms',[]);await page.getByLabel('学年起始年',{exact:true}).fill('2025');await page.getByLabel('教学楼').selectOption('106');await page.getByLabel('教学周').fill('8');await page.getByLabel('星期').selectOption('1');await page.getByLabel('1–2 节',{exact:true}).check();await page.getByLabel('9–11 节',{exact:true}).check();await activeQuery();await expect(page.getByText('本次查询没有记录',{exact:true})).toBeVisible();assert.deepEqual((await calls()).at(-1),['empty_classrooms',{xn:2025,xq:1,building_id:'106',week:8,day:1,time:[1,5]}]);
   await btn('大物实验').click();await page.evaluate(()=>{window.answers.lab_schedule=()=>Promise.reject('restricted: 大物实验平台使用独立认证')});await activeQuery();const labNotice=page.getByText('大物实验需单独登录，请到学校实验平台查看。',{exact:true});await expect(labNotice).toBeVisible();await expect(labNotice).toHaveCount(1);await expect(page.getByRole('link',{name:'学校教学实验中心'})).toHaveAttribute('href',/^https:\/\/spe\.hnu\.edu\.cn\//);
  await btn('实验成绩').click();await answer('lab_semesters',[{xn:2024,xq:1,id:'term-id'}]);await answer('lab_courses',[{id:'course-id',name:'实验查询测试',score:null}]);await answer('lab_grades',[{lab_name:'测试实验',score:'未出',details:[]}]);await activeQuery();await btn('查看课程').click();await page.getByRole('row').filter({has:page.getByRole('cell',{name:'实验查询测试',exact:true})}).getByRole('button',{name:'实验成绩',exact:true}).click();await expect(page.getByRole('cell',{name:'测试实验',exact:true})).toBeVisible();assert.deepEqual((await calls()).at(-1),['lab_grades',{semester_id:'term-id',course_id:'course-id'}]);
  // A date in the summer vacation belongs to the academic year starting in the previous calendar year.
  await page.clock.setFixedTime(new Date('2027-08-02T16:05:00Z'));
  await answer('get_term_info',{year:'2026-2027',term:'SummerVacation',week:0,start_date:'2027-08-03T00:00:00',end_date:'2027-08-03T23:59:59'});
  const gymItem={grade:'良好',score:80,rank:'良好',color:'Green',base_score:80,bonus_score:0};
  await answer('gym_grade',{score:80,grade:'良好',transport:'https',eye:{eyesight_left:4.9,eyesight_right:5},
    ...Object.fromEntries(['short_run','bmi','jump','pull_and_sit','run','sit_and_reach','vc'].map(key=>[key,gymItem]))});
  const gymStart=(await calls()).length;
  const testYear=page.getByLabel('测试学年起始年',{exact:true});
  const gymResult=page.getByRole('region',{name:'体测成绩查询结果',exact:true});
  await btn('体育测试').click();
  await expect(testYear).toHaveValue('2026');
  await expect(gymResult).toBeVisible();
  await expect(gymResult.getByText('通过 HTTPS 读取。',{exact:true})).toBeVisible();
   const chart=gymResult.getByRole('region',{name:'体测加权得分构成'});
   await expect(chart).toBeVisible();
   await expect(chart.getByText(/部分分项或附加分缺失|分项合计与学校总分/)).toHaveCount(0);
  const labels=chart.locator('.sv-fit-legend button');
  await expect(labels).toHaveCount(7);
  const bmiSegment=chart.locator('.sv-fit-segment').first();
  await expect(bmiSegment).toHaveAttribute('aria-label',/BMI，权重 15%，加权得分 12 分/);
  await bmiSegment.hover();
  await expect(chart.getByRole('tooltip')).toContainText('权重 15%');
  await expect(chart.getByRole('tooltip')).toContainText('加权得分 12 分');
  await labels.last().focus();
  await expect(chart.getByRole('tooltip')).toContainText('权重 20%');
  await expect(chart.getByRole('tooltip')).toContainText('加权得分 16 分');
  await page.keyboard.press('Escape');
  await expect(chart.getByRole('tooltip')).toHaveCount(0);
  await btn('详情：50 米跑').click();
  await expect(page.getByRole('dialog').getByText('系统标记',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('dialog').getByText('base_score',{exact:true})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await btn('详情：视力').click();
  await expect(page.getByRole('dialog').getByText('4.9',{exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  assert.deepEqual((await calls()).slice(gymStart),[['get_term_info',{date:'2027-08-03'}],['gym_grade',{xn:2026}]]);
  await btn('体测标准').click();
  await expect(page.getByRole('link',{name:/教育部发布通知/})).toHaveAttribute('href',/^https:\/\/www\.moe\.gov\.cn\//);

  await page.clock.setFixedTime(new Date('2026-12-07T04:00:00Z'));
  await page.evaluate(()=>{window.answers.get_term_info=()=>Promise.reject('network: fixture')});
  await btn('体测成绩').click();
  await expect(page.getByText('暂时无法读取学校校历，请手动填写学年起始年。',{exact:true})).toBeVisible();
  await expect(testYear).toHaveValue('');
   const confirmGym=btn('本次使用 HTTP 查询');
  const gymCalls=async()=> (await calls()).slice(gymStart).filter(([op])=>op==='gym_grade').map(([,args])=>args);
  const summary={score:null,grade:null,eye:null,transport:'http',
    ...Object.fromEntries(['short_run','bmi','jump','pull_and_sit','run','sit_and_reach','vc'].map(key=>[key,gymItem])),
    short_run:{grade:null,score:null,rank:null},bmi:{...gymItem,score:0}};
  await page.evaluate(summary=>{
    window.answers.gym_grade=args=>args.allow_http===true ? summary : Promise.reject('gym-http-required: SYNTHETIC');
  },summary);
  await testYear.fill('2024');
  await activeQuery();
  await expect(confirmGym).toBeVisible();
   await expect(page.getByText(/明文 HTTP 传输体测票据、会话、学号和成绩.*读取或篡改.*统一认证仍走 HTTPS.*仅授权本次/)).toBeVisible();
  await expect(page.getByText(/SYNTHETIC/)).toHaveCount(0);
  await testYear.fill('2025');
  await expect(confirmGym).toHaveCount(0);
  await activeQuery();
  await expect(confirmGym).toBeVisible();
  assert.deepEqual(await gymCalls(),[{xn:2026},{xn:2024},{xn:2025}]);

  await confirmGym.click();
  await expect(testYear).toHaveValue('2025');
   await expect(gymResult.getByText('通过明文 HTTP 读取。',{exact:true})).toBeVisible();
   await expect(gymResult.getByText('视力明细暂不可用。',{exact:true})).toBeVisible();
   await expect(chart.getByText(/部分分项或附加分缺失/)).toBeVisible();
   await expect(chart.getByText(/分项合计与学校总分/)).toHaveCount(0);
  await expect(gymResult.locator('dl dd')).toHaveText(['—','—']);
  const sprint=gymResult.getByRole('row').filter({hasText:'50 米跑'});
  await expect(sprint.getByRole('cell',{name:'—',exact:true})).toHaveCount(3);
  await expect(gymResult.getByRole('row').filter({hasText:'BMI'}).getByRole('cell',{name:'0',exact:true})).toBeVisible();
  await expect(btn('详情：视力')).toHaveCount(0);

  await activeQuery();
  await expect(confirmGym).toBeVisible();
   await expect(page.getByText(/刷新失败 · 显示上次结果.*北京时间/)).toBeVisible();
  await expect(gymResult.getByText('视力明细暂不可用。',{exact:true})).toBeVisible();
  await btn('体测标准').click();
  await btn('体测成绩').click();
  await expect(testYear).toHaveValue('2025');
  await expect(confirmGym).toBeVisible();
  await expect(gymResult).toBeVisible();
  assert.deepEqual(await gymCalls(),[{xn:2026},{xn:2024},{xn:2025},{xn:2025,allow_http:true},{xn:2025},{xn:2025}]);

  await page.evaluate(()=>window.mountServices('academic','new-gym-account'));
  await btn('体育测试').click();
  await expect(testYear).toHaveValue('');
  await expect(confirmGym).toHaveCount(0);
  await expect(gymResult).toHaveCount(0);
  await testYear.fill('2025');
  await activeQuery();
  await expect(confirmGym).toBeVisible();
  await expect(gymResult).toHaveCount(0);
  assert.deepEqual((await gymCalls()).slice(-2),[{xn:2025},{xn:2025}]);
  assert.equal((await gymCalls()).filter(args=>Object.hasOwn(args,'allow_http')).length,1);
  // An authoritative empty result replaces a previous report for the same year.
  await confirmGym.click();
  await expect(gymResult.getByText('视力明细暂不可用。',{exact:true})).toBeVisible();
  await answer('gym_grade',null);
  await activeQuery();
   await expect(gymResult.getByText('该学年无成绩记录',{exact:true})).toBeVisible();
  await expect(gymResult.getByText('视力明细暂不可用。',{exact:true})).toHaveCount(0);
  // Visiting appointments requests read-only data once. Consent and results are scoped to the login.
  const appointmentOp='gym_appointments', compatibleAppointments='gym_appointments_compatible';
  const appointmentCalls=async()=> (await calls()).filter(([op])=>op===appointmentOp || op===compatibleAppointments);
  const appointmentResult=page.getByRole('region',{name:'体测预约记录查询结果',exact:true});
   const confirmAppointments=btn('本次使用 HTTP 查询');
  const appointmentName='合成预约记录';
  const appointmentItem={name:appointmentName,date:'2026-12-08',show_date:'合成显示日期',time:'14:00',test_type:'学校项目名称',status:99};
  await page.evaluate(([op,item])=>{
    window.answers[op]=args=>args.allow_http ? {transport:'http',items:[item]} : Promise.reject('gym-http-required');
  },[appointmentOp,appointmentItem]);
  await btn('体测预约记录').click();
  await expect(confirmAppointments).toBeVisible();
  assert.deepEqual(await appointmentCalls(),[[appointmentOp,{}]]);
  await expect(page.getByText(/明文 HTTP.*学号和预约记录/)).toBeVisible();
  await confirmAppointments.click();
  await expect(appointmentResult.getByText('通过明文 HTTP 读取。',{exact:true})).toBeVisible();
  await expect(appointmentResult.getByRole('cell',{name:'学校项目名称',exact:true})).toBeVisible();
  await expect(appointmentResult.getByRole('cell',{name:'其他（99）',exact:true})).toBeVisible();
  await btn('详情：'+appointmentName).click();
  await expect(page.getByRole('dialog').getByText('合成显示日期',{exact:true})).toBeVisible();
  await expect(page.getByRole('dialog').getByText('说明',{exact:true})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await activeQuery();
  await expect(confirmAppointments).toBeVisible();
  await expect(appointmentResult.getByRole('cell',{name:appointmentName,exact:true})).toBeVisible();
  assert.deepEqual(await appointmentCalls(),[[appointmentOp,{}],[appointmentOp,{allow_http:true}],[appointmentOp,{}]]);

  await page.evaluate(()=>{
    window.waitForHttpEnable=new Promise(resolve=>{window.releaseHttpEnable=resolve;});
    window.mountServices('academic','appointments-with-setting',true);
  });
  await expect.poll(async()=> (await calls()).filter(([op])=>op==='net_http_enable').length).toBe(1);
  assert.equal((await appointmentCalls()).length,3);
  await btn('体育测试').click();
  await btn('体测预约记录').click();
  await expect(page.getByText('正在应用 HTTP 查询设置…',{exact:true})).toBeVisible();
  await expect(appointmentResult).toHaveCount(0);
  assert.equal((await appointmentCalls()).length,3);
  await answer(compatibleAppointments,{transport:'https',items:[{...appointmentItem,status:1,desc:'合成预约说明'}]});
  await page.evaluate(()=>{window.releaseHttpEnable();delete window.waitForHttpEnable;});
  await expect(appointmentResult.getByText('通过 HTTPS 读取。',{exact:true})).toBeVisible();
  await expect(appointmentResult.getByRole('cell',{name:'已预约',exact:true})).toBeVisible();
  await expect(confirmAppointments).toHaveCount(0);
  assert.deepEqual((await appointmentCalls()).slice(3),[[compatibleAppointments,{}]]);

  // Enabling the setting on another page only establishes permission.
  const electricityCalls=async()=> (await calls()).filter(([op])=>op==='electricity_compatible').length;
  const priorElectricityCalls=await electricityCalls();
  await page.evaluate(()=>window.mountServices('academic','appointments-setting-off-page',true));
  await expect.poll(electricityCalls).toBe(priorElectricityCalls);
  assert.equal((await appointmentCalls()).length,4);

  await page.evaluate(()=>window.mountServices('academic','appointments-another-account'));
  await answer(appointmentOp,{transport:'https',items:[]});
  await btn('体育测试').click();
  await btn('体测预约记录').click();
   await expect(appointmentResult.getByText('暂无体测预约记录',{exact:true})).toBeVisible();
  await expect(appointmentResult.getByText(appointmentName,{exact:true})).toHaveCount(0);
  assert.deepEqual((await appointmentCalls()).slice(3),[[compatibleAppointments,{}],[appointmentOp,{}]]);

   await page.evaluate(()=>window.mountServices('life'));await answer('card_balance',{id:'00042',balance:7.25,source:'iportal'});await activeQuery();await expect(page.getByText('¥7.25',{exact:true})).toBeVisible();await expect(page.getByText('00042',{exact:true})).toBeVisible();await expect(page.getByText(/余额来源：学校个人门户（iPortal）/)).toBeVisible();await btn('校园卡流水').click();await answer('card_history',{source:'iportal',total:0,count:0,items:[]});await page.getByLabel('查询月份').fill('2026-03');await page.getByLabel('流水类型').selectOption('Recharge');await activeQuery();await expect(page.getByText('本次查询没有记录',{exact:true})).toBeVisible();assert.deepEqual((await calls()).at(-1),['card_history',{year:2026,month:3,history_type:'Recharge',source:'iportal'}]);
   await expect(page.getByText('学校个人门户（iPortal） · 金额单位：元 · 余额为交易时余额',{exact:true})).toBeVisible();
  await page.evaluate(()=>{window.answers.card_history=()=>Promise.reject('life:net-login:timeout')});await activeQuery();await expect(page.getByRole('alert')).toContainText('返回的诊断与本次流水查询不匹配');await expect(page.getByRole('alert')).toContainText('校园卡流水 · 学校个人门户');
   await page.getByLabel('流水来源').selectOption('pt');await answer('card_history',{source:'pt',total:0,count:0,items:[]});await activeQuery();await expect(page.getByText('校园门户（PT） · 金额单位：元 · 余额为交易时余额',{exact:true})).toBeVisible();assert.deepEqual((await calls()).at(-1)[1].source,'pt');
  // Changing an input invalidates the pending query. A delayed result must neither overwrite nor flash.
   await page.evaluate(()=>{window.answers.card_history=()=>new Promise(r=>window.finishOld=r)});await activeQuery();await expect(page.getByText(/刷新中 · 显示上次结果.*北京时间/)).toBeVisible();await page.getByLabel('查询月份').fill('2026-04');await page.evaluate(()=>window.finishOld({total:999,count:1,items:[{name:'旧记录不可见',date_time:'date',amount:999}]}));await expect(page.getByText('旧记录不可见')).toHaveCount(0);
  const detailsFor=name=>page.getByRole('region',{name:name+'查询结果',exact:true});
   const httpHint=page.getByText('此项查询需要 HTTP。可在设置中开启。',{exact:true});
  const portal=detailsFor('已用流量（门户）');
   const portalRefresh=()=>portal.locator('..').getByRole('button',{name:'刷新',exact:true}).click();
  await answer('net_portal_usage',{value:'7.25',unit:'G'});
  await answer('net_usage',{total_usage:'7GB',upload_usage:'1GB',download_usage:'6GB',base_package_surplus:13});
  const kbPerG=1024 ** 2, bytesPerG=1024 ** 3;
  const monthSmall='离线月记录', monthMedium='离线月记录 · 中流量', monthLarge='离线月记录 · 高流量';
  await answer('net_month_detail',{total:1.5 * bytesPerG,upload:0.5 * bytesPerG,download:kbPerG,items:[
    {app:monthSmall,total:128 * 1024,upload:16 * 1024,download:112 * 1024,percentage:.08},
    ...Array.from({length:24},(_,i)=>({app:'其他应用 '+(i+1),total:256,upload:0,download:256,percentage:0})),
    {app:monthMedium,total:272 * 1024,upload:256 * 1024,download:16 * 1024,percentage:.18},
    {app:monthLarge,total:kbPerG,upload:144 * 1024,download:880 * 1024,percentage:.67},
  ]});
  await answer('net_day_detail',{total:512 * 1024,upload:128 * 1024,download:384,items:[{app:'离线日记录',total:512,upload:128,download:384,percentage:1}]});
  await answer('net_orders',[{time:'2026-11',total_usage_bytes:9 * bytesPerG,upload_usage:0.5 * bytesPerG,download_usage:8.5 * bytesPerG,over_usage:0.25,should_pay:0}]);
  await answer('net_overdue',0);
  await answer('net_lock','Unknown');
  await answer('electricity_compatible',{value:'8度',transport:'http'});

  const mark=(await calls()).length;
  await btn('校园网').click();
  await expect(httpHint).toBeVisible();
  await expect(portal.getByText('7.25 G',{exact:true})).toBeVisible();
  await expect(portal.getByRole('link')).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'本月套餐',exact:true})).toBeVisible();
  const menu=page.getByRole('navigation',{name:'校园网查询项目'});
  await expect(menu.getByRole('button')).toHaveText(['已用流量（门户）','按月用量','按日用量','网络账单','网络欠费','网络锁定状态']);
  await answer('net_portal_usage',null);
  await portalRefresh();
   await expect(portal.getByRole('status')).toContainText('门户未提供流量数据');
  await expect(portal.locator('dd')).toHaveCount(0);
  for(const name of ['按日用量','网络账单','网络欠费','网络锁定状态','按月用量']) {
    await btn(name).click();
    await expect(httpHint).toBeVisible();
    await expect(detailsFor(name)).toHaveCount(0);
  }
  assert.deepEqual((await calls()).slice(mark),[['net_portal_usage',{}],['net_portal_usage',{}]]);

  const afterConsent=(await calls()).length;
  await page.evaluate(()=>window.mountServices('life','session',true));
  const monthly=detailsFor('按月用量');
  await expect(monthly.locator('dl dd')).toHaveText(['1.5 G','1 G','512 M']);
  await expect(monthly.getByRole('cell',{name:'128 M',exact:true})).toBeVisible();
  await btn('详情：离线月记录').click();
  await expect(page.getByRole('dialog').getByText('128 M',{exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  const appNames=monthly.locator('tbody tr td:first-child');
  const sortBy=column=>monthly.getByRole('button',{name:'按'+column+'排序',exact:true});
  await monthly.getByRole('button',{name:'下一页',exact:true}).click();
  await expect(appNames).toHaveText([monthMedium,monthLarge]);
  await sortBy('合计').click();
  await expect(sortBy('合计').locator('..')).toHaveAttribute('aria-sort','descending');
  await expect(sortBy('合计').locator('span')).toHaveText('↓');
  await expect(monthly.getByText('第 1 / 2 页',{exact:true})).toBeVisible();
  await expect(appNames.first()).toHaveText(monthLarge);
  await monthly.getByRole('searchbox').fill('离线月记录');
  await sortBy('合计').press('Enter');
  await expect(sortBy('合计').locator('..')).toHaveAttribute('aria-sort','ascending');
  await expect(sortBy('合计').locator('span')).toHaveText('↑');
  await expect(appNames).toHaveText([monthSmall,monthMedium,monthLarge]);
  for (const [column,ordered] of [
    ['上传',[monthMedium,monthLarge,monthSmall]], ['下载',[monthLarge,monthSmall,monthMedium]],
    ['占比',[monthLarge,monthMedium,monthSmall]],
  ]) {
    await sortBy(column).click();
    await expect(appNames).toHaveText(ordered);
    await expect(monthly.locator('th[aria-sort]')).toHaveCount(1);
    await expect(sortBy(column).locator('..')).toHaveAttribute('aria-sort','descending');
  }
  assert.deepEqual((await calls()).slice(afterConsent),[
    ['net_http_enable',{confirmed:true}],['net_month_detail',{year:2026,month:12}],
  ]);
  await page.getByLabel('查询月份').fill('2026-11');
  await activeQuery();
  await expect(detailsFor('按月用量')).toContainText('离线月记录');
  assert.deepEqual((await calls()).at(-1),['net_month_detail',{year:2026,month:11}]);
  for(const [name,message] of [
    ['按日用量','离线日记录'],['网络账单','2026-11'],['网络欠费','¥0.00'],['网络锁定状态','状态未知'],
  ]) {
    await btn(name).click();
    await expect(detailsFor(name)).toContainText(message);
    if (name==='按日用量') {
      const daily=detailsFor(name);
      await expect(daily.locator('dl dd')).toHaveText(['0.5 M','0.38 M','0.13 M']);
      await daily.getByRole('button',{name:'按占比排序',exact:true}).click();
      await expect(daily.locator('th[aria-sort]')).toHaveAttribute('aria-sort','descending');
      await expect(daily.getByRole('cell',{name:'0.5 M',exact:true})).toBeVisible();
    }
  }
  assert.deepEqual((await calls()).slice(afterConsent),[
    ['net_http_enable',{confirmed:true}],['net_month_detail',{year:2026,month:12}],
    ['net_month_detail',{year:2026,month:11}],['net_day_detail',{year:2026,month:12,day:7}],
    ['net_orders',{year:2026}],['net_overdue',{}],['net_lock',{}],
  ]);
  const electricityBefore=await electricityCalls();
   await btn('宿舍电量').click();
  await expect(detailsFor('宿舍剩余电量')).toContainText('8度');
  assert.equal(await electricityCalls(),electricityBefore+1);
  await btn('校园网').click();
  await page.getByLabel('校园网查询项目').getByRole('button',{name:'网络账单',exact:true}).click();
  for (const quantity of ['9 G','512 M','8.5 G','256 M','¥0.00']) {
    await expect(detailsFor('网络账单').getByRole('cell',{name:quantity,exact:true})).toBeVisible();
  }
  await page.evaluate(()=>{window.answers.net_orders=()=>Promise.reject('life:net-validate:connect')});
  await activeQuery();
  await expect(page.getByRole('alert')).toContainText('life:net-validate:connect');
  await expect(detailsFor('网络账单').getByRole('cell',{name:'9 G',exact:true})).toBeVisible();
  await btn('查看门户已用流量').click();
   await expect(portal.getByRole('status')).toContainText('门户未提供流量数据');
  await expect(detailsFor('本月套餐')).toContainText('13 GB');
  await answer('net_portal_usage',{value:'8.50',unit:'GB'});
  await portalRefresh();
  await expect(portal).toContainText('8.50 GB');
  await answer('email_portal_unread',2);
  const beforeMail=(await calls()).length;
  await btn('校园邮箱').click();
  const mail=detailsFor('未读邮件数（门户）');
  await expect(mail.getByText('2 封',{exact:true})).toBeVisible();
  await expect(page.getByRole('navigation',{name:'校园邮箱查询项目'}).getByRole('button')).toHaveText(['未读邮件数（门户）']);
  assert.deepEqual((await calls()).slice(beforeMail),[['email_portal_unread',{}]]);
  await expect(mail.getByRole('link')).toHaveCount(0);
  await answer('email_portal_unread',0);await activeQuery();
  await expect(mail.getByText('0 封',{exact:true})).toBeVisible();
  await answer('email_portal_unread',null);await activeQuery();
   await expect(mail.getByRole('status')).toContainText('门户未提供未读数');
  await expect(mail.locator('dd')).toHaveCount(0);
  const rejectMail=raw=>page.evaluate(raw=>{window.answers.email_portal_unread=()=>Promise.reject(new Error(raw))},raw);
  const alert=page.getByRole('alert');
   for(const [cause,reason] of [['timeout','超时'],['http-403','拒绝访问'],['http-503','HTTP 503'],['format','数据格式'],['rejected','学校拒绝本次查询']]) {
    const code=`life:summary-mail:${cause}`;await rejectMail(code);await activeQuery();
    await expect(alert).toContainText(reason);await expect(alert).toContainText('失败步骤：从个人门户读取未读邮件数量');
     await expect(alert.locator('code')).toHaveText(code);await expect(mail.getByRole('status')).toContainText('门户未提供未读数');
  }
  for(const raw of ['life:summary-mail:timeout:Cookie=PRIVATE','life:PRIVATE:http-401','life:summary-mail:http-403\nPRIVATE','unexpected PRIVATE']) {
     await rejectMail(raw);await activeQuery();await expect(alert).toContainText('查询失败');
    await expect(alert.locator('code')).toHaveCount(0);assert.doesNotMatch(await page.locator('main').innerHTML(),/PRIVATE|life:|可回报代码/);
  }
  assert.ok((await calls()).slice(beforeMail).every(([op])=>op==='email_portal_unread'));
  await page.evaluate(()=>window.mountServices('life','session',false));
   await btn('宿舍电量').click();await page.evaluate(()=>{window.answers.electricity=()=>Promise.reject(new Error('network: private diagnostics'))});await activeQuery();await expect(page.getByRole('alert')).toContainText('无法连接学校系统');await expect(page.getByText(/private diagnostics/)).toHaveCount(0);
   await answer('electricity','仅测试的电量单位');await btn('重试').click();await expect(page.getByText('仅测试的电量单位',{exact:true})).toBeVisible();await page.evaluate(()=>window.mountServices('life','new-session'));await expect(page.getByText('仅测试的电量单位')).toHaveCount(0);await expect(page.getByRole('heading',{name:'校园卡余额'})).toBeVisible();
  assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>window.writes),[]);console.log('PASS: args, drilldowns, table filter, focus/Escape, read-only restriction, sources, empty/zero/error, retry, stale responses, account remount, three layouts.');
} finally {await browser.close()}

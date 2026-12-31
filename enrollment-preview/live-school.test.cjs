'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {
  parseAuthorization,inspectReply,isExactSelection,requestControl,primeSchoolSession,
  findSchoolConfirmation,clickSchoolSelection,
}=require('./live-school.cjs');
const ticket='ST-ExampleSynthetic123';
const school='http://hdjw.hnu.edu.cn';
const callbackUrl=school+'/jsxsd/sso.jsp?ticket='+ticket;
const auth=parseAuthorization({ticketUrl:callbackUrl,account:'123456789012'});
const section='CS234Ⅱ-01';
const operation='/jsxsd/xsxkkc/ggxxkxkOper';
const frame={};
const query=new URLSearchParams({kcid:'TEST',cfbs:'0',jx0404id:section,xkzy:'0',trjf:'0'});

function makeRequest(url, options={}) {
  return {url:()=>url,method:()=>options.method||'GET',frame:()=>options.frame||frame,
    resourceType:()=>options.type||'xhr',isNavigationRequest:()=>!!options.navigation,
    headers:()=>options.headers||{}};
}
function makeRoute(request,status=200,headers={},body='') {
  const calls=[];
  return {calls,request:()=>request,abort:()=>{calls.push(['abort']);},
    fetch:opts=>{calls.push(['fetch',opts]);return {
      status:()=>status,ok:()=>status>=200&&status<300,headers:()=>headers,text:async()=>body,
    }},
    fulfill:opts=>{calls.push(['fulfill',opts]);}};
}

test('school accepts only the registered callback with a single service ticket',()=>{
  assert.ok(auth);
  for(const url of [
    callbackUrl.replace('http:','https:'),callbackUrl.replace('/sso.jsp','/other.jsp'),
    callbackUrl+'&redirect=http%3A%2F%2Fexample.com',callbackUrl+'#fragment',
    callbackUrl.replace('hdjw.hnu.edu.cn','hdjw.hnu.edu.cn.example.com'),
    callbackUrl.replace('hdjw.hnu.edu.cn','example.com@hdjw.hnu.edu.cn'),
    callbackUrl.replace('hdjw.hnu.edu.cn','hdjw.hnu.edu.cn:8080'),
    callbackUrl.replace(ticket,'synthetic'),
  ]) assert.equal(parseAuthorization({ticketUrl:url,account:'123456789012'}),null,url);
});

function fakeSchoolContext(statuses) {
  const calls = [];
  const context = {request:{async get(url, options) {
    const index = calls.filter(call=>call[0]==='get').length;
    calls.push(['get', String(url), options]);
    const status = statuses[index];
    assert.notEqual(status, undefined, 'unexpected preflight request');
    return {
      status:()=>status,
      ok:()=>status>=200&&status<300,
      headers:()=>({}),
      async dispose(){ calls.push(['dispose', String(url)]); },
    };
  }}};
  return {context, calls};
}

test('initializes the same school context at the homepage and bare SSO before using a ticket',async()=>{
  const {context,calls}=fakeSchoolContext([200,200]);
  await primeSchoolSession(context);
  const home=school+'/jsxsd/framework/xsMainV.htmlx';
  const sso=school+'/jsxsd/sso.jsp';
  assert.deepEqual(calls.map(([action,url])=>[action,url]),[
    ['get',home],['dispose',home],['get',sso],['dispose',sso],
  ]);
  for(const [action,url,options] of calls) {
    if(action!=='get')continue;
    assert.equal(options.maxRedirects,0);
    assert.equal(options.maxRetries,0);
    assert.equal(new URL(url).search,'');
  }
});

test('stops preflight on a school server error and disposes the failing response',async()=>{
  const {context,calls}=fakeSchoolContext([500]);
  await assert.rejects(primeSchoolSession(context));
  assert.deepEqual(calls.map(call=>call[0]),['get','dispose']);
});

test('reply uses explicit business errors and never echoes arbitrary school text',()=>{
  assert.equal(inspectReply({success:true,message:'选课成功！'}).kind,'success');
  assert.equal(inspectReply({success:true}).kind,'unknown');
  assert.deepEqual(inspectReply({success:false,message:'选课失败：选课学分不能超过 28 学分。'}),{
    kind:'credit-limit',code:'school-credit-limit',creditLimit:28,message:'学校返回学分超限（28 学分）。'
  });
  assert.equal(inspectReply({success:false,message:'选课失败：人数已满。'}).code,'school-full');
  assert.match(inspectReply({success:false,message:'选课失败：SECRET'}).message,/^学校返回选课失败/);
});

test('capture recognizes exactly one observed business operation for the chosen ID and frame',()=>{
  const url=school+operation+'?'+query;
  assert.equal(isExactSelection(makeRequest(url),frame,section,operation),true);
  assert.equal(isExactSelection(makeRequest(url.replace('http:','https:')),frame,section,operation),true);
  assert.equal(isExactSelection(makeRequest(url),{},section,operation),false);
  assert.equal(isExactSelection(makeRequest(url),frame,'CS234Ⅱ-02',operation),false);
  assert.equal(isExactSelection(makeRequest(url,{method:'POST'}),frame,section,operation),false);
  assert.equal(isExactSelection(makeRequest(url.replace('hdjw.hnu.edu.cn','hdjw-hnu-edu-cn.hnu.edu.cn')),frame,section,operation),false);
  assert.equal(isExactSelection(makeRequest(url.replace('hdjw.hnu.edu.cn','example.com')),frame,section,operation),false);
  assert.equal(isExactSelection(makeRequest(url+'&jx0404id=CS234-02'),frame,section,operation),false);
});

test('auth route forwards at most once and refuses off-campus redirects or ticket leaks',async()=>{
  for(const location of [
    'http://example.com/jsxsd/framework/xsMainV.htmlx',
    'https://example.com/jsxsd/framework/xsMainV.htmlx',
    'http://hdjw-hnu-edu-cn.hnu.edu.cn/jsxsd/framework/xsMainV.htmlx',
    school+'/jsxsd/framework/xsMainV.htmlx?ticket='+ticket,
    'https://example.com/?ticket='+ticket,
  ]) {
    const slot={};
    const handle=requestControl(auth,slot);
    const callback=makeRoute(makeRequest(auth.url.href,{navigation:true,type:'document'}),302,{location});
    await handle(callback);
    assert.deepEqual(callback.calls.map(c=>c[0]),['fetch','abort']);
    assert.equal(callback.calls[0][1].maxRedirects,0);
    assert.equal(callback.calls[0][1].maxRetries,0);
    assert.ok(slot.transportBlocked||slot.navigationBlocked);
    const replay=makeRoute(makeRequest(auth.url.href,{navigation:true,type:'document'}));
    await handle(replay);
    assert.deepEqual(replay.calls,[['abort']]);
  }
});

test('records the actual HTTP 500 returned by the one-time callback',async()=>{
  const slot={};
  const handle=requestControl(auth,slot);
  const callback=makeRoute(makeRequest(auth.url.href,{navigation:true,type:'document'}),500);
  await handle(callback);
  assert.equal(slot.callbackStatus,500);
  const replay=makeRoute(makeRequest(auth.url.href,{navigation:true,type:'document'}));
  await handle(replay);
  assert.deepEqual(replay.calls,[['abort']]);
});

test('auth uses a fresh official navigation and removes the ticket-bearing referrer',async()=>{
  for(const origin of [school,'https://hdjw.hnu.edu.cn','https://hdjw-hnu-edu-cn.hnu.edu.cn']) {
    const handle=requestControl(auth,{});
    const dest=origin+'/jsxsd/framework/xsMainV.htmlx';
    const callback=makeRoute(makeRequest(auth.url.href,{navigation:true,type:'document'}),302,{location:dest});
    await handle(callback);
    assert.equal(callback.calls[0][1].maxRedirects,0);
    assert.equal(callback.calls[1][1].status,200);
    assert.match(callback.calls[1][1].body,/location\.replace/);
    assert.ok(!callback.calls[1][1].body.includes(ticket));
    const next=makeRoute(makeRequest(dest,{navigation:true,type:'document',headers:{referer:auth.url.href}}));
    await handle(next);
    assert.equal(next.calls[0][1].headers.referer,undefined);
    assert.equal(next.calls[0][1].maxRedirects,0);
  }
});

test('official session distrusts manual, unexpected, duplicate, and redirect submissions',async()=>{
  const slot={};
  const handle=requestControl(auth,slot);
  const url=school+operation+'?'+query;
  const manual=makeRoute(makeRequest(url));
  await handle(manual);
  assert.deepEqual(manual.calls,[['abort']]);
  const drop=makeRoute(makeRequest(school+'/jsxsd/xsxkjg/xstkOper'));
  await handle(drop);
  assert.deepEqual(drop.calls,[['abort']]);
  Object.assign(slot,{dispatch:true,section,operation,frame});
  const wrong=makeRoute(makeRequest(url.replace('CS234','CS235')));
  await handle(wrong);
  assert.deepEqual(wrong.calls,[['abort']]);
  const actual=makeRoute(makeRequest(url),302,{location:url});
  await handle(actual);
  assert.deepEqual(actual.calls.map(c=>c[0]),['fetch','abort']);
  assert.equal(slot.writing,actual.request());
  const duplicate=makeRoute(makeRequest(url));
  await handle(duplicate);
  assert.deepEqual(duplicate.calls,[['abort']]);
});

test('reads the credit limit from the original routed school response and forwards only one selection',async()=>{
  const slot={dispatch:true,section,operation,frame};
  const handle=requestControl(auth,slot);
  const url=school+operation+'?'+query;
  const body=JSON.stringify({success:false,message:'选课失败：选课学分不能超过 26.5 学分。'});
  const original=makeRoute(makeRequest(url),200,{'content-type':'text/html;charset=UTF-8'},body);
  await handle(original);
  assert.equal(slot.outcome?.kind,'credit-limit');
  assert.equal(slot.outcome?.code,'school-credit-limit');
  assert.equal(slot.outcome?.creditLimit,26.5);
  assert.deepEqual(original.calls.map(c=>c[0]),['fetch','fulfill']);
  assert.equal(original.calls[0][1].maxRetries,0);
  assert.equal(original.calls[0][1].maxRedirects,0);
  const duplicate=makeRoute(makeRequest(url),200,{},JSON.stringify({success:true,message:'选课成功！'}));
  await handle(duplicate);
  assert.deepEqual(duplicate.calls,[['abort']]);
  assert.equal(slot.outcome?.creditLimit,26.5);
});

const schoolConfirmationText='提示：你确认选择当前课程班级？';
function confirmationFrame(origin,dialogs) {
  const nodes=dialogs.map(({text=schoolConfirmationText,visible=true,enabled=true,buttonCount=1}={})=>{
    const button={count:async()=>buttonCount,isVisible:async()=>true,isEnabled:async()=>enabled};
    return {
      button,
      isVisible:async()=>visible,
      locator(selector) {
        if(selector==='.layui-layer-content')return {count:async()=>1,innerText:async()=>text};
        assert.equal(selector,'.layui-layer-btn');
        return {getByText(label,options){
          assert.equal(label,'确认');
          assert.equal(options.exact,true);
          return button;
        }};
      },
    };
  });
  const frame={
    url:()=>origin+'/jsxsd/xsxk/newXsxkzx',
    locator(selector){
      assert.equal(selector,'.layui-layer.qz-message-box.confirm');
      return {count:async()=>nodes.length,nth:index=>nodes[index]};
    },
  };
  return {frame,nodes};
}

test('recognizes only the exact school confirmation prompt and excludes unrelated or off-site dialogs',async()=>{
  const legitimate=confirmationFrame(school,[{}]);
  const wrongPrompt=confirmationFrame(school,[{text:'提示：你确认退选当前课程班级？'}]);
  const offSite=confirmationFrame('https://example.org',[{}]);
  const noConfirmation={button:null,ambiguous:false};
  assert.deepEqual(await findSchoolConfirmation({frames:()=>[wrongPrompt.frame,offSite.frame]}),noConfirmation);
  assert.deepEqual(await findSchoolConfirmation({frames:()=>[legitimate.frame,wrongPrompt.frame,offSite.frame]}),{
    button:legitimate.nodes[0].button,ambiguous:false,
  });
});

test('rejects multiple confirmations and ambiguous buttons in a real school dialog',async()=>{
  for(const dialogs of [[{},{}],[{buttonCount:2}],[{enabled:false}]]) {
    const {frame}=confirmationFrame(school,dialogs);
    assert.deepEqual(await findSchoolConfirmation({frames:()=>[frame]}),{button:null,ambiguous:true});
  }
});

test('uses one official confirmation after clicking a selected teaching section',async()=>{
  const slot={};
  let targetClicks=0,confirmationClicks=0;
  const {frame,nodes}=confirmationFrame(school,[{}]);
  const actions=[];
  const target={
    evaluate:async()=>{actions.push('scroll');},
    click:async()=>{actions.push('click');targetClicks++;}
  };
  nodes[0].button.click=async()=>{
    confirmationClicks++;
    slot.writing=makeRequest(school+operation+'?'+query);
  };
  await clickSchoolSelection(target,{frames:()=>targetClicks?[frame]:[]},slot,()=>false);
  assert.equal(targetClicks,1);
  assert.equal(confirmationClicks,1);
  assert.ok(slot.writing);
  assert.deepEqual(actions,['scroll','click']);
});

test('uses the school confirmation if the click timed out after opening it',async()=>{
  const slot={};
  let opened=false;
  const {frame,nodes}=confirmationFrame(school,[{}]);
  const target={
    evaluate:async()=>{},
    click:async()=>{opened=true;throw Error('simulated click timeout');}
  };
  nodes[0].button.click=async()=>{slot.writing=makeRequest(school+operation+'?'+query);};
  const result=await clickSchoolSelection(target,{frames:()=>opened?[frame]:[]},slot,()=>false);
  assert.equal(result,null);
  assert.ok(slot.writing);
});

test('does not click the target when an official confirmation is already open',async()=>{
  const {frame}=confirmationFrame(school,[{}]);
  const target={click:async()=>{assert.fail('must not act on an existing prompt');}};
  assert.deepEqual(
    await clickSchoolSelection(target,{frames:()=>[frame]},{},()=>false),
    {code:'school-confirmation-ambiguous'},
  );
});

'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createLiveNavigation,courseCode,matchesQuery,openRoundDestination,schoolTime,selectOpenRound}=require('./live-navigation.cjs');

const base='http://hdjw.hnu.edu.cn';
const sample={jx0502zbid:'fixtureRound',xkzt:'1',xkkssj:'2026-12-31 12:30',xkjzsj:'2026-12-31 14:30'};
const atOne=Date.parse('2026-12-31T05:00:00Z');
const envelope=(data,count=data.length)=>({code:'0',count,data});
const entryLocation=base+'/jsxsd/framework/xsrkxz.htmlx';
const schoolEntryHref='/jsxsd/xsxk/xklc_list?fixture=school-view';

test('recognizes the same-school round link and retains its query parameters',()=>{
  const isSchool=url=>[base,'https://hdjw.hnu.edu.cn'].includes(url.origin);
  assert.equal(String(openRoundDestination(schoolEntryHref,entryLocation,isSchool)),base+schoolEntryHref);
  assert.equal(String(openRoundDestination('../xsxk/xklc_list?fixture=school-view',entryLocation,isSchool)),base+schoolEntryHref);
  for (const href of [
    'https://hdjw.hnu.edu.cn'+schoolEntryHref,
    'http://other.example'+schoolEntryHref,
    '/jsxsd/xsxk/xklc_list_wrong?fixture=school-view',
    '/different?next='+encodeURIComponent(schoolEntryHref),
  ]) assert.ok(!openRoundDestination(href,entryLocation,isSchool));
});

test('selects only one enabled school round within the China-time opening window',()=>{
  assert.equal(schoolTime('2026-12-31 12:30'),Date.parse('2026-12-31T04:30:00Z'));
  assert.ok(Number.isNaN(schoolTime('2026-02-31 12:30')));
  assert.deepEqual(selectOpenRound(envelope([sample]),atOne),{id:'fixtureRound'});
  assert.equal(selectOpenRound(envelope([sample]),atOne-3600000).code,'school-round-not-open');
  assert.equal(selectOpenRound(envelope([sample]),Date.parse('2026-12-31T06:30:00Z')).code,'school-round-not-open');
  assert.equal(selectOpenRound(envelope([{...sample,xkzt:'0'}]),atOne).code,'school-round-not-open');
  assert.equal(selectOpenRound(envelope([sample],2),atOne).code,'school-round-ambiguous');
  assert.equal(selectOpenRound(envelope([sample,{...sample,jx0502zbid:'otherRound'}]),atOne).code,'school-round-ambiguous');
  assert.equal(selectOpenRound(envelope([{...sample,xkkssj:'later'}]),atOne).code,'school-round-unverified');
  assert.equal(selectOpenRound(envelope([],null),atOne).code,'school-round-unverified');
});

test('search parameters support school double encoding while final choice keeps the full section',()=>{
  const section='AA-101Ⅱ-07';
  assert.equal(courseCode(section),'AA-101Ⅱ');
  assert.equal(courseCode('AA-101Ⅱ'),null);
  assert.ok(matchesQuery(encodeURI(encodeURI('AA-101Ⅱ')),'AA-101Ⅱ'));
  assert.equal(matchesQuery('AA-101Ⅱ-08','AA-101Ⅱ-07'),false);
  assert.equal(matchesQuery('%F','AA-101Ⅱ'),false);
});

function locator(count=1,click=async()=>{},fill=async()=>{},href=null) {
  const value={
    count:async()=>count,isVisible:async()=>!!count,isEnabled:async()=>!!count,click,fill,
    getAttribute:async attribute=>attribute==='href'?href:null,
  };
  value.filter=()=>value;
  value.nth=index=>{assert.equal(index,0);return value};
  return value;
}

for (const newPage of [false,true]) test('uses the official active round controls, popup='+newPage,async()=>{
  let active='/jsxsd/framework/xsrkxz.htmlx';
  let resolveRound;
  const clicks=[];
  const pages=[];
  let centerPage;
  const page={
    context:()=>context,url:()=>base+active,mainFrame:()=>page,page:()=>page,
    locator:selector=>{
      if (selector.startsWith('a[')) return locator(1,async()=>{
        clicks.push('entry');
        active=schoolEntryHref;
        resolveRound({
          ok:()=>true,url:()=>base+'/jsxsd/xsxk/xklc_list_data',
          request:()=>({method:()=> 'GET',resourceType:()=> 'xhr',frame:()=>page}),
          json:async()=>envelope([{...sample,xkkssj:'2025-01-01 00:00',xkjzsj:'2090-01-01 00:00'}])
        });
      },async()=>{},schoolEntryHref);
      if (selector.startsWith('.layui-table-fixed-r')) return locator(0);
      assert.match(selector,/fixtureRound/);
      return locator(1,async()=>{
        clicks.push('active round');
        if(newPage) {
          centerPage={url:()=>base+'/jsxsd/xsxk/newXsxkzx'};
          pages.push(centerPage);
        } else {
          active='/jsxsd/xsxk/newXsxkzx';
          centerPage=page;
        }
      });
    },
  };
  pages.push(page);
  const context={
    pages:()=>pages,
    waitForEvent:(name,{predicate})=>new Promise(resolve=>{
      assert.equal(name,'response');
      resolveRound=response=>{assert.ok(predicate(response));resolve(response)};
    }),
  };
  const tree=createLiveNavigation({
    isSchool:url=>url.origin===base,
    verifiedPages:async()=>centerPage?[centerPage]:[],
  });
  assert.ok(tree.hasReachedEntry(context));
  const result=await tree.enterRound(page,'000000000000',{until:Date.now()+2000,cancelled:()=>false});
  assert.deepEqual(result,{page:centerPage,limit:Date.parse('2090-01-01T00:00:00+08:00'),
    roundId:'fixtureRound',roundUrl:base+'/jsxsd/xsxk/xklc_list_data'});
  assert.deepEqual(clicks,['entry','active round']);
});

test('finds the exact intended class through the read-only school search',async()=>{
  const actions=[];
  const section='AA-101Ⅱ-07';
  const chosen={value:'exact section only'};
  let finished=false,resolveQuery;
  const frame={
    url:()=>base+'/jsxsd/xsxkkc/getBxqjxk',
    locator:selector=>{
      if (selector.startsWith('input')) return locator(1,async()=>{},async code=>actions.push(code));
      assert.match(selector,/queryKxkcList/);
      return locator(1,async()=>{
        actions.push('search');
        finished=true;
        resolveQuery({
          ok:()=>true,
          url:()=>base+'/jsxsd/xsxkkc/xsxkBxqjhxk?kcxx='+encodeURIComponent(encodeURIComponent(encodeURIComponent('AA-101Ⅱ'))),
          request:()=>({method:()=> 'POST',frame:()=>frame}),
        });
      });
    },
  };
  const page={
    frames:()=>[frame],
    waitForResponse:predicate=>new Promise(resolve=>{
      resolveQuery=response=>{assert.ok(predicate(response));resolve(response)};
    }),
  };
  const tree=createLiveNavigation({
    isSchool:url=>url.origin===base,
    exactRow:async(_,requested)=>{ assert.equal(requested,section);return finished?chosen:null; }
  });
  assert.deepEqual(await tree.findTarget(page,section,{until:Date.now()+2000,cancelled:()=>false}),{chosen});
  assert.deepEqual(actions,['AA-101Ⅱ','search']);
});

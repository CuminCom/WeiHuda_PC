import assert from 'node:assert/strict';
import test from 'node:test';
import {roomDateLoader,termLoader} from './termDefaults.ts';

const autumn={year:'2026-2027',term:'Autumn',start_date:'2026-09-06T00:00:00',end_date:'2027-01-16T23:59:59'};

test('room dates use the exact Beijing-day response across teaching weeks, with Sunday sent as 7',async()=>{
  const seen=[];
  const call=async(op,args)=>{seen.push([op,args]);return {...autumn,week:{'2026-12-09':14,'2026-12-12':14,'2026-12-13':15}[args.date]};};
  const room=roomDateLoader(call);
  assert.deepEqual(await Promise.all([termLoader(call)('2026-12-09'),room('2026-12-09')]),[
    {xn:'2026',xq:'1'},{xn:2026,xq:1,week:14,day:3},
  ]);
  assert.deepEqual(await room('2026-12-12'),{xn:2026,xq:1,week:14,day:6});
  assert.deepEqual(await room('2026-12-13'),{xn:2026,xq:1,week:15,day:7});
  assert.deepEqual(seen,['2026-12-09','2026-12-12','2026-12-13'].map(date=>['get_term_info',{date}]));
});

test('room dates distinguish holidays, unconfirmed dates, and unavailable or malformed calendars',async()=>{
  const room=roomDateLoader(async(_op,{date})=>{
    if (date==='2027-01-18') return {...autumn,term:'WinterVacation',start_date:`${date}T00:00:00`,end_date:`${date}T23:59:59`,week:0};
    if (date==='2027-01-20') throw 'network: synthetic';
    if (date==='2026-12-17') return null;
    return {...autumn,week:16};
  });
  for (const [date,reason] of [['2027-01-18',/寒假.*没有教学周/],['2027-01-19',/超出已确认/],['2027-01-20',/无法读取/],['2026-12-17',/无法读取/]]) {
    const result=await room(date);
    assert.deepEqual(Object.keys(result),['reason']);
    assert.match(result.reason,reason);
  }
});

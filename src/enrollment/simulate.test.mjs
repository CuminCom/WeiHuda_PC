import assert from 'node:assert/strict';
import test from 'node:test';
import {simulate} from './simulate.ts';

const row=(id,code,periods=[1,2],weeks=[1,3],credits=2)=>({id,code,name:id,teacher:'示例',credits,meet:[{day:1,periods,weeks}]});
function run(rows,ids,existing=[],baseline=0,limit=6){
  const catalog=new Map(rows.map(course=>[course.id,course]));
  return simulate(ids.map(([id,remaining])=>({id,remaining})),catalog,existing,baseline,limit);
}

test('skips full, retains alternate and stops at credit limit',()=>{
  const rows=[row('A-01','A'),row('A-02','A'),row('A-03','A'),row('B-01','B',[3,4]),row('C-01','C',[6,7])];
  const result=run(rows,[['A-01',0],['A-02',1],['A-03',1],['B-01',1],['C-01',1]],[],0,4);
  assert.deepEqual(result.results.map(r=>r.status),['模拟余量为零，跳过','模拟选中','同课程已有教学班，跳过','模拟选中','已达学分上限，停止']);
  assert.equal(result.credits,4);
});

test('same period on different weeks fits; conflicts with both existing and new classes',()=>{
  const rows=[row('A-01','A'),row('B-01','B',[2,3]),row('C-01','C',[1,2],[2,4]),row('D-01','D',[2],[4])];
  const result=run(rows,[['B-01',1],['C-01',1],['D-01',1]],['A-01'],2,8);
  assert.deepEqual(result.results.map(r=>r.selected),[false,true,false]);
  assert.match(result.results[2].status,/时间冲突/);
});

test('unmatched existing class blocks simulation',()=>{
  assert.match(run([row('A-01','A')],[['A-01',1]],['X-01'],2).results[0].status,/暂停演练/);
});

test('already at the credit limit stops the first target and leaves the second unattempted',()=>{
  const rows=[row('A-01','A'),row('B-01','B',[3,4])];
  const result=run(rows,[['A-01',1],['B-01',1]],[],6,6);
  assert.deepEqual(result.results.map(r=>r.status),['已达学分上限，停止','未尝试，已达学分上限']);
  assert.ok(result.results.every(row=>!row.selected));
});

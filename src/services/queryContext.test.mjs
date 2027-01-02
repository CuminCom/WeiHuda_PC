import {test} from 'node:test';
import assert from 'node:assert/strict';
import {matchesServiceQuery} from './queryContext.ts';

test('only the selected read, with exactly its original conditions, can resume',()=>{
  const bill={page:'life',view:'net_orders',op:'net_orders',args:{year:2024},http:true};
  assert.equal(matchesServiceQuery(bill,'net_orders',{year:2024}),true);
  assert.equal(matchesServiceQuery(bill,'net_orders',{year:2026}),false);
  assert.equal(matchesServiceQuery(bill,'net_usage',{}),false);
  assert.equal(matchesServiceQuery(bill,'net_http_enable',{confirmed:true}),false);
  assert.equal(matchesServiceQuery({...bill,args:undefined},'net_orders',{year:2024}),false);
});

test('detail restore is scoped to the leaf and never rewrites one-time HTTP consent',()=>{
  const grade={op:'grades',args:{xn:2025,xq:2},context:''};
  const detail={op:'grade_detail',args:{jx0404id:'fixture-id'},context:'合成课程'};
  const context={page:'academic',view:'grades',op:'grades',args:grade.args,path:[grade,detail]};
  assert.equal(matchesServiceQuery(context,'grade_detail',{jx0404id:'fixture-id'}),true);
  assert.equal(matchesServiceQuery(context,'grades',grade.args),false);
  const gym={page:'academic',view:'gym_grade',op:'gym_grade',args:{xn:2026}};
  assert.equal(matchesServiceQuery(gym,'gym_grade',{xn:2026,allow_http:true}),false);
  assert.equal(matchesServiceQuery(gym,'gym_grade_compatible',{xn:2026}),false);
  assert.equal(matchesServiceQuery({...gym,http:true},'gym_grade_compatible',{xn:2026}),true);
});

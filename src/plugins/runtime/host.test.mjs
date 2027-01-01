import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('./host.ts',import.meta.url),'utf8');
const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
const {evaluationPreviewAllows,PluginHostBridge}=await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const render='ui.render', read='campus.evaluation.read', write='campus.evaluation.write';
const view={protocol:1,title:'fixture',nodes:[]};
const payload={taskId:'task',batchId:'batch',courseIds:['course'],courseId:'course'};

for(const [mode,expected] of [['read-only',[]],['stage-only',['stageCourseEvaluation']],['normal',['stageCourseEvaluation','submitEvaluationTask']]]){
 test(`${mode}: render and read stay available, writes are restricted`,async()=>{
  const called=[],results=[],views=[];
  const bridge=new PluginHostBridge('fixture',new Set([render,read,write]),{
   async invokePluginCapability(_id,_cap,operation){called.push(operation);return {};}
  },(cap,operation)=>evaluationPreviewAllows(mode,cap,operation));
  const handle=event=>bridge.handle({protocol:1,...event},v=>results.push(v),v=>views.push(v));
  await handle({type:'plugin.view',view});
  for(const [capability,operation] of [[read,'listTasks'],[write,'stageCourseEvaluation'],[write,'submitEvaluationTask']]){
   await handle({type:'plugin.capability.request',requestId:operation,capability,operation,payload});
  }
  assert.deepEqual(views,[{...view,showTitle:true}]);
  assert.deepEqual(called,['listTasks',...expected]);
  assert.deepEqual(results.map(r=>r.ok),[true,expected.includes('stageCourseEvaluation'),expected.includes('submitEvaluationTask')]);
 });
}

test('draft and enrollment state calls do not release a pending plan confirmation',async()=>{
 const read='campus.enrollment.read',submit='campus.enrollment.submit',storage='storage.local';
 const busy=[],calls=[],results=[];
 let confirm;
 const bridge=new PluginHostBridge('fixture',new Set([render,read,submit,storage]),{
  async invokePluginCapability(_id,_cap,operation){
   calls.push(operation);
   if(operation==='confirmPlan')return new Promise(resolve=>{confirm=resolve;});
   return {};
  }
 },undefined,flag=>busy.push(flag));
 const call=(capability,operation)=>bridge.handle({protocol:1,type:'plugin.capability.request',requestId:operation,capability,operation,payload:{}},value=>results.push(value),()=>{});
 const plan=call(submit,'confirmPlan');
 await call(read,'getState');
 await call(storage,'saveDraft');
 await call(read,'confirmPlan');
 assert.deepEqual(calls,['confirmPlan','getState','saveDraft']);
 assert.deepEqual(results.map(result=>result.ok),[true,true,false]);
 assert.deepEqual(busy,[true]);
 confirm({});
 await plan;
 assert.deepEqual(busy,[true,false]);
});

test('malformed plugin views report a display failure without exposing the message',async()=>{
 const bridge=new PluginHostBridge('fixture',new Set([render]),{});
 await assert.rejects(bridge.handle({protocol:1,type:'plugin.view',view:{...view,nodes:[{type:'raw-html'}]}},()=>{},()=>{
  assert.fail('invalid view was published');
 }),{message:'当前客户端无法显示此插件。',kind:'view'});
 await assert.rejects(bridge.handle({protocol:1,type:'plugin.error',code:'WASM_EVENT_FAILED',message:'fixture-only error data'},()=>{},()=>{}),
  {message:'插件运行失败。',kind:'worker'});
});

test('terminal write stops and plugin capability responses retain separate paths',async()=>{
 const results=[];
 const adapter={async invokePluginCapability(){throw new Error('evaluation-write-stopped: 已停止后续提交。请刷新课程列表核对。');}};
 const bridge=new PluginHostBridge('fixture',new Set([write]),adapter);
 const call=(target,payloadOverride=payload)=>target.handle({protocol:1,type:'plugin.capability.request',requestId:'id',capability:write,operation:'submitEvaluationTask',payload:payloadOverride},message=>results.push(message),()=>{});
 await call(new PluginHostBridge('fixture',new Set(),adapter));
 await call(bridge,{});
 assert.deepEqual(results.map(result=>result.error),[
  {code:'CAPABILITY_DENIED',message:'该插件未获准执行此操作。'},
  {code:'CAPABILITY_DENIED',message:'请求超出本批次已选课程范围。'},
 ]);
 await assert.rejects(call(bridge),{message:'已停止后续提交。请刷新课程列表核对。'});
 assert.equal(results.length,2);
 await call(new PluginHostBridge('fixture',new Set([write]),{async invokePluginCapability(){throw 'evaluation-confirm-cancelled: 已取消本轮评教暂存。';}}));
 assert.deepEqual(results.at(-1).error,{code:'USER_CANCELLED',message:'已取消本轮评教暂存。'});
});

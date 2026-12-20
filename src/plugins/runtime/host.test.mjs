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

import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('./host.ts',import.meta.url),'utf8');
const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
const {validatePluginView}=await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const view=table=>validatePluginView({protocol:1,title:'Courses',nodes:[table]}).nodes[0];

test('table node bounds strings and retains validated row controls',()=>{
 const long='x'.repeat(5000);
 const result=view({type:'table',headers:[long,'操作'],rows:[{id:'row-1',cells:[long],selection:{id:'select-1',checked:true},action:{id:'open-1',label:long}}]});
 assert.equal(result.headers[0].length,4000);
 assert.equal(result.rows[0].cells[0].length,4000);
 assert.equal(result.rows[0].action.label.length,4000);
 assert.deepEqual(result.rows[0].selection,{id:'select-1',checked:true,disabled:false});
 assert.equal(result.rows[0].action.id,'open-1');
});

test('table node rejects excessive rows and invalid event ids',()=>{
 assert.throws(()=>view({type:'table',headers:['课程'],rows:Array.from({length:201},(_,i)=>({id:String(i),cells:['课程']}))}),/组件字段无效/);
 assert.throws(()=>view({type:'table',headers:['课程'],rows:[{id:'row',cells:['课程'],selection:{id:'x'.repeat(513),checked:false}}]}),/组件字段无效/);
});

test('overview controls preserve mixed selection and only accept buttons in dialogs',()=>{
 const selectAll={id:'select-all',checked:false,indeterminate:true,disabled:false};
 assert.deepEqual(view({type:'table',headers:['序号'],rows:[],selectAll}).selectAll,selectAll);
 const button={type:'button',id:'rating:100',label:'100%',action:'click'};
 assert.equal(view({type:'dialog',title:'批量改为',closeId:'close-ratings',items:[button]}).items[0].id,'rating:100');
 assert.throws(()=>view({type:'dialog',title:'批量改为',closeId:'close-ratings',items:[{type:'text',text:'100%'}]}),/组件字段无效/);
});

test('view title visibility defaults to true and accepts explicit boolean values',()=>{
 const base={protocol:1,title:'Courses',nodes:[]};
 assert.equal(validatePluginView(base).showTitle,true);
 assert.equal(validatePluginView({...base,showTitle:true}).showTitle,true);
 assert.equal(validatePluginView({...base,showTitle:false}).showTitle,false);
});

test('view title visibility rejects non-boolean values',()=>{
 assert.throws(()=>validatePluginView({protocol:1,title:'Courses',showTitle:'false',nodes:[]}),/插件视图协议无效/);
});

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

test('sortable lists retain identity and bound Unicode note length',()=>{
 const item={id:'section',label:'Section',note:'😀'.repeat(25)};
 const list={type:'sortable-list',id:'sections',items:[item],noteLimit:25};
 assert.deepEqual(view(list),{...list,disabled:false});
 assert.throws(()=>view({...list,items:[item,item]}),/无效条目/);
 assert.throws(()=>view({...list,items:[{...item,note:item.note+'加'}]}),/无效条目/);
 assert.throws(()=>view({...list,noteLimit:121}),/组件字段无效/);
});

test('datetime fields accept only the supported input type',()=>{
 const field={type:'field',id:'start',label:'Start',value:'2026-12-31T12:00',inputType:'datetime-local'};
 assert.equal(view(field).inputType,'datetime-local');
 assert.throws(()=>view({...field,inputType:'file'}),/组件字段无效/);
 assert.throws(()=>view({...field,multiline:true}),/组件字段无效/);
});

test('datetime display accepts only a representable epoch timestamp',()=>{
 const timestamp={type:'datetime',label:'Ends',epochMs:0};
 assert.deepEqual(view(timestamp),timestamp);
 for(const epochMs of [null,'0',Infinity,1.5,8_640_000_000_000_001]){
  assert.throws(()=>view({...timestamp,epochMs}),/组件字段无效/);
 }
});

test('panels accept two cards with a zero count, field description and primary action',()=>{
 const field={type:'field',id:'sections',label:'教学班编号',value:'',description:'完整编号',multiline:true};
 const button={type:'button',id:'confirm',label:'确认',action:'click',appearance:'primary',fullWidth:true};
 const panels={type:'panels',panels:[{title:'优先列表',count:0,items:[field]},{title:'执行设置',items:[button]}]};
 const validated=view(panels);
 assert.equal(validated.panels[0].count,0);
 assert.deepEqual(validated.panels[0].items[0],{...field,placeholder:undefined,disabled:false});
 assert.deepEqual(validated.panels[1].items[0],{...button,disabled:false});
 assert.deepEqual(view({...button,appearance:undefined,fullWidth:undefined}),{
  type:'button',id:'confirm',label:'确认',action:'click',disabled:false,
 });
});

test('panels reject invalid counts, extra columns and nested panels',()=>{
 const card={title:'列表',items:[]};
 assert.throws(()=>view({type:'panels',panels:[card,card,card]}),/组件字段无效/);
 assert.throws(()=>view({type:'panels',panels:[{...card,count:-1}]}),/分栏字段无效/);
 assert.throws(()=>view({type:'panels',panels:[{...card,items:[{type:'panels',panels:[card]}]}]}),/组件字段无效/);
});

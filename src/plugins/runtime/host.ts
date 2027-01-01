import type {PluginEvaluationPreviewMode, PluginCapability, PluginCenterAdapter, PluginControlValue, PluginHostEvent, PluginRuntimeContext, PluginViewDescription, PluginViewNode, PluginWorkerEvent} from '../center/types';
type RuntimeFailureKind='file'|'view'|'worker';
export class PluginRuntimeFailure extends Error {
 constructor(message:string,readonly kind?:RuntimeFailureKind){super(message);}
}
export interface RuntimeOptions {adapter:PluginCenterAdapter; onView:(view:PluginViewDescription)=>void; onError:(message:string,kind?:RuntimeFailureKind)=>void; onReady?:()=>void; capabilityPolicy?:(capability:PluginCapability,operation:string,payload:unknown)=>boolean; onBusyChange?:(busy:boolean)=>void}
const invalidFile=()=>new PluginRuntimeFailure('无法读取插件文件。','file');
const invalidView=()=>new PluginRuntimeFailure('当前客户端无法显示此插件。','view');
const runtimeFailed=()=>new PluginRuntimeFailure('插件运行失败。','worker');
const allowedOperations:Record<PluginCapability,ReadonlySet<string>>={
 'ui.render':new Set(['publishView']),
 'campus.evaluation.read':new Set(['listTasks','getTaskDetails']),
 'campus.evaluation.write':new Set(['stageCourseEvaluation','submitEvaluationTask']),
 'storage.local':new Set(['loadDraft','saveDraft']),
 'campus.enrollment.read':new Set(['getState','verifyLogin']),
 'campus.enrollment.submit':new Set(['confirmPlan','cancelPlan']),
};
export function evaluationPreviewAllows(mode:PluginEvaluationPreviewMode, capability:PluginCapability, operation:string){
 return capability!=='campus.evaluation.write'||mode==='normal'||(mode==='stage-only'&&operation==='stageCourseEvaluation');
}
const supportedNodes=new Set(['text','datetime','heading','button','field','panels','sortable-list','select','checkbox','list','table','actions','dialog','notice']);
function validTable(raw:Record<string,any>){
 if(!Array.isArray(raw.headers)||raw.headers.length===0||raw.headers.length>32||!raw.headers.every((header:unknown)=>typeof header==='string')||!Array.isArray(raw.rows)||raw.rows.length>200)return false;
 const all=raw.selectAll;
 if(all!==undefined&&(!record(all)||!str(all.id)||typeof all.checked!=='boolean'||typeof all.indeterminate!=='boolean'||(all.disabled!==undefined&&typeof all.disabled!=='boolean')))return false;
 return raw.rows.every((row:unknown)=>{
  if(!record(row)||!str(row.id)||!Array.isArray(row.cells)||row.cells.length>32||!row.cells.every((cell:unknown)=>typeof cell==='string'))return false;
  if(row.selection!==undefined&&(!record(row.selection)||!str(row.selection.id)||typeof row.selection.checked!=='boolean'||(row.selection.disabled!==undefined&&typeof row.selection.disabled!=='boolean')))return false;
  if(row.action!==undefined&&(!record(row.action)||!str(row.action.id)||typeof row.action.label!=='string'||(row.action.disabled!==undefined&&typeof row.action.disabled!=='boolean')))return false;
  return true;
 });
}
export function validatePluginView(value:unknown):PluginViewDescription {
 if(!record(value)||value.protocol!==1||typeof value.title!=='string'||(value.showTitle!==undefined&&typeof value.showTitle!=='boolean')||!Array.isArray(value.nodes))throw new Error('插件视图协议无效。');
 const visit=(nodes:unknown[],depth=0):PluginViewNode[]=>{if(depth>8||nodes.length>300)throw new Error('插件视图超出允许范围。');return nodes.map(raw=>{
  if(!record(raw)||typeof raw.type!=='string'||!supportedNodes.has(raw.type))throw new Error('插件请求了不支持的界面组件。');
  switch(raw.type){
   case'text':if(typeof raw.text==='string')return{type:'text',text:limit(raw.text)};break;
   case'datetime':if(str(raw.label)&&Number.isSafeInteger(raw.epochMs)&&Math.abs(raw.epochMs)<=8_640_000_000_000_000)return{type:'datetime',label:raw.label,epochMs:raw.epochMs};break;
   case'heading':if((raw.level===2||raw.level===3)&&typeof raw.text==='string')return{type:'heading',level:raw.level,text:limit(raw.text)};break;
   case'button': {
    if(!str(raw.id)||!str(raw.label)||!str(raw.action)||(raw.appearance!==undefined&&raw.appearance!=='primary')||(raw.fullWidth!==undefined&&typeof raw.fullWidth!=='boolean'))break;
    return {type:'button',id:raw.id,label:raw.label,action:raw.action,disabled:raw.disabled===true,
     ...(raw.appearance==='primary'?{appearance:'primary' as const}:{}),
     ...(raw.fullWidth===true?{fullWidth:true}:{})};
   }
   case'field': {
    if(!str(raw.id)||!str(raw.label)||typeof raw.value!=='string'||(raw.description!==undefined&&typeof raw.description!=='string')||
      (raw.inputType!==undefined&&(raw.inputType!=='datetime-local'||raw.multiline===true)))break;
    return {type:'field',id:raw.id,label:raw.label,value:limit(raw.value),placeholder:typeof raw.placeholder==='string'?limit(raw.placeholder):undefined,
     multiline:raw.multiline===true,disabled:raw.disabled===true,
     ...(typeof raw.description==='string'?{description:limit(raw.description)}:{}),
     ...(raw.inputType==='datetime-local'?{inputType:'datetime-local' as const}:{})};
   }
   case'panels': {
    if(depth!==0||!Array.isArray(raw.panels)||raw.panels.length<1||raw.panels.length>2)break;
    const panels=raw.panels.map(panel=>{
     if(!record(panel)||!str(panel.title)||!panel.title.trim()||!Array.isArray(panel.items)||panel.items.length>30||
       (panel.count!==undefined&&(!Number.isSafeInteger(panel.count)||panel.count<0||panel.count>9999)))throw new Error('插件分栏字段无效。');
     return {title:panel.title,...(panel.count!==undefined?{count:panel.count}:{}),items:visit(panel.items,depth+1)};
    });
    return {type:'panels',panels};
   }
   case'sortable-list':{
    if(!str(raw.id)||!raw.id||!Array.isArray(raw.items)||raw.items.length>50||!Number.isInteger(raw.noteLimit)||raw.noteLimit<1||raw.noteLimit>120)break;
    const ids=new Set<string>();
    const items=raw.items.map(item=>{
     if(!record(item)||!str(item.id)||!item.id||ids.has(item.id)||!str(item.label)||typeof item.note!=='string'||Array.from(item.note).length>raw.noteLimit)throw new Error('可排序列表含无效条目。');
     ids.add(item.id);
     return {id:item.id,label:item.label,note:item.note};
    });
    return {type:'sortable-list',id:raw.id,items,noteLimit:raw.noteLimit,disabled:raw.disabled===true};
   }
   case'select':if(str(raw.id)&&str(raw.label)&&typeof raw.value==='string'&&Array.isArray(raw.options)&&raw.options.length<=100&&raw.options.every(option=>record(option)&&typeof option.label==='string'&&typeof option.value==='string'))return{type:'select',appearance:raw.appearance==='tiles'?'tiles':undefined,id:limit(raw.id),label:limit(raw.label),value:limit(raw.value),options:raw.options.map(option=>({label:limit(option.label),value:limit(option.value)})),disabled:raw.disabled===true};break;
   case'checkbox':if(str(raw.id)&&str(raw.label)&&typeof raw.checked==='boolean')return{type:'checkbox',id:limit(raw.id),label:limit(raw.label),checked:raw.checked,disabled:raw.disabled===true};break;
   case'list':if(Array.isArray(raw.items))return{type:'list',items:visit(raw.items,depth+1)};break;
   case'actions':if(Array.isArray(raw.items)&&raw.items.length<=8&&raw.items.every(item=>record(item)&&item.type==='button'))return{type:'actions',items:visit(raw.items,depth+1)};break;
   case'dialog':if(depth===0&&str(raw.title)&&str(raw.closeId)&&Array.isArray(raw.items)&&raw.items.length<=8&&raw.items.every(item=>record(item)&&item.type==='button'))return{type:'dialog',title:limit(raw.title),closeId:limit(raw.closeId),items:visit(raw.items,depth+1)};break;
   case'table':if(validTable(raw))return{type:'table',headers:raw.headers.map((header:string)=>limit(header)),selectAll:raw.selectAll?{id:limit(raw.selectAll.id),checked:raw.selectAll.checked,indeterminate:raw.selectAll.indeterminate,disabled:raw.selectAll.disabled===true}:undefined,rows:raw.rows.map((row:any)=>({id:limit(row.id),cells:row.cells.map((cell:string)=>limit(cell)),selection:row.selection?{id:limit(row.selection.id),checked:row.selection.checked,disabled:row.selection.disabled===true}:undefined,action:row.action?{id:limit(row.action.id),label:limit(row.action.label),disabled:row.action.disabled===true}:undefined}))};break;
   case'notice':if(['info','success','warning','error'].includes(String(raw.tone))&&typeof raw.text==='string')return{type:'notice',tone:raw.tone,text:limit(raw.text)};break;
  }
  throw new Error('插件组件字段无效。');
 });};return{protocol:1,title:limit(value.title),showTitle:value.showTitle??true,nodes:visit(value.nodes)};
}
export class PluginHostBridge {
 private busyRequests=0;
 constructor(private pluginId:string,private grants:ReadonlySet<PluginCapability>,private adapter:PluginCenterAdapter,private policy?:(capability:PluginCapability,operation:string,payload:unknown)=>boolean,private onBusyChange?:(busy:boolean)=>void,private active:()=>boolean=()=>true,private sessionGeneration?:number){ }
 async handle(raw:unknown,post:(message:PluginHostEvent)=>void,onView:(view:PluginViewDescription)=>void,onReady?:()=>void){
  if(!record(raw)||raw.protocol!==1)throw invalidView();const event=raw as PluginWorkerEvent;
  if(event.type==='plugin.ready'){onReady?.();return;}if(event.type==='plugin.error')throw (event.code==='ABI_INVALID_MESSAGE'?invalidView():runtimeFailed());
  if(event.type==='plugin.view'){
   if(!this.allowed('ui.render','publishView',event.view))throw new PluginRuntimeFailure('该插件未获准显示界面。');
   let view:PluginViewDescription;
   try{view=validatePluginView(event.view);}catch{throw invalidView();}
   onView(view);return;
  }
  if(event.type!=='plugin.capability.request')throw new Error('未知插件消息。');
  const {requestId,capability,operation,payload}=event;if(typeof requestId!=='string'||requestId.length>128)throw new Error('插件请求标识无效。');
  if(!this.allowed(capability,operation,payload)){post({protocol:1,type:'host.capability.result',requestId,ok:false,error:{code:'CAPABILITY_DENIED',message:'该插件未获准执行此操作。'}});return;}
  const withinScope=capability!=='campus.evaluation.write'||(record(payload)&&typeof payload.taskId==='string'&&typeof payload.batchId==='string'&&Array.isArray(payload.courseIds)&&payload.courseIds.every(id=>typeof id==='string')&&(operation==='submitEvaluationTask'||(typeof payload.courseId==='string'&&payload.courseIds.includes(payload.courseId))));
  if(!withinScope){post({protocol:1,type:'host.capability.result',requestId,ok:false,error:{code:'CAPABILITY_DENIED',message:'请求超出本批次已选课程范围。'}});return;}
  const foreground=capability!=='storage.local'&&(capability!=='campus.enrollment.read'||operation!=='getState');
  if(foreground&&this.busyRequests++===0)this.onBusyChange?.(true);
  try{
   if(!this.active())return;
   const value=await this.adapter.invokePluginCapability(this.pluginId,capability,operation,payload,this.sessionGeneration);if(!this.active())return;post({protocol:1,type:'host.capability.result',requestId,ok:true,value});}
  catch(error){if(!this.active())return;const message=typeof error==='string'?error:error instanceof Error?error.message:'插件操作未能完成。';const stopped='evaluation-write-stopped:';if(capability==='campus.evaluation.write'&&message.startsWith(stopped))throw new PluginRuntimeFailure(message.slice(stopped.length).trim());const cancelled=message.startsWith('evaluation-confirm-cancelled:');post({protocol:1,type:'host.capability.result',requestId,ok:false,error:{code:cancelled?'USER_CANCELLED':'CAPABILITY_FAILED',message:cancelled?message.slice('evaluation-confirm-cancelled:'.length).trim():message}});}
  finally{if(foreground&&--this.busyRequests===0&&this.active())this.onBusyChange?.(false);}
 }
 private allowed(capability:unknown,operation:string,payload:unknown){return isCapability(capability)&&this.grants.has(capability)&&typeof operation==='string'&&allowedOperations[capability].has(operation)&&(!this.policy||this.policy(capability,operation,payload));}
}
export class WasmPluginRuntime {
 private worker?:Worker;private bridge?:PluginHostBridge;private closed=false;private seq=0;private watchdog?:number;
 constructor(private options:RuntimeOptions){}
 async start(context:PluginRuntimeContext,input?:unknown){
   if(this.worker)throw runtimeFailed();if(context.pluginId.length>128||context.wasmBytes.byteLength===0||context.wasmBytes.byteLength>16*1024*1024)throw invalidFile();if(!context.enabled)throw new PluginRuntimeFailure('插件已停用。');if(!context.grantedCapabilities.includes('ui.render'))throw new PluginRuntimeFailure('缺少显示插件页面权限。');
   try{
    const wasmBuffer=new Uint8Array(context.wasmBytes).buffer;validateWasmMemoryLimit(context.wasmBytes);const module=await WebAssembly.compile(wasmBuffer);const imports=WebAssembly.Module.imports(module);const allowedImports=new Set(['emit','read_input','write_output']);if(imports.some(item=>item.module!=='whuda_host'||item.kind!=='function'||!allowedImports.delete(item.name))||allowedImports.size!==0)throw invalidFile();const exports=WebAssembly.Module.exports(module);for(const required of ['memory','alloc','plugin_start','on_host_message'])if(!exports.some(item=>item.name===required))throw invalidFile();
   }catch{throw invalidFile();}
  if(this.closed)return;
  this.worker=new Worker(new URL('./wasm-worker.ts',import.meta.url),{type:'module'});this.bridge=new PluginHostBridge(context.pluginId,new Set(context.grantedCapabilities),this.options.adapter,this.options.capabilityPolicy,this.options.onBusyChange,()=>!this.closed,context.sessionGeneration);const worker=this.worker;
   worker.onmessage=event=>{if(this.closed)return;this.clearWatchdog();if(event.data?.type==='runtime.dispatched')return;void this.bridge?.handle(event.data,message=>{worker.postMessage({protocol:1,type:'runtime.ui',event:message});this.armWatchdog();},this.options.onView,this.options.onReady).catch(error=>this.fail(error));};worker.onerror=()=>this.fail(runtimeFailed());this.armWatchdog();
  const wasmBytes=context.wasmBytes.slice().buffer;worker.postMessage({protocol:1,type:'runtime.start',pluginId:context.pluginId,grantedCapabilities:context.grantedCapabilities,input,wasmBytes},[wasmBytes]);
 }
 sendUiEvent(controlId:string,action:string,value?:PluginControlValue){if(!this.worker||this.closed)throw new Error('插件运行时未启动。');const eventId=`ui-${++this.seq}`;const event:PluginHostEvent={protocol:1,type:'host.ui.event',eventId,controlId,action,value};this.worker.postMessage({protocol:1,type:'runtime.ui',event});this.armWatchdog();}
 notifyCapabilityChanged(capability:PluginCapability){
  if(!this.worker||this.closed||this.watchdog!==undefined)return;
  const event:PluginHostEvent={protocol:1,type:'host.capability.changed',capability};
  this.worker.postMessage({protocol:1,type:'runtime.ui',event});
  this.armWatchdog();
 }
 stop(){this.closed=true;this.clearWatchdog();this.worker?.terminate();this.worker=undefined;this.bridge=undefined;}
 private armWatchdog(){this.clearWatchdog();this.watchdog=globalThis.setTimeout(()=>this.fail(new PluginRuntimeFailure('插件运行超时，已停止。')),35_000);}
 private clearWatchdog(){if(this.watchdog!==undefined){clearTimeout(this.watchdog);this.watchdog=undefined;}}
 private fail(error:unknown){const failure=error instanceof PluginRuntimeFailure?error:runtimeFailed();this.options.onBusyChange?.(false);this.options.onError(failure.message,failure.kind);this.stop();}
}
const str=(v:unknown):v is string=>typeof v==='string'&&v.length<=512;const limit=(v:string)=>v.slice(0,4000);const record=(v:unknown):v is Record<string,any>=>typeof v==='object'&&v!==null&&!Array.isArray(v);const isCapability=(v:unknown):v is PluginCapability=>typeof v==='string'&&Object.hasOwn(allowedOperations,v);


/** Require a single bounded, non-shared wasm32 memory before compiling untrusted modules. */
function validateWasmMemoryLimit(bytes:Uint8Array){
 if(bytes.length<8||bytes[0]!==0||bytes[1]!==97||bytes[2]!==115||bytes[3]!==109)throw new Error('Wasm 文件头无效。');
 let offset=8;let found=false;
 const readU32=()=>{let value=0,shift=0;for(let count=0;count<5;count++){if(offset>=bytes.length)throw new Error('Wasm 内存段损坏。');const byte=bytes[offset++];value|=(byte&127)<<shift;if((byte&128)===0)return value>>>0;shift+=7;}throw new Error('Wasm 内存段编码无效。');};
 while(offset<bytes.length){const section=bytes[offset++];const size=readU32();const end=offset+size;if(end>bytes.length)throw new Error('Wasm 段长度无效。');if(section===5){if(found)throw new Error('Wasm 不允许多个内存段。');found=true;const previousEnd=bytes.length;const count=readU32();if(count!==1)throw new Error('Wasm 必须且只能声明一块内存。');const flags=readU32();if((flags&1)===0||(flags&~1)!==0)throw new Error('Wasm 必须声明固定上限且不能使用共享内存。');const minimum=readU32();const maximum=readU32();if(minimum>256||maximum>256||maximum<minimum)throw new Error('Wasm 内存上限不能超过 16 MiB。');if(offset>end)throw new Error('Wasm 内存段损坏。');offset=end;void previousEnd;continue;}offset=end;}
 if(!found)throw new Error('Wasm 缺少受限内存段。');
}

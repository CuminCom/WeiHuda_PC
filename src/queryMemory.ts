// Session identity is the stable authenticated query function. No raw results or query keys
// leave process memory after the session is cleared; successful results are also kept in
// an account-scoped, DPAPI-protected native snapshot store for the next session.
type Scope = Function;
export type Snapshot<T>={value:T;time:number};
export type RequestDisposition='retryable'|'permanent'|'cancelled';
export class RequestCancelledError extends Error {
  readonly code='request-cancelled';
  constructor(){super('request-cancelled: 请求已取消。');this.name='RequestCancelledError';}
}
type Bucket={entries:Map<string,Snapshot<unknown>>;requests:Map<string,Promise<Snapshot<unknown>>>;params:Map<string,Record<string,unknown>>;paramTimes:Map<string,number>;generation:number;hydrated:boolean;hydration?:Promise<void>};
const scopes=new WeakMap<Scope,Bucket>();
const SNAPSHOT_READ_TIMEOUT_MS=1500;
function readSnapshotsBounded(){
 return new Promise<Array<{key:string;time:number;value:unknown}>>(resolve=>{
   let settled=false;
   const timer=setTimeout(()=>{settled=true;resolve([]);},SNAPSHOT_READ_TIMEOUT_MS);
   void import('./bridge.ts').then(({readQuerySnapshots})=>readQuerySnapshots()).then(value=>{if(!settled){clearTimeout(timer);settled=true;resolve(value);}},()=>{if(!settled){clearTimeout(timer);settled=true;resolve([]);}});
 });
}
function bucket(scope:Scope){let b=scopes.get(scope);if(!b){b={entries:new Map(),requests:new Map(),params:new Map(),paramTimes:new Map(),generation:0,hydrated:false};scopes.set(scope,b);}return b;}
export function cacheKey(group:string,op:string,args:unknown){return JSON.stringify([group,op,args??{}],(_k,v)=>v && typeof v==='object' && !Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);}
export function previous<T>(scope:Scope,key:string){return bucket(scope).entries.get(key) as Snapshot<T>|undefined;}

/** Restore the current account's native snapshots once for this authenticated call scope. */
export function hydrate(scope:Scope):Promise<void>{
 const b=bucket(scope);if(b.hydrated)return Promise.resolve();if(b.hydration)return b.hydration;
 const generation=b.generation;
 const read=typeof window!=='undefined' && '__TAURI_INTERNALS__' in window ? readSnapshotsBounded() : Promise.resolve([]);
 const p=read.then(items=>{
   if(scopes.get(scope)!==b||b.generation!==generation)return;
   for(const item of items){
     if(!item || typeof item.key!=='string' || !item.key || item.key.length>4096 || !Number.isFinite(item.time) || item.time<=0)continue;
     b.entries.set(item.key,{value:item.value,time:item.time});if(b.entries.size>64)b.entries.delete(b.entries.keys().next().value!);
     try {
       const parsed=JSON.parse(item.key) as unknown;
       if(Array.isArray(parsed) && parsed[0]==='services' && typeof parsed[1]==='string' && parsed[2] && typeof parsed[2]==='object' && !Array.isArray(parsed[2])) {
         const priorTime=b.paramTimes.get(parsed[1]);
         if(priorTime===undefined || priorTime<=item.time){
           b.params.set(parsed[1],parsed[2] as Record<string,unknown>);
           b.paramTimes.set(parsed[1],item.time);
         }
       }
     } catch { /* Ignore malformed or legacy keys and continue restoring valid snapshots. */ }
   }
   b.hydrated=true;
 }).catch(()=>{
   if(scopes.get(scope)===b && b.generation===generation)b.hydrated=true;
 }).finally(()=>{if(scopes.get(scope)===b)b.hydration=undefined;});
 b.hydration=p;return p;
}
function persist(scope:Scope,owner:Bucket,key:string,s:Snapshot<unknown>){
  if(typeof window==='undefined' || !('__TAURI_INTERNALS__' in window))return;
  void import('./bridge.ts').then(({writeQuerySnapshot})=>{
    if(scopes.get(scope)===owner)return writeQuerySnapshot(key,s.time,s.value);
  }).catch(()=>{});
}
export function fetchOnce<T>(scope:Scope,key:string,load:()=>Promise<T>):Promise<Snapshot<T>>{
 const b=bucket(scope);const pending=b.requests.get(key);if(pending)return pending as Promise<Snapshot<T>>;
 const generation=b.generation;
 const p=hydrate(scope).then(()=>{
   if(scopes.get(scope)!==b||b.generation!==generation)throw new RequestCancelledError();
   return Promise.resolve().then(load);
 }).then(value=>{
   if(scopes.get(scope)!==b||b.generation!==generation)throw new RequestCancelledError();
    const s={value,time:Date.now()};b.entries.delete(key);b.entries.set(key,s);if(b.entries.size>64)b.entries.delete(b.entries.keys().next().value!);persist(scope,b,key,s);return s;
 }).finally(()=>{if(b.requests.get(key)===p)b.requests.delete(key);});
 b.requests.set(key,p);return p;
}
export function storedParams(scope:Scope,op:string){return bucket(scope).params.get(op);}
export function rememberParams(scope:Scope,op:string,args:Record<string,unknown>){bucket(scope).params.set(op,args);}
export function clearQueryMemory(scope:Scope){const b=scopes.get(scope);if(b){b.generation++;b.entries.clear();b.requests.clear();b.params.clear();b.paramTimes.clear();scopes.delete(scope);}}
function errorText(error:unknown){
 const fields=typeof error==='string'?[error]:error&&typeof error==='object' ? [
   (error as {code?:unknown}).code,
   (error as {kind?:unknown}).kind,
   (error as {message?:unknown}).message,
   (error as {error?:unknown}).error,
 ].filter((v):v is string=>typeof v==='string'):[];
 return fields.join(' ').toLowerCase().replace(/[_-]/g,' ');
}
export function requestDisposition(error:unknown):RequestDisposition{
 if(error instanceof RequestCancelledError)return 'cancelled';
 const text=errorText(error);
 if(/request cancelled|account switched|consent required.*cancel|账号已切换|请求已取消|permission.*revoked/.test(text))return 'cancelled';
 if(/invalid arg|bad request|not logged|unauthenticated|auth expired|session expired|restricted|unknown op|unsupported|no record|没有返回/.test(text))return 'permanent';
 return 'retryable';
}
export const isRetryableRequest=(error:unknown)=>requestDisposition(error)==='retryable';
export const timeLabel=(t:number)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(t);

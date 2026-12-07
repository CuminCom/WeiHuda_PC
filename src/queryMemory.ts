// Session identity is the stable authenticated query function. No raw results or query keys
// leave process memory. Rotate/clear explicitly before logout, clear and account changes.
type Scope = Function;
export type Snapshot<T>={value:T;time:number};
type Bucket={entries:Map<string,Snapshot<unknown>>;requests:Map<string,Promise<Snapshot<unknown>>>;params:Map<string,Record<string,unknown>>};
const scopes=new WeakMap<Scope,Bucket>();
function bucket(scope:Scope){let b=scopes.get(scope);if(!b){b={entries:new Map(),requests:new Map(),params:new Map()};scopes.set(scope,b);}return b;}
export function cacheKey(group:string,op:string,args:unknown){return JSON.stringify([group,op,args??{}],(_k,v)=>v && typeof v==='object' && !Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);}
export function previous<T>(scope:Scope,key:string){return bucket(scope).entries.get(key) as Snapshot<T>|undefined;}
export function fetchOnce<T>(scope:Scope,key:string,load:()=>Promise<T>):Promise<Snapshot<T>>{
 const b=bucket(scope);const pending=b.requests.get(key);if(pending)return pending as Promise<Snapshot<T>>;
 const p=Promise.resolve().then(load).then(value=>{const s={value,time:Date.now()};if(scopes.get(scope)===b){b.entries.delete(key);b.entries.set(key,s);if(b.entries.size>64)b.entries.delete(b.entries.keys().next().value!);}return s;}).finally(()=>{if(b.requests.get(key)===p)b.requests.delete(key);}); b.requests.set(key,p);return p;
}
export function storedParams(scope:Scope,op:string){return bucket(scope).params.get(op);}
export function rememberParams(scope:Scope,op:string,args:Record<string,unknown>){bucket(scope).params.set(op,args);}
export function clearQueryMemory(scope:Scope){const b=scopes.get(scope);if(b){b.entries.clear();b.requests.clear();b.params.clear();scopes.delete(scope);}}
export const timeLabel=(t:number)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(t);

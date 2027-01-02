import {useEffect, useRef, useState} from 'react';
import type {Call} from './model';
import {diagnostics} from '../ui/diagnostics';
import {labRestriction, problem} from '../services/errors';
import {cacheKey, hydrate, previous, fetchOnce, requestDisposition} from '../queryMemory.ts';
export const ops = {term:'get_term_info',courses:'get_class_table',extra:'get_class_table_extra',exams:'get_exam_schedule',labs:'get_lab_schedule'} as const;
export type Result<T> = {state:'idle'|'loading'|'error'|'ready'; value?:T; time?:number; error?:string; retry?:()=>void};
export const cachedResultTime = (result:Result<unknown>) =>
  result.value !== undefined && (result.state === 'loading' || result.state === 'error') ? result.time : undefined;
function errorCode(error: unknown) {
  const o = error && typeof error === 'object' ? error as Record<string,unknown> : {};
  const text = [typeof error === 'string' ? error : '',o.code,o.kind,o.message].filter(x=>typeof x==='string').join(' ');
  return text;
}
export function errorText(error: unknown, op:string) {
  const issue=problem(error);
  if(issue.diagnostic) return `${issue.title}。${issue.help}（${issue.diagnostic.step} · ${issue.diagnostic.code}）`;
  const text=errorCode(error).trimStart();
  if(/^upstream-unavailable(?:$|:)/.test(text)) return '学校服务暂不可用，请稍后重试。';
  if(text==='PLANNER_INVALID_RESPONSE') return '返回的数据或日期无效。';
  if(/service-expired/i.test(text)) return '本项服务会话已失效，请重试。';
  if(/restricted/i.test(text)) return op===ops.labs ? labRestriction : '此来源或版本尚未核实，请到教务处查阅。';
  if(/no-record/i.test(text)) return '来源未提供此记录。';
  if(/invalid-args/i.test(text)) return '查询条件无效，请检查日期、学期或周次。';
  if(/expired|invalid.session|过期|失效|重新登录/i.test(text)) return '学校会话已失效，请到设置重新登录。';
  if(/not.logged|unauthenticated|not.authenticated|未登录|尚未登录/i.test(text)) return '请先登录学校账号。';
  if(/timeout|timed out|超时/i.test(text)) return '学校系统响应超时，请稍后重试。';
  if(/network|offline|unreachable|connect|dns|网络|断网/i.test(text)) return '学校网络不可达，请检查校园网或学校 VPN 后重试。';
  return '查询失败，请重试。';
}
// Requests live only in this account-scoped component. A mismatching result is hidden
// synchronously during render, not merely cleared after an effect (important on term switches).
export function useQuery<T>(call:Call, op:string, args:Record<string,unknown>|undefined, enabled:boolean, read:(v:unknown)=>T): Result<T> {
  const [attempt,setAttempt]=useState(0),[hydratedCall,setHydratedCall]=useState<Call>();
  const hydrated=hydratedCall===call;
  const key=enabled && hydrated ? JSON.stringify([op,args,attempt]) : '';
  const ck=cacheKey('planner',op,args); const saved=enabled && hydrated?previous<T>(call,ck):undefined;
  const latest=useRef({args,read,call});
  useEffect(()=>{latest.current={args,read,call};});
  useEffect(()=>{
    let live=true;
    void hydrate(call).then(()=>{if(live)setHydratedCall(()=>call);});
    return ()=>{live=false;};
  },[call]);
  const [settled,setSettled]=useState<{key:string; value?:T; time?:number; error?:string; permanent?:boolean}>();
  useEffect(()=>{
    if(!key){setSettled(undefined); return;}
    let live=true;
    const request=latest.current;
    // Defer one microtask so a StrictMode effect probe need not hit the school's server twice.
    void Promise.resolve().then(async()=>{
      if(!live) return;
      try {
        const {value,time}=await fetchOnce(request.call,ck,async()=>{const raw=await request.call(op,request.args);try{return request.read(raw);}catch(e){if(live)diagnostics.resultFormat(op);throw e;}});
        if(live) setSettled({key,value,time});
      } catch(e) {if(live && requestDisposition(e)!=='cancelled') setSettled({key,error:errorText(e,op),permanent:requestDisposition(e)==='permanent'});}
    });
    return ()=>{live=false;};
  },[key,op,call,ck]);
  const retry=()=>setAttempt(a=>a+1);
  if(!enabled) return {state:'idle',retry};
  if(settled?.key !== key) return {state:'loading',retry,value:saved?.value,time:saved?.time};
  return {value:saved?.value,time:saved?.time,...settled,state:settled.error ? 'error' : 'ready',retry:settled.permanent ? undefined : retry};
}

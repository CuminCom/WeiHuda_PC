import {useEffect,useRef,useState} from 'react';
import type {Call} from './catalog';
import {problem} from './errors';
import {timeLabel} from '../queryMemory';

// Deliberately separate from the query form/cache. Enter, revisit, refresh and ordinary
// HTTPS errors never invoke HTTP. Each network request needs a new, explicit click.
export function ElectricityCompatibility({call}:{call:Call}){
 const [busy,setBusy]=useState(false),[issue,setIssue]=useState(''),[value,setValue]=useState<{text:string;at:number}>();
 const active=useRef(false),locked=useRef(false);
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 async function once(){
   if(locked.current)return;locked.current=true;setBusy(true);setIssue('');
   try{const r=await call('electricity_http_once',{confirmed:true});if(typeof r!=='string'||!r.trim())throw new Error('life:dorm-power-http:format');if(active.current)setValue({text:r,at:Date.now()});}
   catch(e){const p=problem(e);if(active.current)setIssue(`${p.title}。${p.diagnostic?.code??p.help}`);}
   finally{locked.current=false;if(active.current)setBusy(false);}
 }
 return <details className="sv-state"><summary>备用方式：单次 HTTP 电量查询</summary><p>仅向学校电费平台通过明文 HTTP 发送本人的园区、楼栋和房号。网络中的第三方可能看到这些信息或修改余额结果。不会发送学号、密码、Cookie 或登录票据。不建议在公共网络使用。</p><button className="sv-btn" disabled={busy} onClick={()=>void once()}>{busy?'正在查询…':'我接受上述风险，仅本次用 HTTP 查询'}</button>{issue && <p role="status">{issue}</p>}{value && <p>HTTP 兼容结果（未经加密验证）：{value.text} · {timeLabel(value.at)}{busy||issue?' · 上次成功结果':''}</p>}</details>;
}

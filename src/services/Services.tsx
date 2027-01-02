import {useEffect, useMemo, useRef, useState} from 'react';
import {catalog, groups, isGymQuery, viewTitle, type Args, type Call, type Page, type Op, type View} from './catalog';
import type {Result, Row} from './presentation';
import {labRestriction, queryProblem} from './errors';
import manifest from '../../package.json' with {type:'json'};
import {hydrate,previous,storedParams,rememberParams,timeLabel,RequestCancelledError,type Snapshot} from '../queryMemory';
import {requestService, serviceKey} from './serviceRequest';
import type {HttpQueries} from './httpQueries';
import {roomDateLoader, termLoader, type LoadRoomDate, type LoadTerm} from './termDefaults';
import type {InitialServiceQuery, QueryStep as Step, ServiceQueryContext} from './queryContext';
import {QueryForm} from './QueryForm';
import {Results, type Action} from './Results';
import {Standards} from './Standards';
import {CampusNetworkConsent} from './CampusNetworkConsent';
import './services.css';

export type ServicesProps = {
  page: Page;
  call: Call;
  http?: HttpQueries;
  httpPending?: boolean;
  httpFailed?: boolean;
  initialQuery?: InitialServiceQuery;
  onQueryContext?: (context:ServiceQueryContext,replayed?:boolean) => void;
  openSettings?: (context:ServiceQueryContext) => void;
};
type Frame = Step & {snapshot?:Snapshot<Result>} & ({state:'busy'} | {state:'done'} | {state:'error';issue:ReturnType<typeof queryProblem>});
type Conditions = Omit<ServiceQueryContext,'page'|'view'>;
function pageContext(op:Op){return op==='net_usage' || groups.life.some(g=>g.views.includes(op));}
function LabCenterLink() {return <a href="https://spe.hnu.edu.cn/xy/jxdw/jxsyzx_x_.htm" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">学校教学实验中心</a>;}
function ServiceQuery({root,call,paramsCall=call,loadTerm,loadRoomDate,show,http,initial,onContext,openSettings}:{
  root:Op;call:Call;paramsCall?:Call;loadTerm:LoadTerm;loadRoomDate?:LoadRoomDate;show:(v:View)=>void;http?:HttpQueries;
  initial?:InitialServiceQuery;onContext:(context:Conditions,replayed?:boolean)=>void;openSettings?:(context:Conditions)=>void;
}) {
  const [frames,setFrames] = useState<Frame[]>([]), seq=useRef(0), [hydrated,setHydrated]=useState(false);
  const current=frames.at(-1), op=current?.op ?? root, meta=catalog[op];
  useEffect(()=>{
    let live=true;
    void hydrate(call).then(()=>{if(live)setHydrated(true);});
    return ()=>{live=false;};
  },[call]);
  const titleRef=useRef<HTMLHeadingElement>(null);
  useEffect(()=>()=>{seq.current++;},[]);
  const depth=frames.length;
  useEffect(()=>{if(depth>1) titleRef.current?.focus();},[depth]);
  function conditions(step:Step, parents:Frame[]):Conditions {
    const path = parents.length ? [...parents,step].map(({op,args,context})=>({op,args,context})) : undefined;
    return {op:root,args:path?.[0].args ?? step.args,path,http:!!http};
  }
  function clear(){seq.current++;setFrames([]);onContext({op:root});}
  async function run(step:Step, parents:Frame[], options?:{allowGymHttp?:boolean;replayed?:boolean}) {
    const id=++seq.current;
    await hydrate(call);
    if(id!==seq.current)return;
    onContext(conditions(step,parents),options?.allowGymHttp || options?.replayed);
    const snapshot=previous<Result>(call,serviceKey(step.op,step.args));
    setFrames([...parents,{...step,state:'busy',snapshot}]);
    try {
      const fresh = await requestService(call, step.op, step.args, options);
      if(id!==seq.current)return;
      setFrames([...parents,{...step,state:'done',snapshot:fresh}]);
    } catch(e) {if(id===seq.current && !(e instanceof RequestCancelledError))setFrames([...parents,{...step,state:'error',snapshot,issue:queryProblem(step.op,step.args.source,e)}]);}
  }
  function enter(args:Args) {
    if(initial && (!initial.replay || (initial.op !== undefined && initial.op !== root) || (initial.http && !http))) return;
    if(initial?.recovered && (!initial.args || !!initial.http!==!!http || serviceKey(root,args)!==serviceKey(root,initial.args))) return;
    const path=initial?.path;
    const replayed=!!initial?.recovered;
    if(path && path.length>1) {
      const parents=path.slice(0,-1).map((step):Frame=>({...step,state:'done',snapshot:previous<Result>(call,serviceKey(step.op,step.args))}));
      void run(path.at(-1)!,parents,{replayed});
    } else void run({op:root,args,context:''},[],{replayed});
  }
  if(!hydrated) return <article className="sv-panel"><div className="sv-intro"><span className="sv-overline"><i/>{meta.source}</span><h2>{meta.title}</h2></div><div className="sv-state" role="status">正在读取上次结果…</div></article>;
  function actionFor(frame:Frame,row:Row): Action|undefined {
    const id=(k:string)=>typeof row[k]==='string' && (row[k] as string).trim() ? row[k] as string : undefined;
    const drill=(label:string, child:Op, args:Args, context:string)=>({label,run:()=>void run({op:child,args,context},frames)});
    if(frame.op==='grades' && id('jx0404id')) return drill('成绩构成','grade_detail',{jx0404id:row.jx0404id},String(row.course_name));
    if(frame.op==='lab_semesters' && id('id')) return drill('查看课程','lab_courses',{semester_id:row.id},`${row.xn} 学年 · 第 ${row.xq} 学期`);
    if(frame.op==='lab_courses' && id('id') && frame.args.semester_id) return drill('实验成绩','lab_grades',{semester_id:frame.args.semester_id,course_id:row.id},String(row.name));
  }
  function back(n:number) {
    seq.current++;setFrames(frames.slice(0,n+1));
    const frame=frames[n];
    onContext(conditions(frame,frames.slice(0,n)));
    if(frame.op!=='grades' || !frame.snapshot)requestAnimationFrame(()=>titleRef.current?.focus());
  }
  const labBlocked=op.startsWith('lab_') && current?.state==='error' && current.issue.title===labRestriction;
  return <article className="sv-panel">
    {depth>1 && <nav className="sv-trail" aria-label="查询路径">{frames.slice(0,-1).map((f,i)=><span key={i}><button type="button" className="sv-link" onClick={()=>back(i)}>{catalog[f.op].title}</button> › </span>)}<span>{meta.title}</span></nav>}
    <div className="sv-intro"><span className="sv-overline"><i/>{meta.source}</span><h2 ref={titleRef} tabIndex={-1}>{meta.title}</h2>{(current?.context || meta.description) && <p>{current?.context && <strong>{current.context}{meta.description && ' · '}</strong>}{meta.description}</p>}</div>
    {op.startsWith('lab_') && !labBlocked && <div className="sv-lab-note"><p>{labRestriction} <LabCenterLink/></p></div>}
    <div hidden={depth>1}><QueryForm loadTerm={loadTerm} loadRoomDate={loadRoomDate} kind={catalog[root].form} busy={depth===1 && current?.state==='busy'} last={initial?.op===root ? initial.args ?? storedParams(paramsCall,root) : storedParams(paramsCall,root)} hasResult={!!current?.snapshot} onEnter={enter} onChange={clear} onQuery={args=>{rememberParams(paramsCall,root,args);void run({op:root,args,context:''},[]);}}/></div>
    {current?.state==='busy' && !current.snapshot && <div className="sv-state" role="status"><strong>正在查询{meta.title}…</strong></div>}
    {current?.state==='error' && <div className={current.issue.kind ? 'sv-state' : 'sv-state sv-error'} role={current.issue.kind ? 'status' : 'alert'}><strong>{current.issue.title}</strong>
      {current.issue.diagnostic && <p>失败步骤：{current.issue.diagnostic.step}</p>}
      {current.issue.help && <p>{current.issue.help}</p>}
      {labBlocked && <p><LabCenterLink/></p>}
      {pageContext(op) && <p>客户端 {manifest.version} · {meta.title}{op==='card_history' ? ` · ${current.args.source==='pt'?'校园门户（PT）':'学校个人门户（iPortal）'}` : ''}</p>}
      {op==='electricity' && <p><a href="https://hqfw.hnu.edu.cn/info/1010/1129.htm" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">学校后勤用电指南</a></p>}
      {op.startsWith('net_') && op!=='net_portal_usage' && op!=='net_usage' && <p><button type="button" className="sv-link" onClick={()=>show('net_portal_usage')}>查看门户已用流量</button></p>}
      {current.issue.diagnostic && <p>可回报代码：<code>{current.issue.diagnostic.code}</code></p>}
      {current.issue.kind==='gym-http-required' && !http && <button type="button" className="sv-btn sv-primary" onClick={()=>void run({op,args:current.args,context:current.context},[],{allowGymHttp:true})}>本次使用 HTTP 查询</button>}
      {!current.issue.kind && <button type="button" className="sv-btn" onClick={()=>void run({op,args:current.args,context:current.context},frames.slice(0,-1))}>重试</button>}</div>}
    {op==='electricity' && !http && current?.state==='error' && current.issue.diagnostic?.code.startsWith('life:dorm-power:') && <p className="sv-inline">可在设置中允许 HTTP 重试。{openSettings && <button type="button" className="sv-link" onClick={()=>openSettings(conditions(current,[]))}>前往设置</button>}</p>}
    {current?.snapshot && <p className="sv-inline" role="status">{current.state==='done'?'最近更新':current.state==='error'?'刷新失败 · 显示上次结果':'刷新中 · 显示上次结果'} · {timeLabel(current.snapshot.time)}（北京时间）</p>}
    {frames.map((frame,i)=>frame.snapshot && (frame===current || frame.op==='grades') &&
      <Results key={`${i}:${serviceKey(frame.op,frame.args)}`} op={frame.op} data={frame.snapshot.value} active={frame===current} actionFor={row=>actionFor(frame,row)}/>)}
    {depth>1 && current?.state==='done' && <button className="sv-btn" onClick={()=>void run(current,frames.slice(0,-1))}>刷新详情</button>}
  </article>;
}
function ServicePage({page,call,http,httpPending,httpFailed,initialQuery,onQueryContext,openSettings}:ServicesProps) {
  const items=groups[page];
  const [entry,setEntry]=useState(()=>initialQuery?.page===page && items.some(g=>g.views.includes(initialQuery.view)) ? initialQuery : undefined);
  const [view,setView]=useState<View>(entry?.view ?? items[0].views[0]);
  const loadTerm=useMemo(()=>termLoader(call),[call]);
  const loadRoomDate=useMemo(()=>roomDateLoader(call),[call]);
  const active=items.find(g=>g.views.includes(view))!;
  const networkOp=active.views[0]==='net_portal_usage' && view!=='standards'
    ? view==='net_portal_usage' ? 'net_usage' : view
    : undefined;
  const selectedRef=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    onQueryContext?.(entry ?? {page,view},!!entry?.recovered);
    if(entry?.focus){const frame=requestAnimationFrame(()=>selectedRef.current?.focus());return ()=>cancelAnimationFrame(frame);}
  },[]);
  function show(next:View) {
    if(next===view)return;
    setEntry(undefined);setView(next);onQueryContext?.({page,view:next});
  }
  const onContext=(conditions:Conditions,replayed?:boolean)=>onQueryContext?.({page,view,...conditions},replayed);
  const goToSettings=openSettings && ((conditions:Conditions)=>openSettings({page,view,...conditions}));
  const props={loadTerm,show,initial:entry,onContext};
  return <section className="sv-root" aria-label={page==='academic'?'学业查询服务':'校园生活服务'}>
    <nav className="sv-groups" aria-label="服务分类">{items.map((g,i)=><button type="button" key={g.name} aria-pressed={g===active} onClick={()=>show(g===active?view:g.views[0])}><span aria-hidden="true">0{i+1}</span>{g.name}</button>)}</nav>
    <nav className="sv-views" aria-label={`${active.name}查询项目`}>{active.views.map(v=><button type="button" key={v} ref={view===v?selectedRef:undefined} aria-pressed={view===v} onClick={()=>show(v)}>{viewTitle(v)}</button>)}</nav>
    {networkOp ? <div style={{display:'grid',gap:12}}>
      {view==='net_portal_usage' && <ServiceQuery key="portal" root="net_portal_usage" call={call} {...props}/>}
      {http ? <ServiceQuery key={networkOp} root={networkOp} call={http.call} http={http} {...props}/> :
        <CampusNetworkConsent op={networkOp} pending={httpPending} failed={httpFailed} openSettings={goToSettings && (()=>goToSettings({op:networkOp,args:entry?.op===networkOp?entry.args:undefined}))}/>}
    </div> : view==='standards' ? <Standards/> : view==='electricity' ? (
      httpPending ? <div className="sv-panel" role="status">正在应用宿舍电量查询设置…</div> :
      <ServiceQuery key={http?'electricity-compatible':'electricity'} root={view} call={http?.call ?? call} http={http} openSettings={goToSettings} {...props}/>
    ) : isGymQuery(view) ? (
      httpPending || httpFailed ? <article className="sv-panel"><div className="sv-intro"><span className="sv-overline">{catalog[view].source}</span><h2>{catalog[view].title}</h2></div>
        <div className="sv-state" role={httpFailed?'alert':'status'}>{httpFailed ? (goToSettings?'未能应用 HTTP 查询设置。':'未能应用 HTTP 查询设置，请在设置中重试。') : '正在应用 HTTP 查询设置…'}{httpFailed && goToSettings && <button type="button" className="sv-btn" onClick={()=>goToSettings({op:view})}>前往设置</button>}</div></article> :
      <ServiceQuery key={http?`${view}_compatible`:view} root={view} call={http?.call ?? call} paramsCall={call} http={http} {...props}/>
    ) : <ServiceQuery key={view} root={view} call={call} loadRoomDate={view==='empty_classrooms'?loadRoomDate:undefined} {...props}/>}
  </section>;
}
/** The authenticated call identifies the login and scopes query forms and results. */
export function Services(props:ServicesProps) {
  const [session,setSession]=useState({call:props.call,revision:0});
  if(session.call!==props.call) {
    setSession({call:props.call,revision:session.revision+1});
    return null;
  }
  return <ServicePage key={props.page+':'+session.revision} {...props}/>;
}

import {useEffect, useMemo, useRef, useState} from 'react';
import {catalog, groups, isGymQuery, viewTitle, type Args, type Call, type Page, type Op, type View} from './catalog';
import type {Result, Row} from './presentation';
import {labRestriction, queryProblem} from './errors';
import manifest from '../../package.json' with {type:'json'};
import {hydrate,previous,storedParams,rememberParams,timeLabel,RequestCancelledError,type Snapshot} from '../queryMemory';
import {requestService, serviceKey} from './serviceRequest';
import type {HttpQueries} from './httpQueries';
import {termLoader, type LoadTerm} from './termDefaults';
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
  openSettings?: () => void;
};
type Step = {op:Op;args:Args;context:string};
type Frame = Step & {snapshot?:Snapshot<Result>} & ({state:'busy'} | {state:'done'} | {state:'error';issue:ReturnType<typeof queryProblem>});
function pageContext(op:Op){return op==='net_usage' || groups.life.some(g=>g.views.includes(op));}
function LabCenterLink() {return <a href="https://spe.hnu.edu.cn/xy/jxdw/jxsyzx_x_.htm" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">学校教学实验中心</a>;}
function ServiceQuery({root,call,paramsCall=call,loadTerm,show,http,openSettings}:{
  root:Op;call:Call;paramsCall?:Call;loadTerm:LoadTerm;show:(v:View)=>void;http?:HttpQueries;openSettings?:()=>void;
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
  function clear(){seq.current++;setFrames([]);}
  async function run(step:Step, parents:Frame[], options?:{allowGymHttp?:boolean}) {
    const id=++seq.current;
    await hydrate(call);
    if(id!==seq.current)return;
    const snapshot=previous<Result>(call,serviceKey(step.op,step.args));
    setFrames([...parents,{...step,state:'busy',snapshot}]);
    try {
      const fresh = await requestService(call, step.op, step.args, options);
      if(id!==seq.current)return;
      setFrames([...parents,{...step,state:'done',snapshot:fresh}]);
    } catch(e) {if(id===seq.current && !(e instanceof RequestCancelledError))setFrames([...parents,{...step,state:'error',snapshot,issue:queryProblem(step.op,step.args.source,e)}]);}
  }
  if(!hydrated) return <article className="sv-panel"><div className="sv-intro"><span className="sv-overline"><i/>{meta.source}</span><h2>{meta.title}</h2></div><div className="sv-state" role="status">正在读取上次结果…</div></article>;
  function actionFor(row:Row): Action|undefined {
    const id=(k:string)=>typeof row[k]==='string' && (row[k] as string).trim() ? row[k] as string : undefined;
    const drill=(label:string, child:Op, args:Args, context:string)=>({label,run:()=>void run({op:child,args,context},frames)});
    if(op==='grades' && id('jx0404id')) return drill('成绩构成','grade_detail',{jx0404id:row.jx0404id},String(row.course_name));
    if(op==='lab_semesters' && id('id')) return drill('查看课程','lab_courses',{semester_id:row.id},`${row.xn} 学年 · 第 ${row.xq} 学期`);
    if(op==='lab_courses' && id('id') && current?.args.semester_id) return drill('实验成绩','lab_grades',{semester_id:current.args.semester_id,course_id:row.id},String(row.name));
  }
  function back(n:number) {seq.current++;setFrames(frames.slice(0,n+1));requestAnimationFrame(()=>titleRef.current?.focus());}
  const labBlocked=op.startsWith('lab_') && current?.state==='error' && current.issue.title===labRestriction;
  return <article className="sv-panel">
    {depth>1 && <nav className="sv-trail" aria-label="查询路径">{frames.slice(0,-1).map((f,i)=><span key={i}><button type="button" className="sv-link" onClick={()=>back(i)}>{catalog[f.op].title}</button> › </span>)}<span>{meta.title}</span></nav>}
    <div className="sv-intro"><span className="sv-overline"><i/>{meta.source}</span><h2 ref={titleRef} tabIndex={-1}>{meta.title}</h2>{(current?.context || meta.description) && <p>{current?.context && <strong>{current.context}{meta.description && ' · '}</strong>}{meta.description}</p>}</div>
    {op.startsWith('lab_') && !labBlocked && <div className="sv-lab-note"><p>{labRestriction} <LabCenterLink/></p></div>}
    <div hidden={depth>1}><QueryForm loadTerm={loadTerm} kind={catalog[root].form} busy={depth===1 && current?.state==='busy'} last={storedParams(paramsCall,root)} hasResult={!!current?.snapshot} onEnter={args=>void run({op:root,args,context:''},[])} onChange={clear} onQuery={args=>{rememberParams(paramsCall,root,args);void run({op:root,args,context:''},[]);}}/></div>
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
    {op==='electricity' && !http && current?.state==='error' && current.issue.diagnostic?.code.startsWith('life:dorm-power:') && <p className="sv-inline">可在设置中允许 HTTP 重试。{openSettings && <button type="button" className="sv-link" onClick={openSettings}>前往设置</button>}</p>}
    {current?.snapshot && <><p className="sv-inline" role="status">{current.state==='done'?'最近更新':current.state==='error'?'刷新失败 · 显示上次结果':'刷新中 · 显示上次结果'} · {timeLabel(current.snapshot.time)}（北京时间）</p><Results key={`${op}:${current.snapshot.time}`} op={op} data={current.snapshot.value} actionFor={actionFor}/></>}
    {depth>1 && current?.state==='done' && <button className="sv-btn" onClick={()=>void run(current,frames.slice(0,-1))}>刷新详情</button>}
  </article>;
}
function ServicePage({page,call,http,httpPending,httpFailed,openSettings}:ServicesProps) {
  const items=groups[page], [view,setView]=useState<View>(items[0].views[0]);
  const loadTerm=useMemo(()=>termLoader(call),[call]);
  const active=items.find(g=>g.views.includes(view))!;
  const networkOp=active.views[0]==='net_portal_usage' && view!=='standards'
    ? view==='net_portal_usage' ? 'net_usage' : view
    : undefined;
  return <section className="sv-root" aria-label={page==='academic'?'学业查询服务':'校园生活服务'}>
    <nav className="sv-groups" aria-label="服务分类">{items.map((g,i)=><button type="button" key={g.name} aria-pressed={g===active} onClick={()=>{if(g!==active)setView(g.views[0]);}}><span aria-hidden="true">0{i+1}</span>{g.name}</button>)}</nav>
    <nav className="sv-views" aria-label={`${active.name}查询项目`}>{active.views.map(v=><button type="button" key={v} aria-pressed={view===v} onClick={()=>setView(v)}>{viewTitle(v)}</button>)}</nav>
    {networkOp ? <div style={{display:'grid',gap:12}}>
      {view==='net_portal_usage' && <ServiceQuery key="portal" root="net_portal_usage" call={call} loadTerm={loadTerm} show={setView}/>}
      {http ? <ServiceQuery key={networkOp} root={networkOp} call={http.call} loadTerm={loadTerm} show={setView} http={http}/> :
        <CampusNetworkConsent op={networkOp} pending={httpPending} failed={httpFailed} openSettings={openSettings}/>}
    </div> : view==='standards' ? <Standards/> : view==='electricity' ? (
      httpPending ? <div className="sv-panel" role="status">正在应用宿舍电量查询设置…</div> :
      <ServiceQuery key={http?'electricity-compatible':'electricity'} root={view} call={http?.call ?? call} loadTerm={loadTerm} show={setView} http={http} openSettings={openSettings}/>
    ) : isGymQuery(view) ? (
      httpPending || httpFailed ? <article className="sv-panel"><div className="sv-intro"><span className="sv-overline">{catalog[view].source}</span><h2>{catalog[view].title}</h2></div>
        <div className="sv-state" role={httpFailed?'alert':'status'}>{httpFailed ? (openSettings?'未能应用 HTTP 查询设置。':'未能应用 HTTP 查询设置，请在设置中重试。') : '正在应用 HTTP 查询设置…'}{httpFailed && openSettings && <button type="button" className="sv-btn" onClick={openSettings}>前往设置</button>}</div></article> :
      <ServiceQuery key={http?`${view}_compatible`:view} root={view} call={http?.call ?? call} paramsCall={call} loadTerm={loadTerm} show={setView} http={http} openSettings={openSettings}/>
    ) : <ServiceQuery key={view} root={view} call={call} loadTerm={loadTerm} show={setView}/>}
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

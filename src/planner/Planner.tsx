import {useEffect,useMemo,useRef,useState} from 'react';
import {clearQueryMemory} from '../queryMemory';
import {campusClock,kindName,localEntry,type Call,type Entry,type LocalEvent} from './model';
import {Detail,Entries,EventForm,Panel} from './parts';
import {Today} from './Today';
import {Week} from './Week';
import './planner.css';
export type {LocalEvent} from './model';
export type PlannerProps = {page:'today'|'week';account:string;call:Call;prefs:{tomorrow:boolean;exams:boolean;labs:boolean};localEvents:LocalEvent[];onEvents:(events:LocalEvent[])=>void};
function AccountPlanner({page,call,prefs,localEvents,onEvents}:PlannerProps) {
  const [clock,setClock]=useState(campusClock),[detail,setDetail]=useState<Entry>(),[edit,setEdit]=useState<{item:LocalEvent;existing:boolean}>();
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('all');
  useEffect(()=>{
    const update=()=>{const c=campusClock();setClock(prev=>prev.date===c.date && prev.time===c.time ? prev : c);};
    const timer=window.setInterval(update,15_000);window.addEventListener('focus',update);document.addEventListener('visibilitychange',update);
    return ()=>{window.clearInterval(timer);window.removeEventListener('focus',update);document.removeEventListener('visibilitychange',update);};
  },[]);
  const locals=useMemo(()=>localEvents.map(localEntry),[localEvents]);
  const filtered=locals.filter(e=>(filter==='all'||e.kind===filter) && `${e.title} ${e.date} ${e.place}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const add=()=>setEdit({existing:false,item:{id:crypto.randomUUID(),kind:'course',title:'',date:clock.date,start:'',end:'',place:'',note:''}});
  return <div className="pl-root">
    {page==='today' ? <Today call={call} {...clock} prefs={prefs} locals={locals} select={setDetail}/> : <Week call={call} today={clock.date} locals={locals} select={setDetail}/>}
    <Panel title="本机日程" kicker="PERSONAL PLANNER" tools={<button type="button" className="pl-primary" onClick={add}>＋ 新建日程</button>}>
      <p className="pl-muted">当前账号的课程、考试和待办；不会同步到学校。</p>
      {locals.length>0 && <div className="pl-tools"><label>查找日程<input type="search" value={query} placeholder="名称、地点或日期" onChange={e=>setQuery(e.target.value)}/></label><label>日程类型<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">全部类型</option>{(['course','exam','todo'] as const).map(k=><option key={k} value={k}>{kindName[k]}</option>)}</select></label></div>}
      <Entries items={filtered} showDate onSelect={setDetail} empty={locals.length?'没有匹配的本机日程。':'还没有本机日程。可先添加一门课、一次考试或一个待办。'}/>
    </Panel>
    {detail && <Detail item={detail} onClose={()=>setDetail(undefined)} onEdit={()=>{const e=localEvents.find(x=>x.id===detail.localId);setDetail(undefined);if(e)setEdit({item:e,existing:true});}}/>}
    {edit && <EventForm existing={edit.existing} initial={edit.item} onClose={()=>setEdit(undefined)} onSave={e=>{
      onEvents(edit.existing ? localEvents.map(x=>x.id===e.id ? e : x) : [...localEvents,e]);setEdit(undefined);
    }} onRemove={()=>{onEvents(localEvents.filter(x=>x.id!==edit.item.id));setEdit(undefined);}}/>}
  </div>;
}
export function Planner(props:PlannerProps) {
  // The host normally supplies a fresh call per authenticated session. Also fence
  // the cache when an embedding reuses its transport across an account switch.
  const owner=useRef({account:props.account,call:props.call});
  if(owner.current.account!==props.account || owner.current.call!==props.call){clearQueryMemory(owner.current.call);owner.current={account:props.account,call:props.call};}
  if(!props.account.trim()) return <div className="pl-root"><p className="pl-status" role="status">尚未登录，请先登录学校账号以查看课表和本机日程。</p></div>;
  return <AccountPlanner key={`${props.account}:${props.page}`} {...props}/>;
}

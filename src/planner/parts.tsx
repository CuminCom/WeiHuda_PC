import {timeLabel} from '../queryMemory';
import {useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {kindName, order, readCalendar, validateEvent, type Call, type Entry, type LocalEvent} from './model';
import {useQuery, type Result} from './query';
export function Status({name,q,waiting}: {name:string;q:Result<unknown>;waiting?:string}) {
  const stamp=q.time ? ` · ${q.state==='ready'?'最近更新':'上次成功'} ${timeLabel(q.time)}（北京时间）` : '';
  return <div className={'pl-status'+(q.state==='error'?' pl-error':'')} role="status">{q.state==='idle'?waiting||`等待${name}查询条件。`:q.state==='ready'?`${name}${stamp}`:q.state==='loading'?`正在读取${name}…${stamp}`:`${name}：${q.error}${stamp}`} {q.retry && (q.state==='ready'||q.state==='error') && <button type="button" className="pl-text" onClick={q.retry}>{q.state==='error'?'重试':'刷新'}{name}</button>}</div>;
}
export function Entries({items,marked,onSelect,empty,showDate=false,compact=false}: {items:Entry[];marked?:Set<string>;onSelect:(e:Entry)=>void;empty?:string;showDate?:boolean;compact?:boolean}) {
  return items.length ? <ul className={'pl-entries'+(compact?' pl-compact':'')}>{[...items].sort(order).map(e=><li key={e.id}>
    <button className={`pl-entry pl-${e.kind}`} type="button" onClick={()=>onSelect(e)}>
      <span className="pl-etime">{showDate && <span>{e.date || '日期待定'} · </span>}{e.timeText}</span>
      <span className="pl-ename">{e.title}{e.periodLabel && <small className="pl-period">{e.periodLabel}</small>}</span><span className="pl-eloc">{e.place || (e.kind==='todo'?'本机待办':'地点未公布')}</span>
      <span className="pl-tags"><span>{e.localId ? '自定' : ''}{kindName[e.kind]}</span>{marked?.has(e.id) && <b>时间冲突</b>}</span>
    </button></li>)}</ul> : empty ? <p className="pl-empty">{empty}</p> : null;
}
export function Panel({title,kicker,children,tools}: {title:string;kicker?:string;children:ReactNode;tools?:ReactNode}) {
  return <section className="pl-panel"><div className="pl-panel-head"><div>{kicker && <div className="pl-kicker">{kicker}</div>}<h2>{title}</h2></div>{tools}</div>{children}</section>;
}
function Popup({title,children,onClose}: {title:string;children:ReactNode;onClose:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null), id=useId();
  useEffect(()=>{
    const d=ref.current;
    const trigger=document.activeElement instanceof HTMLElement ? document.activeElement : null;
    d?.showModal();
    return ()=>{d?.close(); if(trigger?.isConnected) trigger.focus({preventScroll:true});};
  },[]);
  return <dialog className="pl-dialog" ref={ref} aria-labelledby={id} onCancel={e=>{e.preventDefault();onClose();}}>
    <div className="pl-dialog-head"><h2 id={id}>{title}</h2><button type="button" onClick={onClose}>关闭</button></div>{children}
  </dialog>;
}
export function Detail({item,onClose,onEdit}: {item:Entry;onClose:()=>void;onEdit:()=>void}) {
  return <Popup title={item.title} onClose={onClose}><div className="pl-kicker">{item.source} · {kindName[item.kind]}</div>
    <dl className="pl-details">{([...(item.date ? [['日期',item.date]] : []),['时段',item.timeText],['地点',item.place||'未提供'],...item.details]).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v || '未提供'}</dd></div>)}</dl>
    {item.localId && <button className="pl-primary" onClick={onEdit}>编辑本机日程</button>}</Popup>;
}
export function EventForm({initial,existing,onClose,onSave,onRemove}: {initial:LocalEvent;existing:boolean;onClose:()=>void;onSave:(e:LocalEvent)=>void;onRemove:()=>void}) {
  const [draft,setDraft]=useState(initial),[err,setErr]=useState(''),[deleting,setDeleting]=useState(false);
  const set=(k:keyof LocalEvent,value:string)=>{setDraft(s=>({...s,[k]:value}));setErr('');};
  return <Popup title={existing?'编辑本机日程':'新建本机日程'} onClose={onClose}><p className="pl-muted">仅保存在当前账号的这台电脑，不更改学校安排。</p>
    {deleting ? <div><p>确定删除「{initial.title}」？此操作不能撤销。</p><div className="pl-actions"><button autoFocus onClick={()=>setDeleting(false)}>保留日程</button><button className="pl-danger" onClick={onRemove}>确认删除</button></div></div> :
    <form className="pl-form" onSubmit={e=>{e.preventDefault();const issue=validateEvent(draft);if(issue){setErr(issue);return;}onSave({...draft,title:draft.title.trim(),place:draft.place.trim(),note:draft.note.trim()});}}>
      <label>名称<input autoFocus required maxLength={160} value={draft.title} onChange={e=>set('title',e.target.value)}/></label>
      <div className="pl-pair"><label>类型<select value={draft.kind} onChange={e=>set('kind',e.target.value)}><option value="course">课程</option><option value="exam">考试</option><option value="todo">待办</option></select></label>
      <label>日期<input type="date" required value={draft.date} onChange={e=>set('date',e.target.value)}/></label></div>
      <div className="pl-pair"><label>开始时间{draft.kind==='todo'?'（可选）':''}<input type="time" required={draft.kind!=='todo'} value={draft.start} onChange={e=>set('start',e.target.value)}/></label>
      <label>结束时间（可选）<input type="time" value={draft.end} onChange={e=>set('end',e.target.value)}/></label></div>
      <label>地点（可选）<input maxLength={200} value={draft.place} onChange={e=>set('place',e.target.value)}/></label>
      <label>备注（可选）<textarea rows={3} maxLength={1000} value={draft.note} onChange={e=>set('note',e.target.value)}/></label>
      {err && <p className="pl-error" role="alert">{err}</p>}<div className="pl-actions">{existing && <button type="button" className="pl-danger" onClick={()=>setDeleting(true)}>删除日程</button>}<button type="button" onClick={onClose}>取消</button><button className="pl-primary" type="submit">保存日程</button></div>
    </form>}</Popup>;
}
export function Sources({termText,call,xn}: {termText?:string;call:Call;xn?:number}) {
  const q=useQuery(call,'calendar_source',{xn},xn!==undefined,v=>readCalendar(v,xn!));
  return <details className="pl-sources"><summary>校历、节次与数据来源</summary><p>{termText || '校历未核实，不能将教学周换算成具体日期。'}</p><p>日期与周次：湖南大学校园门户（iportal），仅用于返回的学期及起止日期；周日为每周第一天。调休及临时调课不作自动推算，请以学校通知为准。</p>
    <Status q={q} name="官方校历来源" waiting="学年未确认，尚不能定位官方校历版本。"/>
    {q.value && <p>官方周历：<a href={q.value.url} target="_blank" rel="noreferrer">{q.value.title}（{q.value.version}）</a> · {q.value.publisher}。{q.value.scope}<br/><small>{q.value.url}</small></p>}<p>课程和考试：本科教务系统；大物实验：大物实验平台；自定义安排：本机。节次时间依据随应用分发的 hnu_query 文档 docs/hdjw/time.md（版本 7892da98），不是实时作息公告。</p></details>;
}

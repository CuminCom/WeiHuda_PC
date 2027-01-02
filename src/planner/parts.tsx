import {useEffect, useId, useRef, useState, type CSSProperties, type ReactNode} from 'react';
import {timeLabel} from '../queryMemory';
import {kindName, order, readCalendar, validateEvent, type Call, type Entry, type LocalEvent} from './model';
import {cachedResultTime, useQuery, type Result} from './query';

const entryLocation = (item:Entry, timetable:boolean) => timetable && item.localId
  ? ['本机', item.place].filter(Boolean).join(' · ')
  : item.place || (item.kind === 'todo' ? '本机待办' : '地点未公布');
const timetableTime = (item:Entry) => [item.periodLabel,item.timeText].filter(Boolean).join(' · ');

export function EntryButton({item, onSelect, marked, showDate=false, timetable=false}: {
  item: Entry; onSelect: (e: Entry) => void; marked?: boolean; showDate?: boolean; timetable?: boolean;
}) {
  return <button className={`pl-entry pl-${item.kind}`} type="button" onClick={() => onSelect(item)}>
    {!timetable && <span className="pl-etime">{showDate && <span>{item.date || '日期待定'} · </span>}{item.timeText}</span>}
    <span className="pl-ename">{item.title}{!timetable && item.periodLabel && <small className="pl-period">{item.periodLabel}</small>}</span>
    <span className="pl-eloc">{entryLocation(item,timetable)}</span>
    {timetable && <span className="pl-timetable-meta">{timetableTime(item)}</span>}
    {(!timetable || marked) && <span className="pl-tags">
      {!timetable && <span>{item.localId ? '自定' : ''}{kindName[item.kind]}</span>}
      {marked && <b>时间冲突</b>}
    </span>}
  </button>;
}
export function TimetableCard({item, onSelect, marked, singlePeriod, style}: {
  item:Entry; onSelect:(e:Entry)=>void; marked:boolean; singlePeriod:boolean; style:CSSProperties;
}) {
  const peek=useRef<HTMLSpanElement>(null);
  const reveal=()=>{if(peek.current?.showPopover && !peek.current.matches(':popover-open'))peek.current.showPopover();};
  const dismiss=()=>peek.current?.hidePopover?.();
  return <div className="pl-timetable-card" data-single-period={singlePeriod || undefined} style={style} onPointerEnter={reveal}
    onPointerLeave={e=>{if(!e.currentTarget.querySelector(':focus-visible'))dismiss();}}
    onFocus={e=>{if(e.target.matches(':focus-visible'))reveal();}}
    onBlur={e=>{if(!e.currentTarget.matches(':hover'))dismiss();}} onClick={dismiss}>
    <EntryButton item={item} marked={marked} onSelect={onSelect} timetable/>
    {/* The button already has the full accessible text; the preview is visual only. */}
    <span ref={peek} className="pl-entry-peek" aria-hidden="true" popover="auto">
      <strong>{item.title}</strong><span>{entryLocation(item,true)}</span><span>{timetableTime(item)}</span>
    </span>
  </div>;
}
export function Entries({items, marked, onSelect, empty, showDate=false, compact=false}: {
  items: Entry[]; marked?: Set<string>; onSelect: (e: Entry) => void; empty?: string; showDate?: boolean; compact?: boolean;
}) {
  return items.length ? <ul className={'pl-entries' + (compact ? ' pl-compact' : '')}>
    {[...items].sort(order).map(item => <li key={item.id}>
      <EntryButton item={item} marked={marked?.has(item.id)} onSelect={onSelect} showDate={showDate}/>
    </li>)}
  </ul> : empty ? <p className="pl-empty">{empty}</p> : null;
}
export function Panel({title,kicker,children,tools}: {title:string;kicker?:string;children:ReactNode;tools?:ReactNode}) {
  return <section className="pl-panel"><div className="pl-panel-head"><div>{kicker && <div className="pl-kicker">{kicker}</div>}<h2>{title}</h2></div>{tools}</div>{children}</section>;
}
export type QuerySource = {name: string; result: Result<unknown>; waiting?: string};

function QueryTools({label, sources, meta, actions, refreshPrefix = ''}: {
  label: string;
  sources: QuerySource[];
  meta?: string;
  actions?: ReactNode;
  refreshPrefix?: string;
}) {
  const controls = sources.filter(({result}) => result.state !== 'idle' && result.retry);
  if (!meta && !actions && controls.length === 0) return null;

  return <div className="pl-panel-tools">
    {meta && <span className="pl-count">{meta}</span>}
    {actions}
    {controls.length > 0 && <div className="pl-refreshes" role="group" aria-label={label}>
      {controls.map(({name, result}) => {
        const busy = result.state === 'loading';
        const action = (result.state === 'error' ? '重试' : '刷新') + refreshPrefix + name;
        return <button key={name} type="button" className="pl-refresh" aria-label={action}
          title={busy ? '正在' + action : action} aria-busy={busy || undefined} aria-disabled={busy || undefined}
          onClick={busy ? undefined : result.retry}>
          <span aria-hidden="true">↻</span>{name}
        </button>;
      })}
    </div>}
  </div>;
}

export function CacheTime({time}: {time:number}) {
  return <>显示上次结果 · 上次成功时间（北京时间）：<time dateTime={new Date(time).toISOString()}>{timeLabel(time)}</time></>;
}

function QueryNotes({sources, showCacheTime=false}: {sources: QuerySource[];showCacheTime?:boolean}) {
  const pending = sources.filter(({result}) => result.state === 'loading' && result.value === undefined);
  const errors = sources.filter(({result}) => result.state === 'error');
  const refreshing = showCacheTime ? sources.flatMap(({name,result}) => {
    const time = cachedResultTime(result);
    return result.state === 'loading' && time !== undefined ? [{name,time}] : [];
  }) : [];
  const waiting = new Set(sources.flatMap(source => source.result.state === 'idle' && source.waiting ? [source.waiting] : []));
  if (pending.length === 0 && errors.length === 0 && refreshing.length === 0 && waiting.size === 0) return null;

  return <div className="pl-query-notes" role="status">
    {pending.length > 0 && <p>正在读取{pending.map(({name}) => name).join('、')}…</p>}
    {refreshing.map(({name,time}) => <p key={name}>{name} · 刷新中 · <CacheTime time={time}/></p>)}
    {errors.map(({name,result}) => {
      const time = showCacheTime ? cachedResultTime(result) : undefined;
      return <p key={name} className="pl-query-warning">{name} · {result.error}{time !== undefined
        ? <> <CacheTime time={time}/></> : result.value !== undefined && ' 显示上次结果。'}</p>;
    })}
    {[...waiting].map(note => <p key={note}>{note}</p>)}
  </div>;
}

export function SchedulePanel({title, kicker, meta, sources, actions, refreshPrefix, cacheNotesByHeading=false, children}: {
  title: string;
  kicker: string;
  meta?: string;
  sources: QuerySource[];
  actions?: ReactNode;
  refreshPrefix?: string;
  cacheNotesByHeading?: boolean;
  children: ReactNode;
}) {
  return <Panel title={title} kicker={kicker} tools={
    <QueryTools label={`${title}刷新选项`} sources={sources} meta={meta} actions={actions} refreshPrefix={refreshPrefix}/>
  }>
    {cacheNotesByHeading && <QueryNotes sources={sources} showCacheTime/>}
    {children}
    {!cacheNotesByHeading && <QueryNotes sources={sources}/>}
  </Panel>;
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
  return <Popup title={existing?'编辑本机日程':'新建本机日程'} onClose={onClose}>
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
  const sources: QuerySource[] = [{name: '官方校历来源', result: q, waiting: '学年待确认，暂无对应官方周历。'}];
  return <details className="pl-sources">
    <summary>校历、节次与数据来源</summary>
    <div className="pl-panel-head">
      <p>{termText || '校历未确认，暂不能将教学周换算为日期。'}</p>
      <QueryTools label="官方校历刷新选项" sources={sources}/>
    </div>
    <p>日期与周次来自湖南大学校园门户（iPortal），适用于所列学期；每周从周日开始。调休或临时调课请查学校通知。</p>
    {q.value && <p>官方周历：<a href={q.value.url} target="_blank" rel="noreferrer">{q.value.title}（{q.value.version}）</a> · {q.value.publisher}。{q.value.scope}<br/><small>{q.value.url}</small></p>}
    <p>课程和考试：本科教务系统；大物实验：大物实验平台；自定义安排：本机。节次时间来自 hnu_query 随附文档（7892da98），实时作息以学校公告为准。</p>
    <QueryNotes sources={sources}/>
  </details>;
}

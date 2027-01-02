import {useEffect, useRef, useState, type FormEvent, type ReactNode} from 'react';
import {buildings} from './buildings';
import type {Args, FormKind} from './catalog';
import type {LoadRoomDate, LoadTerm, QueryTerm, RoomDate} from './termDefaults';
import {addDays, campusClock, validDate} from '../planner/model';

const days = ['一','二','三','四','五','六','日'];
const roomModes = [['today','今天'],['tomorrow','明天'],['date','选日期'],['manual','手动填写']] as const;
type RoomMode = typeof roomModes[number][0];
function Field({name,children}:{name:string;children:ReactNode}) {return <label className="sv-field"><span>{name}</span>{children}</label>;}
export function QueryForm({kind,busy,onChange,onQuery,onEnter,last,hasResult,loadTerm,loadRoomDate}:{last?:Args;hasResult:boolean;onEnter:(a:Args)=>void;loadTerm:LoadTerm;loadRoomDate?:LoadRoomDate;kind:FormKind;busy:boolean;onChange:()=>void;onQuery:(a:Args)=>void}) {
  const [stamp] = useState(() => campusClock().date);
  const saved=useRef(last).current;
  const entered=useRef(false); const dirty=useRef(false);
  const savedNum=(key:string)=>typeof saved?.[key]==='number'?String(saved[key]):undefined;
  const yearOnly = kind === 'year';
  const [{mode:roomMode,date:quickDate},setRoomMode]=useState<{mode:RoomMode;date?:string}>({mode:'manual'});
  const [customDate,setCustomDate]=useState('');
  const selectedDate=roomMode==='date' ? customDate : quickDate;
  const [roomCalendar,setRoomCalendar]=useState<{date:string; result:RoomDate}>();
  const roomResult=roomCalendar?.date===selectedDate ? roomCalendar?.result : undefined;
  const roomPlan=roomResult && !('reason' in roomResult) ? roomResult : undefined;
  const needsSemester = kind === 'term' || kind === 'rooms' && roomMode==='manual';
  const savedYear = savedNum('xn');
  const usesCalendar = needsSemester || kind==='rooms' || (yearOnly && savedYear === undefined);
  const [calendar,setCalendar] = useState<QueryTerm | null>(); // undefined = loading, null = unavailable
  const [customYear,setXn] = useState<string|undefined>(savedYear), [customTerm,setXq] = useState<string|undefined>(savedNum('xq'));
  const xn = customYear ?? calendar?.xn ?? '';
  const xq = customTerm ?? calendar?.xq ?? (needsSemester ? '' : '1');
  useEffect(()=>{
    if(!usesCalendar) return;
    let live=true;
    loadTerm(stamp).then(t=>{if(live)setCalendar(t);},()=>{if(live)setCalendar(null);});
    return ()=>{live=false;};
  },[usesCalendar,stamp,loadTerm]);
  useEffect(()=>{
    if(!loadRoomDate || !validDate(selectedDate)) return;
    let live=true;
    void loadRoomDate(selectedDate).then(result=>{if(live)setRoomCalendar({date:selectedDate,result});});
    return ()=>{live=false;};
  },[selectedDate,loadRoomDate]);
  const [billYear,setBillYear] = useState(() => savedNum('year') ?? stamp.slice(0,4));
  const [when,setWhen] = useState(()=>savedNum('year') && savedNum('month') ? [savedNum('year'),savedNum('month')!.padStart(2,'0'),...(kind==='day' && savedNum('day')?[savedNum('day')!.padStart(2,'0')]:[])].join('-') : kind === 'day' ? stamp : stamp.slice(0,7));
  const [range,setRange] = useState(String(saved?.range??'Major')), [source,setSource] = useState(String(saved?.data_source??'Total')), [display,setDisplay] = useState(String(saved?.display??'Max'));
  const [limit,setLimit] = useState(Array.isArray(saved?.selection)&&saved.selection.length>0), [terms,setTerms] = useState<[number,number][]>(Array.isArray(saved?.selection)?saved.selection:[]);
  const [building,setBuilding] = useState(String(saved?.building_id??'')), [week,setWeek] = useState(savedNum('week')??''), [day,setDay] = useState(savedNum('day')??''), [slots,setSlots] = useState<number[]>(Array.isArray(saved?.time)?saved.time:[]);
  const [historySource,setHistorySource] = useState(String(saved?.source??'iportal'));
  const [history,setHistory] = useState(String(saved?.history_type??'Consumption')), [error,setError] = useState('');
  function changed() {dirty.current=true;setError('');onChange();}
  function chooseRoomMode(mode:RoomMode) {
    const date=mode==='today' || mode==='tomorrow' ? addDays(campusClock().date,mode==='today'?0:1) : undefined;
    if (mode===roomMode && date===quickDate) return;
    changed();setRoomMode({mode,date});
  }
  const validYear = /^\d{4}$/.test(xn) && +xn >= 1900 && +xn <= 9998;
  function addTerm() {
    if (!validYear) {setError('请填写四位学年起始年。');return;}
    changed(); if (!terms.some(t=>t[0]===+xn && t[1]===+xq)) setTerms([...terms,[+xn,+xq]]);
    setXn('');
  }
  function conditions():Args|string {
    const term = {xn:+xn,xq:+xq}; let args: Args = {};
    if ((needsSemester || yearOnly) && !validYear) {return '请填写四位学年起始年。';}
    if(needsSemester && !['1','2','3'].includes(xq)){return '请选择查询学期。';}
    if(kind === 'term') args = term;
    if(yearOnly) args = {xn:+xn};
    if(kind === 'billYear') {
      if(!/^\d{4}$/.test(billYear) || +billYear < 1000 || +billYear > 9998) return '请填写四位账单年份。';
      args = {year:+billYear};
    }
    if(kind === 'rank') {
      if(limit && xn && !validYear) {return '请检查学年起始年。';}
      const selection = !limit ? [] : validYear && !terms.some(t=>t[0]===+xn && t[1]===+xq) ? [...terms,[+xn,+xq]] : terms;
      if(limit && !selection.length) {return '请至少选择一个学期。';}
      args = {selection,range,data_source:source,display};
    }
    if(kind === 'rooms') {
      if (!building || !slots.length) return '请选择教学楼和至少一个大节次。';
      if (roomMode!=='manual' && !roomPlan) return '没有已确认的教学周，请改选日期或手动填写。';
      if (roomMode==='manual' && (!week || !Number.isInteger(+week) || +week<0 || +week>53)) return '请输入有效的教学周。';
      if (roomMode==='manual' && !/^[1-7]$/.test(day)) return '请选择星期。';
      args = {...(roomPlan ?? {...term,week:+week,day:+day}),building_id:building,time:[...slots].sort((a,b)=>a-b)};
    }
    if(['day','month','card'].includes(kind)) {
      const [year,month,d] = when.split('-').map(Number);
      if(!year || !month || (kind==='day' && !d)) {return '请选择有效的查询日期。';}
      args = {year,month,...(kind==='day'?{day:d}:{}),...(kind==='card'?{history_type:history,source:historySource}:{})};
    }
    return args;
  }
  const initial=conditions();
  const readyKey=typeof initial==='string'?'':JSON.stringify(initial);
  const enter=useRef(onEnter); enter.current=onEnter;
  useEffect(()=>{
    if(!readyKey || entered.current || dirty.current)return;
    let live=true;void Promise.resolve().then(()=>{if(live && !entered.current && !dirty.current){entered.current=true;enter.current(JSON.parse(readyKey));}});
    return ()=>{live=false;};
  },[readyKey]);
  function submit(e:FormEvent){e.preventDefault(); if(busy)return; entered.current=true;const a=conditions(); if(typeof a==='string'){setError(a);return;}setError('');onQuery(a);}
  const withTerm = needsSemester || (kind==='rank' && limit);
  const calendarInput = yearOnly ? '填写学年起始年' : '选择学年和学期';
  return <form className="sv-form" onSubmit={submit} onChange={changed} autoComplete="off">
    {kind==='rank' && <div className="sv-fields">
      <Field name="学期范围"><select value={limit?'selected':'all'} onChange={e=>setLimit(e.target.value==='selected')}><option value="all">全部学期</option><option value="selected">指定学期</option></select></Field>
      <Field name="方案类别"><select value={range} onChange={e=>setRange(e.target.value)}><option value="Major">主修</option><option value="Minor">辅修</option></select></Field>
      <Field name="数据来源"><select value={source} onChange={e=>setSource(e.target.value)}><option value="Total">成绩总库</option><option value="Execution">执行方案</option></select></Field>
      <Field name="成绩口径"><select value={display} onChange={e=>setDisplay(e.target.value)}><option value="Max">最大成绩</option><option value="Initial">初修成绩</option></select></Field>
    </div>}
    {kind==='rooms' && loadRoomDate && <>
      <div className="sv-inline" role="group" aria-label="空教室查询日期">{roomModes.map(([mode,label])=><button key={mode} type="button" className={`sv-btn${roomMode===mode?' sv-primary':''}`} aria-pressed={roomMode===mode} onClick={()=>chooseRoomMode(mode)}>{label}</button>)}</div>
      {roomMode==='date' && <div className="sv-fields"><Field name="查询日期"><input type="date" required value={customDate} onChange={e=>setCustomDate(e.target.value)}/></Field></div>}
      {roomMode!=='manual' && <p className="sv-inline" role="status">{roomPlan
        ? `将查询：${selectedDate} · 星期${days[roomPlan.day-1]} · 第 ${roomPlan.week} 教学周 · ${roomPlan.xn}–${roomPlan.xn+1} 学年 · 第 ${roomPlan.xq} 学期（北京时间）`
        : !validDate(selectedDate) ? '请选择有效的查询日期。'
        : `${selectedDate} · ${roomResult && 'reason' in roomResult ? `${roomResult.reason}请改选日期或手动填写。` : '正在读取该日校历…'}`}</p>}
    </>}
    {(withTerm || yearOnly || kind==='rooms') && <div className="sv-fields">{(withTerm || yearOnly) && <Field name={yearOnly?'测试学年起始年':'学年起始年'}><input type="number" placeholder="四位年份" min={1900} max={9998} required={kind!=='rank' || !terms.length} value={xn} onChange={e=>setXn(e.target.value)}/></Field>}
      {withTerm && <Field name="学期"><select required={needsSemester} value={xq} onChange={e=>setXq(e.target.value)}>{needsSemester && !xq && <option value="">选择学期</option>}<option value="1">第一学期（秋）</option><option value="2">第二学期（春）</option><option value="3">第三学期</option></select></Field>}
      {kind==='rank' && <button className="sv-btn" type="button" onClick={addTerm}>加入学期</button>}
      {kind==='rooms' && <Field name="教学楼"><select required value={building} onChange={e=>setBuilding(e.target.value)}><option value="">选择教学楼</option>{buildings.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></Field>}
      {kind==='rooms' && roomMode==='manual' && <>
        <Field name="教学周"><input required min="0" max="53" type="number" placeholder="周次" value={week} onChange={e=>setWeek(e.target.value)}/></Field>
        <Field name="星期"><select required value={day} onChange={e=>setDay(e.target.value)}><option value="">选择星期</option>{days.map((d,i)=><option key={d} value={i+1}>星期{d}</option>)}</select></Field></>}
    </div>}
    {kind==='rank' && limit && terms.length>0 && <div className="sv-inline">已加入：{terms.map(([y,t])=><button type="button" key={`${y}-${t}`} className="sv-chip" aria-label={`移除 ${y} 学年第 ${t} 学期`} onClick={()=>{changed();setTerms(terms.filter(([a,b])=>a!==y || b!==t));}}>{y}–{y+1} · 第 {t} 学期 ×</button>)}</div>}
    {kind==='rooms' && <fieldset className="sv-slots"><legend>大节次（可多选）</legend>{['1–2','3–4','5–6','7–8','9–11'].map((name,i)=><label key={name}><input type="checkbox" checked={slots.includes(i+1)} onChange={e=>setSlots(e.target.checked?[...slots,i+1]:slots.filter(n=>n!==i+1))}/>{name} 节</label>)}</fieldset>}
    {kind==='billYear' && <div className="sv-fields"><Field name="账单年份"><input type="number" min={1000} max={9998} required value={billYear} onChange={e=>setBillYear(e.target.value)}/></Field></div>}
    {['day','month','card'].includes(kind) && <div className="sv-fields"><Field name={kind==='day'?'查询日期':'查询月份'}><input type={kind==='day'?'date':'month'} required value={when} onChange={e=>setWhen(e.target.value)}/></Field>
      {kind==='card' && <Field name="流水来源"><select value={historySource} onChange={e=>setHistorySource(e.target.value)}><option value="iportal">学校个人门户（iPortal）</option><option value="pt">校园门户（PT，旧接口）</option></select></Field>}
      {kind==='card' && <Field name="流水类型"><select value={history} onChange={e=>setHistory(e.target.value)}><option value="Consumption">消费</option><option value="Recharge">充值</option></select></Field>}</div>}
    {usesCalendar && roomMode==='manual' && !calendar && <p className="sv-inline" role="status">{calendar === null
      ? `暂时无法读取学校校历，请手动${calendarInput}。`
      : '正在读取校历…'}</p>}
    {error && <p role="alert" className="sv-warn">{error}</p>}
    <div className="sv-run"><button type="submit" className="sv-btn sv-primary" disabled={busy || roomMode!=='manual' && !roomPlan}>{busy?(hasResult?'刷新中…':'查询中…'):hasResult?'刷新':'查询'}</button></div>
  </form>;
}

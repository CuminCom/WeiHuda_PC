import {useMemo,useState} from 'react';
import {addDays,calendarWeek,conflicts,courseDetails,courseSlots,dayNames,readCourses,readExtra,readTerm,semester,sunday,termLabel,termText,validDate,weekDates,type Call,type Entry,type ExtraCourse,type Semester} from './model';
import {Entries,SchedulePanel,Sources} from './parts';
import {ops,useQuery} from './query';
function extraEntry(c:ExtraCourse,i:number):Entry {
  return {id:`extra:${i}`,kind:'course',title:c.course_name,source:'本科教务 · 无课表课程',timeText:'未排入课表',place:'',spans:[],details:courseDetails(c)};
}
export function Week({call,today,locals,select}: {call:Call;today:string;locals:Entry[];select:(e:Entry)=>void}) {
  const [picked,setPicked]=useState<string>(),anchor=picked ?? today;
  const [manual,setManual]=useState<Semester>(),[year,setYear]=useState(''),[part,setPart]=useState<'1'|'2'>('1'),[chosen,setChosen]=useState<number>();
  const term=useQuery(call,ops.term,{date:anchor},true,v=>readTerm(v,anchor)), t=term.value, confirmed=semester(t), sem=manual ?? confirmed;
  const match=!!t && !!confirmed && sem?.xn===confirmed.xn && sem?.xq===confirmed.xq;
  const holiday=!!t && !manual && !confirmed;
  const classes=useQuery(call,ops.courses,sem,!!sem,readCourses), extras=useQuery(call,ops.extra,sem,!!sem,readExtra);
  const slots=useMemo(()=>courseSlots(classes.value || []),[classes.value]);
  const first=match && t ? Math.max(0,calendarWeek(t,anchor,t.start_date.slice(0,10)) ?? 0) : 0;
  const last=match && t ? Math.max(first,calendarWeek(t,anchor,t.end_date.slice(0,10)) ?? t.week) : 255;
  const actualWeeks=slots.map(s=>s.week);
  const low=Math.min(first,...actualWeeks), high=Math.max(last,...actualWeeks);
  const week=Math.max(low,Math.min(high,chosen ?? (match && t ? t.week : 1)));
  const dates: (string|undefined)[] = match && t ? weekDates(t,anchor,week) : holiday && t ? Array.from({length:7},(_,i)=>{const d=addDays(sunday(anchor),i);return d>=t.start_date.slice(0,10)&&d<=t.end_date.slice(0,10)?d:undefined;}) : [];
  const wait=holiday ? '校历显示假期，不按教学周查询课程。' : '学期尚未确定。可在下方手动选择学期。';
  const label=sem ? `${sem.xn}–${sem.xn+1} · ${sem.xq===1?'秋':'春'}季学期` : holiday ? termLabel(t!) : '学期待确认';
  const reset=()=>{setManual(undefined);setChosen(undefined);setPicked(undefined);};
  return <>
    <SchedulePanel title={label} kicker="学期与周次" sources={[{name: '校历', result: term}]}
      actions={<button type="button" onClick={reset}>回到本周</button>}>
      <div className="pl-tools"><label>按校园日期定位<input type="date" value={anchor} onChange={e=>{if(validDate(e.target.value)){setPicked(e.target.value);setManual(undefined);setChosen(undefined);}}}/></label>
        {sem && <div className="pl-week-steps"><button aria-label="上一教学周" disabled={week<=low} onClick={()=>setChosen(week-1)}>上一周</button><label>教学周<input aria-label="教学周" type="number" min={low} max={high} value={week} onChange={e=>{const n=e.target.valueAsNumber;if(Number.isInteger(n) && n>=low && n<=high)setChosen(n);}}/></label><button aria-label="下一教学周" disabled={week>=high} onClick={()=>setChosen(week+1)}>下一周</button></div>}
      </div>
      <details className="pl-manual"><summary>手动选择学期</summary><form className="pl-tools" onSubmit={e=>{e.preventDefault();if(!/^\d{4}$/.test(year)||+year<1900||+year>9998)return;setManual({xn:+year,xq:+part as 1|2});setChosen(undefined);}}>
        <label>学年起始年<input required type="number" min="1900" max="9998" placeholder="四位年份" value={year} onChange={e=>setYear(e.target.value)}/></label><label>学期<select value={part} onChange={e=>setPart(e.target.value as '1'|'2')}><option value="1">第一学期（秋）</option><option value="2">第二学期（春）</option></select></label><button type="submit">查看学期</button></form></details>
      {manual && !match && <p className="pl-status">手选学期的校历未核实。仅按教学周展示教务课程，不叠加按日期保存的本机日程；也可按该学期内的日期定位。</p>}
    </SchedulePanel>
    <SchedulePanel title={sem ? `第 ${week} 周` : holiday ? '假期日程' : '七天课表'}
      kicker="WEEK AT A GLANCE" meta="周日 → 周六" sources={[{name: '本科课表', result: classes, waiting: wait}]}>
      <div className="pl-week-scroll" tabIndex={0} role="region" aria-label="七天课表，可横向滚动"><div className="pl-week-grid">{dayNames.map((day,i)=>{
        const date=dates[i]; const items:Entry[]=[...slots.filter(s=>s.week===week && s.day===i).map(s=>({...s,date})),...(date ? locals.filter(e=>e.date===date) : [])];
        const marked=conflicts(items);
        return <section className={'pl-day'+(date===today?' pl-day-now':'')} key={day} aria-label={`${day}${date ? ` ${date}` : ''}`}>
          <h3>{day}{date===today && <small>今天</small>}</h3><div className="pl-day-date">{date ? date.slice(5) : match || holiday ? '校历范围外' : '日期未核实'}</div>
          <Entries compact items={items} marked={marked} onSelect={select} empty={date || (!match && !holiday) ? (classes.state==='ready' ? '无已排课程' : holiday ? '无本机安排' : '课表未确认') : '日期未确认'}/>
        </section>;
      })}</div></div><p className="pl-muted">教务课程与本机日程并列显示。标记「时间冲突」的安排可逐项打开查看。</p>
    </SchedulePanel>
    <SchedulePanel title="无课表课程" kicker="本科教务" sources={[{name: '无课表课程', result: extras, waiting: wait}]}>
      <Entries items={(extras.value || []).map(extraEntry)} onSelect={select} empty={extras.state==='ready'?'该学期没有无课表课程。':undefined}/>
    </SchedulePanel>
    <Sources call={call} xn={sem?.xn ?? (t ? +t.year.slice(0,4) : undefined)} termText={t ? `${termText(t)}${manual && !match ? '；不是手选学期的校历' : ''}` : undefined}/>
  </>;
}

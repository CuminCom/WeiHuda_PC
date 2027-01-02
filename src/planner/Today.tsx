import {useMemo} from 'react';
import {addDays,conflicts,courseSlots,datedCourses,dayNames,examEntry,inTerm,labEntry,order,readCourses,readExams,readLabs,readTerm,semester,termLabel,termText,weekDay,type Call,type Entry} from './model';
import {CacheTime,Entries,SchedulePanel,Sources,type QuerySource} from './parts';
import {cachedResultTime,ops,useQuery} from './query';

export function Today({call,date,time,prefs,locals,select}: {call:Call;date:string;time:string;prefs:{tomorrow:boolean;exams:boolean;labs:boolean};locals:Entry[];select:(e:Entry)=>void}) {
  const tomorrow=addDays(date,1), last=addDays(date,6);
  const term=useQuery(call,ops.term,{date},true,v=>readTerm(v,date)), t=term.value, sem=semester(t);
  const classes=useQuery(call,ops.courses,sem,!!sem,readCourses);
  const exams=useQuery(call,ops.exams,sem,!!sem && prefs.exams,readExams);
  const labs=useQuery(call,ops.labs,undefined,prefs.labs,readLabs);
  const fullCourses=useMemo(()=>t && classes.value ? datedCourses(courseSlots(classes.value),t,date) : [],[t,classes.value,date]);
  const fullExams=useMemo(()=>exams.value?.map(examEntry) || [],[exams.value]);
  const fullLabs=useMemo(()=>labs.value?.map(labEntry) || [],[labs.value]);
  // Reuse today's response inside the same returned term; never extrapolate across its end.
  const separate=!!(prefs.tomorrow && ((t && !inTerm(t,tomorrow)) || term.state==='error'));
  const other=useQuery(call,ops.term,{date:tomorrow},separate,v=>readTerm(v,tomorrow));
  const otherSem=semester(other.value);
  const sameSemester=!!sem && !!otherSem && sem.xn===otherSem.xn && sem.xq===otherSem.xq;
  const otherClasses=useQuery(call,ops.courses,otherSem,separate && !!otherSem && !sameSemester,readCourses);
  const otherExams=useQuery(call,ops.exams,otherSem,separate && !!otherSem && !sameSemester && prefs.exams,readExams);
  const tomorrowClasses=separate && !sameSemester ? otherClasses : classes;
  const tomorrowExams=separate && !sameSemester ? otherExams : exams;
  const tomorrowTerm=separate ? other : term;
  const tomorrowCourses=separate ? (other.value && tomorrowClasses.value ? datedCourses(courseSlots(tomorrowClasses.value),other.value,tomorrow) : []) : fullCourses;
  const schoolWait=t && !sem ? '今天是假期。' : '待校历确认学期。';
  const all=[...fullCourses,...fullExams,...fullLabs,...locals];
  const todayItems=all.filter(e=>e.date===date), tomorrowItems=[...tomorrowCourses,...(tomorrowExams.value?.map(examEntry)||[]),...fullLabs,...locals].filter(e=>e.date===tomorrow);
  const nextScope=[...fullCourses,...(separate ? tomorrowCourses : []),...fullLabs,...locals].filter(e=>(e.kind==='course'||e.kind==='lab') && e.date && e.start && (e.date>date || (e.date===date && e.start>=time))).sort(order);
  const next=nextScope[0];
  const nextSources = !next || next.localId ? [] : next.kind==='lab' ? [{name:'实验',result:labs}]
    : separate && tomorrowCourses.includes(next) ? [{name:'校历',result:tomorrowTerm},{name:'课表',result:tomorrowClasses}]
    : [{name:'校历',result:term},{name:'课表',result:classes}];
  const todayUnknown=term.state!=='ready' || (!!sem && classes.state!=='ready') || (prefs.labs && labs.state!=='ready');
  const tomorrowSemester=semester(tomorrowTerm.value);
  const tomorrowUnknown=tomorrowTerm.state!=='ready' || (!!tomorrowSemester && tomorrowClasses.state!=='ready') || (prefs.labs && labs.state!=='ready');
  const nextUnknown=todayUnknown || (separate && tomorrowUnknown);
  const todayMarked=conflicts(todayItems), tomorrowMarked=conflicts(tomorrowItems);
  const waitingTomorrow=tomorrowTerm.value && !tomorrowSemester ? '明天是假期。' : '待校历确认学期。';
  const upcoming=(e:Entry)=>!!e.date && e.date>=date && e.date<=last && (e.date>date || !(e.end || e.start) || (e.end || e.start)! >= time);
  const examSource = {name: '考试', result: exams, waiting: schoolWait};
  const labSource = {name: '实验', result: labs};
  const todaySources: QuerySource[] = [{name: '校历', result: term}, {name: '课表', result: classes, waiting: schoolWait}];
  const tomorrowSources: QuerySource[] = [{name: '校历', result: tomorrowTerm}, {name: '课表', result: tomorrowClasses, waiting: waitingTomorrow}];
  if (prefs.exams) {
    todaySources.push(examSource);
    tomorrowSources.push({name: '考试', result: tomorrowExams, waiting: waitingTomorrow});
  }
  if (prefs.labs) {
    todaySources.push(labSource);
    tomorrowSources.push(labSource);
  }
  return <>
    <section className="pl-focus" aria-label="下一节课"><div className="pl-focus-top"><span className="pl-kicker">下一节课</span><span>{date} · {dayNames[weekDay(date)]} · 北京时间</span></div>
      {next ? <><h2>{next.title}</h2><p className="pl-focus-meta">{next.date===date?'今天':next.date===tomorrow?'明天':next.date}　{next.timeText}　·　{next.place || '地点未公布'}</p><button className="pl-focus-link" onClick={()=>select(next)}>查看{next.localId?'本机日程':'安排'}详情 →</button></> : <><h2>{nextUnknown?'下一节待确认':'暂无已知后续课程'}</h2><p>仅列日期和开始时间已确定的安排。</p></>}
      {next && nextUnknown && <p className="pl-focus-note">部分来源待确认；这是已知安排中最早的一项。</p>}
      {nextSources.map(({name,result})=>{
        const time=cachedResultTime(result);
        return time === undefined ? null : <p key={name} className="pl-focus-note" role="status">{name} · <CacheTime time={time}/></p>;
      })}
      <div className="pl-focus-foot">{t ? `${termLabel(t)}${sem ? ` · 第 ${t.week} 周` : ' · 非教学周'}` : '校历尚未确认'}</div>
    </section>
    <SchedulePanel title="今日安排" kicker="DAY LIST" meta={`已知 ${todayItems.length} 项`} sources={todaySources}>
      <Entries items={todayItems} marked={todayMarked} onSelect={select} empty={todayUnknown || (prefs.exams && !!sem && exams.state!=='ready')?'暂无已确认的安排。':'今天暂无安排。'}/>
    </SchedulePanel>
    {prefs.tomorrow && <SchedulePanel title="明日预览" kicker="TOMORROW" meta={tomorrow} sources={tomorrowSources} refreshPrefix="明日">
      <Entries items={tomorrowItems} marked={tomorrowMarked} onSelect={select} empty={tomorrowUnknown || (prefs.exams && !!tomorrowSemester && tomorrowExams.state!=='ready')?'暂无已确认的安排。':'明天暂无安排。'}/>
    </SchedulePanel>}
    {(prefs.exams || prefs.labs) && <div className="pl-summaries">
      {prefs.exams && <SchedulePanel title="近期考试" kicker="本学期 · 未来七天" sources={[examSource]}>
        <Entries items={[...fullExams,...locals.filter(e=>e.kind==='exam')].filter(upcoming)} showDate onSelect={select} empty={exams.state==='ready'?'暂无已排定的考试。':undefined}/>
        {fullExams.some(e=>!e.date) && <details><summary>日期待公布（{fullExams.filter(e=>!e.date).length}）</summary><Entries items={fullExams.filter(e=>!e.date)} onSelect={select}/></details>}
      </SchedulePanel>}
      {prefs.labs && <SchedulePanel title="大物实验" kicker="实验平台 · 未来七天" sources={[labSource]}>
        <Entries items={fullLabs.filter(upcoming)} showDate onSelect={select} empty={labs.state==='ready'?'暂无已排定的实验。':undefined}/>
      </SchedulePanel>}
    </div>}
    <Sources call={call} xn={t ? +t.year.slice(0,4) : undefined} termText={t ? termText(t) : undefined}/>
  </>;
}

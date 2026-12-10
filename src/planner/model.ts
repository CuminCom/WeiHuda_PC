// The shapes below mirror serde at vendor/hnu_query revision 7892da98.
export type LocalEvent = {
  id: string; kind: 'course' | 'exam' | 'todo'; title: string; date: string;
  start: string; end: string; place: string; note: string;
};
export type TermInfo = {
  start_date: string; end_date: string; year: string; week: number;
  term: 'Autumn' | 'Spring' | 'WinterVacation' | 'SummerVacation';
};
export type Semester = { xn: number; xq: 1 | 2 };
export type CourseInfo = {
  course_id: string; course_name: string; course_type: string; class_name: string;
  area: string; teacher: string | null; credit: number; extra: string | null; people: number;
};
export type Course = CourseInfo & { schedule: { week: number; day: number; time: number[]; place: string }[] };
export type ExtraCourse = CourseInfo & {teacher: string};
export type Exam = {course_id: string; course_name: string; area: string | null; classroom: string | null; date: string | null; time: string | null; seat: string | null};
export type Lab = {seat: string; name: string; course: string; teacher: string; week: number; day: number; date_time: string; place: string; phone: string | null; email: string | null};
export type Call = (op: string, args?: Record<string, unknown>) => Promise<unknown>;

// Validate the IPC boundary: malformed or null responses must not become an empty timetable.
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';
const nullable = (v: unknown) => v === null || str(v);
const uint = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
const bad = () => new Error('PLANNER_INVALID_RESPONSE');
function list<T>(v: unknown, guard: (x: unknown) => boolean): T[] {
  if (!Array.isArray(v) || !v.every(guard)) throw bad();
  return v as T[];
}
const common = (v: unknown) => obj(v) && ['course_id','course_name','course_type','class_name','area'].every(k => str(v[k])) && nullable(v.teacher) && nullable(v.extra) && typeof v.credit === 'number' && Number.isFinite(v.credit) && uint(v.people, 65535);
export const readCourses = (v: unknown) => list<Course>(v, c => obj(c) && common(c) && Array.isArray(c.schedule) && c.schedule.every(s => obj(s) && uint(s.week,255) && uint(s.day,7) && s.day >= 1 && str(s.place) && Array.isArray(s.time) && s.time.every(t => uint(t,255))));
export const readExtra = (v: unknown) => list<ExtraCourse>(v, c => obj(c) && common(c) && str(c.teacher));
export const readExams = (v: unknown) => list<Exam>(v, e => obj(e) && str(e.course_name) && str(e.course_id) && ['area','classroom','time','seat'].every(k=>nullable(e[k])) && (e.date === null ? e.time === null : validDate(e.date) && str(e.time)));
export const readLabs = (v: unknown) => list<Lab>(v, l => obj(l) && ['seat','name','course','teacher','place'].every(k=>str(l[k])) && dateTime(l.date_time) && uint(l.week,255) && uint(l.day,7) && l.day >= 1 && nullable(l.phone) && nullable(l.email));
export function readTerm(v: unknown, date: string): TermInfo {
  if (!obj(v) || !str(v.year) || !/^(\d{4})-(\d{4})$/.test(v.year) || +v.year.slice(5) !== +v.year.slice(0,4)+1 ||
    !dateTime(v.start_date) || !dateTime(v.end_date) || date < v.start_date.slice(0,10) || date > v.end_date.slice(0,10) ||
    !uint(v.week,65535) || !['Autumn','Spring','WinterVacation','SummerVacation'].includes(String(v.term))) throw bad();
  return v as TermInfo;
}
export function semester(t?: TermInfo): Semester | undefined {
  return t && (t.term === 'Autumn' || t.term === 'Spring') ? {xn: +t.year.slice(0,4), xq: t.term === 'Autumn' ? 1 : 2} : undefined;
}
export const termLabel = (t: TermInfo) => `${t.year} ${ {Autumn:'秋季学期',Spring:'春季学期',WinterVacation:'寒假',SummerVacation:'暑假'}[t.term] }`;

// Date-only calendar arithmetic is UTC-based; the user's computer timezone must not move HNU classes.
const DAY = 86_400_000;
const epoch = (s: string) => Date.parse(`${s}T00:00:00Z`);
export function validDate(v: unknown): v is string {
  return str(v) && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(epoch(v)) && new Date(epoch(v)).toISOString().slice(0,10) === v;
}
const validTime = (v: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const dateTime = (v: unknown): v is string => str(v) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(v) && validDate(v.slice(0,10)) && validTime(v.slice(11,16));
export const addDays = (date: string, n: number) => new Date(epoch(date)+n*DAY).toISOString().slice(0,10);
export const weekDay = (date: string) => new Date(epoch(date)).getUTCDay(); // 0 = Sunday
export const sunday = (date: string) => addDays(date, -weekDay(date));
export const inTerm = (t: TermInfo, date: string) => date >= t.start_date.slice(0,10) && date <= t.end_date.slice(0,10);
// Query date and week are an inseparable anchor. Week 0 is valid.
export function calendarWeek(t: TermInfo, anchor: string, date: string) {
  return semester(t) && inTerm(t,date) ? t.week + (epoch(sunday(date))-epoch(sunday(anchor)))/(7*DAY) : undefined;
}
export function weekDates(t: TermInfo, anchor: string, week: number) {
  return Array.from({length:7}, (_,i) => {
    const date=addDays(sunday(anchor),(week-t.week)*7+i);
    return inTerm(t,date) ? date : undefined;
  });
}
export function campusClock(now = new Date()) {
  // China Standard Time is UTC+08:00 for all dates handled by the planner.
  const s = new Date(now.getTime()+8*3_600_000).toISOString();
  return {date:s.slice(0,10), time:s.slice(11,16)};
}
export const dayNames = ['周日','周一','周二','周三','周四','周五','周六'];
// docs/hdjw/time.md (see source/version in the UI). Do not extrapolate new period times.
const periods: Partial<Record<number, readonly [string,string]>> = {
  1:['08:00','08:45'],2:['08:55','09:40'],3:['10:00','10:45'],4:['10:55','11:40'],
  5:['14:30','15:15'],6:['15:15','16:00'],7:['16:10','16:55'],8:['16:55','17:40'],
  9:['19:00','19:45'],10:['19:55','20:40'],11:['20:50','21:35'],12:['21:35','22:20'],
};
export const teachingPeriods = Object.entries(periods).flatMap(([period, time]) => time ? [{period: Number(period), time}] : []);
export type PeriodRange = readonly [first: number, last: number];
export const termText = (t:TermInfo) => `${termLabel(t)} · ${t.start_date.slice(0,10)} 至 ${t.end_date.slice(0,10)}（门户返回）`;
export type Entry = {
  id: string; title: string; kind: 'course'|'exam'|'lab'|'todo'; source: string;
  periodLabel?: string; date?: string; start?: string; end?: string; timeText: string; place: string;
  details: [string,string][]; spans: (readonly [string,string])[]; localId?: string;
};
export const kindName = {course:'课程',exam:'考试',lab:'实验',todo:'待办'};
export const order = (a:Entry,b:Entry) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || (a.start ?? '99').localeCompare(b.start ?? '99') || a.title.localeCompare(b.title,'zh');
export function courseDetails(c: CourseInfo): [string,string][] {
  return [['课程代码',c.course_id],['课程性质',c.course_type],['教师',c.teacher || '未公布'],['班级',c.class_name],['校区',c.area],['学分',String(c.credit)],['人数',String(c.people)],['备注',c.extra || '无']];
}
export type ClassSlot = Entry & {week:number; day:number; periodRange?:PeriodRange};
export function courseSlots(courses: Course[]): ClassSlot[] {
  const slots: ClassSlot[] = [];
  courses.forEach((c,ci)=> c.schedule.forEach((s,si)=>{
    const groups: number[][]=[];
    for (const p of [...new Set(s.time)].sort((a,b)=>a-b)) {
      const g = groups[groups.length-1];
      // Do not turn lunch/evening breaks, non-consecutive or unknown periods into occupied time.
      if (g && g[g.length-1]+1 === p && p !== 5 && p !== 9 && periods[p] && periods[p-1]) g.push(p);
      else groups.push([p]);
    }
    if (!groups.length) groups.push([]);
    for (const g of groups) {
      const spans = g.map(p=>periods[p]).filter(time=>time !== undefined);
      const start = spans[0]?.[0], end = spans[spans.length-1]?.[1];
      const section = g.length ? `第 ${g[0]}${g.length > 1 ? `–${g[g.length-1]}` : ''} 节` : '节次待定';
      slots.push({id:`c:${ci}:${si}:${g[0] ?? '-'}`,kind:'course',source:'本科教务',title:c.course_name,week:s.week,day:s.day%7,
        start,end,periodLabel:section,periodRange:spans.length ? [g[0],g[g.length-1]] : undefined,place:s.place,timeText:start ? `${start}–${end}` : '时间未核实',spans,
        details:[['上课安排',`第 ${s.week} 周 · ${dayNames[s.day%7]} · ${section}`],...courseDetails(c)]});
    }
  }));
  return slots;
}
export function datedCourses(slots: ClassSlot[], t: TermInfo, anchor: string): Entry[] {
  if (!semester(t)) return [];
  const base = sunday(anchor);
  return slots.flatMap(s=>{
    const date=addDays(base,(s.week-t.week)*7+s.day);
    return inTerm(t,date) ? [{...s,date}] : [];
  });
}
export function localEntry(e: LocalEvent): Entry {
  return {id:`local:${e.id}`,localId:e.id,kind:e.kind,source:'本机日程',date:e.date,start:e.start || undefined,end:e.end || undefined,title:e.title,
    place:e.place,timeText:e.start ? e.start+(e.end ? `–${e.end}` : '') : '未指定时间',spans:e.start ? [[e.start,e.end || e.start]] : [],details:[['备注',e.note || '无']]};
}
export function examEntry(e: Exam,i:number): Entry {
  const m = e.time?.match(/^(\d{1,2}:\d{2})\s*[~～–—-]\s*(\d{1,2}:\d{2})$/);
  const begin = m?.[1].padStart(5,'0'), finish = m?.[2].padStart(5,'0');
  const known = begin && finish && validTime(begin) && validTime(finish) && begin < finish;
  return {id:`exam:${i}`,kind:'exam',title:e.course_name,source:'本科教务 · 考试',date:e.date ?? undefined,
    start:known ? begin : undefined,end:known ? finish : undefined,timeText:e.time || '时间待公布',place:e.classroom || '',
    spans:known ? [[begin,finish]] : [],details:[['课程代码',e.course_id],['校区',e.area || '未公布'],['座位',e.seat || '未公布']]};
}
export function labEntry(l: Lab,i:number): Entry {
  const start=l.date_time.slice(11,16);
  return {id:`lab:${i}`,kind:'lab',title:l.name,source:'大物实验平台',date:l.date_time.slice(0,10),start,timeText:`${start} 开始`,place:l.place,
    spans:[[start,start]],details:[['所属课程',l.course],['教师',l.teacher],['座位',l.seat],['结束时间','平台未提供']]};
}
// Known intervals are half-open. A lab or deadline with no duration is a known instant, not an invented class-length interval.
function overlaps([a,b]:readonly [string,string], [c,d]:readonly [string,string]) {
  if (a === b) return c === d ? a === c : c <= a && a < d;
  if (c === d) return a <= c && c < b;
  return a < d && c < b;
}
export function localPeriodRange(entry: Entry): PeriodRange | undefined {
  const occupied = teachingPeriods.filter(({time}) => entry.spans.some(span => overlaps(span, time)));
  if (occupied.length) return [occupied[0].period, occupied[occupied.length - 1].period];
}
export function conflicts(dayEntries: Entry[]): Set<string> {
  const marked = new Set<string>();
  dayEntries.forEach((a,i)=>{for(let j=i+1;j<dayEntries.length;j++){const b=dayEntries[j];
    if(a.date === b.date && a.spans.some(x=>b.spans.some(y=>overlaps(x,y)))) {marked.add(a.id);marked.add(b.id);}
  }});
  return marked;
}
export function validateEvent(e: LocalEvent): string | undefined {
  if(!['course','exam','todo'].includes(e.kind)) return '请选择日程类型。';
  if(!e.title.trim() || e.title.trim().length > 160) return '名称须为 1–160 个字符。';
  if(!validDate(e.date)) return '请选择有效的日期。';
  if((e.kind !== 'todo' || e.start) && !validTime(e.start)) return '请填写有效的开始时间。';
  if(e.end && (!e.start || !validTime(e.end) || e.end <= e.start)) return '结束时间须晚于同一天的开始时间。';
  if(e.place.length>200 || e.note.length>1000) return '地点不能超过 200 字，备注不能超过 1000 字。';
}
export type CalendarSource = {title:string;version:string;publisher:string;url:string;scope:string};
export function readCalendar(v:unknown, xn:number):CalendarSource {
  if(!obj(v) || !['title','publisher','scope'].every(k=>str(v[k])) || v.version!==`${xn}-${xn+1}` || !str(v.url) || !/^https:\/\/jwc\.hnu\.edu\.cn\/info\/\d+\/\d+\.htm$/.test(v.url)) throw bad();
  return v as CalendarSource;
}

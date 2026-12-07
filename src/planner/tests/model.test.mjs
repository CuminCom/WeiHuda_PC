import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addDays,calendarWeek,campusClock,conflicts,courseSlots,datedCourses,examEntry,labEntry,localEntry,readCalendar,readCourses,readExams,readLabs,readTerm,semester,validateEvent,weekDates} from '../model.ts';

// Synthetic inputs confined to tests; these deliberately exercise the serde wire shapes.
const raw={start_date:'2026-09-06T00:00:00',end_date:'2027-01-09T00:00:00',term:'Autumn',year:'2026-2027',week:13};
const course={course_id:'TEST',course_name:'单元测试课',course_type:'必修',class_name:'测试班',teacher:null,extra:null,credit:2.5,people:30,area:'测试校区',schedule:[{week:13,day:7,time:[5,2,1,2],place:'测试楼'}]};
const base={id:'a',kind:'todo',title:'待办',date:'2026-12-06',start:'',end:'',place:'',note:''};

test('北京时间换日独立于系统时区，日历计算经过闰日',()=>{
  assert.deepEqual(campusClock(new Date('2026-12-06T16:01:00Z')),{date:'2026-12-07',time:'00:01'});
  assert.equal(addDays('2028-02-28',1),'2028-02-29');
});
test('教学周锚定门户返回的查询日周次，周六到周日进一周，不按起始日期猜当前周',()=>{
  const t=readTerm(raw,'2026-12-05');assert.deepEqual(semester(t),{xn:2026,xq:1});
  assert.equal(calendarWeek(t,'2026-12-05','2026-12-06'),14);
  assert.deepEqual(weekDates(t,'2026-12-05',14),['2026-12-06','2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11','2026-12-12']);
  assert.equal(weekDates(t,'2026-12-05',0).every(d=>d===undefined),true);
  assert.equal(calendarWeek(t,'2026-12-05','2027-01-10'),undefined);
});
test('周 0 有效，学期末截断；春秋、假期不混淆',()=>{
  const t={...raw,week:0,start_date:'2026-09-08T00:00:00'};
  assert.equal(weekDates(t,'2026-09-08',0)[0],undefined);assert.equal(weekDates(t,'2026-09-08',0)[2],'2026-09-08');
  assert.equal(semester({...t,term:'Spring'}).xq,2);assert.equal(semester({...t,term:'SummerVacation'}),undefined);
  assert.throws(()=>readTerm(t,'2026-09-07'));assert.throws(()=>readTerm({...raw,term:'Unknown'},'2026-12-05'));
});
test('真实课表排列不保证有序；合并连续节次，拆开中间空节、午间和未知时段',()=>{
  const slots=courseSlots(readCourses([course]));assert.equal(slots.length,2);
  assert.equal(slots[0].day,0);assert.equal(slots[0].timeText,'08:00–09:40');assert.equal(slots[1].start,'14:30');
  assert.equal(datedCourses(slots,raw,'2026-12-05')[0].date,'2026-11-29');
  assert.equal(datedCourses(slots,{...raw,term:'WinterVacation'},'2026-12-05').length,0);
  const unusual=courseSlots([{...course,schedule:[{week:0,day:1,time:[4,5,13],place:''}]}]);
  assert.equal(unusual.length,3); assert.equal(unusual[2].start,undefined);
});
test('冲突看实际节次，同日半开区间；不把课间、毗邻或未知实验时长算作冲突',()=>{
  const c={...courseSlots([course])[0],date:base.date};
  const make=(id,start,end)=>localEntry({...base,id,start,end});
  const atStart=make('in','08:00','08:10'), inBreak=make('break','08:45','08:55'), atEnd=make('end','09:40','');
  assert.deepEqual([...conflicts([c,atStart,inBreak,atEnd])],[c.id,atStart.id]);
  const lab=labEntry(readLabs([{seat:'2',name:'实验',course:'测试',teacher:'教师',week:13,day:7,date_time:base.date+'T09:00:00',place:'实验室',phone:null,email:null}])[0],0);
  assert.equal(conflicts([c,lab]).size,2);assert.equal(conflicts([lab,make('late','09:01','09:10')]).size,0);
  assert.equal(conflicts([c,{...atStart,date:'2026-12-07'}]).size,0);
});
test('未公布考场/日期不抛弃、不编造；错误结构不是空结果',()=>{
  const ex={course_name:'考试',course_id:'EX',date:null,time:null,area:null,classroom:null,seat:null};
  assert.equal(examEntry(readExams([ex])[0],0).date,undefined);
  assert.equal(examEntry({...ex,date:base.date,time:'8:00~10:00'},0).start,'08:00');
  assert.deepEqual(readCourses([]),[]);assert.throws(()=>readCourses({data:[]}));assert.throws(()=>readCourses([{...course,schedule:null}]));assert.throws(()=>readExams([{...ex,date:'2026-02-30',time:'8:00~10:00'}]));
});
test('只接受匹配学年且为官方教务处的校历出处',()=>{
  const c={publisher:'湖南大学教务处',title:'教学周历',version:'2026-2027',scope:'仅限该学年',url:'https://jwc.hnu.edu.cn/info/1172/14651.htm'};
  assert.equal(readCalendar(c,2026).version,c.version);assert.throws(()=>readCalendar(c,2025));assert.throws(()=>readCalendar({...c,url:'javascript:alert(1)'},2026));
});
test('日程校验：无时刻待办合法，课程缺开始、结束倒置、无效日期不合法',()=>{
  assert.equal(validateEvent(base),undefined);assert.ok(validateEvent({...base,kind:'course'}));assert.ok(validateEvent({...base,title:'   '}));
  assert.ok(validateEvent({...base,date:'2026-02-30'}));assert.ok(validateEvent({...base,start:'11:00',end:'10:00'}));assert.ok(validateEvent({...base,start:'',end:'10:00'}));
});

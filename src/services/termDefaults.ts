import {inTerm, readTerm, semester, weekDay, type TermInfo} from '../planner/model.ts';
import {cacheKey, fetchOnce} from '../queryMemory.ts';
import type {Call} from './catalog';

// Query defaults only: vacations still mean "no teaching week" in the planner.
const semesterCode = {Autumn:'1', WinterVacation:'1', Spring:'2', SummerVacation:'3'} as const;
export type QueryTerm = {xn:string; xq:'1'|'2'|'3'};
export type LoadTerm = (date:string) => Promise<QueryTerm>;
export type RoomDate = {xn:number; xq:1|2; week:number; day:number} | {reason:string};
export type LoadRoomDate = (date:string) => Promise<RoomDate>;

class UnconfirmedDate extends Error {}
const loaders=new WeakMap<Call,{term:LoadTerm; room:LoadRoomDate}>();
// Scoped to one authenticated call. Reuse an in-flight/successful lookup
// across forms for this campus date, but do not cache failures or yesterday.
function calendarLoaders(call:Call) {
  const prior=loaders.get(call);if(prior)return prior;
  let cached: {date:string; result:Promise<TermInfo>} | undefined;
  function load(date:string) {
    if (cached?.date === date) return cached.result;
    const result = fetchOnce(call,cacheKey('term-defaults','get_term_info',{date}),async()=>{
      const raw = await call('get_term_info',{date});
      // Validate the returned term before distinguishing an out-of-range date from bad calendar data.
      const start = (raw as Partial<TermInfo>|null)?.start_date;
      const term = readTerm(raw,typeof start==='string' ? start.slice(0,10) : date);
      if (!inTerm(term,date)) throw new UnconfirmedDate();
      const {start_date,end_date,year,week,term:season}=term;
      return {start_date,end_date,year,week,term:season};
    }).then(snapshot => snapshot.value).catch(error => { if(cached?.result === result) cached=undefined; throw error; });
    cached={date,result}; return result;
  }
  const term:LoadTerm=async date=>{
    const t=await load(date);
    return {xn:t.year.slice(0,4),xq:semesterCode[t.term]};
  };
  const room:LoadRoomDate=async date=>{
    try {
      const t=await load(date), schoolTerm=semester(t);
      if (!schoolTerm) return {reason:`所选日期为${t.term==='WinterVacation'?'寒假':'暑假'}，没有教学周。`};
      if (t.week>53 || schoolTerm.xn<1900 || schoolTerm.xn>9998) return {reason:'学校校历未提供有效的学年或教学周。'};
      // The portal's week belongs to this exact date; the room endpoint uses Monday=1, Sunday=7.
      return {...schoolTerm,week:t.week,day:weekDay(date)||7};
    } catch (e) {
      return {reason:e instanceof UnconfirmedDate ? '所选日期超出已确认的学校校历。' : '暂时无法读取学校校历。'};
    }
  };
  const result={term,room};loaders.set(call,result);return result;
}
export const termLoader=(call:Call)=>calendarLoaders(call).term;
export const roomDateLoader=(call:Call)=>calendarLoaders(call).room;

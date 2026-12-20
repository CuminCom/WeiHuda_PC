import {readTerm} from '../planner/model.ts';
import {cacheKey, fetchOnce} from '../queryMemory.ts';
import type {Call} from './catalog';

// Query defaults only: vacations still mean "no teaching week" in the planner.
const semesterCode = {Autumn:'1', WinterVacation:'1', Spring:'2', SummerVacation:'3'} as const;
export type QueryTerm = {xn:string; xq:'1'|'2'|'3'};
export type LoadTerm = (date:string) => Promise<QueryTerm>;

const loaders=new WeakMap<Call,LoadTerm>();
// Scoped to one authenticated call. Reuse an in-flight/successful lookup
// across forms for this campus date, but do not cache failures or yesterday.
export function termLoader(call:Call):LoadTerm {
  const prior=loaders.get(call);if(prior)return prior;
  let cached: {date:string; result:Promise<QueryTerm>} | undefined;
  const load:LoadTerm=date => {
    if (cached?.date === date) return cached.result;
    const result = fetchOnce(call,cacheKey('term-defaults','get_term_info',{date}),async()=>{const raw = await call('get_term_info',{date});
      const term = readTerm(raw,date);
      return {xn:term.year.slice(0,4), xq:semesterCode[term.term]};
    }).then(snapshot => snapshot.value).catch(error => { if(cached?.result === result) cached=undefined; throw error; });
    cached={date,result}; return result;
  };
  loaders.set(call,load);return load;
}

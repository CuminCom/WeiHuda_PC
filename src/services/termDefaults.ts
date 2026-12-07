import {readTerm} from '../planner/model.ts';
import type {Call} from './catalog';

// Query defaults only: vacations still mean "no teaching week" in the planner.
const semesterCode = {Autumn:'1', WinterVacation:'1', Spring:'2', SummerVacation:'3'} as const;
export type QueryTerm = {xn:string; xq:'1'|'2'|'3'};
export type LoadTerm = (date:string) => Promise<QueryTerm>;

const loaders=new WeakMap<Call,LoadTerm>();
// Scoped to one authenticated call, in memory only. Reuse an in-flight/successful lookup
// across the three forms for this campus date, but do not cache failures or yesterday.
export function termLoader(call:Call):LoadTerm {
  const prior=loaders.get(call);if(prior)return prior;
  let cached: {date:string; result:Promise<QueryTerm>} | undefined;
  const load:LoadTerm=date => {
    if (cached?.date === date) return cached.result;
    const result = call('get_term_info',{date}).then(raw => {
      const term = readTerm(raw,date);
      return {xn:term.year.slice(0,4), xq:semesterCode[term.term]};
    }).catch(error => { if(cached?.result === result) cached=undefined; throw error; });
    cached={date,result}; return result;
  };
  loaders.set(call,load);return load;
}

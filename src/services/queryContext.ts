import type {Args, Op, Page, View} from './catalog';
import {cacheKey} from '../queryMemory.ts';

export type QueryStep = {op:Op;args:Args;context:string};
export type ServiceQueryContext = {
  page: Page;
  view: View;
  args?: Args;
  op?: Op;
  path?: QueryStep[];
  http?: boolean;
};
export type InitialServiceQuery = ServiceQueryContext & {replay?: boolean; recovered?: true; focus?: boolean};

// Only the matching read started by the visible service query may be replayed.
// Other failures (permission setup, calendar, or a stale/background request)
// can still expire the session, but cannot turn into a replay of another call.
export function matchesServiceQuery(query:ServiceQueryContext, op:string, args:Args|undefined) {
  const step = query.path?.at(-1);
  const expectedOp = step?.op ?? query.op;
  const expectedArgs = step?.args ?? query.args;
  return expectedOp !== undefined && expectedArgs !== undefined &&
    (op === expectedOp || (query.http === true && op === `${expectedOp}_compatible`)) &&
    cacheKey('resume',op,args) === cacheKey('resume',op,expectedArgs);
}

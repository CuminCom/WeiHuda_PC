import {cacheKey, fetchOnce} from '../queryMemory';
import {diagnostics} from '../ui/diagnostics';
import {query, type Args, type Call, type Op} from './catalog';
import {present} from './presentation';

export const serviceKey = (op: Op, args: Args) => cacheKey('services', op, args);

export function requestService(call: Call, op: Op, args: Args) {
  return fetchOnce(call, serviceKey(op, args), async () => {
    const raw = await query(call, op, args);
    try {return present(op, raw);}
    catch (error) {diagnostics.resultFormat(op); throw error;}
  });
}

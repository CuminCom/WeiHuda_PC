import {cacheKey, fetchOnce} from '../queryMemory';
import {diagnostics} from '../ui/diagnostics';
import {isGymQuery, query, type Args, type Call, type Op} from './catalog';
import {present} from './presentation';

export const serviceKey = (op: Op, args: Args) => cacheKey('services', op, args);

export function requestService(call: Call, op: Op, args: Args, options?: {allowGymHttp?: boolean}) {
  return fetchOnce(call, serviceKey(op, args), async () => {
    // Keep the one-time permission out of remembered parameters and the result cache key.
    const requestArgs = isGymQuery(op) && options?.allowGymHttp === true ? {...args, allow_http: true} : args;
    const raw = await query(call, op, requestArgs);
    try {return present(op, raw);}
    catch (error) {diagnostics.resultFormat(op); throw error;}
  });
}

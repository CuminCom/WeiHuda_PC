import {cacheKey, fetchOnce, requestDisposition, type RequestDisposition} from '../queryMemory.ts';
import {diagnostics} from '../ui/diagnostics';
import {isGymQuery, query, type Args, type Call, type Op} from './catalog';
import {present} from './presentation';

export const serviceKey = (op: Op, args: Args) => cacheKey('services', op, args);

// One user action is one native request. Native code owns the transport budget
// (35s for ordinary queries, subsystem-specific budgets for life/gym, and 45s
// for the HTTP traffic capability); retries stay user-triggered.
export const serviceRequestPolicy = Object.freeze({automaticRetries: 0, ordinaryTimeoutMs: 35_000, httpTimeoutMs: 45_000});
export function serviceRequestDisposition(error: unknown): RequestDisposition { return requestDisposition(error); }
export function canRetryServiceRequest(error: unknown) { return serviceRequestDisposition(error)==='retryable'; }

export function requestService(call: Call, op: Op, args: Args, options?: {allowGymHttp?: boolean}) {
  return fetchOnce(call, serviceKey(op, args), async () => {
    // Keep the one-time permission out of remembered parameters and the result cache key.
    const requestArgs = isGymQuery(op) && options?.allowGymHttp === true ? {...args, allow_http: true} : args;
    const raw = await query(call, op, requestArgs);
    try {return present(op, raw);}
    catch (error) {diagnostics.resultFormat(op); throw error;}
  });
}

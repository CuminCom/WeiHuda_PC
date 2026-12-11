import {useEffect, useState} from 'react';
import {campusClock} from '../planner/model';
import {clearQueryMemory, type Snapshot} from '../queryMemory';
import {isGymQuery, type Args, type Call, type Op} from './catalog';
import type {Result} from './presentation';
import {requestService, serviceKey} from './serviceRequest';

export type HttpQueries = {
  call: Call;
  takeInitial: (op: Op, args: Args) => Promise<Snapshot<Result>> | undefined;
};

function startHttpQueries(call: Call) {
  let closed = false;
  const check = () => {
    if (closed) throw new Error('consent-required: HTTP 查询已关闭。');
  };
  const scopedCall: Call = async (op, args) => {
    check();
    const compatibleOp = op === 'electricity' ? 'electricity_compatible' : isGymQuery(op) ? `${op}_compatible` : op;
    const result = await call(compatibleOp, args);
    check();
    return result;
  };
  const [year, month, day] = campusClock().date.split('-').map(Number);
  const defaults: [Op, Args][] = [
    ['net_usage', {}],
    ['net_month_detail', {year, month}],
    ['net_day_detail', {year, month, day}],
    ['net_orders', {year}],
    ['net_overdue', {}],
    ['net_lock', {}],
    ['electricity', {}],
  ];
  const initial = new Map<string, Promise<Snapshot<Result>>>();
  for (const [op, args] of defaults) {
    const pending = requestService(scopedCall, op, args);
    initial.set(serviceKey(op, args), pending);
    // The first visit displays the same outcome, even if it failed in the background.
    void pending.catch(() => {});
  }
  return {
    call: scopedCall,
    takeInitial(op: Op, args: Args) {
      const key = serviceKey(op, args);
      const pending = initial.get(key);
      initial.delete(key);
      return pending;
    },
    close() {
      closed = true;
      initial.clear();
      clearQueryMemory(scopedCall);
    },
  };
}

type Permission = {call: Call; enabled: boolean; attempt: number; queries?: HttpQueries; failed?: true};

export function useHttpQueries(signed: boolean, enabled: boolean, call: Call) {
  const [permission, setPermission] = useState<Permission>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!signed) return;
    let live = true;
    let queries: ReturnType<typeof startHttpQueries> | undefined;
    // Defer IPC until a StrictMode effect probe has been cleaned up. A timer
    // also gives an auth-state replacement time to run its effect cleanup.
    const timer = window.setTimeout(() => void (async () => {
      if (!live) return;
      try {
        const result = enabled ? await call('net_http_enable', {confirmed: true}) : await call('net_http_disable', {});
        if (!live) return;
        if (result !== enabled) throw new Error('HTTP 查询设置未生效。');
        if (enabled) queries = startHttpQueries(call);
        setPermission({call, enabled, attempt, queries});
      } catch {
        if (live) setPermission({call, enabled, attempt, failed: true});
      }
    })(), 0);
    return () => {live = false; window.clearTimeout(timer); queries?.close();};
  }, [signed, enabled, call, attempt]);

  const current = permission?.call === call && permission.enabled === enabled && permission.attempt === attempt ? permission : undefined;
  return {
    queries: signed && enabled ? current?.queries : undefined,
    pending: signed && !current,
    failed: signed && !!current?.failed,
    retry: () => setAttempt(value => value + 1),
  };
}

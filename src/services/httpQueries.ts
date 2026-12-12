import {useEffect, useState} from 'react';
import {clearQueryMemory} from '../queryMemory';
import {isGymQuery, type Call} from './catalog';

export type HttpQueries = {
  call: Call;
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
  return {
    call: scopedCall,
    close() {
      closed = true;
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

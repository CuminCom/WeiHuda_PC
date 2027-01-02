import {useCallback, useEffect, useRef, useState} from 'react';
import {diagnostics} from './diagnostics';
import {clearQueryMemory} from '../queryMemory';
import * as bridge from '../bridge';
import {privacyPolicyVersion, type AutoReloginRetention} from '../privacyPolicy';
import {matchesServiceQuery, type InitialServiceQuery, type ServiceQueryContext} from '../services/queryContext';

type Auth = Awaited<ReturnType<typeof bridge.status>>;
const guest: Auth = {state: 'guest', account: ''};
function text(error: unknown): string {
  if (typeof error === 'string') return error;
  if (!error || typeof error !== 'object') return '';
  const obj = error as Record<string, unknown>;
  return [obj.code, obj.message, typeof obj.error === 'string' ? obj.error : undefined].filter(v => typeof v === 'string').join(' ');
}
function casExpired(value: unknown) {
  const typed = (s: unknown) => typeof s === 'string' && /^auth-expired(?:$|:)/i.test(s.trim());
  if (!value || typeof value !== 'object') return typed(value);
  const {code, message} = value as {code?: unknown; message?: unknown};
  return typed(code) || typed(message);
}
function expired(value: unknown) {
  const message = text(value).trim();
  // A single school service can lose its own ticket without losing the CAS session.
  if (/^(?:service[-_]expired|network|upstream[-_]unavailable|invalid[-_]args|restricted|no[-_]record|unknown[-_]op)\b/i.test(message)) return false;
  return /auth[ _-]*expired|not[ _-]*(?:logged[ _-]*in|authenticated)|unauthenticated|session[ _-]*expired|未登录|尚未登[录陆]|(?:登录|会话|认证)(?:状态)?(?:已)?(?:失效|过期)|请重新登录/i.test(message);
}
// A successful campus result can have free-form text (e.g. an email subject).
// Never log the user out merely for a phrase inside an otherwise valid record.
function authFailureResult(value: unknown): boolean {
  const exact = (s: unknown) => typeof s === 'string' && /^(?:error:\s*)?(?:auth[ _-]*expired|not[ _-]*logged[ _-]*in|unauthenticated|not[ _-]*authenticated|session[ _-]*expired|未登录|会话已过期|登录已失效)[.!。！]?$/i.test(s.trim());
  if (typeof value === 'string') return exact(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return exact(v.code) || ((v.ok === false || v.success === false || 'error' in v) && (expired(v) || expired(v.error))) ||
    (Object.keys(v).length === 1 && exact(v.message));
}
function readable(error: unknown, fallback: string) {
  const s = text(error).trim();
  // Present login-specific copy without changing the errors used for query recovery or diagnostics.
  if (/^network:/i.test(s)) return '连接学校失败，请检查校园网或学校 VPN。';
  if (casExpired(error)) return '登录已过期，请重新登录。';
  if (/^not-logged-in(?:$|:)/i.test(s)) return '请重新登录学校账号。';
  if (s === '无法安全读写 Windows 凭据管理器。') return '无法访问 Windows 凭据管理器，请手动登录。';
  if (s === '无法安全读写本机会话，请检查当前 Windows 用户的应用数据目录。') return '无法读写本机登录数据，请检查存储权限。';
  if (!s || /__TAURI|invoke.*undefined|undefined.*invoke|<html|<!doctype|https?:\/\/|cookie|token=|password=/i.test(s)) return fallback;
  return s.slice(0, 360);
}
function checked(a: Auth) {
  if (!a || !['guest', 'sms', 'authenticated'].includes(a.state) || (a.state !== 'guest' && (typeof a.account !== 'string' || !a.account.trim()))) throw new Error('未收到有效学校账号，请重新登录。');
  return a;
}

export function useSession() {
  const [session, setSession] = useState<{auth:Auth;version:number;restoredQuery?:InitialServiceQuery}>({auth: guest, version: 0});
  const current = useRef(session);
  const scope=useRef<((op:string,args?:Record<string,unknown>)=>Promise<unknown>)|null>(null);
  const [busy, setBusy] = useState(true);
  const lock = useRef(true);
  const [loginOpen, setLoginOpen] = useState(false);
  const [authError, setAuthError] = useState('');
  const [notice, setNotice] = useState('');
  const [retryExit, setRetryExit] = useState(false);
  const [autoReloginError, setAutoReloginError] = useState('');
  const credentialWrite = useRef<Promise<boolean> | null>(null);
  const recoveredOps = useRef(new Set<string>());
  const activeQuery = useRef<{context:ServiceQueryContext;replayed:boolean} | undefined>(undefined);
  const pendingQuery = useRef<{account:string;query:InitialServiceQuery} | undefined>(undefined);
  const replace = useCallback((auth: Auth) => {
    if(scope.current)clearQueryMemory(scope.current);
    const pending = pendingQuery.current;
    const restoredQuery = auth.state === 'authenticated' && auth.account === pending?.account ? pending.query : undefined;
    if (auth.state === 'authenticated' || (auth.state === 'sms' && auth.account !== pending?.account)) pendingQuery.current = undefined;
    activeQuery.current = undefined;
    current.current = {auth, version: current.current.version + 1, restoredQuery};
    setSession(current.current);
  }, []);
  const working = useCallback((next: boolean) => {lock.current = next; setBusy(next);}, []);
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const a = checked(await diagnostics.run('auth_status',()=>bridge.status()));
        if (!mounted) return;
        replace(a); setLoginOpen(a.state === 'sms');
        if (a.state !== 'sms' && a.message) setNotice(readable(a.message, '请重新登录学校账号。'));
      } catch (e) {
        if (mounted) setNotice(readable(e, '无法读取学校会话，请手动登录。'));
      } finally { if (mounted) working(false); }
    })();
    return () => {mounted = false;};
  }, [replace, working]);
  const end = useCallback(async (reason: 'logout' | 'cancel' | 'expired' = 'logout') => {
    if (lock.current) return;
    if (reason !== 'expired') pendingQuery.current = undefined;
    working(true);
    // Invalidate all callbacks before awaiting the native logout, including pending queries.
    diagnostics.clear(); replace(guest); setLoginOpen(false); setAuthError(''); setRetryExit(false); setAutoReloginError('');
    setNotice(reason === 'expired' ? '登录已过期，请重新登录。' : '');
    try {
      if (reason === 'logout') {
        await bridge.logout();
        setNotice('已退出登录，并清除保存的会话与自动登录密码。');
      } else {
        const auth = checked(await bridge.clearSession());
        replace(auth);
        setNotice(reason === 'expired' ? '登录已过期，请重新登录。' : '已取消验证。');
      }
    } catch {
      setNotice('未能确认本机登录数据已清除。'); setRetryExit(true);
    } finally { working(false); }
  }, [replace, working]);
  const authenticate = async (action: () => Promise<Auth>) => {
    if (lock.current || retryExit) return;
    working(true); setAuthError(''); setNotice('');
    try {
      const a = checked(await action());
      replace(a);
      if (a.state === 'authenticated') setLoginOpen(false);
      else if (a.state === 'guest') setAuthError(readable(a.message, '登录未完成，请重试。'));
    } catch (e) {
      if (current.current.auth.state === 'sms' && expired(e)) {
        replace({...guest, autoRelogin: current.current.auth.autoRelogin}); setAuthError('验证码已过期，请重新登录。');
      } else setAuthError(readable(e, '登录失败。请检查校园网或学校 VPN 后重试。'));
    } finally { working(false); }
  };
  const resume = useCallback(async (op: string) => {
    if (lock.current) return;
    if (recoveredOps.current.has(op)) {await end('expired'); return;}
    recoveredOps.current.add(op);
    working(true);
    const previous = current.current.auth;
    // Invalidate the prior workspace synchronously, so concurrent and late
    // responses from the expired native session cannot start another recovery.
    diagnostics.clear(); replace({...guest, autoRelogin: true});
    setAuthError(''); setAutoReloginError(''); setNotice('正在自动登录…');
    const fallback = '自动登录失败，请手动登录。';
    try {
      const auth = checked(await bridge.resumeLogin());
      if (auth.state !== 'guest' && auth.account !== previous.account) {
        pendingQuery.current = undefined;
        replace(checked(await bridge.clearSession()));
        setNotice('自动登录账号不一致，请手动登录。');
        return;
      }
      replace(auth); setLoginOpen(auth.state === 'sms');
      setNotice(auth.state === 'sms' ? '' : auth.state === 'guest'
        ? readable(auth.message, fallback)
        : auth.message ? readable(auth.message, '') : '已重新登录。');
    } catch (e) {
      setNotice(readable(e, fallback));
    } finally { working(false); }
  }, [end, replace, working]);
  function changeAutoRelogin(password?: string, retention: AutoReloginRetention = 'until_logout'): Promise<boolean> {
    const auth = current.current.auth;
    const enabled = password !== undefined;
    if (lock.current || retryExit || (enabled && auth.state !== 'authenticated')) return Promise.resolve(false);
    working(true); setAutoReloginError('');
    const write = enabled
      ? bridge.enableAutoRelogin(password, retention, privacyPolicyVersion)
      : bridge.disableAutoRelogin();
    const pending = write.then(value => {
      const next = typeof value === 'object' ? value : {...auth, autoRelogin: enabled};
      if (typeof value !== 'object' && value !== enabled) return false;
      current.current = {...current.current, auth: next};
      setSession(current.current);
      if (enabled) recoveredOps.current.clear();
      return true;
    }, () => false).then(ok => {
      if (!ok) setAutoReloginError(enabled ? '密码未保存，请重试。' : '密码未删除，请重试。');
      return ok;
    }).finally(() => {credentialWrite.current = null; working(false);});
    credentialWrite.current = pending;
    return pending;
  }
  function changeAutoReloginRetention(retention: AutoReloginRetention): Promise<boolean> {
    const auth = current.current.auth;
    if (lock.current || retryExit || auth.state !== 'authenticated' || auth.autoRelogin !== true) return Promise.resolve(false);
    working(true); setAutoReloginError('');
    const pending = bridge.setAutoReloginRetention(retention, privacyPolicyVersion).then(next => {
      current.current = {...current.current, auth: next};
      setSession(current.current);
      recoveredOps.current.clear();
      return true;
    }, () => false).then(ok => {
      if (!ok) setAutoReloginError('期限未更新，请重试。');
      return ok;
    }).finally(() => {credentialWrite.current = null; working(false);});
    credentialWrite.current = pending;
    return pending;
  }
  const {version} = session;
  const active = useCallback(() => current.current.version === version && current.current.auth.state === 'authenticated', [version]);
  const rememberQueryContext = useCallback((context?:ServiceQueryContext,replayed=false) => {
    if (active()) activeQuery.current = context && {context,replayed};
  },[active]);
  const call = useCallback(async (op: string, args?: Record<string, unknown>): Promise<unknown> => {
    if (!active()) throw new Error('未登录或账号已切换。');
    try {
      return await diagnostics.run(op, async()=>{
        const value = await bridge.call(op, args);
        if (!active()) throw new Error('账号已切换，本次查询已取消。');
        if (authFailureResult(value)) {
          const details = value as {error?: unknown};
          throw new Error(casExpired(value) || casExpired(details.error) ? 'auth-expired' : 'not logged in');
        }
        recoveredOps.current.delete(op);
        return value;
      });
    } catch (e) {
      if (!active()) throw new Error('账号已切换，本次查询已取消。');
      if (casExpired(e) || expired(e)) {
        if (credentialWrite.current) await credentialWrite.current;
        if (active()) {
          const query = activeQuery.current;
          pendingQuery.current = query && {
            account: current.current.auth.account,
            query: {...query.context, recovered:true, focus:true, replay:!query.replayed && matchesServiceQuery(query.context,op,args)},
          };
          if (casExpired(e) && current.current.auth.autoRelogin === true) void resume(op);
          else void end('expired');
        }
      }
      throw e;
    }
  }, [active, end, resume]);
  scope.current=call;
  return {
    ...session, active, call, end, busy, notice, setNotice, retryExit, loginOpen, authError, autoReloginError,
    rememberQueryContext,
    open: () => {if (!lock.current && !retryExit) {setAuthError(''); setLoginOpen(true);}},
    close: () => {if (!lock.current) {if (current.current.auth.state === 'sms') void end('cancel'); else {setLoginOpen(false); setAuthError('');}}},
    login: (account: string, password: string, remember: boolean) => authenticate(() => {
      if (pendingQuery.current?.account !== account.trim()) pendingQuery.current = undefined;
      recoveredOps.current.clear();diagnostics.clear();return diagnostics.run('login',()=>bridge.login(account,password,remember));
    }),
    verify: (code: string) => authenticate(() => diagnostics.run('verify',()=>bridge.verify(code))),
    changeAutoRelogin,
    changeAutoReloginRetention,
    clearAutoReloginError: () => setAutoReloginError(''),
  };
}
export type Session = ReturnType<typeof useSession>;

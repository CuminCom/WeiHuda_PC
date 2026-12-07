import {useCallback, useEffect, useRef, useState} from 'react';
import {diagnostics} from './diagnostics';
import {clearQueryMemory} from '../queryMemory';
import * as bridge from '../bridge';

type Auth = Awaited<ReturnType<typeof bridge.status>>;
const guest: Auth = {state: 'guest', account: ''};
function text(error: unknown): string {
  if (typeof error === 'string') return error;
  if (!error || typeof error !== 'object') return '';
  const obj = error as Record<string, unknown>;
  return [obj.code, obj.message, typeof obj.error === 'string' ? obj.error : undefined].filter(v => typeof v === 'string').join(' ');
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
  if (!s || /__TAURI|invoke.*undefined|undefined.*invoke|<html|<!doctype|https?:\/\/|cookie|token=|password=/i.test(s)) return fallback;
  return s.slice(0, 360);
}
function checked(a: Auth) {
  if (!a || !['guest', 'sms', 'authenticated'].includes(a.state) || (a.state === 'authenticated' && (typeof a.account !== 'string' || !a.account.trim()))) throw new Error('学校认证未返回有效账号，请重新登录。');
  return a;
}

export function useSession() {
  const [session, setSession] = useState({auth: guest, version: 0});
  const current = useRef(session);
  const scope=useRef<((op:string,args?:Record<string,unknown>)=>Promise<unknown>)|null>(null);
  const [busy, setBusy] = useState(true);
  const lock = useRef(true);
  const [loginOpen, setLoginOpen] = useState(false);
  const [authError, setAuthError] = useState('');
  const [notice, setNotice] = useState('');
  const [retryExit, setRetryExit] = useState(false);
  const replace = useCallback((auth: Auth) => {
    if(scope.current)clearQueryMemory(scope.current);
    current.current = {auth, version: current.current.version + 1};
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
        if (a.state === 'guest' && a.message) setNotice(readable(a.message, '请重新登录学校账号。'));
      } catch (e) {
        if (mounted) setNotice(readable(e, '暂时无法读取学校会话。你仍可浏览首页，在桌面应用中登录后即可查询。'));
      } finally { if (mounted) working(false); }
    })();
    return () => {mounted = false;};
  }, [replace, working]);
  const end = useCallback(async (reason: 'logout' | 'cancel' | 'expired' = 'logout') => {
    if (lock.current) return;
    working(true);
    // Invalidate all callbacks before awaiting the native logout, including pending queries.
    diagnostics.clear(); replace(guest); setLoginOpen(false); setAuthError(''); setRetryExit(false);
    setNotice(reason === 'expired' ? '登录已过期，个人查询已收起。请重新登录。' : '');
    try {
      await bridge.logout();
      if (reason === 'logout') setNotice('已退出登录，并清除保存的会话。');
    } catch {
      setNotice('已收起个人数据，但未确认本机保存的会话已清除。请重试退出。'); setRetryExit(true);
    } finally { working(false); }
  }, [replace, working]);
  const authenticate = async (action: () => Promise<Auth>) => {
    if (lock.current || retryExit) return;
    working(true); setAuthError(''); setNotice('');
    try {
      const a = checked(await action());
      replace(a);
      if (a.state === 'authenticated') setLoginOpen(false);
      else if (a.state === 'guest') setAuthError(readable(a.message, '登录未完成，请核对账号并重试。'));
    } catch (e) {
      if (current.current.auth.state === 'sms' && expired(e)) {
        replace(guest); setAuthError('本次验证已过期，请重新输入账号和密码。');
      } else setAuthError(readable(e, '无法完成认证，请确认已在桌面应用中连接校园网或学校 VPN 后重试。'));
    } finally { working(false); }
  };
  const {version} = session;
  const active = useCallback(() => current.current.version === version && current.current.auth.state === 'authenticated', [version]);
  const call = useCallback(async (op: string, args?: Record<string, unknown>): Promise<unknown> => {
    if (!active()) throw new Error('未登录或账号已切换。');
    try {
      return await diagnostics.run(op, async()=>{
        const value = await bridge.call(op, args);
        if (!active()) throw new Error('账号已切换，本次查询已取消。');
        if (authFailureResult(value)) throw new Error('not logged in');
        return value;
      });
    } catch (e) {
      if (!active()) throw new Error('账号已切换，本次查询已取消。');
      if (expired(e)) void end('expired');
      throw e;
    }
  }, [active, end]);
  scope.current=call;
  return {
    ...session, active, call, end, busy, notice, setNotice, retryExit, loginOpen, authError,
    open: () => {if (!lock.current && !retryExit) {setAuthError(''); setLoginOpen(true);}},
    close: () => {if (!lock.current) {if (current.current.auth.state === 'sms') void end('cancel'); else {setLoginOpen(false); setAuthError('');}}},
    login: (account: string, password: string, remember: boolean) => authenticate(() => {diagnostics.clear();return diagnostics.run('login',()=>bridge.login(account,password,remember));}),
    verify: (code: string) => authenticate(() => diagnostics.run('verify',()=>bridge.verify(code))),
  };
}
export type Session = ReturnType<typeof useSession>;

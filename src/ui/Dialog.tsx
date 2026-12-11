import {useEffect, useRef, useState, type FormEvent, type ReactNode} from 'react';
import {Icon} from './Icon';
import {retentionLabel, retentionOptions, type AutoReloginRetention} from '../privacyPolicy';

export function Dialog({title, onClose, busy = false, children}: {title: string; onClose: () => void; busy?: boolean; children: ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.showModal();
    return () => {
      el.close();
      if (trigger?.isConnected && !trigger.matches(':disabled')) trigger.focus({preventScroll: true});
    };
  }, []);
  return <dialog className="wh-dialog" ref={ref} aria-label={title} onCancel={e => {e.preventDefault(); if (!busy) onClose();}}>
    <div className="wh-dialog-top"><span className="wh-chip wh-chip-green"><Icon name="gate" size={23}/></span><button type="button" className="wh-icon-btn" aria-label="关闭对话框" disabled={busy} onClick={onClose}><Icon name="close"/></button></div>
    <h2>{title}</h2>{children}
  </dialog>;
}

type Props = {
  challenge: boolean; message?: string; busy: boolean; error: string;
  onClose: () => void; onLogin: (account: string, password: string, remember: boolean) => void; onVerify: (code: string) => void;
};
export function AuthDialog({challenge, message, busy, error, onClose, onLogin, onVerify}: Props) {
  const [account, setAccount] = useState('');
  const [remember, setRemember] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const isDevice = !!message && /短码|设备(?:绑定|验证)?码|device[\s_-]*code|short[\s_-]*code/i.test(message);
  useEffect(() => { first.current?.focus(); }, [challenge]);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    if (challenge) {
      const code = String(data.get('code') ?? '').trim();
      if (code) { e.currentTarget.reset(); onVerify(code); }
    } else {
      const secret = e.currentTarget.elements.namedItem('password') as HTMLInputElement;
      const password = secret.value;
      secret.value = '';
      if (account.trim() && password) onLogin(account.trim(), password, remember);
    }
  }
  return <Dialog title={challenge ? (isDevice ? '设备短码验证' : '验证学校账号') : '登录学校账号'} busy={busy} onClose={onClose}>
    <p className="wh-dialog-intro">{challenge ? (message || '请按学校认证提示，输入本次收到的验证码。') : '使用学校统一身份认证账号。请先连接校园网或学校 VPN。'}</p>
    <form onSubmit={submit} autoComplete="off" key={challenge ? 'challenge' : 'credentials'}>
      {challenge ? <label className="wh-field">{isDevice ? '设备短码' : '验证码'}<input ref={first} name="code" autoComplete="one-time-code" spellCheck={false} autoCapitalize="off" required pattern={'.*\\S.*'} placeholder={isDevice ? '输入本次设备短码' : '输入本次验证码'} disabled={busy}/></label> : <>
        <label className="wh-field">学校账号<input ref={first} name="account" value={account} onChange={e => setAccount(e.target.value)} required pattern={'.*\\S.*'} spellCheck={false} autoCapitalize="off" placeholder="请输入学号" disabled={busy}/></label>
        <label className="wh-field">密码<input name="password" type="password" autoComplete="off" required placeholder="请输入统一认证密码" disabled={busy}/></label>
        <label className="wh-check"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} disabled={busy}/>在这台电脑保留有效会话</label>
        <p className="wh-form-note">公用电脑请勿勾选。此选项只保留学校会话。</p>
      </>}
      {error && <p className="wh-form-error" role="alert">{error}</p>}
      <button className="wh-btn wh-primary wh-wide" type="submit" disabled={busy}>{busy ? '正在处理…' : challenge ? '提交验证' : '登录'}{!busy && <Icon name="arrow" size={17}/>}</button>
      {challenge && <button className="wh-text-btn wh-wide" type="button" disabled={busy} onClick={onClose}>取消本次验证</button>}
    </form>
  </Dialog>;
}

export function AutoReloginDialog({updating, busy, error, retention: initialRetention, needsConsent, onClose, onSave}: {
  updating: boolean; busy: boolean; error: string; retention?: AutoReloginRetention; needsConsent?: boolean;
  onClose: () => void; onSave: (password: string, retention: AutoReloginRetention) => void;
}) {
  const [retention, setRetention] = useState<AutoReloginRetention>(initialRetention ?? 'until_logout');
  const [consent, setConsent] = useState(updating && !needsConsent);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const input = e.currentTarget.elements.namedItem('password') as HTMLInputElement;
    const password = input.value;
    input.value = '';
    if (password && consent) onSave(password, retention);
  }
  return <Dialog title={updating ? '更新自动登录密码' : '开启自动重新登录'} busy={busy} onClose={onClose}>
    <p className="wh-dialog-intro">密码存放在当前 Windows 用户的凭据管理器中。学校会话过期后，应用会通过 HTTPS 尝试登录一次。保存时不会向学校验证密码。</p>
    <form onSubmit={submit} autoComplete="off">
      <label className="wh-field">学校密码<input name="password" type="password" autoComplete="off" autoFocus required disabled={busy}/></label>
      <label className="wh-field">自动重新登录期限<select value={retention} onChange={event => setRetention(event.target.value as AutoReloginRetention)} disabled={busy}>{retentionOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      <label className="wh-check"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} disabled={busy}/><span>我已阅读当前版本的应用内隐私说明，并同意按“{retentionLabel(retention)}”保存自动登录所需数据。</span></label>
      {error && <p className="wh-form-error" role="alert">{error}</p>}
      <button className="wh-btn wh-primary wh-wide" type="submit" disabled={busy || !consent}>{busy ? '正在保存…' : updating ? '保存新密码并开启' : '确认并开启自动登录'}</button>
    </form>
  </Dialog>;
}

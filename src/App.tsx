import {Component, useEffect, useRef, useState, type ReactNode} from 'react';
import {Planner, type LocalEvent} from './planner/Planner';
import {Services} from './services/Services';
import {Icon} from './ui/Icon';
import {Landscape} from './ui/Landscape';
import {DiagnosticsPanel} from './ui/DiagnosticsPanel';
import {UpdateNotice, UpdatesPanel, useUpdates} from './ui/Updates';
import {diagnostics} from './ui/diagnostics';
import {clearQueryMemory} from './queryMemory';
import {saveReport} from './bridge';
import {AuthDialog, AutoReloginDialog, Dialog} from './ui/Dialog';
import {clearAllProfiles, clearProfile, emptyProfile, readProfile, writeProfile, type Prefs, type Profile} from './ui/profile';
import {useSession, type Session} from './ui/useSession';
import {useHttpQueries} from './services/httpQueries';
import {dateLabel, privacyPolicyVersion, retentionLabel, retentionOptions, type AutoReloginRetention} from './privacyPolicy';

type Page = 'today' | 'week' | 'academic' | 'life' | 'settings';
const pages = {
  today: {title: '今日总览', en: 'DAILY OVERVIEW', no: '01', lead: '从这里开始，安排你的校园一天。'},
  week: {title: '周课表', en: 'WEEKLY PLANNER', no: '02', lead: '按学期与周次查看课程，整理自己的安排。'},
  academic: {title: '学业中心', en: 'ACADEMIC DESK', no: '03', lead: '课程成绩、考试与实验，集中查询。'},
  life: {title: '校园生活', en: 'CAMPUS LIFE', no: '04', lead: '校园卡、电量与网络服务，一处查看。'},
  settings: {title: '设置', en: 'PREFERENCES', no: '05', lead: '管理学校账号、查询偏好与本机记录。'},
} as const;
const workPages: Page[] = ['today', 'week', 'academic', 'life'];
const shortcuts = [
  {page: 'week', title: '周课表', en: 'PLANNER', icon: 'week', detail: '查看一周课程与本机日程', tone: 'green'},
  {page: 'academic', title: '学业中心', en: 'ACADEMICS', icon: 'academic', detail: '查询成绩、考试与大物实验', tone: 'gold'},
  {page: 'life', title: '校园生活', en: 'CAMPUS LIFE', icon: 'life', detail: '查看校园卡、电量与网络用量', tone: 'blue'},
] as const;
const actionLabel = (s: Session) => s.busy ? '正在处理…' : '登录学校账号';
function LoginButton({s}: {s: Session}) {
  return <button className="wh-btn wh-primary" onClick={s.open} disabled={s.busy || s.retryExit}>{actionLabel(s)}<Icon name="arrow" size={17}/></button>;
}
function ClockDate() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {const t = window.setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t);}, []);
  return <span className="wh-date" title="校园日期 · 北京时间"><Icon name="week" size={15}/>{new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai', year:'numeric', month:'long', day:'numeric', weekday:'long'}).format(now)}</span>;
}
function Sidebar({page, navigate, s}: {page: Page; navigate: (p: Page) => void; s: Session}) {
  const signed = s.auth.state === 'authenticated';
  const tab = (p: Page) => <button key={p} type="button" className={`wh-nav-btn${p === page ? ' is-active' : ''}`} aria-current={page === p ? 'page' : undefined} onClick={() => navigate(p)}><Icon name={p}/><span>{pages[p].title}</span></button>;
  return <aside className="wh-sidebar">
    <div className="wh-brand"><span className="wh-mark"><Icon name="gate" size={32}/></span><div><strong>微湖大</strong><small>HNU CAMPUS DESK</small></div></div>
    <nav aria-label="主导航"><div className="wh-nav-label">工作台</div><div className="wh-nav-group">{workPages.map(tab)}</div><div className="wh-nav-label wh-nav-second">个人空间</div><div className="wh-nav-group">{tab('settings')}</div></nav>
    <div className="wh-side-bottom"><div className="wh-edition"><span/>本科生桌面版<span/></div><button className="wh-account" aria-label={signed ? `管理账号 ${s.auth.account}` : '登录学校账号'} disabled={!signed && (s.busy || s.retryExit)} onClick={() => signed ? navigate('settings') : s.open()}><span className="wh-avatar"><Icon name="person" size={19}/></span><span className="wh-account-copy"><strong>{signed ? s.auth.account : '访客模式'}</strong><small>{signed ? '管理学校账号' : '登录学校账号'}</small></span><Icon name="next" size={15}/></button></div>
  </aside>;
}
function GuestHome({s, navigate}: {s: Session; navigate: (p: Page) => void}) {
  return <div className="wh-guest-home">
    <section className="wh-hero" aria-labelledby="wh-welcome"><Landscape/><div className="wh-hero-copy"><span className="wh-hero-kicker"><i/>岳麓 · 校园手记</span><h2 id="wh-welcome">你好，湖大人。</h2><p>登录学校账号，查看下一节课与今日安排。</p><LoginButton s={s}/></div><span className="wh-art-caption">YUELU &nbsp;/&nbsp; 岳麓山</span></section>
    <section aria-labelledby="wh-shortcuts"><div className="wh-section-head"><h2 id="wh-shortcuts">常用入口</h2><span className="wh-rule"/><span className="wh-micro">QUICK ACCESS</span></div>
      <div className="wh-tiles">{shortcuts.map(x => <button type="button" className="wh-tile" key={x.page} onClick={() => navigate(x.page)}><span className="wh-tile-top"><span className={`wh-chip wh-chip-${x.tone}`}><Icon name={x.icon} size={22}/></span><span className="wh-tile-arrow"><Icon name="arrow" size={17}/></span></span><strong>{x.title}</strong><span className="wh-tile-detail">{x.detail}</span></button>)}</div>
    </section>
    <section className="wh-summary" aria-labelledby="wh-my-day"><span className="wh-chip wh-chip-paper"><Icon name="book" size={21}/></span><div><h2 id="wh-my-day">今日安排</h2><p>登录后显示你的课程、实验与自定义日程。</p></div><span className="wh-private"><Icon name="lock" size={13}/>仅本人可见</span></section>
  </div>;
}
function LockedPage({page, s}: {page: 'week'|'academic'|'life'; s: Session}) {
  const x = shortcuts.find(i => i.page === page)!;
  const descriptions = {week:'登录后可按学期与周次查看七天课表，添加只在本机保存的日程。',academic:'登录后可查询成绩、排名、考试、实验与体测记录。',life:'登录后可查询校园卡余额与流水、电量、网络账单及未读邮件。'};
  return <section className="wh-locked"><div className={`wh-chip wh-chip-${x.tone}`}><Icon name={x.icon} size={28}/></div><span className="wh-micro">{x.en}</span><h2>登录后查看{page === 'week' ? '个人课表' : page === 'life' ? '生活服务' : '学业记录'}</h2><p>{descriptions[page]}</p><LoginButton s={s}/><div className="wh-locked-note"><Icon name="shield" size={15}/>仅在本机连接学校服务</div></section>;
}
const options: {key: Exclude<keyof Prefs, 'allowHttpQueries'>; title: string; caption: string}[] = [
  {key:'tomorrow', title:'明日安排', caption:'在今日总览中预览次日的安排。'},
  {key:'exams', title:'近期考试', caption:'在首页单独显示考试摘要。'},
  {key:'labs', title:'大物实验', caption:'在首页单独显示实验安排。'},
];
function Settings({s, profile, onPrefs, http, onClear, blocked, updates}: {
  s: Session;
  profile: Profile;
  onPrefs: (p: Prefs) => void;
  http: ReturnType<typeof useHttpQueries>;
  onClear: () => void;
  blocked: boolean;
  updates: ReturnType<typeof useUpdates>;
}) {
  const signed = s.auth.state === 'authenticated';
  const enabled = s.auth.autoRelogin === true;
  const consentRequired = s.auth.autoReloginConsentRequired === true;
  const retention = s.auth.autoReloginRetention ?? 'until_logout';
  const [credentialOpen, setCredentialOpen] = useState(false);
  function openCredential() {
    s.clearAutoReloginError();
    setCredentialOpen(true);
  }
  return <div className="wh-settings">
    <section className="wh-panel"><div className="wh-panel-title"><Icon name="person"/><h2>学校账号</h2></div><div className="wh-setting-row"><div><strong>{signed ? s.auth.account : '尚未登录'}</strong><p>{signed ? '退出会清除学校会话和自动登录密码。' : '连接校园网或学校 VPN 后，使用学校账号登录。'}</p></div>{signed ? <button className="wh-btn wh-outline" disabled={s.busy} onClick={() => void s.end()}>退出登录</button> : <LoginButton s={s}/>}</div></section>
    <section className="wh-panel" aria-labelledby="auto-relogin-heading">
      <div className="wh-panel-title"><Icon name="shield"/><h2 id="auto-relogin-heading">自动重新登录</h2><span className="wh-badge">{enabled ? '已开启' : consentRequired ? '需重新确认' : '已关闭'}</span></div>
      <div className="wh-setting-row">
        <div><p>默认关闭。开启后，当前 Windows 用户的凭据管理器会保存学校密码。学校要求二次验证时，仍需手动输入验证码。</p>{enabled && <p className="wh-setting-note">当前期限：{retentionLabel(retention)}{dateLabel(s.auth.autoReloginExpiresAt) ? `，截至 ${dateLabel(s.auth.autoReloginExpiresAt)}` : ''}。</p>}{consentRequired && <p className="wh-form-note">隐私说明已更新。重新确认前不会自动使用已保存的密码。</p>}</div>
        <div className="wh-credential-actions">
          {signed && <button type="button" className="wh-btn wh-outline" onClick={openCredential} disabled={s.busy || s.retryExit}>{enabled ? '更新自动登录密码' : consentRequired ? '重新确认并开启' : '开启自动重新登录'}</button>}
          {enabled && <button type="button" className="wh-btn wh-outline" disabled={s.busy || s.retryExit} onClick={() => void s.changeAutoRelogin()}>关闭并删除密码</button>}
        </div>
      </div>
      {enabled && <div className="wh-setting-row"><label className="wh-field wh-inline-field">自动重新登录期限<select value={retention} disabled={s.busy || s.retryExit} onChange={event => void s.changeAutoReloginRetention(event.target.value as AutoReloginRetention)}>{retentionOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label></div>}
      {!credentialOpen && s.autoReloginError && <p className="wh-form-error" role="alert">{s.autoReloginError}</p>}
      {credentialOpen && signed && <AutoReloginDialog updating={enabled} retention={retention} needsConsent={consentRequired} busy={s.busy} error={s.autoReloginError} onClose={() => {setCredentialOpen(false); s.clearAutoReloginError();}} onSave={async (password, nextRetention) => {if (await s.changeAutoRelogin(password, nextRetention)) setCredentialOpen(false);}}/>}
    </section>
    <section className="wh-panel"><div className="wh-panel-title"><Icon name="today"/><h2>首页偏好</h2><span className="wh-badge">{signed ? '仅当前账号' : '登录后可设置'}</span></div>{options.map(x => <label key={x.key} className="wh-setting-row wh-switch-row"><span><strong>{x.title}</strong><span className="wh-setting-note">{x.caption}</span></span><input aria-label={x.title} type="checkbox" role="switch" className="wh-switch" checked={profile.prefs[x.key]} disabled={!signed || blocked} onChange={e => onPrefs({...profile.prefs, [x.key]:e.target.checked})}/></label>)}</section>
    <section className="wh-panel">
      <div className="wh-panel-title"><Icon name="shield"/><h2>网络查询</h2><span className="wh-badge">{signed ? '仅当前账号' : '登录后可设置'}</span></div>
      <label className="wh-setting-row wh-switch-row">
        <span><strong>允许通过 HTTP 查询</strong><span className="wh-setting-note" id="http-query-description">开启后仅在进入对应查询页面时按需查询。可能暴露校园网授权信息、查询数据和宿舍位置；关闭后撤销权限并停止后续 HTTP 查询。HTTPS 查询仍然优先。</span></span>
        <input aria-label="允许通过 HTTP 查询" aria-describedby="http-query-description http-query-risk" type="checkbox" role="switch" className="wh-switch" checked={profile.prefs.allowHttpQueries} disabled={!signed || blocked || s.busy || http.pending} onChange={e => onPrefs({...profile.prefs, allowHttpQueries:e.target.checked})}/>
      </label>
      <div className="wh-setting-row"><p id="http-query-risk">HTTP 为明文连接。网络中的第三方可能看到校园网及体测授权票据、会话、学号、体测成绩、预约记录、其他查询数据和宿舍位置，也可能篡改结果。</p></div>
      {http.pending && <div className="wh-setting-row" role="status">正在应用 HTTP 查询设置…</div>}
      {http.failed && <div className="wh-setting-row" role="alert"><p>未能确认 HTTP 查询设置已生效。</p><button type="button" className="wh-btn wh-outline" onClick={http.retry}>重试应用设置</button></div>}
    </section>
    <section className="wh-panel"><div className="wh-panel-title"><Icon name="shield"/><h2>本机记录与隐私</h2></div><div className="wh-setting-row"><div><strong>{signed ? '清除当前账号记录' : '清除本机所有账号记录'}</strong><p>移除{signed ? '此账号' : '所有账号'}的自定义日程与偏好，同时清空诊断日志和本次查询内存；不更改学校系统。</p></div><button className="wh-btn wh-caution" disabled={s.busy || s.retryExit || http.pending} onClick={onClear}>清除本机记录</button></div><details className="wh-privacy"><summary>应用内隐私说明 · 版本 {privacyPolicyVersion}</summary><div className="wh-privacy-body"><p>微湖大是只读的本机客户端，不建立自有账号服务器。学校账号只用于向学校服务发起本人查询。</p><ul><li><strong>自动登录：</strong>只有你在登录后单独开启并确认，应用才会把学校密码保存到当前 Windows 用户的凭据管理器；可选直到自行退出、30 天或 90 天。期限从开启、修改期限或更新密码时重新计算。</li><li><strong>学校会话：</strong>可选保留有效会话，使用 Windows 用户加密保护；退出登录、关闭自动登录、会话失效或到期后会清除相应本机数据。</li><li><strong>本机记录：</strong>自定义日程和账号偏好按账号写入浏览器的 localStorage，仅限本应用自己的命名空间，按账号隔离，但这部分没有加密；不要把它当作凭据安全存储。查询结果和查询参数只在本次运行的内存中保存，退出或换号后清除。</li><li><strong>清除与导出：</strong>“清除本机记录”会删除本应用的日程和偏好，并清空诊断日志与查询内存；不会删除学校会话或自动登录密码。诊断日志不自动上传，可在下方预览、复制、另存为文本或清空；导出的文件由你在 Windows 中自行删除。</li><li><strong>卸载：</strong>卸载前请先退出登录、关闭并删除自动登录密码、清除本机记录并删除已导出的诊断文本；卸载程序不会替你检查或清理所有用户文件。</li><li><strong>隐私说明更新：</strong>应用会记录你已确认的说明版本；内容涉及数据类别、保存期限、自动登录或删除方式变化时，下一次使用自动登录前需要重新确认。</li></ul></div></details></section>
    <UpdatesPanel updates={updates}/>
    <DiagnosticsPanel saveReport={saveReport}/>
    <details className="wh-about"><summary><Icon name="book" size={17}/>关于微湖大 · 来源与许可</summary><p>学校服务查询基于开源项目 <code>qnxg/hnu_query</code>（5.2.2，AGPL-3.0-only）。校历与体测标准以对应页面标明的来源和适用版本为准。</p></details>
    <div className="wh-footnote"><Icon name="info" size={16}/><p>微湖大 · 非官方本科生桌面工具。成绩和账单不写入本机记录。验证码不保存。</p></div>
  </div>;
}
class QueryBoundary extends Component<{children: ReactNode}, {failed: boolean}> {
  state = {failed: false};
  static getDerivedStateFromError() {return {failed:true};}
  render() {return this.state.failed ? <div className="wh-panel wh-recover" role="alert"><h2>这个页面暂时无法显示</h2><p>其他入口仍可使用。</p><button className="wh-btn wh-outline" onClick={() => this.setState({failed:false})}>重新加载页面</button></div> : this.props.children;}
}
// Keyed by the auth generation: read the new owner's profile on the first render, never in a later effect.
function Workspace({page, s, navigate, updates}: {page: Page; s: Session; navigate: (p: Page) => void; updates: ReturnType<typeof useUpdates>}) {
  const signed = s.auth.state === 'authenticated';
  const owner = signed ? s.auth.account : '';
  const [initial] = useState(() => {
    try {return {value: owner ? readProfile(owner) : emptyProfile(), blocked:false};}
    catch {return {value:emptyProfile(), blocked:true};}
  });
  const [profile, setProfile] = useState(initial.value);
  const latest = useRef(profile);
  const [blocked, setBlocked] = useState(initial.blocked);
  const [feedback, setFeedback] = useState(initial.blocked ? '本机记录无法读取。为避免覆盖，已暂停保存；可在设置中清除后重新开始。' : '');
  const [confirm, setConfirm] = useState(false);
  const httpQueries = useHttpQueries(signed, profile.prefs.allowHttpQueries && !blocked, s.call);
  function update(patch: Partial<Profile>) {
    if (!s.active() || blocked) return;
    const next = {...latest.current, ...patch};
    try {writeProfile(owner, next); latest.current = next; setProfile(next); setFeedback('');}
    catch {setFeedback('本次更改未保存。请检查本机存储空间或访问权限后重试。');}
  }
  function clear() {
    if (httpQueries.pending) return;
    diagnostics.clear();clearQueryMemory(s.call);
    setConfirm(false);
    if (signed && !s.active()) return;
    try {
      if (signed) clearProfile(owner); else clearAllProfiles();
      latest.current = emptyProfile(); setProfile(latest.current); setBlocked(false);
      setFeedback(signed ? '此账号的本机日程已清除，偏好已恢复默认。' : '本机所有账号的日程与偏好已清除。');
    } catch {setFeedback('未能完成清除，请检查本机存储权限并重试。');}
  }
  return <>{feedback && <div className="wh-notice" role="status"><Icon name="info" size={17}/><span>{feedback}</span></div>}
    {page === 'settings' ? <Settings s={s} updates={updates} profile={profile} blocked={blocked} http={httpQueries} onPrefs={prefs => update({prefs})} onClear={() => setConfirm(true)}/> : !signed ? (page === 'today' ? <GuestHome s={s} navigate={navigate}/> : <LockedPage page={page} s={s}/>) : <QueryBoundary key={page}>{page === 'today' || page === 'week' ? <Planner page={page} account={owner} call={s.call} prefs={profile.prefs} localEvents={profile.events} onEvents={(events: LocalEvent[]) => update({events})}/> : <Services page={page} call={s.call} http={httpQueries.queries} httpPending={profile.prefs.allowHttpQueries && httpQueries.pending} httpFailed={profile.prefs.allowHttpQueries && httpQueries.failed} openSettings={() => navigate('settings')}/>}</QueryBoundary>}
    {confirm && <Dialog title={signed ? '清除当前账号的本机记录？' : '清除本机所有账号的记录？'} onClose={() => setConfirm(false)}><p className="wh-dialog-intro">{signed ? `账号 ${owner} 的自定义日程将被删除，偏好将恢复默认。其他账号不会受到影响。` : '这台电脑上所有账号的自定义日程和偏好将被移除。'}此操作不可撤销，不影响学校记录。</p><div className="wh-dialog-actions"><button className="wh-btn wh-outline" autoFocus onClick={() => setConfirm(false)}>取消</button><button className="wh-btn wh-danger" onClick={clear}>确认清除</button></div></Dialog>}
  </>;
}
export default function App() {
  const s = useSession();
  const updates = useUpdates();
  const [page, setPage] = useState<Page>('today');
  const main = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  const openUpdatePanel = useRef(false);
  const signed = s.auth.state === 'authenticated';
  useEffect(() => {
    if (firstRender.current) {firstRender.current = false; return;}
    if (page === 'settings' && openUpdatePanel.current) {
      openUpdatePanel.current = false;
      const updateHeading = document.getElementById('wh-update-title');
      if (updateHeading) {
        updateHeading.scrollIntoView({block: 'center'});
        updateHeading.focus({preventScroll: true});
        return;
      }
    }
    main.current?.scrollTo(0, 0);
    heading.current?.focus({preventScroll: true});
  }, [page, signed]);
  return <div className="wh-shell"><a className="wh-skip" href="#wh-page-heading">跳到主要内容</a><Sidebar page={page} navigate={setPage} s={s}/>
    <main className="wh-main" ref={main}><header className="wh-topbar"><div className="wh-crumb"><Icon name="gate" size={16}/><span>校园工作台</span><i>/</i><b>{pages[page].title}</b></div><ClockDate/></header>
      <div className="wh-canvas"><div className="wh-page-head"><div className="wh-eyebrow"><i/>{pages[page].en}<span>/</span>{pages[page].no}</div><h1 ref={heading} tabIndex={-1} id="wh-page-heading">{pages[page].title}</h1><p>{pages[page].lead}</p></div>
        {s.notice && <div className="wh-notice" role="status"><Icon name="info" size={17}/><span>{s.notice}</span>{s.retryExit ? <button className="wh-text-btn" onClick={() => void s.end()}>重试退出</button> : <button className="wh-icon-btn" aria-label="关闭提示" onClick={() => s.setNotice('')}><Icon name="close" size={15}/></button>}</div>}
        {page !== 'settings' && <UpdateNotice updates={updates} onOpen={() => {openUpdatePanel.current = true; setPage('settings');}}/>}
        <Workspace key={s.version} page={page} s={s} navigate={setPage} updates={updates}/>
      </div>
    </main>
    {s.loginOpen && <AuthDialog challenge={s.auth.state === 'sms'} message={s.auth.message} busy={s.busy} error={s.authError} onClose={s.close} onLogin={s.login} onVerify={s.verify}/>}
  </div>;
}

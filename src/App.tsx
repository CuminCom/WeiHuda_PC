import {Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {Planner, type LocalEvent} from './planner/Planner';
import {Services} from './services/Services';
import {Icon} from './ui/Icon';
import {Landscape} from './ui/Landscape';
import {DiagnosticsPanel} from './ui/DiagnosticsPanel';
import {UpdatesPanel, useUpdates} from './ui/Updates';
import {UpdateNotifications} from './ui/UpdateNotifications';
import {diagnostics} from './ui/diagnostics';
import {clearQueryMemory} from './queryMemory';
import {clearQuerySnapshots, saveReport} from './bridge';
import {AuthDialog, AutoReloginDialog, Dialog} from './ui/Dialog';
import {clearAllProfiles, clearProfile, emptyProfile, readProfile, writeProfile, type Prefs, type Profile} from './ui/profile';
import {useSession, type Session} from './ui/useSession';
import {useHttpQueries} from './services/httpQueries';
import {dateLabel, privacyPolicyVersion, retentionLabel, retentionOptions, type AutoReloginRetention} from './privacyPolicy';
import {NativePluginCenterAdapter} from './plugins/nativeAdapter';
import {PluginCenter} from './plugins/center';
import {PluginRuntimeView} from './plugins/runtime';
import type {InstalledPlugin} from './plugins/center/types';
import {isNewerVersion} from './plugins/center/version';
import {EnrollmentPage, enrollmentPreview} from './enrollment/EnrollmentPage';
type UpdateToast = {id:string;title:string;description:string};

type CorePage = 'today' | 'week' | 'academic' | 'life' | 'settings';
type Page = CorePage | 'plugins' | 'plugin' | 'enrollment';
const pages = {
  today: {title: '今日总览', en: 'DAILY OVERVIEW', no: '01', lead: '从这里开始，安排你的校园一天。'},
  week: {title: '周课表', en: 'WEEKLY PLANNER', no: '02', lead: '按学期与周次查看课程，整理自己的安排。'},
  academic: {title: '学业中心', en: 'ACADEMIC DESK', no: '03', lead: '课程成绩、考试与实验，集中查询。'},
  life: {title: '校园生活', en: 'CAMPUS LIFE', no: '04', lead: '校园卡、电量与网络服务，一处查看。'},
  settings: {title: '设置', en: 'PREFERENCES', no: '05', lead: '管理学校账号、查询偏好与本机记录。'},
  enrollment: {title: '选课助手', en: 'COURSE ENROLLMENT', no: '08', lead: '添加教学班、调整优先级及查看定时执行状态。'},
  plugins: {title: '插件中心', en: 'PLUGIN DIRECTORY', no: '06', lead: '按需安装校园工具，查看每个插件需要的权限。'},
  plugin: {title: '插件', en: 'PLUGIN WORKSPACE', no: '07', lead: '插件运行在受限环境中，通过微湖大提供的能力工作。'},
} as const;
const workPages: CorePage[] = ['today', 'week', 'academic', 'life'];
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
function Sidebar({page, navigate, s, installedPlugins, selectedPluginId, onSelectPlugin}: {page: Page; navigate: (p: Page) => void; s: Session; installedPlugins: InstalledPlugin[]; selectedPluginId: string; onSelectPlugin:(id:string)=>void}) {
  const signed = s.auth.state === 'authenticated';
  const tab = (p: CorePage | 'plugins' | 'enrollment') => <button key={p} type="button" className={p === page ? 'wh-nav-btn is-active' : 'wh-nav-btn'} aria-current={p === page ? 'page' : undefined} onClick={() => navigate(p)}><Icon name={p === 'plugins' || p === 'enrollment' ? 'puzzle' : p}/><span>{pages[p].title}</span></button>;
  return <aside className="wh-sidebar">
    <div className="wh-brand"><span className="wh-mark"><Icon name="gate" size={32}/></span><div><strong>微湖大</strong><small>HNU CAMPUS DESK</small></div></div>
    <nav aria-label="主导航"><div className="wh-nav-label">工作台</div><div className="wh-nav-group">{workPages.map(tab)}</div><div className="wh-nav-label wh-nav-second">插件</div><div className="wh-nav-group">{tab('plugins')}{enrollmentPreview && tab('enrollment')}{installedPlugins.map(plugin => <button key={plugin.id} type="button" className={page === 'plugin' && selectedPluginId === plugin.id ? 'wh-nav-btn is-active' : 'wh-nav-btn'} aria-current={page === 'plugin' && selectedPluginId === plugin.id ? 'page' : undefined} onClick={() => onSelectPlugin(plugin.id)}><Icon name="puzzle"/><span>{plugin.name}</span></button>)}</div></nav>
    <div className="wh-side-bottom"><div className="wh-edition"><span/>本科生桌面版<span/></div><button className="wh-account" aria-label={signed ? '管理账号 ' + s.auth.account : '设置'} onClick={() => navigate('settings')}><span className="wh-avatar"><Icon name="person" size={19}/></span><span className="wh-account-copy"><strong>{signed ? s.auth.account : '访客模式'}</strong><small>设置</small></span><Icon name="next" size={15}/></button></div>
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
function Settings({s, profile, onPrefs, http, onClear, blocked, updates, clearing}: {
  s: Session;
  profile: Profile;
  onPrefs: (p: Prefs) => void;
  http: ReturnType<typeof useHttpQueries>;
  onClear: () => void;
  clearing: boolean;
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
    <section className="wh-panel"><div className="wh-panel-title"><Icon name="shield"/><h2>本机记录与隐私</h2></div><div className="wh-setting-row"><div><strong>{signed ? '清除当前账号记录' : '清除本机所有账号记录'}</strong><p>移除{signed ? '此账号' : '所有账号'}的自定义日程、偏好、主应用及已安装插件的加密查询快照，同时清空诊断日志与查询内存；不更改学校系统。</p></div><button className="wh-btn wh-caution" disabled={s.busy || s.retryExit || http.pending || clearing} onClick={onClear}>清除本机记录</button></div><details className="wh-privacy"><summary>应用内隐私说明 · 版本 {privacyPolicyVersion}</summary><div className="wh-privacy-body"><p>微湖大不建立自有账号服务器。常规个人查询为只读；插件只能通过客户端明确提供并由你授权的业务能力访问数据。涉及学校写入时，必须先显示本次操作摘要并由你确认；插件不能使用通用网络请求、Cookie、文件或系统接口。</p><ul><li><strong>自动登录：</strong>只有你在登录后单独开启并确认，应用才会把学校密码保存到当前 Windows 用户的凭据管理器；可选直到自行退出、30 天或 90 天。期限从开启、修改期限或更新密码时重新计算。</li><li><strong>学校会话：</strong>可选保留有效会话，使用 Windows 用户加密保护；退出登录、关闭自动登录、会话失效或到期后会清除相应本机数据。</li><li><strong>本机记录：</strong>自定义日程和账号偏好按账号写入浏览器的 localStorage，仅限本应用自己的命名空间，按账号隔离，但这部分没有加密；不要把它当作凭据安全存储。成功的查询结果和查询参数会按账号以当前 Windows 用户 DPAPI 加密保存在本机，重新打开页面时先显示对应快照并发起实时刷新；退出或换号会清除内存结果，但保留各账号独立的磁盘快照供下次登录使用。评教插件读取结果另按插件和账号保存在插件存储目录中，卸载插件会删除该插件的快照。</li><li><strong>清除与导出：</strong>“清除本机记录”会删除本应用的日程、偏好、主应用快照及已安装插件的对应账号快照（未登录时删除所有账号快照），并清空诊断日志与查询内存；不会删除学校会话或自动登录密码。诊断日志不自动上传，可在下方预览、复制、另存为文本或清空；导出的文件由你在 Windows 中自行删除。</li><li><strong>卸载：</strong>卸载前请先退出登录、关闭并删除自动登录密码、清除本机记录并删除已导出的诊断文本；卸载程序不会替你检查或清理所有用户文件。</li><li><strong>隐私说明更新：</strong>应用会记录你已确认的说明版本；内容涉及数据类别、保存期限、自动登录或删除方式变化时，下一次使用自动登录前需要重新确认。</li></ul></div></details></section>
    <UpdatesPanel updates={updates}/>
    <DiagnosticsPanel saveReport={saveReport}/>
    <details className="wh-about"><summary><Icon name="book" size={17}/>关于微湖大 · 来源与许可</summary><p>学校服务查询基于开源项目 <code>qnxg/hnu_query</code>（5.2.2，AGPL-3.0-only）。校历与体测标准以对应页面标明的来源和适用版本为准。</p></details>
    <div className="wh-footnote"><Icon name="info" size={16}/><p>微湖大 · 非官方本科生桌面工具。查询快照由 Windows DPAPI 加密保存，可在设置中清除。验证码不保存。</p></div>
  </div>;
}
class QueryBoundary extends Component<{children: ReactNode}, {failed: boolean}> {
  state = {failed: false};
  static getDerivedStateFromError() {return {failed:true};}
  render() {return this.state.failed ? <div className="wh-panel wh-recover" role="alert"><h2>这个页面暂时无法显示</h2><p>其他入口仍可使用。</p><button className="wh-btn wh-outline" onClick={() => this.setState({failed:false})}>重新加载页面</button></div> : this.props.children;}
}
// Keyed by the auth generation: read the new owner's profile on the first render, never in a later effect.
function PluginEntry({plugin,pluginId,adapter,onManage,s}:{plugin?:InstalledPlugin;pluginId:string;adapter:NativePluginCenterAdapter;onManage:()=>void;s:Session}) {
  if (!plugin) return <section className="wh-plugin-state"><strong>插件未安装</strong><p>此入口对应的插件已卸载或不可用。</p><button className="wh-btn wh-outline" onClick={onManage}>打开插件中心</button></section>;
  if (!plugin.enabled) return <section className="wh-plugin-state"><strong>插件已停用</strong><p>打开插件中心并启用后即可使用。</p><button className="wh-btn wh-outline" onClick={onManage}>管理插件</button></section>;
  return <PluginRuntimeView key={pluginId} adapter={adapter} pluginId={pluginId} sessionVersion={s.version} authenticated={s.auth.state === 'authenticated'} onLogin={s.open} onManage={onManage} onClose={onManage}/>;
}
function Workspace({page, s, navigate, updates}: {page: CorePage; s: Session; navigate: (p: Page) => void; updates: ReturnType<typeof useUpdates>}) {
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
  const [confirm, setConfirm] = useState(false), [clearing, setClearing] = useState(false);
  const httpQueries = useHttpQueries(signed, profile.prefs.allowHttpQueries && !blocked, s.call);
  function update(patch: Partial<Profile>) {
    if (!s.active() || blocked) return;
    const next = {...latest.current, ...patch};
    try {writeProfile(owner, next); latest.current = next; setProfile(next); setFeedback('');}
    catch {setFeedback('本次更改未保存。请检查本机存储空间或访问权限后重试。');}
  }
  async function clear() {
    if (httpQueries.pending || clearing) return;
    if (signed && !s.active()) return;
    setClearing(true);
    try {
      await clearQuerySnapshots(signed ? owner : undefined);
      if (signed && !s.active()) return;
      diagnostics.clear();clearQueryMemory(s.call);
      if (signed) clearProfile(owner); else clearAllProfiles();
      latest.current = emptyProfile(); setProfile(latest.current); setBlocked(false);
      setConfirm(false);
      setFeedback(signed ? '此账号的本机日程、偏好和查询快照已清除。' : '本机所有账号的日程、偏好和查询快照已清除。');
    } catch {setFeedback('未能完整清除本机记录。请检查本机存储权限后重试。');}
    finally {setClearing(false);}
  }
  return <>{feedback && <div className="wh-notice" role="status"><Icon name="info" size={17}/><span>{feedback}</span></div>}
    {page === 'settings' ? <Settings s={s} updates={updates} profile={profile} blocked={blocked} clearing={clearing} http={httpQueries} onPrefs={prefs => update({prefs})} onClear={() => setConfirm(true)}/> : !signed ? (page === 'today' ? <GuestHome s={s} navigate={navigate}/> : <LockedPage page={page} s={s}/>) : <QueryBoundary key={page}>{page === 'today' || page === 'week' ? <Planner page={page} account={owner} call={s.call} prefs={profile.prefs} localEvents={profile.events} onEvents={(events: LocalEvent[]) => update({events})}/> : <Services page={page} call={s.call} http={httpQueries.queries} httpPending={profile.prefs.allowHttpQueries && httpQueries.pending} httpFailed={profile.prefs.allowHttpQueries && httpQueries.failed} openSettings={() => navigate('settings')}/>}</QueryBoundary>}
    {confirm && <Dialog title={signed ? '清除当前账号的本机记录？' : '清除本机所有账号的记录？'} onClose={() => setConfirm(false)}><p className="wh-dialog-intro">{signed ? `账号 ${owner} 的自定义日程、偏好、主应用查询快照及已安装插件的对应账号快照将被删除。其他账号不会受到影响。` : '这台电脑上所有账号的自定义日程、偏好、主应用查询快照及已安装插件快照将被移除。'}此操作不可撤销，不影响学校记录。</p><div className="wh-dialog-actions"><button className="wh-btn wh-outline" autoFocus onClick={() => setConfirm(false)}>取消</button><button className="wh-btn wh-danger" disabled={clearing} onClick={()=>void clear()}>{clearing?'正在清除…':'确认清除'}</button></div></Dialog>}
  </>;
}
export default function App() {
  const s = useSession();
  const updates = useUpdates();
  const pluginAdapter = useMemo(() => new NativePluginCenterAdapter(), []);
  const [installedPlugins, setInstalledPlugins] = useState<InstalledPlugin[]>([]);
  const [updateToasts, setUpdateToasts] = useState<UpdateToast[]>([]);
  const dismissUpdateToasts = useCallback((ids:string[]) => setUpdateToasts(previous => previous.filter(item => !ids.includes(item.id))), []);
  const [page, setPage] = useState<Page>('today');
  const [selectedPluginId, setSelectedPluginId] = useState('');
  const main = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  const signed = s.auth.state === 'authenticated';
  useEffect(() => {
    let current = true;
    const installedPromise = pluginAdapter.getInstalled();
    const catalogPromise = pluginAdapter.listCatalog();
    void installedPromise.then(items => {if (current) setInstalledPlugins(items);}).catch(() => {if (current) setInstalledPlugins([]);});
    void Promise.allSettled([updates.check(), Promise.all([installedPromise, catalogPromise])]).then(([appResult, pluginsResult]) => {
      if (!current) return;
      const found: UpdateToast[] = [];
      if (appResult.status === 'fulfilled' && appResult.value) {
        const update = appResult.value;
        found.push({
          id: `app:${update.version}`,
          title: '微湖大程序更新',
          description: update.canInstall ? `发现新版本 v${update.version}，可在设置中下载并安装。` : `发现新版本 v${update.version}，请在设置中查看下载方式。`,
        });
      }
      if (pluginsResult.status === 'fulfilled') {
        const [installed, catalog] = pluginsResult.value;
        const installedById = new Map(installed.map(item => [item.id, item]));
        for (const entry of catalog) {
          const item = installedById.get(entry.id);
          if (item && isNewerVersion(entry.version, item.version)) {
            found.push({
              id: `plugin:${entry.id}:${entry.version}`,
              title: `插件更新：${entry.name}`,
              description: `已安装 v${item.version}，可更新到 v${entry.version}`,
            });
          }
        }
      }
      if (found.length) setUpdateToasts(previous => {
        const existing = new Set(previous.map(item => item.id));
        return [...previous, ...found.filter(item => !existing.has(item.id))];
      });
    });
    return () => {current = false;};
  }, [pluginAdapter, updates.check]);
  const pageInfo = page === 'plugin' ? {...pages.plugin, title: installedPlugins.find(item => item.id === selectedPluginId)?.name ?? pages.plugin.title, lead: installedPlugins.find(item => item.id === selectedPluginId)?.enabled ? '由微湖大宿主渲染界面；插件仅能使用已授权的业务能力。' : pages.plugin.lead} : pages[page];
  function selectPlugin(id:string) {setSelectedPluginId(id);setPage('plugin');}
  const onInstalledChange = useCallback((items:InstalledPlugin[]) => {setInstalledPlugins(items);if(page === 'plugin' && selectedPluginId && !items.some(item => item.id === selectedPluginId)){setSelectedPluginId('');setPage('plugins');}},[page,selectedPluginId]);
  useEffect(() => {
    if (firstRender.current) {firstRender.current = false; return;}
    main.current?.scrollTo(0, 0);
    heading.current?.focus({preventScroll: true});
  }, [page, signed]);
  return <div className="wh-shell"><a className="wh-skip" href="#wh-page-heading">跳到主要内容</a><Sidebar page={page} navigate={setPage} s={s} installedPlugins={installedPlugins} selectedPluginId={selectedPluginId} onSelectPlugin={selectPlugin}/>
    <main className="wh-main" ref={main}><header className="wh-topbar"><div className="wh-crumb"><Icon name="gate" size={16}/><span>校园工作台</span><i>/</i><b>{pageInfo.title}</b></div><ClockDate/></header>
      <div className="wh-canvas"><div className="wh-page-head"><div className="wh-eyebrow"><i/>{pageInfo.en}<span>/</span>{pageInfo.no}</div><h1 ref={heading} tabIndex={-1} id="wh-page-heading">{pageInfo.title}</h1><p>{pageInfo.lead}</p></div>
        {s.notice && <div className="wh-notice" role="status"><Icon name="info" size={17}/><span>{s.notice}</span>{s.retryExit ? <button className="wh-text-btn" onClick={() => void s.end()}>重试退出</button> : <button className="wh-icon-btn" aria-label="关闭提示" onClick={() => s.setNotice('')}><Icon name="close" size={15}/></button>}</div>}
        {enrollmentPreview && <EnrollmentPage key={s.version} visible={page === 'enrollment'}/>}
        {page === 'enrollment' ? null : page === 'plugins' ? <PluginCenter adapter={pluginAdapter} onOpenPlugin={selectPlugin} onInstalledChange={onInstalledChange}/> : page === 'plugin' ? <PluginEntry plugin={installedPlugins.find(item => item.id === selectedPluginId)} pluginId={selectedPluginId} adapter={pluginAdapter} s={s} onManage={() => setPage('plugins')} key={s.version + selectedPluginId}/> : <Workspace key={s.version} page={page} s={s} navigate={setPage} updates={updates}/>}
      </div>
    </main>
    <UpdateNotifications items={updateToasts} onDismiss={dismissUpdateToasts}/>
    {s.loginOpen && <AuthDialog challenge={s.auth.state === 'sms'} message={s.auth.message} busy={s.busy} error={s.authError} onClose={s.close} onLogin={s.login} onVerify={s.verify}/>}
  </div>;
}

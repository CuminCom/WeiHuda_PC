import {Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {isTauri} from '@tauri-apps/api/core';
import {Planner, type LocalEvent} from './planner/Planner';
import {Services} from './services/Services';
import {Icon} from './ui/Icon';
import {Landscape} from './ui/Landscape';
import {DiagnosticsPanel} from './ui/DiagnosticsPanel';
import {UpdatesPanel, useUpdates} from './ui/Updates';
import {UpdateNotifications, type UpdateNotification} from './ui/UpdateNotifications';
import {diagnostics} from './ui/diagnostics';
import {clearQueryMemory} from './queryMemory';
import {clearQuerySnapshots, saveReport} from './bridge';
import {AuthDialog, AutoReloginDialog, Dialog} from './ui/Dialog';
import {clearAllProfiles, clearProfile, emptyProfile, readProfile, writeProfile, type Prefs, type Profile} from './ui/profile';
import {useSession, type Session} from './ui/useSession';
import {useHttpQueries} from './services/httpQueries';
import {viewTitle} from './services/catalog';
import type {InitialServiceQuery, ServiceQueryContext} from './services/queryContext';
import {dateLabel, privacyPolicyVersion, retentionOptions, type AutoReloginRetention} from './privacyPolicy';
import {NativePluginCenterAdapter} from './plugins/nativeAdapter';
import {PluginCenter} from './plugins/center';
import {PluginRuntimeView} from './plugins/runtime';
import type {InstalledPlugin, PluginCatalogEntry} from './plugins/center/types';
import {isNewerVersion} from './plugins/center/version';

type CorePage = 'today' | 'week' | 'academic' | 'life' | 'settings';
type Page = CorePage | 'plugins' | 'plugin';
type SettingsTarget = 'wh-net-query-title' | 'wh-update-title';
type QueryEntry = {context: InitialServiceQuery; version: number};
function focusSetting(id: SettingsTarget) {
  const title = document.getElementById(id);
  title?.focus({preventScroll:true});
  title?.scrollIntoView({block:'start'});
}
function availablePluginUpdates(catalog: PluginCatalogEntry[], installedPlugins: InstalledPlugin[]): UpdateNotification[] {
  return catalog.flatMap(entry => {
    const installed = installedPlugins.find(item => item.id === entry.id);
    if (!installed || entry.incompatibility || !isNewerVersion(entry.version, installed.version)) return [];
    return [{id:`plugin:${entry.id}:${entry.version}`, target:'plugins', title:`插件更新：${entry.name}`, description:`v${installed.version} → v${entry.version} · 插件中心`}];
  });
}
const pageTitles = {
  today: '今日总览',
  week: '周课表',
  academic: '学业中心',
  life: '校园生活',
  settings: '设置',
  plugins: '插件中心',
  plugin: '插件',
} as const;
const pageEyebrows: Record<Page, string> = {
  today: 'DAILY OVERVIEW',
  week: 'WEEKLY PLANNER',
  academic: 'ACADEMIC DESK',
  life: 'CAMPUS LIFE',
  settings: 'PREFERENCES',
  plugins: 'PLUGIN DIRECTORY',
  plugin: 'PLUGIN WORKSPACE',
};
const workPages: CorePage[] = ['today', 'week', 'academic', 'life'];
const shortcuts = [
  {page: 'week', icon: 'week', detail: '课程、本机日程', tone: 'green'},
  {page: 'academic', icon: 'academic', detail: '成绩、考试、大物实验', tone: 'gold'},
  {page: 'life', icon: 'life', detail: '校园卡、电量、网络用量', tone: 'blue'},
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
function Sidebar({page, navigate, s, installedPlugins, selectedPluginId, onSelectPlugin, programUpdate, pluginUpdates}: {page: Page; navigate: (p: Page) => void; s: Session; installedPlugins: InstalledPlugin[]; selectedPluginId: string; onSelectPlugin:(id:string)=>void; programUpdate: boolean; pluginUpdates: boolean}) {
  const signed = s.auth.state === 'authenticated';
  const tab = (p: CorePage | 'plugins') => <button key={p} type="button" className={p === page ? 'wh-nav-btn is-active' : 'wh-nav-btn'} aria-current={p === page ? 'page' : undefined} aria-description={p === 'plugins' && pluginUpdates ? '有插件更新' : undefined} onClick={() => navigate(p)}><Icon name={p === 'plugins' ? 'puzzle' : p}/><span>{pageTitles[p]}</span>{p === 'plugins' && pluginUpdates && <span className="wh-nav-update" aria-hidden="true">有更新</span>}</button>;
  return <aside className="wh-sidebar">
    <div className="wh-brand"><span className="wh-mark"><Icon name="gate" size={32}/></span><strong>微湖大</strong></div>
    <nav aria-label="主导航"><div className="wh-nav-label">工作台</div><div className="wh-nav-group">{workPages.map(tab)}</div><div className="wh-nav-label wh-nav-second">插件</div><div className="wh-nav-group">{tab('plugins')}{installedPlugins.map(plugin => <button key={plugin.id} type="button" className={page === 'plugin' && selectedPluginId === plugin.id ? 'wh-nav-btn is-active' : 'wh-nav-btn'} aria-current={page === 'plugin' && selectedPluginId === plugin.id ? 'page' : undefined} onClick={() => onSelectPlugin(plugin.id)}><Icon name="puzzle"/><span>{plugin.name}</span></button>)}</div></nav>
    <div className="wh-side-bottom"><button className="wh-account" aria-label={signed ? '管理账号 ' + s.auth.account : '设置'} aria-description={programUpdate ? '微湖大有新版' : undefined} onClick={() => navigate('settings')}><span className="wh-avatar"><Icon name="person" size={19}/></span><span className="wh-account-copy"><strong>{signed ? s.auth.account : '未登录'}</strong><small>设置</small></span>{programUpdate && <span className="wh-nav-update" aria-hidden="true">有新版</span>}<Icon name="next" size={15}/></button></div>
  </aside>;
}
function GuestHome({s, navigate}: {s: Session; navigate: (p: Page) => void}) {
  return <div className="wh-guest-home">
    <section className="wh-hero" aria-labelledby="wh-welcome"><Landscape/><div className="wh-hero-copy"><h2 id="wh-welcome">你好，湖大人。</h2><p>登录后查看课程、实验和自定义日程。</p><LoginButton s={s}/></div><span className="wh-art-caption">岳麓山</span></section>
    <section aria-labelledby="wh-shortcuts"><div className="wh-section-head"><h2 id="wh-shortcuts">常用入口</h2><span className="wh-rule"/></div>
      <div className="wh-tiles">{shortcuts.map(x => <button type="button" className="wh-tile" key={x.page} onClick={() => navigate(x.page)}><span className="wh-tile-top"><span className={`wh-chip wh-chip-${x.tone}`}><Icon name={x.icon} size={22}/></span><span className="wh-tile-arrow"><Icon name="arrow" size={17}/></span></span><strong>{pageTitles[x.page]}</strong><span className="wh-tile-detail">{x.detail}</span></button>)}</div>
    </section>
  </div>;
}
function LockedPage({page, s}: {page: 'week'|'academic'|'life'; s: Session}) {
  const x = shortcuts.find(i => i.page === page)!;
  const descriptions = {week:'自定义日程只保存在本机。',academic:'成绩、排名、考试、实验和体测',life:'校园卡、电量、网络用量和邮件未读数'};
  return <section className="wh-locked"><div className={`wh-chip wh-chip-${x.tone}`}><Icon name={x.icon} size={28}/></div><h2>登录后查看{page === 'week' ? '个人课表' : page === 'life' ? '生活服务' : '学业记录'}</h2><p>{descriptions[page]}</p><LoginButton s={s}/></section>;
}
const options: {key: Exclude<keyof Prefs, 'allowHttpQueries'>; title: string}[] = [
  {key:'tomorrow', title:'明日安排'},
  {key:'exams', title:'近期考试'},
  {key:'labs', title:'大物实验'},
];
function Settings({s, profile, onPrefs, http, onClear, blocked, updates, clearing, returnQuery, onReturn, programUpdate, openUpdates}: {
  s: Session;
  profile: Profile;
  onPrefs: (p: Prefs) => void;
  http: ReturnType<typeof useHttpQueries>;
  onClear: () => void;
  clearing: boolean;
  blocked: boolean;
  updates: ReturnType<typeof useUpdates>;
  returnQuery?: ServiceQueryContext;
  onReturn: () => void;
  programUpdate: boolean;
  openUpdates: () => void;
}) {
  const signed = s.auth.state === 'authenticated';
  const enabled = s.auth.autoRelogin === true;
  const consentRequired = s.auth.autoReloginConsentRequired === true;
  const retention = s.auth.autoReloginRetention ?? 'until_logout';
  const expiryDate = enabled ? dateLabel(s.auth.autoReloginExpiresAt) : '';
  const [credentialOpen, setCredentialOpen] = useState(false);
  function openCredential() {
    s.clearAutoReloginError();
    setCredentialOpen(true);
  }
  return <div className="wh-settings">
    {programUpdate && <button type="button" className="wh-btn wh-outline wh-settings-jump" onClick={openUpdates}>软件更新 · 有新版</button>}
    <section className="wh-panel"><div className="wh-panel-title"><Icon name="person"/><h2>学校账号</h2></div><div className="wh-setting-row"><div><strong>{signed ? s.auth.account : '尚未登录'}</strong><p>{signed ? '退出会删除本机保存的学校会话和自动登录密码。' : '请先连接校园网或学校 VPN。'}</p></div>{signed ? <button className="wh-btn wh-outline" disabled={s.busy} onClick={() => void s.end()}>退出登录</button> : <LoginButton s={s}/>}</div></section>
    <section className="wh-panel" aria-labelledby="auto-relogin-heading">
      <div className="wh-panel-title"><Icon name="shield"/><h2 id="auto-relogin-heading">自动重新登录</h2><span className="wh-badge">{enabled ? '已开启' : consentRequired ? '需重新确认' : '已关闭'}</span></div>
      <div className="wh-setting-row">
        <div><p>{!enabled && '开启后，'}学校密码保存在当前 Windows 用户的凭据管理器。学校要求验证时，仍需输入验证码。</p>{expiryDate && <p className="wh-setting-note">到期：{expiryDate}</p>}{consentRequired && <p className="wh-form-note">重新确认前，不会使用已保存的密码自动登录。</p>}</div>
        <div className="wh-credential-actions">
          {signed && <button type="button" className="wh-btn wh-outline" onClick={openCredential} disabled={s.busy || s.retryExit}>{enabled ? '更新自动登录密码' : consentRequired ? '重新确认并开启' : '开启自动重新登录'}</button>}
          {enabled && <button type="button" className="wh-btn wh-outline" disabled={s.busy || s.retryExit} onClick={() => void s.changeAutoRelogin()}>关闭并删除密码</button>}
        </div>
      </div>
      {enabled && <div className="wh-setting-row"><label className="wh-field wh-inline-field">保存期限<select value={retention} disabled={s.busy || s.retryExit} onChange={event => void s.changeAutoReloginRetention(event.target.value as AutoReloginRetention)}>{retentionOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label></div>}
      {!credentialOpen && s.autoReloginError && <p className="wh-form-error" role="alert">{s.autoReloginError}</p>}
      {credentialOpen && signed && <AutoReloginDialog updating={enabled} retention={retention} needsConsent={consentRequired} busy={s.busy} error={s.autoReloginError} onClose={() => {setCredentialOpen(false); s.clearAutoReloginError();}} onSave={async (password, nextRetention) => {if (await s.changeAutoRelogin(password, nextRetention)) setCredentialOpen(false);}}/>}
    </section>
    <section className="wh-panel"><div className="wh-panel-title"><Icon name="today"/><h2>首页偏好</h2><span className="wh-badge">{signed ? '仅当前账号' : '登录后可设置'}</span></div>{options.map(x => <label key={x.key} className="wh-setting-row wh-switch-row"><strong>{x.title}</strong><input aria-label={x.title} type="checkbox" role="switch" className="wh-switch" checked={profile.prefs[x.key]} disabled={!signed || blocked} onChange={e => onPrefs({...profile.prefs, [x.key]:e.target.checked})}/></label>)}</section>
    <section className="wh-panel" aria-labelledby="wh-net-query-title">
      <div className="wh-panel-title"><Icon name="shield"/><h2 id="wh-net-query-title" tabIndex={-1}>网络查询</h2><span className="wh-badge">{signed ? '仅当前账号' : '登录后可设置'}</span></div>
      <label className="wh-setting-row wh-switch-row">
        <span><strong>允许通过 HTTP 查询</strong><span className="wh-setting-note" id="http-query-description">打开相关页面时按需查询；支持 HTTPS 时优先使用。关闭即撤销 HTTP 查询权限。</span></span>
        <input aria-label="允许通过 HTTP 查询" aria-describedby="http-query-description http-query-risk" type="checkbox" role="switch" className="wh-switch" checked={profile.prefs.allowHttpQueries} disabled={!signed || blocked || s.busy || http.pending} onChange={e => onPrefs({...profile.prefs, allowHttpQueries:e.target.checked})}/>
      </label>
      <div className="wh-setting-row"><p id="http-query-risk">HTTP 是明文连接。第三方可能看到校园网及体测授权票据、会话、学号、体测成绩、预约记录、其他查询数据和宿舍位置，也可能篡改结果。</p></div>
      {http.pending && <div className="wh-setting-row" role="status">正在应用设置…</div>}
      {http.failed && <div className="wh-setting-row" role="alert"><p>未能确认设置已生效。</p><button type="button" className="wh-btn wh-outline" onClick={http.retry}>重试</button></div>}
      {returnQuery && <div className="wh-setting-row"><button type="button" className="wh-btn wh-outline" onClick={onReturn}>返回{viewTitle(returnQuery.view)}</button></div>}
    </section>
    <section className="wh-panel">
      <div className="wh-panel-title"><Icon name="shield"/><h2>本机记录与隐私</h2></div>
      <div className="wh-setting-row"><div><strong>{signed ? '清除当前账号记录' : '清除本机所有账号记录'}</strong><p>删除本机日程、偏好和查询快照，不影响学校记录。</p></div><button className="wh-btn wh-caution" disabled={s.busy || s.retryExit || http.pending || clearing} onClick={onClear}>清除本机记录</button></div>
      <details className="wh-privacy"><summary>应用内隐私说明 · 版本 {privacyPolicyVersion}</summary><div className="wh-privacy-body">
        <p>微湖大不设自有账号服务器。常规个人查询只读。插件只能使用客户端提供且经你授权的业务能力，不能使用通用网络、Cookie、文件或系统接口。向学校写入前会显示本次操作摘要，并请你确认。</p>
        <ul>
          <li><strong>自动登录：</strong>默认关闭。登录后单独开启并确认，密码才会存入当前 Windows 用户的凭据管理器。可保存至手动退出登录、30 天或 90 天；开启、修改期限或更新密码时重新计时。</li>
          <li><strong>学校会话：</strong>可在登录时单独选择保留会话；开启自动登录也会保存会话。会话使用当前 Windows 用户加密保护，验证码不保存。退出登录会删除本机保存的会话和自动登录密码；关闭自动登录只删除为自动登录保存的数据，不删除你单独选择保留的会话。失效会话不可恢复；自动登录到期后，不再恢复仅为自动登录保存的会话。</li>
          <li><strong>本机记录：</strong>日程和偏好按账号存于本机，不加密。查询结果和参数按账号使用当前 Windows 用户加密；有可用快照时，可先显示上次结果，再尝试刷新。退出或换号会清除内存结果，本机快照保留。评教快照按插件及账号保存，卸载插件会删除其快照。</li>
          <li><strong>清除与导出：</strong>清除本机记录会删除当前账号（未登录时为全部账号）的日程、偏好和查询快照，并清空诊断日志和查询内存；不会退出登录或删除密码。诊断日志不会自动上传；导出的文件需自行删除。</li>
          <li><strong>卸载：</strong>卸载前请先退出登录（会删除保存的会话和自动登录密码）、清除本机记录，并删除导出的日志。卸载不会代为清理这些文件。</li>
          <li><strong>隐私说明更新：</strong>应用会记录你确认的隐私版本。数据类别、保存期限、自动登录或删除方式有变化时，须先重新确认才能自动登录。</li>
        </ul>
      </div></details>
    </section>
    <UpdatesPanel updates={updates}/>
    <DiagnosticsPanel saveReport={isTauri() ? saveReport : undefined}/>
    <details className="wh-about"><summary><Icon name="book" size={17}/>关于微湖大 · 来源与许可</summary><p>微湖大是非官方本科生桌面工具。学校服务查询基于开源项目 <code>qnxg/hnu_query</code>（5.2.2，AGPL-3.0-only）。</p></details>
  </div>;
}
class QueryBoundary extends Component<{children: ReactNode}, {failed: boolean}> {
  state = {failed: false};
  static getDerivedStateFromError() {return {failed:true};}
  render() {return this.state.failed ? <div className="wh-panel wh-recover" role="alert"><h2>页面未能加载</h2><button className="wh-btn wh-outline" onClick={() => this.setState({failed:false})}>重试加载</button></div> : this.props.children;}
}
// Keyed by the auth generation: read the new owner's profile on the first render, never in a later effect.
function PluginEntry({plugin,pluginId,adapter,onManage,s}:{plugin?:InstalledPlugin;pluginId:string;adapter:NativePluginCenterAdapter;onManage:()=>void;s:Session}) {
  if (!plugin) return <section className="wh-plugin-state wh-plugin-entry-state"><strong>插件未安装</strong><button className="wh-btn wh-outline" onClick={onManage}>打开插件中心</button></section>;
  if (!plugin.enabled) return <section className="wh-plugin-state wh-plugin-entry-state"><strong>插件已停用</strong><button className="wh-btn wh-outline" onClick={onManage}>前往插件中心启用</button></section>;
  return <PluginRuntimeView key={pluginId} adapter={adapter} pluginId={pluginId} workspaceTitle={plugin.name} sessionVersion={s.version} authenticated={s.auth.state === 'authenticated'} onLogin={s.open} onManage={onManage} onClose={onManage}/>;
}
function Workspace({page, s, navigate, updates, openNetworkSettings, returnQuery, onReturn, programUpdate, openUpdates, initialQuery}: {
  page: CorePage; s: Session; navigate: (p: Page) => void; updates: ReturnType<typeof useUpdates>;
  openNetworkSettings: (context: ServiceQueryContext) => void; returnQuery?: ServiceQueryContext; onReturn: () => void;
  programUpdate: boolean; openUpdates: () => void; initialQuery?: InitialServiceQuery;
}) {
  const signed = s.auth.state === 'authenticated';
  const owner = signed ? s.auth.account : '';
  const [initial] = useState(() => {
    try {return {value: owner ? readProfile(owner) : emptyProfile(), blocked:false};}
    catch {return {value:emptyProfile(), blocked:true};}
  });
  const [profile, setProfile] = useState(initial.value);
  const latest = useRef(profile);
  const [blocked, setBlocked] = useState(initial.blocked);
  const [feedback, setFeedback] = useState(initial.blocked ? '无法读取本机记录，已暂停保存。可在设置中清除记录。' : '');
  const [confirm, setConfirm] = useState(false), [clearing, setClearing] = useState(false);
  const httpQueries = useHttpQueries(signed, profile.prefs.allowHttpQueries && !blocked, s.call);
  function update(patch: Partial<Profile>) {
    if (!s.active() || blocked) return;
    const next = {...latest.current, ...patch};
    try {writeProfile(owner, next); latest.current = next; setProfile(next); setFeedback('');}
    catch {setFeedback('更改未保存，请检查存储空间或权限后重试。');}
  }
  async function clear() {
    if (httpQueries.pending || clearing) return;
    if (signed && !s.active()) return;
    setClearing(true);
    try {
      await clearQuerySnapshots(signed ? owner : undefined);
      if (signed && !s.active()) return;
      diagnostics.clear();clearQueryMemory(s.call);s.rememberQueryContext(undefined);
      if (signed) clearProfile(owner); else clearAllProfiles();
      latest.current = emptyProfile(); setProfile(latest.current); setBlocked(false);
      setConfirm(false);
      setFeedback(signed ? '当前账号的本机记录已清除。' : '所有账号的本机记录已清除。');
    } catch {setFeedback('本机记录未完全清除，请重试。');}
    finally {setClearing(false);}
  }
  return <>{feedback && <div className="wh-notice" role="status"><Icon name="info" size={17}/><span>{feedback}</span></div>}
    {page === 'settings' ? <Settings s={s} updates={updates} profile={profile} blocked={blocked} clearing={clearing} http={httpQueries} onPrefs={prefs => update({prefs})} onClear={() => setConfirm(true)} returnQuery={returnQuery} onReturn={onReturn} programUpdate={programUpdate} openUpdates={openUpdates}/> : !signed ? (page === 'today' ? <GuestHome s={s} navigate={navigate}/> : <LockedPage page={page} s={s}/>) : <QueryBoundary key={page}>{page === 'today' || page === 'week' ? <Planner page={page} account={owner} call={s.call} prefs={profile.prefs} localEvents={profile.events} onEvents={(events: LocalEvent[]) => update({events})}/> : <Services page={page} call={s.call} http={httpQueries.queries} httpPending={profile.prefs.allowHttpQueries && httpQueries.pending} httpFailed={profile.prefs.allowHttpQueries && httpQueries.failed} openSettings={openNetworkSettings} initialQuery={initialQuery} onQueryContext={s.rememberQueryContext}/>}</QueryBoundary>}
    {confirm && <Dialog title={signed ? '清除当前账号的本机记录？' : '清除本机所有账号的记录？'} onClose={() => setConfirm(false)}><p className="wh-dialog-intro">将删除{signed ? `账号 ${owner}` : '这台电脑上所有账号'}的自定义日程、偏好，以及主应用和已安装插件的查询快照。同时清空诊断日志和内存中的查询结果。不可撤销；不影响学校记录、登录会话或已保存密码。</p><div className="wh-dialog-actions"><button className="wh-btn wh-outline" autoFocus onClick={() => setConfirm(false)}>{clearing ? '关闭' : '取消'}</button><button className="wh-btn wh-danger" disabled={clearing} onClick={()=>void clear()}>{clearing ? '正在清除…' : '确认清除'}</button></div></Dialog>}
  </>;
}
export default function App() {
  const s = useSession();
  const updates = useUpdates();
  const pluginAdapter = useMemo(() => new NativePluginCenterAdapter(), []);
  const [installedPlugins, setInstalledPlugins] = useState<InstalledPlugin[]>([]);
  const [catalog, setCatalog] = useState<PluginCatalogEntry[]>([]);
  const centerInstalled = useRef(false), centerCatalog = useRef(false);
  const [updateToasts, setUpdateToasts] = useState<UpdateNotification[]>([]);
  const dismissUpdateToasts = useCallback((ids:string[]) => setUpdateToasts(previous => previous.filter(item => !ids.includes(item.id))), []);
  const [page, setPage] = useState<Page>('today');
  const [selectedPluginId, setSelectedPluginId] = useState('');
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget>();
  const [returnQuery, setReturnQuery] = useState<QueryEntry>();
  const [queryEntry, setQueryEntry] = useState<QueryEntry>();
  const recoveredVersion = useRef<number>(undefined);
  const main = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  const signed = s.auth.state === 'authenticated';
  const programUpdate = 'update' in updates.state ? updates.state.update : undefined;
  const pluginUpdates = availablePluginUpdates(catalog, installedPlugins).length > 0;
  useEffect(() => {
    let current = true;
    const installed = pluginAdapter.getInstalled();
    const available = pluginAdapter.listCatalog();
    void installed.then(items => {if (current && !centerInstalled.current) setInstalledPlugins(items);}, () => {});
    void available.then(items => {if (current && !centerCatalog.current) setCatalog(items);}, () => {});
    void Promise.all([available, installed]).then(([entries, items]) => {
      if (!current || centerCatalog.current) return;
      const found = availablePluginUpdates(entries, items);
      if (found.length) setUpdateToasts(previous => [...previous, ...found]);
    }, () => {});
    return () => {current = false;};
  }, [pluginAdapter]);
  useEffect(() => {
    let current = true;
    void updates.check().then(update => {
      if (!current || !update) return;
      setUpdateToasts(previous => [...previous, {
        id:`app:${update.version}`, target:'program', title:'微湖大有新版',
        description:update.canInstall ? `v${update.version} · 设置 → 软件更新` : `v${update.version} · 在设置中查看 GitHub 下载`,
      }]);
    });
    return () => {current = false;};
  }, [updates.check]);
  const recovery = s.restoredQuery && s.version !== recoveredVersion.current ? s.restoredQuery : undefined;
  useEffect(() => {
    if (!recovery) return;
    recoveredVersion.current = s.version;
    setSettingsTarget(undefined);
    setReturnQuery(undefined);
    setQueryEntry({context:{...recovery, focus:true}, version:s.version});
    setPage(recovery.page);
  }, [recovery, s.version]);
  useEffect(() => {
    setReturnQuery(current => current?.version === s.version ? current : undefined);
    setQueryEntry(current => current?.version === s.version ? current : undefined);
  }, [s.version]);
  const selectedPlugin = installedPlugins.find(item => item.id === selectedPluginId);
  const pageTitle = page === 'plugin' ? (selectedPlugin?.name ?? pageTitles.plugin) : pageTitles[page];
  const returnTarget = returnQuery?.version === s.version ? returnQuery.context : undefined;
  const initialQuery = recovery?.page === page ? {...recovery, focus:true} : queryEntry?.version === s.version && queryEntry.context.page === page ? queryEntry.context : undefined;
  function navigate(next: Page) {
    if (next !== page) {
      s.rememberQueryContext(undefined);
      setReturnQuery(undefined);
      setQueryEntry(undefined);
    }
    setSettingsTarget(undefined);
    setPage(next);
  }
  function openNetworkSettings(context: ServiceQueryContext) {
    setReturnQuery({context, version:s.version});
    setQueryEntry(undefined);
    setSettingsTarget('wh-net-query-title');
    setPage('settings');
  }
  function returnToQuery() {
    if (!s.active() || !returnTarget) return;
    setReturnQuery(undefined);
    setSettingsTarget(undefined);
    setQueryEntry({context:{...returnTarget, replay:true, focus:true}, version:s.version});
    setPage(returnTarget.page);
  }
  function openUpdates() {
    navigate('settings');
    setSettingsTarget('wh-update-title');
    if (page === 'settings') focusSetting('wh-update-title');
  }
  function openUpdateTarget(target: UpdateNotification['target']) {
    if (target === 'program') openUpdates();
    else {
      navigate('plugins');
      if (page === 'plugins') {main.current?.scrollTo(0, 0); heading.current?.focus({preventScroll:true});}
    }
  }
  function selectPlugin(id:string) {setSelectedPluginId(id);navigate('plugin');}
  const onInstalledChange = useCallback((items:InstalledPlugin[]) => {centerInstalled.current = true; setInstalledPlugins(items);}, []);
  const onCatalogChange = useCallback((items: PluginCatalogEntry[]) => {centerCatalog.current = true; setCatalog(items);}, []);
  useLayoutEffect(() => {
    if (firstRender.current) {firstRender.current = false; return;}
    if (page === 'settings' && settingsTarget) {focusSetting(settingsTarget); return;}
    main.current?.scrollTo(0, 0);
    heading.current?.focus({preventScroll: true});
  }, [page, signed, settingsTarget]);
  return <div className="wh-shell"><a className="wh-skip" href="#wh-page-heading">跳到主要内容</a><Sidebar page={page} navigate={navigate} s={s} installedPlugins={installedPlugins} selectedPluginId={selectedPluginId} onSelectPlugin={selectPlugin} programUpdate={!!programUpdate} pluginUpdates={pluginUpdates}/>
    <main className="wh-main" ref={main}><header className="wh-topbar"><div className="wh-crumb"><Icon name="gate" size={16}/><span>校园工作台</span><i aria-hidden="true">/</i><b>{pageTitle}</b></div><ClockDate/></header>
      <div className="wh-canvas"><div className="wh-page-head"><div className="wh-eyebrow" lang="en"><i aria-hidden="true"/>{pageEyebrows[page]}</div><h1 ref={heading} tabIndex={-1} id="wh-page-heading">{pageTitle}</h1>{page === 'today' && <p>从这里开始，安排你的校园一天。</p>}</div>
        {s.notice && <div className="wh-notice" role="status"><Icon name="info" size={17}/><span>{s.notice}</span>{s.retryExit ? <button className="wh-text-btn" onClick={() => void s.end()}>重试退出</button> : <button className="wh-icon-btn" aria-label="关闭提示" onClick={() => s.setNotice('')}><Icon name="close" size={15}/></button>}</div>}
        {page === 'plugins' ? <PluginCenter adapter={pluginAdapter} onOpenPlugin={selectPlugin} onInstalledChange={onInstalledChange} onCatalogChange={onCatalogChange}/> : page === 'plugin' ? <PluginEntry plugin={selectedPlugin} pluginId={selectedPluginId} adapter={pluginAdapter} s={s} onManage={() => navigate('plugins')} key={s.version + selectedPluginId}/> : <Workspace key={s.version} page={page} s={s} navigate={navigate} updates={updates} openNetworkSettings={openNetworkSettings} returnQuery={returnTarget} onReturn={returnToQuery} programUpdate={!!programUpdate} openUpdates={openUpdates} initialQuery={initialQuery}/>}
      </div>
    </main>
    <UpdateNotifications items={updateToasts} onDismiss={dismissUpdateToasts} onOpen={openUpdateTarget}/>
    {s.loginOpen && <AuthDialog challenge={s.auth.state === 'sms'} message={s.auth.message} busy={s.busy} error={s.authError} onClose={s.close} onLogin={s.login} onVerify={s.verify}/>}
  </div>;
}

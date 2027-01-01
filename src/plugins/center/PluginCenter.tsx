import {useCallback,useEffect,useMemo,useState} from 'react';
import type {InstalledPlugin,PluginCenterCapability,PluginCenterAdapter,PluginCenterSnapshot,PluginCatalogEntry,PluginPermission} from './types';
import {permissionLabel} from './types';
import {catalogUnavailable,centerError,directorySignature,permissionDescription,type ManagementAction} from './copy';
import {isNewerVersion} from './version';
import './center.css';

const stageOnlyNotice='此预览版禁止最终提交教学任务。';
const enrollmentPlanNotice='如有进行中的选课计划，将取消后续提交；已发出的请求不会撤回。';
type Props={adapter:PluginCenterAdapter;onOpenPlugin?:(id:string)=>void;onInstalledChange?:(items:InstalledPlugin[])=>void};
type Pending={key:string;title:string;details:string[];action:ManagementAction;run:()=>Promise<unknown>};

export function PluginCenter({adapter,onOpenPlugin,onInstalledChange}:Props){
  const [snapshot,setSnapshot]=useState<PluginCenterSnapshot>({catalog:[],installed:[],loading:true});
  const [busy,setBusy]=useState<string>();
  const [checkingUpdates,setCheckingUpdates]=useState(false);
  const [error,setError]=useState<string>();
  const [pending,setPending]=useState<Pending>();
  const reload=useCallback(async()=>{
    const [catalogResult,installedResult]=await Promise.allSettled([adapter.listCatalog(),adapter.getInstalled()]);
    const catalog=catalogResult.status==='fulfilled'?catalogResult.value:[];
    const installed=installedResult.status==='fulfilled'?installedResult.value:[];
    const error=catalogResult.status==='rejected'?
      (catalogUnavailable(catalogResult.reason)?'官方插件目录尚未发布':centerError(catalogResult.reason,'catalog')):undefined;
    const installedError=installedResult.status==='rejected'?centerError(installedResult.reason,'installed'):undefined;
    setSnapshot({catalog,installed,loading:false,error,installedError});
    if(installedResult.status==='fulfilled')onInstalledChange?.(installed);
    setError(undefined);
  },[adapter,onInstalledChange]);
  useEffect(()=>{
    let live=true;
    void reload().catch(reason=>{if(live)setError(centerError(reason));});
    return()=>{live=false;};
  },[reload]);
  const installed=useMemo(()=>new Map(snapshot.installed.map(item=>[item.id,item])),[snapshot.installed]);
  const entries=[...snapshot.catalog].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
  const unpublished=snapshot.error==='官方插件目录尚未发布';

  async function confirmAction(action:Pending){
    setPending(undefined);setBusy(action.key);setError(undefined);
    try{await action.run();await reload();}catch(reason){setError(centerError(reason,action.action));}
    finally{setBusy(undefined);}
  }
  function request(plugin:{id:string;name:string;version:string},action:ManagementAction,title:string,details:string[],run:()=>Promise<unknown>,nextVersion?:string){
    const version=nextVersion?`当前 v${plugin.version} → v${nextVersion}`:`v${plugin.version}`;
    setPending({key:plugin.id,action,title,details:[`${plugin.name} · ${version}`,...details],run});
  }
  async function checkUpdates(){
    setCheckingUpdates(true);
    try{await reload();}catch(reason){setError(centerError(reason));}finally{setCheckingUpdates(false);}
  }

  return <section className="wh-plugin-center" aria-label="插件中心">
    <div className="wh-plugin-overview">
      <span className="wh-plugin-mark" aria-hidden="true">✳</span><p>安装后可从侧栏打开。</p>
      {!snapshot.loading&&!snapshot.installedError&&<span className="wh-plugin-count">已安装 {snapshot.installed.length}</span>}
    </div>
    {error&&<div className="wh-plugin-alert" role="alert">{error}</div>}
    {snapshot.installedError&&<div className="wh-plugin-alert" role="alert">已安装插件：{snapshot.installedError}<button type="button" onClick={()=>void reload()}>重试</button></div>}
    <div className="wh-plugin-section-head">
      <div><h2>可选插件</h2></div>
      <button className="wh-btn wh-outline" type="button" disabled={checkingUpdates||snapshot.loading} onClick={()=>void checkUpdates()}>{checkingUpdates?'正在检查…':'检查更新'}</button>
      {!snapshot.loading&&!snapshot.error&&<span>{entries.length} 个插件</span>}
    </div>
    {snapshot.loading?<div className="wh-plugin-state" role="status">正在读取插件目录…</div>
    :snapshot.error?<div className="wh-plugin-state" role={unpublished?'status':'alert'}>
      <strong>{snapshot.error}</strong>
      {!unpublished&&<p><button className="wh-btn wh-outline" type="button" onClick={()=>void reload()}>重试</button></p>}
    </div>
    :entries.length===0?<div className="wh-plugin-state"><strong>暂无可安装插件</strong></div>
    :<div className="wh-plugin-list">{entries.map(entry=>{
      const item=installed.get(entry.id);
      const olderCatalogVersion=Boolean(item&&isNewerVersion(item.version,entry.version));
      const updateAvailable=Boolean(item&&isNewerVersion(entry.version,item.version));
      const stageOnly=entry.permissions.some(permission=>permission.capability==='campus.evaluation.stage');
      const planNotice=entry.id==='hnu-course-enrollment'?[enrollmentPlanNotice]:[];
      const signature=directorySignature(entry.signature);
      return <article className="wh-plugin-card" key={entry.id}>
        <div className="wh-plugin-card-main">
          <div className="wh-plugin-symbol" aria-hidden="true">{entry.name.slice(0,1)}</div>
          <div className="wh-plugin-info">
            <div className="wh-plugin-titleline">
              <h3>{entry.name}</h3><span className="wh-plugin-category">{entry.category}</span>
              {item&&<span className={'wh-plugin-status'+(item.enabled?' is-on':'')}>{item.enabled?'已启用':'已停用'}</span>}
            </div>
            <p>{entry.summary}</p>
            <div className="wh-plugin-meta">{entry.publisher}<span>版本 {entry.version}</span></div>
          </div>
          <div className="wh-plugin-actions">{item?<>
            <button className="wh-btn wh-outline" disabled={busy===entry.id} onClick={()=>item.enabled?
              request(item,'停用','停用插件？',['保留插件和已有授权。',...planNotice],()=>adapter.toggle(entry.id,false,true)):
              request(item,'启用','启用插件？',['首次启用会授予已安装插件声明的受支持权限；重新启用会保留已设权限。'],()=>adapter.toggle(entry.id,true,true))}>
              {item.enabled?'停用':'启用'}
            </button>
            {item.enabled&&<button className="wh-btn wh-primary" disabled={busy===entry.id} onClick={()=>onOpenPlugin?.(entry.id)}>打开插件</button>}
            {adapter.reinstall&&<button className="wh-btn wh-outline" disabled={busy===entry.id||Boolean(entry.incompatibility)||olderCatalogVersion} onClick={()=>updateAvailable?
              request(item,'更新','更新插件？',['验证通过后更新；保留启用状态和新版仍需的授权，新增权限另行授权。'],()=>adapter.reinstall!(entry.id,true),entry.version):
              request(item,'重新安装','重新安装插件？',['验证通过后重装，保留启用状态和仍适用的授权。'],()=>adapter.reinstall!(entry.id,true))}>
              {busy===entry.id?'处理中…':updateAvailable?'更新':'重新安装'}
            </button>}
            <button className="wh-text-btn" disabled={busy===entry.id} onClick={()=>request(item,'卸载','卸载插件？',[
              '卸载会删除此插件、授权，以及它在本机保存的所有账号记录。此操作不可撤销。',...planNotice,
            ],()=>adapter.uninstall(entry.id,true))}>卸载</button>
          </>:!entry.incompatibility&&<button className="wh-btn wh-outline" disabled={busy===entry.id} onClick={()=>request(entry,'安装','安装插件？',[
            '安装后默认停用。首次启用时需要以下权限：',...entry.permissions.map(permissionSummary),
            ...(stageOnly?[stageOnlyNotice]:[]),signature,
          ],()=>adapter.install(entry.id,true))}>{busy===entry.id?'处理中…':'安装'}</button>}</div>
        </div>
        {entry.incompatibility&&<p className="wh-plugin-incompatibility" role="status">{entry.incompatibility}</p>}
        {item&&olderCatalogVersion&&<p className="wh-plugin-incompatibility" role="status">目录版本较早，已保留 v{item.version}。</p>}
        {stageOnly&&<p className="wh-plugin-footnote">{stageOnlyNotice}</p>}
        <details className="wh-plugin-permissions">
          <summary>查看权限与来源</summary>
          <p>维护者：{entry.publisher} · {signature}</p>
          <ul>{entry.permissions.map(permission=><PermissionRow key={permission.capability} permission={permission}
            granted={item?.grantedCapabilities.includes(permission.capability)??false} installed={!!item} busy={busy===entry.id}
            onChange={granted=>{
              if(!item)return;
              const label=permissionLabel[permission.capability];
              request(item,granted?'授权':'撤销',granted?`允许${item.name}使用${label}？`:`撤销${label}？`,
                permission.capability==='campus.evaluation.stage'?[label,permission.description,stageOnlyNotice]:[],async()=>{
                  if(!adapter.setCapability)throw new Error('当前适配器尚不支持权限变更。');
                  await adapter.setCapability(entry.id,permission.capability,granted,true);
                });
            }}/>)}</ul>
          {entry.unsupportedPermissions?.length?<p>不支持的权限：{entry.unsupportedPermissions.join('、')}</p>:null}
        </details>
      </article>;
    })}</div>}
    {pending&&<ConfirmationDialog pending={pending} onCancel={()=>setPending(undefined)} onConfirm={()=>void confirmAction(pending)}/>}
  </section>;
}

function permissionSummary(permission:PluginPermission){
  const description=permissionDescription(permission);
  return description?`${permissionLabel[permission.capability]}：${description}`:permissionLabel[permission.capability];
}
function PermissionRow({permission,granted,installed,busy,onChange}:{permission:PluginPermission;granted:boolean;installed:boolean;busy:boolean;onChange:(value:boolean)=>void}){
  const {capability}=permission;
  const description=permissionDescription(permission);
  const label=permissionLabel[capability];
  return <li><span><b>{label}</b>{description&&<small>{description}</small>}</span>
    {installed&&<label><input type="checkbox" aria-label={`允许${label}`} checked={granted} disabled={busy||capability==='ui.render'} onChange={event=>onChange(event.currentTarget.checked)}/><span>允许</span></label>}
  </li>;
}
function ConfirmationDialog({pending,onCancel,onConfirm}:{pending:Pending;onCancel:()=>void;onConfirm:()=>void}){
  return <div className="wh-plugin-confirm-backdrop"><section className="wh-plugin-confirm" role="alertdialog" aria-modal="true" aria-labelledby="wh-plugin-confirm-title">
    <h2 id="wh-plugin-confirm-title">{pending.title}</h2><ul>{pending.details.map((detail,index)=><li key={index}>{detail}</li>)}</ul>
    <div><button className="wh-btn wh-outline" onClick={onCancel}>取消</button><button className="wh-btn wh-primary" onClick={onConfirm}>{pending.action}</button></div>
  </section></div>;
}

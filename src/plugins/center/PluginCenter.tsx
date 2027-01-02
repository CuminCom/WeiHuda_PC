import {useCallback,useEffect,useRef,useState} from 'react';
import type {InstalledPlugin,PluginCenterAdapter,PluginCatalogEntry,PluginPermission} from './types';
import {permissionLabel} from './types';
import {centerError,directorySignature,permissionDescription,type ManagementAction} from './copy';
import {isNewerVersion} from './version';
import './center.css';

const stageOnlyNotice='此预览版禁止最终提交教学任务。';
const enrollmentPlanNotice='如有进行中的选课计划，将取消后续提交；已发出的请求不会撤回。';
type Props={adapter:PluginCenterAdapter;onOpenPlugin?:(id:string)=>void;onInstalledChange?:(items:InstalledPlugin[])=>void;onCatalogChange?:(items:PluginCatalogEntry[])=>void};
type Pending={title:string;details:string[];action:ManagementAction;run:()=>Promise<unknown>};
type Source<T>={items:T[];loading:boolean;error?:string};

export function PluginCenter({adapter,onOpenPlugin,onInstalledChange,onCatalogChange}:Props){
  const [local,setLocal]=useState<Source<InstalledPlugin>>({items:[],loading:true});
  const [catalog,setCatalog]=useState<Source<PluginCatalogEntry>>({items:[],loading:true});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string>();
  const [pending,setPending]=useState<Pending>();
  const localRead=useRef(0);
  const catalogRead=useRef(0);
  const loadInstalled=useCallback(async()=>{
    const read=++localRead.current;
    try{
      const items=await adapter.getInstalled();
      if(read!==localRead.current)return;
      setLocal({items,loading:false});
      onInstalledChange?.(items);
    }catch(reason){
      if(read===localRead.current)setLocal({items:[],loading:false,error:centerError(reason,'installed')});
    }
  },[adapter,onInstalledChange]);
  const loadCatalog=useCallback(async()=>{
    const read=++catalogRead.current;
    setCatalog({items:[],loading:true});
    try{
      const items=await adapter.listCatalog();
      if(read!==catalogRead.current)return;
      setCatalog({items,loading:false});
      onCatalogChange?.(items);
    }catch(reason){
      if(read===catalogRead.current)setCatalog({items:[],loading:false,error:centerError(reason,'catalog')});
    }
  },[adapter,onCatalogChange]);
  useEffect(()=>{
    void loadInstalled();
    return()=>{localRead.current++;};
  },[loadInstalled]);
  useEffect(()=>{
    void loadCatalog();
    return()=>{catalogRead.current++;};
  },[loadCatalog]);
  const installed=new Map(local.items.map(item=>[item.id,item]));
  const entries=[...catalog.items].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
  const localReady=!local.loading&&!local.error;

  async function confirmAction(action:Pending){
    setPending(undefined);setBusy(true);setError(undefined);
    try{await action.run();await loadInstalled();}catch(reason){setError(centerError(reason,action.action));}
    finally{setBusy(false);}
  }
  function request(plugin:{name:string;version:string},action:ManagementAction,title:string,details:string[],run:()=>Promise<unknown>,nextVersion?:string){
    const version=nextVersion?`当前 v${plugin.version} → v${nextVersion}`:`v${plugin.version}`;
    setPending({action,title,details:[`${plugin.name} · ${version}`,...details],run});
  }

  return <section className="wh-plugin-center" aria-label="插件中心">
    <div className="wh-plugin-overview">
      <span className="wh-plugin-mark" aria-hidden="true">✳</span><p>安装后可从侧栏打开。</p>
      {localReady&&<span className="wh-plugin-count">已安装 {local.items.length}</span>}
    </div>
    {error&&<div className="wh-plugin-alert" role="alert">{error}</div>}
    <section className="wh-plugin-section" aria-labelledby="wh-plugin-installed">
      <div className="wh-plugin-section-head"><h2 id="wh-plugin-installed">已安装</h2></div>
      {local.loading?<div className="wh-plugin-state" role="status">正在读取本机清单…</div>
      :local.error?<div className="wh-plugin-alert" role="alert">本机清单读取失败：{local.error}<button type="button" onClick={()=>{setLocal({items:[],loading:true});void loadInstalled();}}>重试</button></div>
      :local.items.length===0?<div className="wh-plugin-state"><strong>没有已安装插件</strong></div>
      :<div className="wh-plugin-list">{local.items.map(item=>{
        const planNotice=item.id==='hnu-course-enrollment'?[enrollmentPlanNotice]:[];
        // The signed installed manifest, not the online package, supplies local declarations.
        const permissions=[...new Set([...(item.declaredCapabilities??[]),...item.grantedCapabilities])];
        const stageOnly=permissions.includes('campus.evaluation.stage');
        return <article className="wh-plugin-card" key={item.id}>
          <div className="wh-plugin-card-main">
            <div className="wh-plugin-symbol" aria-hidden="true">{item.name.slice(0,1)}</div>
            <div className="wh-plugin-info">
              <div className="wh-plugin-titleline"><h3>{item.name}</h3><span className={'wh-plugin-status'+(item.enabled?' is-on':'')}>{item.enabled?'已启用':'已停用'}</span></div>
              <div className="wh-plugin-meta">安装版本 {item.version}</div>
            </div>
            <div className="wh-plugin-actions">
              <button className="wh-btn wh-outline" type="button" disabled={busy} onClick={()=>item.enabled?
                request(item,'停用','停用插件？',['保留插件和已有授权。',...planNotice],()=>adapter.toggle(item.id,false,true)):
                request(item,'启用','启用插件？',['首次启用会授予已安装插件声明的受支持权限；重新启用会保留已设权限。'],()=>adapter.toggle(item.id,true,true))}>
                {item.enabled?'停用':'启用'}
              </button>
              {item.enabled&&onOpenPlugin&&<button className="wh-btn wh-primary" type="button" disabled={busy} onClick={()=>onOpenPlugin(item.id)}>打开插件</button>}
              <button className="wh-text-btn" type="button" disabled={busy} onClick={()=>request(item,'卸载','卸载插件？',[
                '卸载会删除此插件、授权，以及它在本机保存的所有账号记录。此操作不可撤销。',...planNotice,
              ],()=>adapter.uninstall(item.id,true))}>卸载</button>
            </div>
          </div>
          {stageOnly&&<p className="wh-plugin-footnote">{stageOnlyNotice}</p>}
          <details className="wh-plugin-permissions">
            <summary>查看已安装权限</summary>
            {permissions.length===0?<p>没有可显示的权限。</p>:<ul>{permissions.map(capability=>{
              const permission={capability,description:'经你逐次确认后暂存课程评价；此版本不会最终提交。'};
              return <PermissionRow key={capability} permission={permission} grant={{allowed:item.grantedCapabilities.includes(capability),disabled:busy||!adapter.setCapability,
                change:allowed=>{
                  const label=permissionLabel[capability];
                  request(item,allowed?'授权':'撤销',allowed?`允许${item.name}使用${label}？`:`撤销${label}？`,
                    capability==='campus.evaluation.stage'?[label,permission.description,stageOnlyNotice]:[],
                    ()=>adapter.setCapability!(item.id,capability,allowed,true));
                }}}/>;
            })}</ul>}
          </details>
        </article>;
      })}</div>}
    </section>
    <section className="wh-plugin-section" aria-labelledby="wh-plugin-discovery">
      <div className="wh-plugin-section-head">
        <h2 id="wh-plugin-discovery">发现 / 更新</h2>
        <button className="wh-btn wh-outline" type="button" disabled={catalog.loading||busy} onClick={()=>void loadCatalog()}>{catalog.loading?'正在检查…':'检查更新'}</button>
      </div>
      {catalog.loading?<div className="wh-plugin-state" role="status">正在读取插件目录…</div>
      :catalog.error?<div className="wh-plugin-state" role="alert"><strong>在线目录不可用</strong><p>{catalog.error}</p></div>
      :entries.length===0?<div className="wh-plugin-state" role="status"><strong>在线目录不可用</strong><p>暂无可安装插件</p></div>
      :<div className="wh-plugin-list">{entries.map(entry=>{
        const item=installed.get(entry.id);
        const olderCatalogVersion=Boolean(item&&isNewerVersion(item.version,entry.version));
        const updateAvailable=Boolean(item&&isNewerVersion(entry.version,item.version));
        const stageOnly=entry.permissions.some(permission=>permission.capability==='campus.evaluation.stage');
        const signature=directorySignature(entry.signature);
        return <article className="wh-plugin-card" key={entry.id}>
          <div className="wh-plugin-card-main">
            <div className="wh-plugin-symbol" aria-hidden="true">{entry.name.slice(0,1)}</div>
            <div className="wh-plugin-info">
              <div className="wh-plugin-titleline"><h3>{entry.name}</h3><span className="wh-plugin-category">{entry.category}</span></div>
              <p>{entry.summary}</p>
              <div className="wh-plugin-meta">{entry.publisher}<span>目录版本 {entry.version}</span></div>
            </div>
            {localReady&&!entry.incompatibility&&<div className="wh-plugin-actions">{item?
              adapter.reinstall&&!olderCatalogVersion&&<button className="wh-btn wh-outline" type="button" disabled={busy} onClick={()=>updateAvailable?
                request(item,'更新','更新插件？',['验证通过后更新；保留启用状态和新版仍需的授权，新增权限另行授权。'],()=>adapter.reinstall!(entry.id,true),entry.version):
                request(item,'重新安装','重新安装插件？',['验证通过后重装，保留启用状态和仍适用的授权。'],()=>adapter.reinstall!(entry.id,true))}>
                {updateAvailable?'更新':'重新安装'}
              </button>
              :<button className="wh-btn wh-outline" type="button" disabled={busy} onClick={()=>request(entry,'安装','安装插件？',[
                '安装后默认停用。首次启用时需要以下权限：',...entry.permissions.map(permissionSummary),
                ...(stageOnly?[stageOnlyNotice]:[]),signature,
              ],()=>adapter.install(entry.id,true))}>安装</button>}
            </div>}
          </div>
          {entry.incompatibility&&<p className="wh-plugin-incompatibility" role="status">{entry.incompatibility}</p>}
          {item&&olderCatalogVersion&&<p className="wh-plugin-incompatibility" role="status">目录版本较早，已保留 v{item.version}。</p>}
          {stageOnly&&<p className="wh-plugin-footnote">{stageOnlyNotice}</p>}
          <details className="wh-plugin-permissions">
            <summary>查看权限与来源</summary>
            <p>维护者：{entry.publisher} · {signature}</p>
            <ul>{entry.permissions.map(permission=><PermissionRow key={permission.capability} permission={permission}/>)}</ul>
            {entry.unsupportedPermissions?.length?<p>不支持的权限：{entry.unsupportedPermissions.join('、')}</p>:null}
          </details>
        </article>;
      })}</div>}
    </section>
    {pending&&<ConfirmationDialog pending={pending} onCancel={()=>setPending(undefined)} onConfirm={()=>void confirmAction(pending)}/>}
  </section>;
}

function permissionSummary(permission:PluginPermission){
  const description=permissionDescription(permission);
  return description?`${permissionLabel[permission.capability]}：${description}`:permissionLabel[permission.capability];
}
function PermissionRow({permission,grant}:{permission:Pick<PluginPermission,'capability'|'description'>;grant?:{allowed:boolean;disabled:boolean;change:(value:boolean)=>void}}){
  const {capability}=permission;
  const description=permissionDescription(permission);
  const label=permissionLabel[capability];
  return <li><span><b>{label}</b>{description&&<small>{description}</small>}</span>
    {grant&&<label><input type="checkbox" aria-label={`允许${label}`} checked={grant.allowed} disabled={grant.disabled||capability==='ui.render'} onChange={event=>grant.change(event.currentTarget.checked)}/><span>允许</span></label>}
  </li>;
}
function ConfirmationDialog({pending,onCancel,onConfirm}:{pending:Pending;onCancel:()=>void;onConfirm:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  const trigger=useRef<HTMLElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    trigger.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    dialog.showModal();
    return()=>dialog.close();
  },[]);
  function finish(action:()=>void){
    ref.current?.close();
    trigger.current?.focus({preventScroll:true});
    action();
  }
  return <dialog ref={ref} className="wh-plugin-confirm" role="alertdialog" aria-labelledby="wh-plugin-confirm-title" onCancel={event=>{event.preventDefault();finish(onCancel);}}>
    <h2 id="wh-plugin-confirm-title">{pending.title}</h2><ul>{pending.details.map((detail,index)=><li key={index}>{detail}</li>)}</ul>
    <div><button className="wh-btn wh-outline" type="button" onClick={()=>finish(onCancel)}>取消</button><button className="wh-btn wh-primary" type="button" onClick={()=>finish(onConfirm)}>{pending.action}</button></div>
  </dialog>;
}

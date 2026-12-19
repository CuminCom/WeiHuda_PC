import {useCallback,useEffect,useRef,useState} from 'react';
import type {PluginCenterAdapter,PluginEvaluationPreviewMode,PluginViewDescription} from '../center/types';
import {saveReport} from '../../bridge';
import {DiagnosticsPanel} from '../../ui/DiagnosticsPanel';
import {PluginViewRenderer} from './PluginViewRenderer';
import {evaluationPreviewAllows,WasmPluginRuntime} from './host';

type Props={adapter:PluginCenterAdapter;pluginId:string;input?:unknown;onClose?:()=>void;onReady?:()=>void;onManage?:()=>void;authenticated:boolean;sessionVersion:number;onLogin:()=>void};
export function PluginRuntimeView({adapter,pluginId,input,onClose,onReady,onManage,authenticated,sessionVersion,onLogin}:Props){
  const [view,setView]=useState<PluginViewDescription>();
  const [busy,setBusy]=useState(false);
  const [launching,setLaunching]=useState(false);
  const [previewMode,setPreviewMode]=useState<PluginEvaluationPreviewMode>('read-only');
  const [readGranted,setReadGranted]=useState(false);
  const [contextLoaded,setContextLoaded]=useState(false);
  const [writeGranted,setWriteGranted]=useState(false);
  const [terminal,setTerminal]=useState(false);
  const [error,setError]=useState<string>();
  const viewRef=useRef<WasmPluginRuntime | undefined>(undefined);
  const launchId=useRef(0);
  const evaluation=pluginId==='hnu-course-evaluation';
  useEffect(()=>()=>{launchId.current++;viewRef.current?.stop();viewRef.current=undefined;},[sessionVersion]);
  const launch=useCallback(async()=>{
    if(!authenticated)return;
    const id=++launchId.current;
    setError(undefined);setTerminal(false);setLaunching(true);
    try{
      const modePromise=adapter.getEvaluationPreviewMode?.() ?? adapter.getPreviewReadOnly?.().then(readOnly=>readOnly?'read-only':'normal') ?? Promise.resolve('read-only' as const);
      const [context,mode]=await Promise.all([adapter.getRuntimeContext(pluginId),modePromise]);
      if(id!==launchId.current)return;
      setContextLoaded(true);
      if(!context.enabled)throw new Error('此插件当前已停用，请前往插件中心启用。');
      if(!context.grantedCapabilities.includes('ui.render'))throw new Error('此插件缺少“界面显示”权限，请前往插件中心核对权限。');
      const hasRead=context.grantedCapabilities.includes('campus.evaluation.read');
      setReadGranted(hasRead);
      setWriteGranted(context.grantedCapabilities.includes('campus.evaluation.write'));
      if(evaluation&&!hasRead)return;
      setPreviewMode(mode);
      const instance=new WasmPluginRuntime({adapter,onView:next=>{if(id===launchId.current)setView(next);},onError:message=>{if(id===launchId.current){setError(message);setTerminal(true);setBusy(false);}},onReady:()=>{if(id===launchId.current)onReady?.();},onBusyChange:next=>{if(id===launchId.current)setBusy(next);},capabilityPolicy:(cap,operation)=>evaluationPreviewAllows(mode,cap,operation)});
      const params=input&&typeof input==='object'?input as Record<string,unknown>:{};
      const runtimeInput=evaluation?{...params,currentTerm:params.currentTerm||currentAcademicTerm(),pjfs:params.pjfs||'4',batchNonce:crypto.randomUUID(),...(mode==='stage-only'?{stageOnly:true}:{})}:input;
      await instance.start(context,runtimeInput);
      if(id!==launchId.current){instance.stop();return;}
      viewRef.current=instance;
    }catch(reason){if(id===launchId.current){setError(typeof reason==='string'?reason:reason instanceof Error?reason.message:'插件启动失败。');setTerminal(true);}}
    finally{if(id===launchId.current)setLaunching(false);}
  },[adapter,authenticated,evaluation,input,onReady,pluginId]);
  useEffect(()=>{if(authenticated)void launch();return()=>{launchId.current++;viewRef.current?.stop();viewRef.current=undefined;};},[authenticated,launch]);
  function close(){launchId.current++;viewRef.current?.stop();viewRef.current=undefined;onClose?.();}
  const needsReadGrant=evaluation&&contextLoaded&&!readGranted&&!error;
  return <section className="wh-plugin-runtime">
    {authenticated&&evaluation&&<details className="wh-plugin-view-notice is-info">
      <summary>查看或导出评教诊断日志</summary>
      <DiagnosticsPanel saveReport={saveReport}/>
    </details>}
    {error&&<div className="wh-plugin-alert" role="alert">{error}<button className="wh-btn wh-outline" onClick={close}>返回插件中心</button></div>}
    {!authenticated?<div className="wh-plugin-state"><strong>登录后使用此插件</strong><p>此插件需要读取当前账号的教学任务。访客模式下不会启动查询。</p><button className="wh-btn wh-primary" onClick={onLogin}>登录学校账号</button><button className="wh-btn wh-outline" onClick={onManage}>打开插件中心</button></div>
    :!contextLoaded&&evaluation&&!error?<div className="wh-plugin-state" role="status"><strong>正在检查插件权限…</strong><p>检查完成前不会启动学校数据查询。</p></div>
    :needsReadGrant?<div className="wh-plugin-state"><strong>缺少教学任务读取权限</strong><p>此插件需要“读取当前账号可评价的教学任务与课程信息”权限。尚未启动插件，也没有发起查询。</p><button className="wh-btn wh-primary" onClick={onManage}>前往插件中心授权</button></div>
    :view?<>
      <div className="wh-plugin-runtime-tools"><button className="wh-btn wh-outline" onClick={close}>返回插件中心</button></div>
      {evaluation&&previewMode==='read-only'&&<div className="wh-plugin-view-notice is-warning" role="status">只读预览：当前版本不会向学校暂存或提交评价。</div>}
      {evaluation&&previewMode==='normal'&&<div className="wh-plugin-view-notice is-warning" role="status"><strong>提交预览：仅支持普通评教。先暂存，再核对 Windows 最终确认框；提交后不能修改。</strong><p>首次验证只选一门，填完该门所有选择题（含选项文字不同的选择题）。已暂存不等于已提交。</p></div>}
      {evaluation&&previewMode==='stage-only'&&<div className="wh-plugin-view-notice is-warning" role="alert"><strong>测试模式：允许逐门暂存，绝不执行任务最终提交；暂存不能撤销。</strong><p>只勾选本次要暂存的课程，并至少修改一个评价项；未填写草稿的课程不会发出暂存请求。</p></div>}
      <PluginViewRenderer evaluation={evaluation} view={view} busy={busy||terminal} readOnly={previewMode==='read-only'} hideEvaluationWrites={evaluation&&(previewMode==='read-only'||!readGranted||!writeGranted)} onEvent={(controlId,action,value)=>{if(terminal)return;try{viewRef.current?.sendUiEvent(controlId,action,value);}catch(reason){viewRef.current?.stop();viewRef.current=undefined;setError(reason instanceof Error?reason.message:'无法发送插件操作。');setTerminal(true);}}}/>
    </>
    :error?null:<div className="wh-plugin-state"><strong>{launching?'正在启动插件…':'插件尚未运行'}</strong><p>插件需要已安装、启用并获得所需权限。</p>{!launching&&<button className="wh-btn wh-primary" onClick={()=>void launch()}>重新启动</button>}</div>}
  </section>;
}
function currentAcademicTerm(date=new Date()):string{const year=date.getFullYear();const month=date.getMonth()+1;if(month>=9)return `${year}-${year+1}-1`;if(month===1)return `${year-1}-${year}-1`;if(month>=7)return `${year-1}-${year}-3`;return `${year-1}-${year}-2`;}

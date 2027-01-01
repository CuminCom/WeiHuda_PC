import {useCallback,useEffect,useRef,useState} from 'react';
import type {PluginCenterAdapter,PluginEvaluationPreviewMode,PluginViewDescription} from '../center/types';
import {centerError,errorText} from '../center/copy';
import {saveReport} from '../../bridge';
import {diagnostics} from '../../ui/diagnostics';
import {DiagnosticsPanel} from '../../ui/DiagnosticsPanel';
import {PluginViewRenderer} from './PluginViewRenderer';
import {evaluationPreviewAllows,PluginRuntimeFailure,WasmPluginRuntime} from './host';

type Props={adapter:PluginCenterAdapter;pluginId:string;workspaceTitle?:string;input?:unknown;onClose?:()=>void;onReady?:()=>void;onManage?:()=>void;authenticated:boolean;sessionVersion:number;onLogin:()=>void};
export function PluginRuntimeView({adapter,pluginId,workspaceTitle,input,onClose,onReady,onManage,authenticated,sessionVersion,onLogin}:Props){
  const [view,setView]=useState<PluginViewDescription>();
  const [busy,setBusy]=useState(false);
  const [launching,setLaunching]=useState(false);
  const [previewMode,setPreviewMode]=useState<PluginEvaluationPreviewMode>('read-only');
  const [readGranted,setReadGranted]=useState(false);
  const [enrollmentReadGranted,setEnrollmentReadGranted]=useState(false);
  const [contextLoaded,setContextLoaded]=useState(false);
  const [writeGranted,setWriteGranted]=useState(false);
  const [terminal,setTerminal]=useState(false);
  const [error,setError]=useState<string>();
  const viewRef=useRef<WasmPluginRuntime | undefined>(undefined);
  const launchId=useRef(0);
  const evaluation=pluginId==='hnu-course-evaluation';
  const launch=useCallback(async()=>{
    if(!authenticated)return;
    const id=++launchId.current;
    setView(undefined);setError(undefined);setTerminal(false);setBusy(false);setLaunching(true);
    setContextLoaded(false);setEnrollmentReadGranted(false);
    try{
      const modePromise=adapter.getEvaluationPreviewMode?.() ?? adapter.getPreviewReadOnly?.().then(readOnly=>readOnly?'read-only':'normal') ?? Promise.resolve('read-only' as const);
      const [context,mode]=await Promise.all([adapter.getRuntimeContext(pluginId),modePromise]);
      if(id!==launchId.current)return;
      setContextLoaded(true);
      if(!context.enabled)throw new PluginRuntimeFailure('插件已停用。');
      if(!context.grantedCapabilities.includes('ui.render'))throw new PluginRuntimeFailure('缺少显示插件页面权限。');
      const hasRead=context.grantedCapabilities.includes('campus.evaluation.read');
      setEnrollmentReadGranted(context.grantedCapabilities.includes('campus.enrollment.read'));
      setReadGranted(hasRead);
      setWriteGranted(context.grantedCapabilities.includes('campus.evaluation.write'));
      if(evaluation&&!hasRead)return;
      setPreviewMode(mode);
      const instance=new WasmPluginRuntime({adapter,onView:next=>{if(id===launchId.current)setView(next);},onError:(message,kind)=>{if(id===launchId.current){if(kind)diagnostics.resultFormat(`plugin_runtime_${kind}`);setError(message);setTerminal(true);setBusy(false);}},onReady:()=>{if(id===launchId.current)onReady?.();},onBusyChange:next=>{if(id===launchId.current)setBusy(next);},capabilityPolicy:(cap,operation)=>evaluationPreviewAllows(mode,cap,operation)});
      const params=input&&typeof input==='object'?input as Record<string,unknown>:{};
      const runtimeInput=evaluation?{...params,currentTerm:params.currentTerm||currentAcademicTerm(),pjfs:params.pjfs||'4',batchNonce:crypto.randomUUID(),...(mode==='stage-only'?{stageOnly:true}:{})}:input;
      viewRef.current=instance;
      await instance.start(context,runtimeInput);
      if(id!==launchId.current){instance.stop();return;}
    }catch(reason){if(id===launchId.current){setError(runtimeLaunchError(reason));setTerminal(true);}}
    finally{if(id===launchId.current)setLaunching(false);}
  },[adapter,authenticated,evaluation,input,onReady,pluginId]);
  useEffect(()=>{if(authenticated)void launch();return()=>{launchId.current++;viewRef.current?.stop();viewRef.current=undefined;};},[authenticated,launch,sessionVersion]);
  const shouldRefresh=authenticated&&enrollmentReadGranted&&!terminal&&!launching;
  useEffect(()=>{
    if(!shouldRefresh)return;
    const timer=window.setInterval(()=>{
      if(document.visibilityState==='visible')viewRef.current?.notifyCapabilityChanged('campus.enrollment.read');
    },1_000);
    return ()=>window.clearInterval(timer);
  },[shouldRefresh]);
  function close(){launchId.current++;viewRef.current?.stop();viewRef.current=undefined;onClose?.();}
  const needsReadGrant=evaluation&&contextLoaded&&!readGranted&&!error;
  return <section className="wh-plugin-runtime">
    {error&&<div className="wh-plugin-alert" role="alert">{error}<button className="wh-btn wh-outline" onClick={close}>返回插件中心</button></div>}
    {!authenticated?<div className="wh-plugin-state">{evaluation&&<p>登录后读取你的评教任务。</p>}<button className="wh-btn wh-primary" onClick={onLogin}>登录学校账号</button></div>
    :!contextLoaded&&evaluation&&!error?<div className="wh-plugin-state" role="status"><strong>正在检查插件权限…</strong></div>
    :needsReadGrant?<div className="wh-plugin-state"><strong>缺少评教读取权限</strong><button className="wh-btn wh-primary" onClick={onManage}>前往插件中心授权</button></div>
    :view?<>
      {!error&&<div className="wh-plugin-runtime-tools"><button className="wh-btn wh-outline" onClick={close}>返回插件中心</button></div>}
      <PluginViewRenderer evaluation={evaluation} view={view} workspaceTitle={workspaceTitle} busy={busy||terminal} readOnly={previewMode==='read-only'} hideEvaluationWrites={evaluation&&(previewMode==='read-only'||!readGranted||!writeGranted)} onEvent={(controlId,action,value)=>{if(terminal)return;try{viewRef.current?.sendUiEvent(controlId,action,value);}catch{viewRef.current?.stop();viewRef.current=undefined;diagnostics.resultFormat('plugin_runtime_worker');setError('插件运行失败。');setTerminal(true);}}}/>
    </>
    :error?null:<div className="wh-plugin-state"><strong>{launching?'正在启动插件…':'插件尚未运行'}</strong>{!launching&&<button className="wh-btn wh-primary" onClick={()=>void launch()}>重新启动</button>}</div>}
    {authenticated&&view&&<details className="wh-plugin-view-notice is-info">
      <summary>查看或导出本机诊断日志</summary>
      <DiagnosticsPanel saveReport={saveReport}/>
    </details>}
  </section>;
}
function runtimeLaunchError(error:unknown):string{
  if(error instanceof PluginRuntimeFailure){
    if(error.kind)diagnostics.resultFormat(`plugin_runtime_${error.kind}`);
    return error.message;
  }
  const text=errorText(error);
  if(text.startsWith('浏览器本地预览')||text==='插件尚未安装。'||/^插件 [a-z0-9_-]+ 没有已验证的 Wasm 包。$/.test(text))return text;
  if(text.startsWith('plugin-disabled:'))return '插件已停用。';
  const mapped=centerError(error);
  if(mapped!=='插件操作未能完成。')return mapped;
  diagnostics.resultFormat('plugin_runtime_worker');
  return '插件运行失败。';
}
function currentAcademicTerm(date=new Date()):string{const year=date.getFullYear();const month=date.getMonth()+1;if(month>=9)return `${year}-${year+1}-1`;if(month===1)return `${year-1}-${year}-1`;if(month>=7)return `${year-1}-${year}-3`;return `${year-1}-${year}-2`;}

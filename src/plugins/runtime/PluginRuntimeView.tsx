import {useRef,useState} from 'react';
import type {PluginViewDescription} from '../center/types';
import {PluginViewRenderer} from './PluginViewRenderer';
import {WasmPluginRuntime} from './host';
import type {RuntimeOptions} from './host';
import type {PluginCenterAdapter} from '../center/types';
type Props={adapter:PluginCenterAdapter;pluginId:string;input?:unknown;onClose?:()=>void;onReady?:()=>void};
export function PluginRuntimeView({adapter,pluginId,input,onClose,onReady}:Props){
 const [view,setView]=useState<PluginViewDescription>();const[busy,setBusy]=useState(false);const viewRef=useRef<WasmPluginRuntime | undefined>(undefined);const[error,setError]=useState<string>();
 async function launch(){setError(undefined);try{const context=await adapter.getRuntimeContext(pluginId);const options:RuntimeOptions={adapter,onView:setView,onError:setError,onReady,onBusyChange:setBusy};const instance=new WasmPluginRuntime(options);const runtimeInput=pluginId==='hnu-course-evaluation'?{...(input&&typeof input==='object'?input as Record<string,unknown>:{}),currentTerm:(input&&typeof input==='object'&&(input as Record<string,unknown>).currentTerm)||currentAcademicTerm(),pjfs:(input&&typeof input==='object'&&(input as Record<string,unknown>).pjfs)||'4',batchNonce:crypto.randomUUID()}:input;await instance.start(context,runtimeInput);viewRef.current=instance;}catch(reason){setError(reason instanceof Error?reason.message:'插件启动失败。');}}
 function close(){viewRef.current?.stop();viewRef.current=undefined;onClose?.();}
 return <section className="wh-plugin-runtime">{error&&<div className="wh-plugin-alert" role="alert">{error}</div>}{view?<><div className="wh-plugin-runtime-tools"><button className="wh-btn wh-outline" disabled={busy} onClick={close}>返回插件中心</button></div><PluginViewRenderer view={view} busy={busy} onEvent={(controlId,action,value)=>{try{viewRef.current?.sendUiEvent(controlId,action,value);}catch(reason){setError(reason instanceof Error?reason.message:'无法发送插件操作。');}}}/></>:<div className="wh-plugin-state"><strong>插件尚未运行</strong><p>插件需要已安装、启用并获得界面显示权限。</p><button className="wh-btn wh-primary" onClick={()=>void launch()}>启动插件</button></div>}</section>;
}
function currentAcademicTerm(date=new Date()):string{const year=date.getFullYear();const month=date.getMonth()+1;if(month>=9)return `${year}-${year+1}-1`;if(month===1)return `${year-1}-${year}-1`;if(month>=7)return `${year-1}-${year}-3`;return `${year-1}-${year}-2`; }

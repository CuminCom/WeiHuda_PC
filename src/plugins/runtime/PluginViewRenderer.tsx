import type {ReactNode} from 'react';
import type {PluginViewDescription, PluginViewNode} from '../center/types';
import '../center/center.css';
export function PluginViewRenderer({view,onEvent,busy=false}:{view:PluginViewDescription;onEvent:(controlId:string,action:string,value?:string|boolean)=>void;busy?:boolean}) {
  const render=(node:PluginViewNode,index:number):ReactNode=>{
    switch(node.type){
      case 'text': return <p key={index}>{node.text}</p>;
      case 'heading': {const Tag=node.level===2?'h2':'h3';return <Tag key={index}>{node.text}</Tag>;}
      case 'button': return <button key={index} className="wh-btn wh-outline" disabled={busy||node.disabled} onClick={()=>onEvent(node.id,node.action)}>{node.label}</button>;
      case 'field': return <label key={index} className="wh-plugin-field">{node.label}{node.multiline?<textarea value={node.value} placeholder={node.placeholder} disabled={busy||node.disabled} onChange={event=>onEvent(node.id,'change',event.currentTarget.value)}/>:<input value={node.value} placeholder={node.placeholder} disabled={busy||node.disabled} onChange={event=>onEvent(node.id,'change',event.currentTarget.value)}/>}</label>;
      case 'select': return <label key={index} className="wh-plugin-field">{node.label}<select value={node.value} disabled={busy||node.disabled} onChange={event=>onEvent(node.id,'change',event.currentTarget.value)}>{node.options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></label>;
      case 'checkbox': return <label key={index} className="wh-plugin-check"><input type="checkbox" checked={node.checked} disabled={busy||node.disabled} onChange={event=>onEvent(node.id,'change',event.currentTarget.checked)}/>{node.label}</label>;
      case 'list': return <div key={index} className="wh-plugin-view-list">{node.items.map((item,i)=>render(item,i))}</div>;
      case 'notice': return <div key={index} className={`wh-plugin-view-notice is-${node.tone}`} role={node.tone==='error'?'alert':'status'}>{node.text}</div>;
    }
  };
  return <section className="wh-plugin-view" aria-label={view.title}><h1>{view.title}</h1>{view.nodes.map((node,index)=>render(node,index))}</section>;
}

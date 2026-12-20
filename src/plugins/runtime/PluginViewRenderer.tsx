import {useEffect,useId,useRef,type ReactNode} from 'react';
import type {PluginViewDescription, PluginViewNode} from '../center/types';
import '../center/center.css';
function PluginDialog({title,children,onDismiss}:{title:string;children:ReactNode;onDismiss:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  const labelId=useId();
  useEffect(()=>{
    const dialog=ref.current;
    const previous=document.activeElement;
    dialog?.showModal();
    return ()=>{dialog?.close();if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};
  },[]);
  return <dialog ref={ref} className="wh-plugin-dialog" aria-labelledby={labelId} onCancel={event=>{event.preventDefault();onDismiss();}} onClick={event=>{if(event.target===event.currentTarget)onDismiss();}}>
    <div className="wh-plugin-dialog-body"><h2 id={labelId}>{title}</h2><div className="wh-plugin-actions-row">{children}</div><button type="button" className="wh-btn wh-outline" onClick={onDismiss}>取消</button></div>
  </dialog>;
}
const evaluationStatusTone = new Map([['待评价','pending'], ['已暂存','staged'], ['已提交','submitted']]);
function TableCellText({value, evaluationStatus}: {value:string; evaluationStatus:boolean}) {
  const tone = evaluationStatus ? evaluationStatusTone.get(value) : undefined;
  return tone ? <span className={`wh-evaluation-status is-${tone}`}>{value}</span> : value;
}
export function PluginViewRenderer({view,onEvent,busy=false,hideEvaluationWrites=false, readOnly=false, evaluation=false}:{view:PluginViewDescription;onEvent:(controlId:string,action:string,value?:string|boolean)=>void;busy?:boolean;hideEvaluationWrites?:boolean;readOnly?:boolean;evaluation?:boolean}) {
  const render=(node:PluginViewNode,index:number):ReactNode=>{
    switch(node.type){
      case 'text': return <p key={index}>{node.text}</p>;
      case 'heading': {const Tag=node.level===2?'h2':'h3';return <Tag key={index}>{node.text}</Tag>;}
      case 'button': if ((hideEvaluationWrites && (node.id==='submit' || node.id==='retry')) || (readOnly && node.id==='stage')) return null; return <button key={index} className="wh-btn wh-outline" disabled={busy||node.disabled} onClick={()=>onEvent(node.id,node.action)}>{node.label}</button>;
      case 'field': if (node.id==='pjfs') return null; return <label key={index} className="wh-plugin-field">{node.label}{node.multiline?<textarea value={node.value} placeholder={node.placeholder} disabled={busy||node.disabled} onChange={event=>onEvent(node.id,'change',event.currentTarget.value)}/>:<input value={node.value} placeholder={node.placeholder} disabled={busy||node.disabled} onChange={event=>onEvent(node.id,'change',event.currentTarget.value)}/>}</label>;
      case 'select': {
        if(node.appearance==='tiles') return <fieldset key={index} className="wh-rating-row" disabled={busy||node.disabled}><legend>{node.label}</legend><div className="wh-rating-options">{node.options.map(option=><label className="wh-rating-tile" key={option.value}><input type="radio" name={'rating-'+node.id} value={option.value} checked={node.value===option.value} onChange={()=>onEvent(node.id,'change',option.value)}/><span>{option.label}</span></label>)}</div></fieldset>;
        const hasSelection=node.options.some(option=>option.value===node.value);
        return <label key={index} className="wh-plugin-field">{node.label}<select value={hasSelection?node.value:''} disabled={busy||node.disabled} onChange={event=>onEvent(node.id,'change',event.currentTarget.value)}>{!hasSelection&&!node.options.some(option=>option.value==='')&&<option value="" disabled>请选择</option>}{node.options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></label>;
      }
      case 'checkbox': return <label key={index} className="wh-plugin-check"><input type="checkbox" checked={node.checked} disabled={busy||node.disabled} onChange={event=>onEvent(node.id,'change',event.currentTarget.checked)}/>{node.label}</label>;
      case 'list': return <div key={index} className="wh-plugin-view-list">{node.items.map((item,i)=>render(item,i))}</div>;
      case 'actions': return <div key={index} className="wh-plugin-actions-row">{node.items.map(render)}</div>;
      case 'dialog': return <PluginDialog key={index} title={node.title} onDismiss={()=>onEvent(node.closeId,'click')}>{node.items.map(render)}</PluginDialog>;
      case 'table': return <div key={index} className="wh-plugin-table-wrap" style={{overflowX:"auto"}}><table className="wh-plugin-table" style={{width:"100%",borderCollapse:"collapse"}}><thead><tr>{node.headers.map((header,i)=><th key={i} scope="col">{i===0&&node.selectAll&&<input type="checkbox" aria-label="全选可评价课程" checked={node.selectAll.checked} ref={input=>{if(input)input.indeterminate=node.selectAll?.indeterminate===true;}} disabled={busy||node.selectAll.disabled} onChange={event=>onEvent(node.selectAll!.id,'change',event.currentTarget.checked)}/>} {header}</th>)}</tr></thead><tbody>{node.rows.map(row=><tr key={row.id}>{row.cells.map((cell,i)=><td key={i}>{i===0&&row.selection&&<input type="checkbox" aria-label={`选择 ${row.cells[1] || row.cells[0]}`} checked={row.selection.checked} disabled={busy||row.selection.disabled} onChange={event=>onEvent(row.selection!.id,'change',event.currentTarget.checked)}/>} <TableCellText value={cell} evaluationStatus={evaluation&&node.headers[i]==='状态'}/></td>)}{row.action&&<td><button type="button" className="wh-btn wh-outline" disabled={busy||row.action.disabled} onClick={()=>onEvent(row.action!.id,'click')}>{row.action.label}</button></td>}</tr>)}</tbody></table></div>;
      case 'notice': return <div key={index} className={`wh-plugin-view-notice is-${node.tone}`} role={node.tone==='error'?'alert':'status'}>{node.text}</div>;
    }
  };
  return <section className={view.nodes.some(node=>node.type==='table')?'wh-plugin-view wh-plugin-view-wide':'wh-plugin-view'} aria-label={view.title}>{view.showTitle&&<h1>{view.title}</h1>}{view.nodes.map((node,index)=>render(node,index))}</section>;
}

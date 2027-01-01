import {useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {Icon} from '../../ui/Icon';
import type {PluginControlValue, PluginViewDescription, PluginViewNode} from '../center/types';
import {evaluationNoticeText} from '../evaluationCopy';
import '../center/center.css';
import './plugin-runtime-controls.css';

type ControlEvent = (controlId:string,action:string,value?:PluginControlValue)=>void;
type SortableNode = Extract<PluginViewNode,{type:'sortable-list'}>;

function SortableList({node,onEvent,disabled}:{node:SortableNode;onEvent:ControlEvent;disabled:boolean}) {
  const [openNote,setOpenNote]=useState<string>();
  const [dropTarget,setDropTarget]=useState<string>();
  const dragSource=useRef<string|undefined>(undefined);
  const noteInput=useRef<HTMLInputElement>(null);
  const noteLimitId=useId();
  const move=(id:string,to:number)=>onEvent(node.id,'move',{id,to});

  useEffect(()=>{
    if(openNote!==undefined)noteInput.current?.focus();
  },[openNote]);

  function endDrag() {
    dragSource.current=undefined;
    setDropTarget(undefined);
  }

  function saveNote(id:string,input:HTMLInputElement) {
    const note=Array.from(input.value).slice(0,node.noteLimit).join('');
    if(input.value!==note)input.value=note;
    onEvent(node.id,'note',{id,note});
  }

  return <ol className="wh-plugin-sortable">
    {node.items.map(({id,label,note},index)=><li key={id} className="wh-plugin-sortable-row"
      data-drop-target={dropTarget===id}
      onDragOver={event=>{
        if(disabled||!dragSource.current||dragSource.current===id)return;
        event.preventDefault();
        event.dataTransfer.dropEffect='move';
        setDropTarget(id);
      }}
      onDrop={event=>{
        const source=dragSource.current;
        if(!source||disabled)return;
        event.preventDefault();
        endDrag();
        if(source!==id&&node.items.some(item=>item.id===source))move(source,index);
      }}>
      <div className="wh-plugin-sortable-order">
        <span className="wh-plugin-sortable-handle" aria-hidden="true" title="拖动调整顺序" draggable={!disabled&&node.items.length>1}
          onDragStart={event=>{
            if(disabled||node.items.length<2){event.preventDefault();return;}
            dragSource.current=id;
            event.dataTransfer.setData('text/plain','');
            event.dataTransfer.effectAllowed='move';
          }} onDragEnd={endDrag}>⠿</span>
        <span className="wh-plugin-sortable-rank">{String(index+1).padStart(2,'0')}</span>
      </div>
      <span className="wh-plugin-sortable-label">{label}</span>
      <div className="wh-plugin-sortable-note">
        <button type="button" className="wh-plugin-sortable-icon" aria-label={`编辑 ${label} 的备注`}
          title={note?'编辑备注':'添加备注'} aria-expanded={openNote===id} data-has-note={Boolean(note)} disabled={disabled}
          onClick={()=>setOpenNote(openNote===id?undefined:id)}><Icon name="pencil" size={15}/></button>
        {openNote===id&&<><input ref={noteInput} aria-label={`${label} 的备注`} aria-describedby={noteLimitId} defaultValue={note} disabled={disabled}
          onKeyDown={event=>{
            if(event.key!=='Escape'||event.nativeEvent.isComposing)return;
            const button=event.currentTarget.previousElementSibling;
            if(button instanceof HTMLElement)button.focus();
            setOpenNote(undefined);
          }}
          onChange={event=>{
            if(event.nativeEvent instanceof InputEvent&&event.nativeEvent.isComposing)return;
            saveNote(id,event.currentTarget);
          }}
          onCompositionEnd={event=>saveNote(id,event.currentTarget)}/><small id={noteLimitId}>{node.noteLimit} 字上限</small></>}
      </div>
      <div className="wh-plugin-sortable-actions">
        <button type="button" className="wh-plugin-sortable-icon" aria-label={`上移 ${label}`} disabled={disabled||index===0}
          onClick={()=>move(id,index-1)}>↑</button>
        <button type="button" className="wh-plugin-sortable-icon" aria-label={`下移 ${label}`} disabled={disabled||index===node.items.length-1}
          onClick={()=>move(id,index+1)}>↓</button>
        <button type="button" className="wh-plugin-sortable-icon" aria-label={`移除 ${label}`} disabled={disabled}
          onClick={()=>onEvent(node.id,'remove',{id})}>移除</button>
      </div>
    </li>)}
  </ol>;
}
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
const localDateTime=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'medium',hourCycle:'h23'});
function TableCellText({value, evaluationStatus}: {value:string; evaluationStatus:boolean}) {
  const tone = evaluationStatus ? evaluationStatusTone.get(value) : undefined;
  return tone ? <span className={`wh-evaluation-status is-${tone}`}>{value}</span> : value;
}
export function PluginViewRenderer({view,workspaceTitle,onEvent,busy=false,hideEvaluationWrites=false, readOnly=false, evaluation=false}:{view:PluginViewDescription;workspaceTitle?:string;onEvent:ControlEvent;busy?:boolean;hideEvaluationWrites?:boolean;readOnly?:boolean;evaluation?:boolean}) {
  const render=(node:PluginViewNode,index:number):ReactNode=>{
    switch(node.type){
      case 'text': return <p key={index}>{node.text}</p>;
      case 'datetime': return <p key={index}>{node.label} <time dateTime={new Date(node.epochMs).toISOString()}>{localDateTime.format(node.epochMs)}</time></p>;
      case 'heading': {const Tag=node.level===2?'h2':'h3';return <Tag key={index}>{node.text}</Tag>;}
      case 'button': if ((hideEvaluationWrites && (node.id==='submit' || node.id==='retry')) || (readOnly && node.id==='stage')) return null; return <button key={index} type="button" className={`wh-btn ${node.appearance==='primary'?'wh-primary':'wh-outline'}${node.fullWidth?' wh-plugin-button-wide':''}`} disabled={busy||node.disabled} onClick={()=>onEvent(node.id,node.action)}>{node.label}</button>;
      case 'field': {
        if (evaluation&&node.id==='pjfs') return null;
        const disabled=busy||node.disabled;
        const change=(value:string)=>onEvent(node.id,'change',value);
        return <label key={index} className="wh-plugin-field">{node.label}{node.description&&<span className="wh-plugin-field-description">{node.description}</span>}{node.inputType==='datetime-local'?
          <input type="datetime-local" step={1} value={node.value} disabled={disabled} onChange={event=>{
            const input=event.currentTarget;
            const local=input.value;
            const date=new Date(local);
            const epochMs=date.getTime();
            const wallClockMs=epochMs-date.getTimezoneOffset()*60_000;
            onEvent(node.id,'change',{local,epochMs:wallClockMs===input.valueAsNumber?epochMs:null});
          }}/>:node.multiline?
          <textarea value={node.value} placeholder={node.placeholder} disabled={disabled} onChange={event=>change(event.currentTarget.value)}/>:
          <input value={node.value} placeholder={node.placeholder} disabled={disabled} onChange={event=>change(event.currentTarget.value)}/>}
        </label>;
      }
      case 'panels': return <div key={index} className="wh-plugin-panels" data-columns={node.panels.length}>
        {node.panels.map(({title,count,items},i)=><section key={i} className="wh-plugin-panel" aria-label={title}>
          <h3>{title}{count!==undefined&&<span className="wh-plugin-panel-count">{count}</span>}</h3>
          {items.map(render)}
        </section>)}
      </div>;
      case 'sortable-list': return <SortableList key={node.id} node={node} onEvent={onEvent} disabled={busy||node.disabled===true}/>;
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
      case 'notice': return <div key={index} className={`wh-plugin-view-notice is-${node.tone}`} role={node.tone==='error'?'alert':'status'}>{evaluation&&node.tone==='error'?evaluationNoticeText(node.text):node.text}</div>;
    }
  };
  return <section className={view.nodes.some(node=>node.type==='table'||node.type==='panels')?'wh-plugin-view wh-plugin-view-wide':'wh-plugin-view'} aria-label={view.title}>{view.showTitle!==false&&view.title.trim()!==workspaceTitle?.trim()&&<h1>{view.title}</h1>}{view.nodes.map(render)}</section>;
}

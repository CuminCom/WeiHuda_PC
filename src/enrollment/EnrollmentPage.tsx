import {useEffect,useId,useRef,useState,type FormEvent,type PointerEvent} from 'react';
import {Icon} from '../ui/Icon';
import {buildTiming,moveSection,parseSectionIds} from './plan';
import {simulate,type CatalogSection,type Simulation,type Target} from './simulate';
import {LiveAcceptance,enrollmentLivePreview} from './LiveAcceptance';
import './enrollment.css';

declare const __ENROLLMENT_PREVIEW__:boolean;
declare const __ENROLLMENT_CATALOG__: {term:string; sections:CatalogSection[]} | null;
export const enrollmentPreview = __ENROLLMENT_PREVIEW__;
const catalog=new Map(__ENROLLMENT_CATALOG__?.sections.map(section=>[section.id,section]));
const term=__ENROLLMENT_CATALOG__?.term||'';
const stamp=(time:number)=>new Date(time).toLocaleString('zh-CN',{hour12:false});
function localInput(time:number) {
  const date=new Date(time);
  return new Date(time-date.getTimezoneOffset()*60_000).toISOString().slice(0,19);
}
type Plan={start:number;targets:Target[]};
type ListedTarget=Target & {note:string};
type Run={kind:'idle'|'waiting'|'checked'|'cancelled'} | {kind:'done'; result:Simulation};

const stateTitle:Record<Run['kind'],string>={
  idle:'尚未设置',waiting:'已确认，等待开始',checked:'已核对本地清单，等待开始',
  cancelled:'演练已取消',done:'演练结束'
};

function CourseNote({id,note,onChange}:{id:string;note:string;onChange:(note:string)=>void}) {
  const [open,setOpen]=useState(false);
  const inputId=useId();
  const button=useRef<HTMLButtonElement>(null);
  return <div className="enroll-note">
    <button type="button" ref={button} className="enroll-note-button" data-has-note={!!note}
      aria-label={id+' 备注'} title={open?'收起备注':note?'编辑备注':'添加备注'} aria-expanded={open}
      aria-controls={open?inputId:undefined} onClick={()=>setOpen(value=>!value)}>
      <Icon name="pencil" size={15}/>
    </button>
    {open&&<input id={inputId} type="text" aria-label={id+' 备注内容'} placeholder="填写备注（最多 25 字）"
      value={note} maxLength={25} autoFocus onChange={event=>onChange(event.currentTarget.value)}
      onKeyDown={event=>{
        if(event.nativeEvent.isComposing || event.key!=='Escape')return;
        setOpen(false);
        button.current?.focus();
      }}/>}
  </div>;
}

export function EnrollmentPage({visible}:{visible:boolean}) {
  const [targets,setTargets]=useState<ListedTarget[]>([]);
  const [input,setInput]=useState('');
  const [start,setStart]=useState(()=>localInput(Date.now()+60_000));
  const [status,setStatus]=useState<Run>({kind:'idle'});
  const [armed,setArmed]=useState<Plan|null>(null);
  const [pending,setPending]=useState<Plan|null>(null);
  const [now,setNow]=useState(Date.now);
  const [notice,setNotice]=useState('');
  const dialog=useRef<HTMLDialogElement>(null);
  const list=useRef<HTMLOListElement>(null);
  const drag=useRef<{pointer:number;from:number;x:number;y:number;moving:boolean}|null>(null);
  const [dragView,setDragView]=useState<{from:number;to:number|null}|null>(null);
  const [liveLocked,setLiveLocked]=useState(false);
  const locked=!!armed || !!pending || liveLocked;

  useEffect(()=>{
    if (pending && !dialog.current?.open) dialog.current?.showModal();
  },[pending]);

  useEffect(()=>{
    if (!armed) return;
    let finished=false;
    const consume=()=>{
      if(finished) return;
      const time=Date.now();
      setNow(time);
      if (time>=armed.start) {
        finished=true;
        const result=simulate(armed.targets,catalog,[],0,null);
        setArmed(null);
        setStatus({kind:'done',result});
      } else if (time>=armed.start-60_000) {
        setStatus(old=>old.kind==='checked'?old:{kind:'checked'});
      }
    };
    consume();
    const timer=window.setInterval(consume,250);
    return ()=>window.clearInterval(timer);
  },[armed]);

  function add(event:FormEvent) {
    event.preventDefault();
    try {
      const proposed=parseSectionIds(input);
      if (!proposed.length) throw Error('请输入至少一个通知单编号。');
      const known=new Set(targets.map(row=>row.id));
      const added=proposed.filter(id=>!known.has(id));
      if (targets.length+added.length>80) throw Error('一份清单最多包含 80 个教学班。');
      setTargets(previous=>[...previous,...added.map(id=>({id,remaining:1,note:''}))]);
      setInput('');
      setStatus({kind:'idle'});
      setNotice(added.length?'已添加 '+added.length+' 个教学班。':'这些教学班已在清单中。');
    }catch(error){setNotice(error instanceof Error?error.message:'编号格式不正确。')}
  }
  function reorder(from:number,to:number){
    if(locked) return;
    setTargets(rows=>{
      const order=moveSection(rows.map(row=>row.id),from,to);
      const positions=new Map(rows.map(row=>[row.id,row]));
      return order.map(id=>positions.get(id)!);
    });
    setStatus({kind:'idle'});
  }
  function findDropRow(event:PointerEvent<HTMLButtonElement>) {
    const row=document.elementFromPoint(event.clientX,event.clientY)
      ?.closest<HTMLLIElement>('[data-enroll-index]');
    if (!row || row.parentElement!==list.current) return null;
    return Number(row.dataset.enrollIndex);
  }
  function startDrag(event:PointerEvent<HTMLButtonElement>,from:number) {
    if (locked||event.button!==0||!event.isPrimary) return;
    drag.current={pointer:event.pointerId,from,x:event.clientX,y:event.clientY,moving:false};
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDrag(event:PointerEvent<HTMLButtonElement>) {
    const item=drag.current;
    if (!item||item.pointer!==event.pointerId) return;
    if (!item.moving&&Math.hypot(event.clientX-item.x,event.clientY-item.y)<4) return;
    item.moving=true;
    const to=findDropRow(event);
    setDragView(old=>old?.from===item.from&&old.to===to?old:{from:item.from,to});
  }
  function endDrag(event:PointerEvent<HTMLButtonElement>,commit:boolean) {
    const item=drag.current;
    if (!item||item.pointer!==event.pointerId) return;
    drag.current=null;
    setDragView(null);
    const to=commit&&item.moving?findDropRow(event):null;
    if(to!==null&&to!==item.from) reorder(item.from,to);
  }

  function review(event:FormEvent){
    event.preventDefault();
    try {
      if(locked) return;
      if(!targets.length) throw Error('请先添加通知单编号。');
      const timing=buildTiming(start,Date.now());
      setPending({...timing,targets:targets.map(({id,remaining})=>({id,remaining}))});
      setNotice('');
    }catch(error){setNotice(error instanceof Error?error.message:'请核对计划。')}
  }
  function confirm(){
    if(!pending) return;
    dialog.current?.close();
    setPending(null);
    if(Date.now()>=pending.start){setNotice('开放时间已过，请重新设置。');return}
    setNow(Date.now());
    setStatus({kind:'waiting'});
    setArmed(pending);
  }
  function cancelReview(){
    dialog.current?.close();
    setPending(null);
  }
  const inFlight=armed && Math.max(0,Math.ceil((armed.start-now)/1000));
  const resultRows=status.kind==='done' ? new Map(status.result.results.map(row=>[row.id,row])) : null;

  return <section className="enroll" hidden={!visible} aria-label="选课助手工作区">
    <div className="enroll-status">
      <div><p className="enroll-kicker">当前状态 · 离线演练</p><h2>{stateTitle[status.kind]}</h2>
      <p>{armed?'还有 '+inFlight+' 秒 · '+stamp(armed.start):status.kind==='done'
        ?'模拟选中 '+status.result.results.filter(row=>row.selected).length+' 个教学班':enrollmentLivePreview?'联机验收在下方单独启动。':'学校选课中心尚未接入。'}</p></div>
      {armed&&<button type="button" className="enroll-button" onClick={()=>{setArmed(null);setStatus({kind:'cancelled'})}}>取消计划并调整</button>}
    </div>
    <div className="enroll-grid">
      <section className="enroll-card">
        <h3>优先列表 <span>{targets.length}</span></h3>
        <form className="enroll-add" onSubmit={add}>
          <label htmlFor="enroll-codes">完整教学班编号</label>
          <p className="enroll-muted">填写选课页面「通知单编号」一列的完整编号。比如 TB001WY24Ⅱ 是课程编号，TB001WY24Ⅱ-576 对应该课程的一个教学班。</p>
          <textarea id="enroll-codes" rows={2} placeholder="例如 TB001WY24Ⅱ-576，每行一个，也可用逗号分隔" value={input} disabled={locked} onChange={event=>setInput(event.target.value)} />
          <button type="submit" className="enroll-button enroll-primary" disabled={locked}>添加教学班</button>
        </form>
        <output role="status">{notice}</output>
        {!!targets.length&&<p className="enroll-muted enroll-sort-help">{armed
          ?'已锁定确认时的顺序。要调整优先级，请先取消计划。'
          :'按住课程左侧的拖动手柄调整顺序，也可点右侧箭头。'}</p>}
        <ol className="enroll-targets" ref={list}>
          {targets.map(({id,note},idx)=>{
            const result=resultRows?.get(id);
            return <li key={id} data-enroll-index={idx}
              className={dragView?.from===idx?'enroll-moving':dragView?.to===idx?'enroll-drop':''}>
              <div className="enroll-row-start">
                <button type="button" className="enroll-grip" title="按住拖动" aria-label={id+' 拖动排序'}
                  disabled={locked||targets.length<2} onPointerDown={event=>startDrag(event,idx)} onPointerMove={moveDrag}
                  onPointerUp={event=>endDrag(event,true)} onPointerCancel={event=>endDrag(event,false)}
                  onLostPointerCapture={event=>endDrag(event,false)}>⠿</button>
                <span className="enroll-rank">{String(idx+1).padStart(2,'0')}</span>
              </div>
              <div>
                <strong className="enroll-course-id">{id}</strong>
                <CourseNote id={id} note={note}
                  onChange={value=>setTargets(rows=>rows.map(row=>row.id===id?{...row,note:value}:row))}/>
                {result&&<small className={result.selected?'enroll-ok':'enroll-skip'}>{result.status}</small>}
              </div>
              <div className="enroll-actions">
                <button type="button" className="enroll-button" aria-label={id+' 上移'} disabled={locked||idx===0} onClick={()=>reorder(idx,idx-1)}>↑</button>
                <button type="button" className="enroll-button" aria-label={id+' 下移'} disabled={locked||idx===targets.length-1} onClick={()=>reorder(idx,idx+1)}>↓</button>
                <button type="button" className="enroll-button" aria-label={'移除 '+id} disabled={locked} onClick={()=>{setTargets(rows=>rows.filter(row=>row.id!==id));setStatus({kind:'idle'})}}>移除</button>
              </div>
            </li>;
          })}
        </ol>
        {!targets.length&&<p className="enroll-muted">输入带班次后缀的编号。重复教学班自动去除，同课不同班次可以保留。</p>}
      </section>
      <form className="enroll-card enroll-settings" onSubmit={review}>
        <h3>执行设置</h3>
        <p>使用本机时间。请保持微湖大打开，关闭或切换账号会取消本次计划。</p>
        <fieldset disabled={locked}>
          <label>选课系统开放时间<input type="datetime-local" value={start} onChange={event=>setStart(event.target.value)} step="1" required /></label>
          <button type="submit" className="enroll-button enroll-primary" disabled={!targets.length}>核对并确认计划</button>
        </fieldset>
        <p className="enroll-muted">本地目录 {term}。演练按空课表运行，不读取学校实时余量或学分。</p>
      </form>
    </div>
    {enrollmentLivePreview&&<LiveAcceptance id={targets[0]?.id} opening={start} locked={locked} onLock={setLiveLocked}/>}
    <dialog className="enroll-review" ref={dialog} onCancel={()=>setPending(null)}>
      {pending&&<><h3>确认整份演练计划</h3><p>开放时间 {stamp(pending.start)}</p>
      <p>按以下顺序演练。</p>
      <ol>{pending.targets.map(row=><li key={row.id}><b>{row.id}</b></li>)}</ol>
      <div className="enroll-actions"><button type="button" className="enroll-button" onClick={cancelReview}>返回修改</button>
      <button type="button" className="enroll-button enroll-primary" onClick={confirm}>确认整份计划</button></div></>}
    </dialog>
  </section>;
}

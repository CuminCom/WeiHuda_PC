import {Channel,invoke} from '@tauri-apps/api/core';
import {useEffect,useRef,useState} from 'react';
import {buildTiming} from './plan';

declare const __ENROLLMENT_LIVE_PREVIEW__:boolean;
export const enrollmentLivePreview = typeof __ENROLLMENT_LIVE_PREVIEW__ !== 'undefined' && __ENROLLMENT_LIVE_PREVIEW__;

type Phase='waiting'|'ready'|'dispatching'|'done'|'blocked';
type Outcome='credit-limit'|'success'|'rejected'|'unknown';
type LiveEvent={phase:Phase;kind?:Outcome;code?:string;creditLimit?:number;httpStatus?:number};
type Job={id:string;startMs:number};
type Options={id?:string;opening:string;locked:boolean;onLock:(next:boolean)=>void};

const outcomes:Record<Outcome,string>={
  'credit-limit':'学校返回学分超限',
  success:'学校确认选课成功',
  rejected:'学校拒绝本次选课',
  unknown:'提交结果待核对'
};
const stopped:Record<string,string>={
  cancelled:'验收已取消',
  login:'未能自动登录选课中心',
  'login-required':'未能自动登录选课中心',
  account:'无法确认选课账号',
  'not-found':'未找到与确认计划一致的教学班',
  'target-not-found':'未找到与确认计划一致的教学班',
  network:'选课中心连接失败',
  expired:'已错过开放时间',
  'school-redirect-unsafe':'教务跳转到了未允许的地址，验收已停止',
  'school-login-incomplete':'学校回到了认证入口或校外访问网关，自动登录未完成',
  'school-account-unverified':'已到达教务页面，尚未在选课中心核对本人身份',
  'school-not-ready':'开放时间到达时，选课中心尚未就绪',
  'school-entry-not-found':'未找到学校选课入口，未提交',
  'school-entry-link-unmatched':'已打开学校入口选择页，但未能确认「进入选课」链接，未提交',
  'school-round-ambiguous':'无法唯一确定开放轮次，未提交',
  'school-round-unverified':'学校轮次信息无法核对，未提交',
  'school-round-not-open':'学校没有明确开放的轮次，未提交',
  'authorization-invalid':'统一认证票据未通过校验',
  'school-unreachable':'教务入口连接失败，请检查校园网或学校 VPN',
  'school-session-prime-failed':'教务入口未能建立浏览器会话，这次没有向教务发送票据',
  'school-callback-500':'教务登录回调返回 HTTP 500，自动登录未完成',
  'school-callback-error-page':'教务登录回调返回错误页面，自动登录未完成',
  'target-click-failed':'未能点击目标教学班的「选课」按钮，未发出选课请求',
  'target-click-obstructed':'学校页面有其他元素挡住「选课」按钮，未发出选课请求',
  'target-click-interrupted':'本次验收已停止，未发出选课请求',
  'school-confirmation-ambiguous':'学校确认弹窗无法唯一识别，未发出选课请求',
  'school-confirmation-not-found':'未出现预期的学校确认弹窗，未发出选课请求',
  'school-confirmation-no-request':'学校确认步骤后未发出选课请求',
  'permit-unavailable':'计划失效或账号已切换，未提交'
};
const localTime=(ms:number)=>new Date(ms).toLocaleString('zh-CN',{hour12:false});

function progressText(event:LiveEvent,probe:boolean):string {
  if(event.phase==='waiting') {
    if(event.code==='scheduled')return '已预约，等待开放前自动登录';
    if(event.code==='cas-request')return '正在向学校统一认证申请选课票据';
    if(event.code==='school-session-prime')return '正在访问教务主页，建立浏览器会话';
    if(event.code==='school-home')return '已到教务主页，正在识别当前选课轮次';
    if(event.code==='finding-target')return '正在查找第一门课的教学班';
    return '正在打开学校选课中心';
  }
  if(event.phase==='ready')return probe?'已核对学校账户，自动登录成功'
    :event.code==='target-verified'?'已定位第一门教学班，等待开放时间':'已核对学校账户，自动登录成功';
  if(event.phase==='dispatching')return event.code==='sent-to-school'
    ?'正在等待学校选课回执':'正在处理学校的选课确认';
  if(event.phase==='done'&&event.code==='school-full')return '学校返回人数已满';
  if(event.phase==='done'&&event.kind==='credit-limit'&&Number.isFinite(event.creditLimit)) {
    return `学校返回学分超限（上限 ${event.creditLimit} 学分）`;
  }
  if(event.phase==='done'&&event.code==='submission-http-error') {
    return `学校提交接口返回 HTTP ${event.httpStatus??'错误'}，结果未确认`;
  }
  if(event.phase==='done'&&['submission-network-error','submission-no-response'].includes(event.code??'')) {
    return '选课请求已尝试发送，未收到学校回执';
  }
  if(event.phase==='done'&&event.code==='response-unknown')return '收到学校回执，暂无法识别业务结果';
  if(event.phase==='done')return outcomes[event.kind??'unknown']??outcomes.unknown;
  return event.code&&Object.hasOwn(stopped,event.code)?stopped[event.code]:'验收未完成';
}

export function LiveAcceptance({id,opening,locked,onLock}:Options) {
  const [review,setReview]=useState<Job|null>(null);
  const [active,setActive]=useState<Job|null>(null);
  const [last,setLast]=useState<Job|null>(null);
  const [event,setEvent]=useState<LiveEvent|null>(null);
  const [message,setMessage]=useState('');
  const [cancelling,setCancelling]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  const inFlight=useRef(false);
  const alive=useRef(true);
  const launch=useRef(0);

  useEffect(()=>{
    alive.current=true;
    return ()=>{
      alive.current=false;
      launch.current++;
      if(inFlight.current)void invoke('enrollment_live_cancel').catch(()=>{});
    };
  },[]);
  useEffect(()=>{
    if(review && !dialog.current?.open)dialog.current?.showModal();
  },[review]);

  function closeReview() {
    dialog.current?.close();
    setReview(null);
    onLock(false);
  }

  async function run(job:Job) {
    if(inFlight.current)return;
    const token=++launch.current;
    const isCurrent=()=>alive.current&&token===launch.current;
    inFlight.current=true;
    onLock(true);
    setReview(null);
    setActive(job);
    setLast(job);
    setMessage('');
    setCancelling(false);
    setEvent({phase:'waiting'});
    let latest:LiveEvent={phase:'waiting'};
    const progress=new Channel<LiveEvent>();
    progress.onmessage=next=>{
      if(!isCurrent())return;
      latest=next;
      setEvent(next);
    };
    try {
      await invoke('enrollment_live_start',{id:job.id,startMs:job.startMs,progress});
      if(isCurrent()&&latest.phase!=='done'&&latest.phase!=='blocked'&&!(latest.phase==='ready'&&!job.id)){
        if(latest.phase==='dispatching')setEvent({phase:'done',kind:'unknown'});
        else setEvent({phase:'blocked'});
      }
    }catch(error) {
      if(!isCurrent())return;
      if(latest.phase==='dispatching')setEvent({phase:'done',kind:'unknown'});
      else if(latest.phase!=='done'&&latest.phase!=='blocked'){
        setEvent({phase:'blocked'});
        if(typeof error==='string')setMessage(error);
      }
    }finally {
      if(isCurrent()){
        inFlight.current=false;
        setActive(null);
        setCancelling(false);
        onLock(false);
      }
    }
  }

  function prepare() {
    if(locked||inFlight.current||!id)return;
    try {
      const timing=buildTiming(opening,Date.now());
      setMessage('');
      setReview({id,startMs:timing.start});
      onLock(true);
    }catch(error){setMessage(error instanceof Error?error.message:'请核对计划开放时间。')}
  }
  function confirm() {
    if(!review)return;
    if(Date.now()>=review.startMs){
      closeReview();
      setMessage('开放时间已过，请重新设置。');
      return;
    }
    dialog.current?.close();
    void run(review);
  }
  async function cancel() {
    if(!active||cancelling)return;
    setCancelling(true);
    try {await invoke('enrollment_live_cancel');}
    catch {setMessage('未能确认取消。请保持客户端打开，并核对学校回执。');setCancelling(false);}
  }

  const isProbe=(active??last)?.id==='';
  return <section className="enroll-card enroll-settings" aria-label="学校联机验收" style={{marginTop:14}}>
    <h3>学校联机验收</h3>
    <p>保持微湖大打开。客户端在后台进入学校选课中心，并在这里显示进度和回执。一次验收只提交列表里的第一门。</p>
    <div className="enroll-actions" style={{marginTop:10}}>
      <button type="button" className="enroll-button" disabled={locked||!!active} onClick={()=>void run({id:'',startMs:0})}>验证自动登录（不提交）</button>
      <button type="button" className="enroll-button enroll-primary" disabled={locked||!!active||!id} onClick={prepare}>确认单次联机验收</button>
      {active&&event?.code!=='sent-to-school'&&<button type="button" className="enroll-button" disabled={cancelling} onClick={()=>void cancel()}>{cancelling?'正在取消…':'取消联机验收'}</button>}
    </div>
    <output role="status" aria-live="polite">
      {event&&progressText(event,isProbe)}
      {active?.id&&event?.phase==='waiting'&&event.code==='scheduled'&&<small> · {localTime(active.startMs)}</small>}
      {last?.id&&(event?.phase==='done'||event?.phase==='blocked')&&<small> · 目标 {last.id}，其余教学班未尝试</small>}
      {message&&<div>{message}</div>}
    </output>
    <dialog className="enroll-review" ref={dialog} onCancel={closeReview}>
      {review&&<>
        <h3>确认向学校提交一次</h3>
        <p><strong>{review.id}</strong></p>
        <p>开放时间 {localTime(review.startMs)}</p>
        <p>这会真实提交第一门课。如果学校接受，课表会改变。无论结果如何，第二门及之后的课程都不会提交。</p>
        <div className="enroll-actions">
          <button type="button" className="enroll-button" onClick={closeReview}>返回修改</button>
          <button type="button" className="enroll-button enroll-primary" onClick={confirm}>确认真实提交第一门</button>
        </div>
      </>}
    </dialog>
  </section>;
}

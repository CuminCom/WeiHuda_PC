import {useEffect, useId, useMemo, useRef, useState} from 'react';
import {catalog, type Op} from './catalog';
import {filterRows, isRow, label, text, type Result, type Row} from './presentation';

export type Action = {label:string; run:()=>void};
type ActionForRow = (r:Row)=>Action | undefined;
function Facts({op,row}:{op:Op;row:Row}) {
  return <dl className="sv-facts">{Object.entries(row).map(([k,v])=><div key={k}><dt>{label(op,k)}</dt><dd>{Array.isArray(v) && v.length>0 && v.every(isRow)
    ? <ul>{v.map((child,i)=><li key={i}>{text(op,k,child)}</li>)}</ul> : text(op,k,v)}</dd></div>)}</dl>;
}
function Drawer({op,row,close,action}:{op:Op;row:Row;close:()=>void;action?:Action}) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(()=>{const el=ref.current!;const opener=document.activeElement;el.showModal();return ()=>{if(el.open) el.close();if(opener instanceof HTMLElement && opener.isConnected) opener.focus();};},[]);
  return <dialog ref={ref} className="sv-drawer" aria-labelledby={id} onCancel={e=>{e.preventDefault();close();}}>
    <header><span className="sv-overline">记录详情</span><button type="button" className="sv-btn" onClick={close} autoFocus>关闭</button></header>
    <h3 id={id}>{text(op,catalog[op].columns[0], row[catalog[op].columns[0]])}</h3>
    <p>{catalog[op].title} · {catalog[op].source}</p><Facts op={op} row={row}/>
    {op==='grades' && !action && <p>教务系统未提供此记录的成绩构成标识。</p>}
    {action && <button className="sv-btn sv-primary" onClick={()=>{close();action.run();}}>{action.label}</button>}
  </dialog>;
}
export function Results({op,data,actionFor}:{op:Op;data:Result;actionFor:ActionForRow}) {
  const [needle,setNeedle]=useState(''), [page,setPage]=useState(0), [selected,select]=useState<Row | null>(null);
  const rows = useMemo(()=>filterRows(op,data.rows,needle),[op,data,needle]);
  const pageSize=25, pages=Math.ceil(rows.length/pageSize);
  const cols = catalog[op].columns;
  return <section className="sv-results" aria-label={`${catalog[op].title}查询结果`}>
    {data.historySource && <p>流水来源：{data.historySource} · 按所选月份和交易类型汇总，单位为元。记录中的余额是交易时快照，不是当前余额。</p>}
    {(op==='net_portal_usage'||op==='email_portal_unread') && data.empty && <div className="sv-state" role="status"><strong>门户未提供此项数据</strong><p>{data.empty}</p></div>}
    {op==='net_portal_usage' && data.summary && <p>来源：学校个人门户。此项未标明统计周期，也不提供上传、下载、套餐余量或账单。</p>}
    {op==='email_portal_unread' && data.summary && <p>来源：学校个人门户的未读邮件数据项；未单独登录邮箱，不代表对投递状态的独立核验。</p>}
    {data.balanceSource && <p>余额来源：{data.balanceSource} · 单位：元</p>}
    {data.summary && <dl className="sv-metrics">{Object.entries(data.summary).map(([k,v])=><div key={k}><dt>{op==='gym_grade'&&k==='score'?'总分':op==='gym_grade'&&k==='grade'?'总体等级':label(op,k)}</dt><dd>{text(op,k,v)}</dd></div>)}</dl>}
    {op==='email_unread' && (data.summary
      ? <p>这是学校门户报告的未读数，本应用未登录邮箱独立核对。请以邮箱内显示的数量为准。</p>
      : <div className="sv-state" role="status"><strong>未返回数量</strong><p>学校门户未提供未读数，无法判断是否有未读邮件。即使邮箱中已有未读邮件，本页也不能据此确认数量或投递状态。<a href="https://mail.hnu.edu.cn/" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">打开学校邮箱</a> · <a href="https://its.hnu.edu.cn/fwzn/xsfwlink/hdyx.htm" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">查看学校邮箱登录说明</a>。</p></div>)}
    {op!=='email_unread' && !data.summaryOnly && <><div className="sv-result-head"><h3>查询结果</h3><span role="status">{needle?`${rows.length} 条匹配 / 共 ${data.rows.length} 条`:`${data.rows.length} 条记录`}</span>
      {data.rows.length>0 && <label className="sv-filter"><span>筛选</span><input type="search" value={needle} onChange={e=>{setNeedle(e.target.value);setPage(0);}} placeholder="输入关键词" autoComplete="off"/></label>}</div>
      {!rows.length ? <div className="sv-state" role="status"><strong>{data.rows.length?'没有匹配的记录':data.empty?'未返回数量':'暂无记录'}</strong><p>{data.rows.length?'可更换关键词或清除筛选。':data.empty || '学校系统在本次查询条件下没有返回记录。'}</p>{data.rows.length>0 && <button className="sv-btn" onClick={()=>{setNeedle('');setPage(0);}}>清除筛选</button>}</div>
      : <><div className="sv-tablewrap" role="region" aria-label={`${catalog[op].title}表格，可水平滚动`} tabIndex={0}><table><caption className="sv-sr">{catalog[op].title}</caption><thead><tr>{cols.map(k=><th key={k} scope="col">{label(op,k)}</th>)}<th scope="col">操作</th></tr></thead><tbody>
        {rows.slice(page*pageSize,(page+1)*pageSize).map((r,i)=>{const a=actionFor(r); return <tr key={i}>{cols.map(k=><td key={k}>{text(op,k,r[k])}</td>)}<td><div className="sv-actions"><button className="sv-link" type="button" onClick={()=>select(r)} aria-label={`详情：${text(op,cols[0],r[cols[0]])}`}>详情</button>{a && <button className="sv-link" type="button" onClick={a.run}>{a.label}</button>}</div></td></tr>;})}
      </tbody></table></div>{pages>1 && <div className="sv-pages"><button type="button" className="sv-btn" disabled={page===0} onClick={()=>setPage(page-1)}>上一页</button><span>第 {page+1} / {pages} 页</span><button type="button" className="sv-btn" disabled={page+1===pages} onClick={()=>setPage(page+1)}>下一页</button></div>}</>}
    </>}
    {selected && <Drawer op={op} row={selected} action={actionFor(selected)} close={()=>select(null)}/>}
  </section>;
}


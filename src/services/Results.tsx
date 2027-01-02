import {useEffect, useId, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {catalog, isGymQuery, type Op} from './catalog';
import {FitnessProgress} from './FitnessProgress';
import {filterRows, isRow, isTrafficSortKey, label, sortTrafficRows, text, type Result, type Row, type SortDirection, type TrafficSortKey} from './presentation';

export type Action = {label:string; run:()=>void};
type ActionForRow = (r:Row)=>Action | undefined;
function Facts({op,row}:{op:Op;row:Row}) {
  return <dl className="sv-facts">{Object.entries(row).map(([k,v])=><div key={k}><dt>{label(op,k)}</dt><dd>{Array.isArray(v) && v.length>0 && v.every(isRow)
    ? <ul>{v.map((child,i)=><li key={i}>{text(op,k,child)}</li>)}</ul> : text(op,k,v)}</dd></div>)}</dl>;
}
function Metrics({op,entries}:{op:Op;entries:[string,unknown][]}) {
  return <dl className="sv-metrics">{entries.map(([k,v])=><div key={k}><dt>{op==='gym_grade'&&k==='score'?'总分':op==='gym_grade'&&k==='grade'?'总体等级':label(op,k)}</dt><dd>{text(op,k,v)}</dd></div>)}</dl>;
}
function PackageMetrics({summary}:{summary:Row}) {
  const entries=Object.entries(summary);
  return <>
    <Metrics op="net_usage" entries={entries.filter(([key])=>!key.includes('_package_'))}/>
    {([['base_package_','免费流量'],['extend_package_','超额流量']] as const).map(([prefix,title])=>{
      const metrics=entries.filter(([key])=>key.startsWith(prefix));
      return metrics.length>0 && <section key={prefix} aria-label={title}>
        <h3>{title}</h3><Metrics op="net_usage" entries={metrics}/>
      </section>;
    })}
  </>;
}
function Drawer({op,row,close,action}:{op:Op;row:Row;close:()=>void;action?:Action}) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(()=>{const el=ref.current!;const opener=document.activeElement;el.showModal();return ()=>{if(el.open) el.close();if(opener instanceof HTMLElement && opener.isConnected) opener.focus();};},[]);
  return <dialog ref={ref} className="sv-drawer" aria-labelledby={id} onCancel={e=>{e.preventDefault();close();}}>
    <header><span className="sv-overline">记录详情</span><button type="button" className="sv-btn" onClick={close} autoFocus>关闭</button></header>
    <h3 id={id}>{text(op,catalog[op].columns[0], row[catalog[op].columns[0]])}</h3>
    <p>{catalog[op].title} · {catalog[op].source}</p><Facts op={op} row={row}/>
    {op==='grades' && !action && <p>该课程暂无成绩构成。</p>}
    {action && <button className="sv-btn sv-primary" onClick={()=>{close();action.run();}}>{action.label}</button>}
  </dialog>;
}
type RowFocus = {button: HTMLButtonElement; index: number};
export function Results({op,data,actionFor,active=true}:{op:Op;data:Result;actionFor:ActionForRow;active?:boolean}) {
  const [needle,setNeedle]=useState(''), [page,setPage]=useState(0), [selected,select]=useState<{row:Row; opener:RowFocus} | null>(null);
  const [sorting, setSorting] = useState<{key: TrafficSortKey; direction: SortDirection} | null>(null);
  const rows = useMemo(() => {
    const matched = filterRows(op, data.rows, needle);
    return sorting ? sortTrafficRows(matched, sorting.key, sorting.direction) : matched;
  }, [op, data.rows, needle, sorting]);
  const sortableTraffic = op === 'net_month_detail' || op === 'net_day_detail';
  const pageSize=25, pages=Math.ceil(rows.length/pageSize);
  const pageIndex=Math.min(page,Math.max(0,pages-1));
  if(pageIndex!==page) setPage(pageIndex);
  const table=useRef<HTMLTableElement>(null), filter=useRef<HTMLInputElement>(null), heading=useRef<HTMLHeadingElement>(null);
  const focusedRow=useRef<RowFocus>(null), detailOpener=useRef<RowFocus>(null), wasActive=useRef(active);
  useLayoutEffect(()=>{
    const returned=active && !wasActive.current;
    wasActive.current=active;
    if(!active || op!=='grades') return;
    const focused=focusedRow.current;
    const opener=returned ? detailOpener.current : focused && !focused.button.isConnected && document.activeElement===document.body ? focused : null;
    if(!opener) return;
    detailOpener.current=null;
    if(opener.button.isConnected) opener.button.focus();
    else {
      const visible=table.current?.tBodies[0]?.rows;
      const nearby=visible?.item(Math.min(opener.index,visible.length-1))?.querySelector('button');
      (nearby ?? filter.current ?? heading.current)?.focus();
    }
  },[active,data.rows,op]);
  function runAction(action:Action, opener:RowFocus) {
    if(op==='grades') detailOpener.current=opener;
    action.run();
  }
  const selectedAction=selected && actionFor(selected.row);
  const cols = catalog[op].columns;
  const empty = data.empty ?? (op==='gym_grade'?'该学年无成绩记录':op==='gym_appointments'?'暂无体测预约记录':'本次查询没有记录');
  return <section className="sv-results" hidden={!active} aria-label={`${catalog[op].title}查询结果`}>
    {data.historySource && <p>{data.historySource} · 金额单位：元 · 余额为交易时余额</p>}
    {(op==='net_portal_usage'||op==='email_portal_unread') && data.empty && <div className="sv-state" role="status"><strong>{data.empty}</strong></div>}
    {op==='net_portal_usage' && data.summary && <p>门户未注明统计周期；套餐与账单来自校园网流量平台。</p>}
    {data.transport === 'http' && <p>通过明文 HTTP 读取。</p>}
    {isGymQuery(op) && data.transport === 'https' && <p>通过 HTTPS 读取。</p>}
    {data.gymEyeUnavailable && <p>视力明细暂不可用。</p>}
    {data.balanceSource && <p>余额来源：{data.balanceSource} · 单位：元</p>}
    {data.summary && (op==='net_usage' ? <PackageMetrics summary={data.summary}/> : <Metrics op={op} entries={Object.entries(data.summary)}/>)}
    {op==='gym_grade' && data.fitnessProgress && <FitnessProgress data={data.fitnessProgress}/>}
    {!data.summaryOnly && <><div className="sv-result-head"><h3 ref={heading} tabIndex={-1}>查询结果</h3><span role="status">{needle?`${rows.length} 条匹配 / 共 ${data.rows.length} 条`:`${data.rows.length} 条记录`}</span>
      {data.rows.length>0 && <label className="sv-filter"><span>筛选</span><input ref={filter} type="search" value={needle} onChange={e=>{setNeedle(e.target.value);setPage(0);}} placeholder="输入关键词" autoComplete="off"/></label>}</div>
       {!rows.length ? <div className="sv-state" role="status"><strong>{data.rows.length?'没有匹配的记录':empty}</strong>{data.rows.length>0 && <button className="sv-btn" onClick={()=>{setNeedle('');setPage(0);}}>清除筛选</button>}</div>
      : <>
        <div className="sv-tablewrap" role="region" aria-label={`${catalog[op].title}表格，可水平滚动`} tabIndex={0}>
          <table ref={table}>
            <caption className="sv-sr">{catalog[op].title}</caption>
            <thead><tr>{cols.map(column => {
              const heading = label(op, column);
              if (!sortableTraffic || !isTrafficSortKey(column)) return <th key={column} scope="col">{heading}</th>;
              const direction = sorting?.key === column ? sorting.direction : undefined;
              return <th key={column} scope="col" aria-sort={direction}>
                <button type="button" className="sv-sort" aria-label={`按${heading}排序`}
                  title={`按${heading}${direction === 'descending' ? '升序' : '降序'}排列`}
                  onClick={() => {
                    const next = direction === 'descending' ? 'ascending' : 'descending';
                    setSorting({key: column, direction: next});
                    setPage(0);
                  }}>
                  {heading}<span aria-hidden="true">{direction === 'ascending' ? '↑' : direction === 'descending' ? '↓' : '↕'}</span>
                </button>
              </th>;
            })}<th scope="col">操作</th></tr></thead>
            <tbody>{rows.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize).map((row, index) => {
              const action = actionFor(row);
              const focusProps = op==='grades' ? {
                onFocus: (e:React.FocusEvent<HTMLButtonElement>)=>{focusedRow.current={button:e.currentTarget,index};},
                onBlur: ()=>{focusedRow.current=null;},
              } : {};
              return <tr key={op==='grades' ? (typeof row.jx0404id==='string' && row.jx0404id.trim() ? row.jx0404id : JSON.stringify([row.course_id,row.course_name,index])) : index}>
                {cols.map(column => <td key={column}>{text(op, column, row[column])}</td>)}
                <td><div className="sv-actions">
                  <button {...focusProps} className="sv-link" type="button" onClick={e=>select({row,opener:{button:e.currentTarget,index}})} aria-label={`详情：${text(op, cols[0], row[cols[0]])}`}>详情</button>
                  {action && <button {...focusProps} className="sv-link" type="button" onClick={e=>runAction(action,{button:e.currentTarget,index})}>{action.label}</button>}
                </div></td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        {pages > 1 && <div className="sv-pages">
          <button type="button" className="sv-btn" disabled={pageIndex === 0} onClick={() => setPage(pageIndex - 1)}>上一页</button>
          <span>第 {pageIndex + 1} / {pages} 页</span>
          <button type="button" className="sv-btn" disabled={pageIndex + 1 === pages} onClick={() => setPage(pageIndex + 1)}>下一页</button>
        </div>}
      </>}
    </>}
    {selected && <Drawer op={op} row={selected.row} action={selectedAction ? {label:selectedAction.label,run:()=>runAction(selectedAction,selected.opener)} : undefined} close={()=>select(null)}/>}
  </section>;
}

import {useId, useState, type KeyboardEvent} from 'react';
import type {FitnessProgressData, FitnessSegment} from './fitnessScore';

const format = new Intl.NumberFormat('zh-CN', {maximumFractionDigits:2});
const score = (value: number | null) => value === null ? '暂未返回' : `${format.format(value)} 分`;
const description = (item: FitnessSegment) => `${item.label}，权重 ${item.weight}%，加权得分 ${score(item.weightedScore)}` +
  (item.bonusEligible ? `，附加分 ${score(item.bonus)}` : '');

export function FitnessProgress({data}:{data:FitnessProgressData}) {
  const [active, setActive] = useState<FitnessSegment['key'] | null>(null);
  const id = useId();
  const items = data.segments.map(item => ({item, width:item.contribution / data.max * 100}));
  const highlighted = items.find(({item}) => item.key === active);
  const hasScores = data.segments.some(item=>item.weightedScore !== null || (item.bonusEligible && item.bonus !== null && item.bonus > 0));
  const mismatch = data.complete && data.reportedTotal !== null && Math.abs(data.reportedTotal-data.total) > 0.11;
  function interaction(item: FitnessSegment) {
    return {
      onMouseEnter: () => setActive(item.key),
      onMouseLeave: () => setActive(key => key === item.key ? null : key),
      onFocus: () => setActive(item.key),
      onBlur: () => setActive(key => key === item.key ? null : key),
      onClick: () => setActive(item.key),
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.key === 'Escape') setActive(null);
      },
      'aria-label': description(item),
      'aria-describedby': active === item.key ? id : undefined,
    };
  }
  return <section className="sv-fit-chart" aria-label="体测加权得分构成">
    <div className="sv-fit-heading"><h4>得分构成</h4><span>{data.complete?'分项合计':'已知分项'} <strong>{hasScores?format.format(data.total):'—'}</strong> / {data.max} 分</span></div>
    <div className="sv-fit-bar-wrap">
      <div id={id} role={highlighted?'tooltip':undefined} className="sv-fit-tooltip">
        {highlighted ? <>
          <strong><i aria-hidden="true" style={{backgroundColor:highlighted.item.color}}/>{highlighted.item.label}</strong>
          <span>权重 <b>{highlighted.item.weight}%</b></span>
          <span>加权得分 <b>{score(highlighted.item.weightedScore)}</b></span>
          {highlighted.item.bonusEligible && <span>附加分 <b>{score(highlighted.item.bonus)}</b></span>}
        </> : <span className="sv-fit-tooltip-hint">悬停色段或项目名称查看权重与得分</span>}
      </div>
      <div className="sv-fit-bar" aria-label="分项得分彩色进度条">
        {items.filter(({width})=>width>0).map(({item,width})=><button key={item.key} type="button"
          className="sv-fit-segment" style={{width:`${width}%`,backgroundColor:item.color}} {...interaction(item)} />)}
      </div>
    </div>
    <div className="sv-fit-legend" aria-label="体测项目图例">
      {items.map(({item})=><button key={item.key} type="button" className="sv-fit-label" {...interaction(item)}>
        <i aria-hidden="true" style={{backgroundColor:item.color}}/><span>{item.label}</span>
        {item.weightedScore===null && <small>—</small>}{item.weightedScore===0 && <small>0 分</small>}
      </button>)}
    </div>
    <p className="sv-fit-note">按《国家学生体质健康标准（2014 年修订）》大学组权重计算，已返回的附加分计入对应色段。{!data.complete?'部分单项分数或附加分尚未返回。':''}{mismatch?`学校总分为 ${format.format(data.reportedTotal!)} 分，分项合计与其存在差异。`:''} {(!data.complete||mismatch)&&'总分以学校报告为准。'}</p>
  </section>;
}

import {fitnessItems} from './fitnessScore';

const notice = 'https://www.moe.gov.cn/jyb_xxgk/xxgk/neirong/fenlei/sxml_twyjy/twyjy_tyws/tyws_xgzc/201407/t20140708_171692.html';
const reference = 'https://www.csh.moe.edu.cn/wtzx/bz/20141226/2c909e854a84301a014a8440b4d2000f.html';
// 教体艺〔2014〕5号，附件「单项指标与权重」的大学组。不把历史版本推定为学校当年细则。
export function Standards() {return <article className="sv-panel"><div className="sv-intro"><span className="sv-overline">公开资料</span><h2>体测标准</h2><p>教育部《国家学生体质健康标准（2014 年修订）》大学组指标（教体艺〔2014〕5号）。本学年实施办法以学校通知为准。</p></div>
  <div className="sv-tablewrap"><table><caption className="sv-sr">大学组单项指标与权重（2014 年版）</caption><thead><tr><th scope="col">测试指标</th><th scope="col">权重</th></tr></thead><tbody>{fitnessItems.map(({key,standardLabel,weight})=><tr key={key}><td>{standardLabel}</td><td>{weight}%</td></tr>)}</tbody></table></div>
  <div className="sv-sources"><strong>核对原文</strong><ul>{[[notice,'教育部发布通知及附件 · 按年级和性别查阅评分表'],[reference,'学生体质健康网 · 指标权重']].map(([url,name])=><li key={url}><a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{name} ↗</a></li>)}</ul><details><summary>显示来源地址</summary><p>{notice}</p><p>{reference}</p></details></div>
</article>;}

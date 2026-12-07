const notice = 'https://www.moe.gov.cn/jyb_xxgk/xxgk/neirong/fenlei/sxml_twyjy/twyjy_tyws/tyws_xgzc/201407/t20140708_171692.html';
const reference = 'https://www.csh.moe.edu.cn/wtzx/bz/20141226/2c909e854a84301a014a8440b4d2000f.html';
// 教体艺〔2014〕5号，附件「单项指标与权重」的大学组。不把历史版本推定为学校当年细则。
const weights = [['体重指数（BMI）',15],['肺活量',15],['50 米跑',20],['坐位体前屈',10],['立定跳远',10],['引体向上（男）/ 1 分钟仰卧起坐（女）',10],['1000 米跑（男）/ 800 米跑（女）',20]] as const;
export function Standards() {return <article className="sv-panel"><div className="sv-intro"><span className="sv-overline">公开资料 · 大学组</span><h2>体测标准</h2><p>《国家学生体质健康标准（2014 年修订）》大学组单项指标权重。</p></div>
  <div className="sv-state"><strong>版本与适用范围</strong><p>来源：教育部，教体艺〔2014〕5号。下表是该版本的国家标准，不是湖南大学本学年的实施通知；本页不据此推算个人成绩、毕业要求或补测资格。</p></div>
  <div className="sv-tablewrap"><table><caption className="sv-sr">大学组单项指标与权重（2014 年版）</caption><thead><tr><th scope="col">测试指标</th><th scope="col">权重</th></tr></thead><tbody>{weights.map(([name,weight])=><tr key={name}><td>{name}</td><td>{weight}%</td></tr>)}</tbody></table></div>
  <div className="sv-sources"><strong>核对原文</strong><p>请在浏览器查阅分年级、性别的单项评分表，并以学校当年通知确认适用版本。</p><ul>{[[notice,'教育部发布通知'],[reference,'学生体质健康网 · 指标权重']].map(([url,name])=><li key={url}><a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{name} ↗</a></li>)}</ul><details><summary>显示来源地址</summary><p>{notice}</p><p>{reference}</p></details></div>
</article>;}

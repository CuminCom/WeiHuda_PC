import {isRow, ResultFormatError} from './presentation.ts';

// Only display authored messages. Raw school responses and errors can contain private information.
export type Issue = {title:string;help:string;kind?:'empty'|'restricted';diagnostic?:{step:string;code:string}};
const unknownIssue: Issue = {title:'查询未完成',help:'未收到可用的学校数据。请稍后重试，或在设置中检查登录状态。'};
const lifeSteps: Record<string,string> = {
  'card-iportal-login':'登录备用余额来源（学校个人门户）','card-iportal-balance':'从学校个人门户查询校园卡余额',
  'net-sso':'校园网登录：获取学校统一认证票据','net-validate':'校园网登录：等待流量平台确认票据',
  'portal-login':'登录学校门户', 'card-balance':'查询校园卡余额', 'card-history':'查询校园卡流水',
  'mail-count':'从学校门户读取未读邮件数', 'dorm-login':'登录学工系统', 'dorm-record':'读取宿舍登记信息',
  'dorm-power':'查询宿舍电量', 'net-login':'登录校园网服务', 'net-usage':'查询本月网络用量',
  'net-orders':'查询校园网账单', 'net-month':'查询按月用量明细', 'net-day':'查询按日用量明细',
  'net-overdue':'查询校园网欠费', 'net-lock':'查询网络账户锁定状态',
};
const lifeCauses: Record<string,Pick<Issue,'title'|'help'>> = {
  timeout:{title:'等待学校系统响应超时',help:'学校系统未在规定时间内响应。请稍后重试。'},
  connect:{title:'未能连接到学校系统',help:'请确认电脑已连入校园网或学校 VPN，然后重试。'},
  network:{title:'网络传输失败',help:'请检查校园网或学校 VPN 连接是否稳定，然后重试。'},
  redirect:{title:'查询被转到其他页面',help:'未取得查询结果。请在学校官方平台确认能否进入这项服务。'},
  html:{title:'学校系统返回了网页，而非查询数据',help:'请在学校官方平台查看服务是否可用，稍后再试。'},
  format:{title:'无法识别学校返回的数据格式',help:'请检查客户端版本；如仍失败，可回报下方代码。'},
  protocol:{title:'学校系统的响应不符合查询协议',help:'客户端无法按预期完成这一步。请在学校官方平台查询。'},
  policy:{title:'请求受到安全策略限制',help:'请通过学校官方入口查看这项服务。'},
  rejected:{title:'学校系统明确拒绝了本次业务请求',help:'这不表示没有记录。请在学校官方平台核对查询条件和账号状态。'},
};

// Validate the whole wire code, without normalizing or stripping any suffix.
function lifeIssue(raw:string): Issue {
  const parts=raw.split(':',4);
  const [prefix,stage,cause]=parts;
  if (parts.length!==3 || prefix!=='life' || !Object.hasOwn(lifeSteps,stage)) return unknownIssue;
  if(stage==='dorm-power'){
    const transfer:Record<string,string>={request:'电量平台的请求未能完成，尚无可展示的结果。',body:'读取电量平台的响应正文时失败。',decode:'电量平台的响应未能成功解码。'};
    if(Object.hasOwn(transfer,cause)) return {title:transfer[cause],help:'可通过学校后勤用电指南核对同一宿舍；仅凭此代码不能断定是证书问题。',diagnostic:{step:lifeSteps[stage],code:`life:${stage}:${cause}`}};
  }
  let reason: Pick<Issue,'title'|'help'>;
  if (Object.hasOwn(lifeCauses,cause)) reason=lifeCauses[cause];
  else {
    if (!/^http-[45][0-9]{2}$/.test(cause)) return unknownIssue;
    const status=cause.slice(5);
    if (status==='401' || status==='403') reason={title:`学校系统拒绝访问（HTTP ${status}）`,help:'请在学校官方平台确认当前账号能否访问这项服务。'};
    else if (status.startsWith('4')) reason={title:`学校系统未接受查询请求（HTTP ${status}）`,help:'请核对查询条件，或在学校官方平台重试。'};
    else reason={title:`学校服务处理请求时出错（HTTP ${status}）`,help:'请稍后重试；若持续出现，可回报下方代码。'};
  }
  return {...reason,diagnostic:{step:lifeSteps[stage],code:`life:${stage}:${cause}`}};
}

export function problem(error:unknown): Issue {
  if (error instanceof ResultFormatError) return {title:'无法识别查询结果',help:'学校返回的数据结构与当前版本不符。请检查客户端版本后重试。'};
  const fields = typeof error==='string' ? [error] : isRow(error) ? [error.code,error.kind,error.message].filter((v): v is string=>typeof v==='string') : [];
  const life=fields.find(v=>/life:/i.test(v));
  if (life!==undefined) return lifeIssue(life);
  const msg = fields.join(' ').toLowerCase().replace(/[_-]/g,' ');
  if (/no record/.test(msg)) return {kind:'empty',title:'暂无记录',help:/宿舍/.test(msg)?'学工系统未登记宿舍，暂无可查询的宿舍电量。':'学校系统没有返回符合条件的记录。'};
  if (/service expired/.test(msg)) return {title:'本项服务会话已失效',help:'请单独重试此项查询；不需要退出其他学校服务。'};
  if (/auth expired|session expired|token expired|重新登录|会话.*(?:过期|失效)|登录.*(?:过期|失效)/.test(msg)) return {title:'会话已失效',help:'请前往设置重新登录，再回来查询。'};
  if (/not logged in|not authenticated|unauthenticated|login required|未登录|尚未登录|账号已切换/.test(msg)) return {title:'未登录学校账号',help:'请在设置中完成登录后重新查询。'};
  if (/network|offline|timeout|timed out|unreachable|不可达|连接失败|超时|校园网或.*vpn/.test(msg)) return {title:'无法连接学校系统',help:'请确认已连入校园网或学校 VPN，然后重试。'};
  if (/实验.*(?:认证|登录|密码|凭据)|lab.*(?:auth|login)/.test(msg)) return {kind:'restricted',title:'实验平台需独立认证',help:'本版不接收实验平台口令。请在学校物理实验平台自行查看安排或成绩。'};
  if (/宿舍|dormitory/.test(msg)) return {kind:'restricted',title:'无法查询该宿舍的电量',help:'当前账号的宿舍信息未能识别，或该楼栋暂不支持。请到学校官方平台查看。'};
  if (/restricted|unknown op|unsupported|未实现|未接入|暂不支持|不支持.*查询|不支持.*操作/.test(msg)) return {kind:'restricted',title:'当前版本不支持此查询',help:'请到学校官方平台查看；这不表示学校系统中没有记录。'};
  if (/invalid arg|bad request|参数/.test(msg)) return {title:'查询条件无效',help:'请检查日期、标识或筛选条件后重新查询。'};
  if (/upstream|parse|上游|学校.*(?:异常|不可用)|服务不可用/.test(msg)) return {title:'上游服务暂不可用',help:'学校服务未能返回可用结果，请稍后重试。'};
  return unknownIssue;
}


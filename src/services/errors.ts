import {isGymQuery} from './catalog.ts';
import {isRow, ResultFormatError} from './presentation.ts';

// Only display authored messages. Raw school responses and errors can contain private information.
export type Issue = {title:string;help:string;kind?:'empty'|'restricted'|'gym-http-required';diagnostic?:{step:string;code:string}};
const unknownIssue: Issue = {title:'查询未完成',help:'未收到可用的学校数据。请稍后重试，或在设置中检查登录状态。'};
const lifeSteps: Record<string,string> = {
  'gym-sso':'体测登录：通过学校统一认证获取授权','gym-login':'体测登录：建立体测平台会话','gym-score':'读取体测成绩','gym-appointments':'读取体测预约记录',
  'hdjw-login':'建立教务系统会话', 'hdjw-read':'读取教务系统数据',
  'summary-login':'登录学校个人门户','summary-network':'从个人门户读取已用流量','summary-mail':'从个人门户读取未读邮件数量',
  'card-record-login':'校园卡流水：登录学校个人门户','card-record-account':'校园卡流水：读取本人校园卡账户','card-record-page':'校园卡流水：读取交易明细',
  'card-iportal-login':'登录备用余额来源（学校个人门户）','card-iportal-balance':'从学校个人门户查询校园卡余额',
  'net-sso':'校园网登录：通过学校统一认证获取授权','net-validate':'校园网登录：建立流量平台会话',
  'portal-login':'登录学校门户', 'card-balance':'查询校园卡余额', 'card-history':'查询校园卡流水',
  'dorm-login':'登录学工系统', 'dorm-record':'读取宿舍登记信息',
  'dorm-power':'查询宿舍电量','dorm-power-http':'通过 HTTP 查询宿舍电量', 'net-login':'登录校园网服务', 'net-usage':'查询本月网络用量',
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
  if(stage==='dorm-power-http' && cause==='too-large')return {title:'电量响应过大',help:'已停止读取明文响应，请使用学校官方入口。',diagnostic:{code:'life:dorm-power-http:too-large',step:lifeSteps[stage]}};
  const netReadStages=['net-usage','net-orders','net-month','net-day','net-overdue','net-lock'];
  const diagnostic={step:lifeSteps[stage],code:raw};
  if (stage==='gym-score' && cause==='exempt') return {kind:'restricted',title:'该学年已免测',help:'学校体测平台标记该学年为免测。',diagnostic};
  if (stage==='gym-score' && cause==='incomplete-profile') return {kind:'restricted',title:'学籍资料不完整',help:'学校体测平台提示学籍资料不完整，请在学校官方平台核对。',diagnostic};
  if (cause==='connect' && (stage==='gym-login' || stage==='gym-score' || stage==='gym-appointments')) {
    return {title:'无法连接学校体测平台',help:'体测平台可能需要从校园网访问。请让当前电脑接入校园网后重试。',diagnostic};
  }
  if (stage==='gym-sso' && cause==='connect') {
    return {title:'无法连接学校统一认证',help:'请检查当前电脑的网络连接，必要时接入校园网或学校 VPN 后重试。',diagnostic};
  }
  if ((stage==='hdjw-login' || stage==='hdjw-read') && cause==='access-gateway') {
    return {title:'教务系统要求通过学校 WebVPN 验证',help:'请确认电脑已接入校园网，或在浏览器打开学校个人门户的「教务系统」，检查能否访问。浏览器能打开时，桌面客户端仍需能独立连接教务系统，浏览器的 WebVPN 会话不会自动传给客户端。',diagnostic};
  }
  if ((stage==='net-sso' || stage==='net-validate') && cause==='interactive') {
    return {title:'学校要求重新验证登录',help:'请在设置中重新登录学校账号，然后回到校园网。若学校仍要求交互验证，可到学校个人门户查看。',diagnostic};
  }
  if (netReadStages.includes(stage) && cause==='flow-expired') {
    return {title:'流量平台会话已失效',help:'请刷新此页，重新建立流量平台会话。',diagnostic};
  }
  if (netReadStages.includes(stage) && cause==='too-large') {
    return {title:'流量平台响应超出读取上限',help:'请缩小查询范围或在学校流量平台查看。',diagnostic};
  }
  if (stage==='net-orders' && cause==='pagination') {
    return {title:'无法确认账单已取全',help:'学校返回的账单页数或记录数不一致。请刷新或在学校流量平台核对。',diagnostic};
  }
  if(stage==='dorm-power'){
    const transfer:Record<string,string>={request:'电量平台的请求未能完成，尚无可展示的结果。',body:'读取电量平台的响应正文时失败。',decode:'电量平台的响应未能成功解码。'};
    if(Object.hasOwn(transfer,cause)) return {title:transfer[cause],help:'本次没有读到电量。可从学校企业微信「工作台 → 岳麓生活清缴通 → 购电」查看剩余电量，不必付款。',diagnostic:{step:lifeSteps[stage],code:`life:${stage}:${cause}`}};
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
  if(stage==='net-validate' && cause==='connect') reason={title:'无法连接校园网流量平台',help:'学校已返回流量授权，客户端无法连接流量平台完成交接。请检查校园网连接，或先查看个人门户报告的已用流量。'};
  return {...reason,diagnostic:{step:lifeSteps[stage],code:`life:${stage}:${cause}`}};
}

function errorFields(error:unknown): string[] {
  return typeof error==='string' ? [error] : isRow(error) ? [error.code,error.kind,error.message].filter((v): v is string=>typeof v==='string') : [];
}

export function problem(error:unknown): Issue {
  if (error instanceof ResultFormatError) return {title:'无法识别查询结果',help:'学校返回的数据结构与当前版本不符。请检查客户端版本后重试。'};
  const fields = errorFields(error);
  const life=fields.find(v=>/life:/i.test(v));
  if (life!==undefined) return lifeIssue(life);
  const msg = fields.join(' ').toLowerCase().replace(/[_-]/g,' ');
  if (/no record/.test(msg)) return {kind:'empty',title:'暂无记录',help:/宿舍/.test(msg)?'学工系统未登记宿舍，暂无可查询的宿舍电量。':'学校系统没有返回符合条件的记录。'};
  if (/^consent required(?::|$)/.test(msg)) return {title:'HTTP 查询未启用',help:'请在设置中开启「允许通过 HTTP 查询」后重试。'};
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


// A known code from a different subsystem must not be presented as the cause of a card query.
export function queryProblem(op:string, source:unknown, error:unknown):Issue {
  if (isGymQuery(op)) {
    const resource = op==='gym_appointments' ? '预约记录' : '成绩';
    const codes=errorFields(error).map(field=>field.split(': ',1)[0]);
    if (codes.includes('gym-http-required')) return {
      kind:'gym-http-required',title:'当前无法通过 HTTPS 连接体测平台',
      help:`学校体测平台将通过明文 HTTP 传输本次体测专用票据、会话、学号和${resource}，内容可能被第三方读取或篡改。学校统一认证仍使用 HTTPS。授权仅用于本次查询。`,
    };
    if (codes.includes('no-record')) return {kind:'empty',title:'暂无记录',help:op==='gym_appointments'?'学校体测平台没有返回预约记录。':'学校体测平台没有返回该学年的成绩记录。'};
  }
  const issue=problem(error);
  if(op!=='card_history'||!issue.diagnostic)return issue;
  const stage=issue.diagnostic.code.split(':')[1];
  const stages=source==='pt'?['portal-login','card-history']:['card-record-login','card-record-account','card-record-page'];
  if(stages.includes(stage))return issue;
  return {title:'返回的诊断与本次流水查询不匹配',help:'此查询不经过校园网验票。反馈时请一并提供下方的版本、查询来源和代码。',diagnostic:{code:issue.diagnostic.code,step:'诊断来源不一致，无法确认流水失败原因'}};
}
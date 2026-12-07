import {isRow, ResultFormatError} from './presentation.ts';

// Only display authored messages. Raw school responses and errors can contain private information.
export type Issue = {title:string;help:string;kind?:'empty'|'restricted'};
export function problem(error:unknown): Issue {
  const raw = typeof error==='string' ? error : isRow(error) ? [error.code,error.kind,error.message].filter(v=>typeof v==='string').join(' ') : '';
  const msg = raw.toLowerCase().replace(/[_-]/g,' ');
  if (error instanceof ResultFormatError) return {title:'无法识别查询结果',help:'学校返回的数据结构与当前版本不符。请检查客户端版本后重试。'};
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
  return {title:'查询未完成',help:'未收到可用的学校数据。请稍后重试，或在设置中检查登录状态。'};
}


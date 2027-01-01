import {errorText} from './center/copy';

const submitReasons=new Map([
  ['staging-record','找不到本批次的暂存记录，请返回评教页重新读取学校状态。'],
  ['course-not-pending','学校不再将该课程标记为待评，请刷新课程列表核对。'],
  ['answers-incomplete','评价未填写完整，请检查选择题和必填项。'],
  ['saved-answers-mismatch','已存答案与本批次不一致，请到学校评教平台核对，不要重复暂存。'],
  ['saved-score-mismatch','已存分数与本批次不一致，请到学校评教平台核对。'],
  ['saved-result-id','学校未返回可核对的保存记录，请到学校评教平台核对。'],
  ['saved-answer-shape','无法识别学校返回的已存答案格式，请导出脱敏诊断日志。'],
]);
const writeUnknownCopy='无法确认学校是否已保存。本次登录不会再提交此任务，请到学校评教平台核对。';

export function evaluationNoticeText(text:string):string {
  // Older installed evaluation bundles replace the unknown-write error text
  // with their own notice. Do not change their lock or any other notice.
  return text==='结果未知，请重新查询学校状态后再开始新批次'?writeUnknownCopy:text;
}

// Keep the classification prefix for existing Wasm bundles. Translate only
// after recording the original (allowlisted) wire error in diagnostics.
export function evaluationWriteError(error:unknown):unknown {
  const text=errorText(error);
  if(text.startsWith('evaluation-write-result-unknown:')){
    return new Error(`evaluation-write-result-unknown: ${writeUnknownCopy}`);
  }
  if(text.startsWith('eval-submit:')){
    const reason=submitReasons.get(text.slice('eval-submit:'.length));
    if(reason)return new Error(`evaluation-write-stopped: 已停止后续提交。${reason}`);
  }
  if(text==='eval-stage:batch')return new Error('无法暂存本课程，请重新查询并核对本批次及已暂存课程。');
  return error;
}

// Compatibility for older native error text. Match only known, sanitized
// messages; current native messages already describe the relevant next step.
export function evaluationReadError(error:unknown,operation:string):unknown {
  const text=errorText(error);
  const cause=text.replace(/^读取(?:课程评价|评教任务|评价指标|任务指标库)：/,'');
  if(/^学校未接受当前评教会话（(?:HTTP|业务状态) \d{3}）。这不是插件读取授权。$/.test(cause)){
    return new Error('学校未接受本次评教会话。');
  }
  if(/^学校评教登录跳转未完成（HTTP \d{3}：[^）]+）。已停止，没有跟随跳转。$/.test(cause)){
    return new Error('学校返回异常登录跳转，未继续访问。');
  }
  if(text.startsWith('课程评价状态')&&text.includes('issubmit')){
    return new Error('无法确认课程是否已评价，请重新查询。');
  }
  if(text==='评教写入请求仍在处理中，已拒绝并发刷新。')return new Error('评教仍在处理中，请稍后再试。');
  if(['评价任务分页未达到服务声明的总数，已停止加载。','课程分页未达到服务声明的总数，已停止加载。','课程详情返回记录数异常，未执行写入。','分页总数格式无法识别。','评教服务返回的课程列表格式无法识别。'].includes(text)){
    return new Error(`学校返回的${operation==='listTasks'?'评教任务':'评教课程'}不完整，请重试。`);
  }
  return error;
}

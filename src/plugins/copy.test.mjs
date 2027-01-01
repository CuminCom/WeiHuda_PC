import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function moduleUrl(path,specifiers={}){
  const source=Object.entries(specifiers).reduce((text,[from,to])=>text.replace(`'${from}'`,`'${to}'`),readFileSync(new URL(path,import.meta.url),'utf8'));
  const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
  return `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`;
}
const centerUrl=moduleUrl('./center/copy.ts');
const {catalogUnavailable,centerError,directorySignature,permissionDescription}=await import(centerUrl);
const {evaluationNoticeText,evaluationReadError,evaluationWriteError}=await import(moduleUrl('./evaluationCopy.ts',{'./center/copy':centerUrl}));

test('directory availability, storage, signature and download stay distinguishable',()=>{
  assert.equal(catalogUnavailable('plugin-catalog-unavailable: 官方插件目录尚未发布。'),true);
  assert.equal(catalogUnavailable('other: plugin-catalog-unavailable'),false);
  assert.equal(centerError('plugin signature is invalid','安装'),'插件签名验证失败');
  assert.equal(centerError('plugin-store-unavailable','installed'),'无法访问本机插件存储');
  assert.equal(centerError('plugin-store-unavailable','catalog'),'无法读取插件目录');
  assert.equal(centerError('plugin download failed','catalog'),'无法读取插件目录');
  assert.equal(centerError('plugin download failed','安装'),'无法下载插件');
  assert.equal(centerError('无法读取插件目录','安装'),'无法读取插件目录');
  assert.equal(centerError('invalid plugin package: fixture internal data','安装'),'插件包损坏或不兼容');
  assert.equal(centerError('invalid-args: fixture internal data','安装'),'插件请求参数无效或过大。');
});

test('plan conflicts name the actual management action and preview indicators stay distinct',()=>{
  const conflict='plugin-plan-active: 请先取消选课计划，再更改此插件。';
  assert.equal(centerError(conflict,'更新'),'请先取消选课计划，再更新插件。');
  assert.equal(centerError(conflict,'重新安装'),'请先取消选课计划，再重新安装插件。');
  assert.equal(centerError(conflict,'授权'),'请先取消选课计划，再修改权限。');
  assert.equal(centerError(conflict,'撤销'),'请先取消选课计划，再修改权限。');
  assert.equal(directorySignature('已通过官方 Ed25519 签名验证'),'目录已通过官方签名验证');
  for(const signature of ['本地预览目录 · 未签名','内置只读预览 · 已通过官方 Ed25519 签名验证'])assert.equal(directorySignature(signature),signature);
  assert.equal(permissionDescription({capability:'campus.evaluation.stage',description:'各课单独确认的预览原文。'}),'各课单独确认的预览原文。');
});

test('final prechecks keep seven distinct reasons without claiming no earlier writes',()=>{
  const reasons=['staging-record','course-not-pending','answers-incomplete','saved-answers-mismatch','saved-score-mismatch','saved-result-id','saved-answer-shape'];
  const messages=reasons.map(reason=>evaluationWriteError(`eval-submit:${reason}`).message);
  assert.equal(new Set(messages).size,7);
  for(const message of messages) assert.match(message,/^evaluation-write-stopped: 已停止后续提交。/);
  assert.match(messages[3],/答案.*不要重复暂存/);
  assert.equal(evaluationWriteError('eval-submit:staging-record: unexpected'),'eval-submit:staging-record: unexpected');
});

test('unknown write only retains its classification, not a misleading no-write or retry message',()=>{
  const unknown=evaluationWriteError('evaluation-write-result-unknown: eval-stage:timeout');
  assert.match(unknown.message,/^evaluation-write-result-unknown: 无法确认学校是否已保存。/);
  assert.match(unknown.message,/本次登录不会再提交此任务/);
  assert.doesNotMatch(unknown.message,/timeout|未发送/);
  assert.equal(evaluationNoticeText('结果未知，请重新查询学校状态后再开始新批次'),unknown.message.split(': ')[1]);
  assert.equal(evaluationNoticeText('已完成。'),'已完成。');
  const cancelled='evaluation-confirm-cancelled: 已取消本课程暂存。';
  assert.equal(evaluationWriteError(cancelled),cancelled);
});

test('older school errors drop machine fields and distinguish login, incomplete lists and course state',()=>{
  assert.equal(evaluationReadError('读取评教任务：学校未接受当前评教会话（HTTP 403）。这不是插件读取授权。','listTasks').message,'学校未接受本次评教会话。');
  assert.equal(evaluationReadError('学校评教登录跳转未完成（HTTP 302：评教平台以外的跳转）。已停止，没有跟随跳转。','listTasks').message,'学校返回异常登录跳转，未继续访问。');
  assert.equal(evaluationReadError('分页总数格式无法识别。','listTasks').message,'学校返回的评教任务不完整，请重试。');
  assert.equal(evaluationReadError('课程评价状态缺失（issubmit），已停止加载以保护已完成课程。','getTaskDetails').message,'无法确认课程是否已评价，请重新查询。');
  assert.equal(evaluationReadError('评教写入请求仍在处理中，已拒绝并发刷新。','getTaskDetails').message,'评教仍在处理中，请稍后再试。');
});

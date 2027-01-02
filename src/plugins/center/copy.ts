import type {PluginPermission} from './types';

export type ManagementAction = '安装'|'启用'|'停用'|'更新'|'重新安装'|'卸载'|'授权'|'撤销';
type Context = ManagementAction|'catalog'|'installed';

export function errorText(error:unknown):string {
  return typeof error==='string'?error:error instanceof Error?error.message:'';
}

export function catalogUnavailable(error:unknown):boolean {
  const text=errorText(error);
  return text==='plugin-catalog-unavailable'||text.startsWith('plugin-catalog-unavailable:');
}

export function centerError(error:unknown,context?:Context):string {
  const text=errorText(error);
  if(text==='plugin-store-unavailable'||text==='plugin store I/O failed'||/^无法访问本机插件存储。?$/.test(text))return context==='catalog'?'无法读取插件目录':'无法访问本机插件存储';
  if(text.startsWith('invalid plugin package:')||text==='插件包损坏或不兼容')return '插件包损坏或不兼容';
  if(text==='plugin signature is invalid'||text==='插件签名验证失败')return '插件签名验证失败';
  if(context==='catalog'&&/^插件目录(签名验证失败|损坏或不兼容)。?$/.test(text))return text.replace(/。$/,'');
  if(text==='plugin is not installed'||text==='插件未安装')return '插件未安装';
  if(text==='plugin capability is not authorized'||text==='插件未获此权限')return '插件未获此权限';
  if(text==='plugin download failed')return context==='catalog'?'无法读取插件目录':'无法下载插件';
  if(text==='无法下载插件'||text==='无法读取插件目录')return text;
  if(text==='plugin snapshot I/O failed'||text==='无法读写插件本机记录')return '无法读写插件本机记录';
  if(text==='插件安装后状态丢失。'||text==='无法读取安装结果，请刷新插件中心。')return '无法读取安装结果，请刷新插件中心。';
  if(text==='原生插件服务未返回已安装插件状态。')return '无法读取权限变更结果，请刷新插件中心。';
  if(text.startsWith('consent-required:'))return '请确认本次插件管理操作。';
  if(text.startsWith('invalid-args:'))return '插件请求参数无效或过大。';
  if(text.startsWith('plugin-plan-active:')||text==='请先取消选课计划，再更改此插件。'||text==='选课计划进行中，取消计划后才能更新或重新安装插件。'){
    const action=context==='更新'?'更新插件':context==='重新安装'?'重新安装插件':context==='授权'||context==='撤销'?'修改权限':'更改此插件';
    return `请先取消选课计划，再${action}。`;
  }
  if(catalogUnavailable(text))return '官方插件目录尚未发布';
  if(/^(需要微湖大 v[\w.+-]+ 或更新版本。|当前客户端不支持此插件的界面协议。|当前客户端不支持此插件所需的权限或清单格式。|插件已安装。请从插件中心选择更新或重新安装。|目录版本早于已安装版本，已保留当前插件。|插件当前正在更新或变更权限。|当前适配器尚不支持权限变更。)$/.test(text))return text;
  // Preview notices are kept separate from the desktop error translations.
  if(text.startsWith('浏览器本地预览')||text==='此预览版禁止最终提交教学任务。'||text==='此权限仅用于评教暂存测试版。')return text;
  return context==='catalog'?'无法读取插件目录':context==='installed'?'无法读取列表':context?`未能${context}插件。`:'插件操作未能完成。';
}

export function directorySignature(signature:string):string {
  return signature==='已通过官方 Ed25519 签名验证'?'目录已通过官方签名验证':signature;
}

export function permissionDescription(permission:Pick<PluginPermission,'capability'|'description'>):string|undefined {
  switch(permission.capability){
    case 'ui.render':return '必需权限，不能关闭。';
    case 'campus.evaluation.read':return '含课程和评价指标。';
    case 'campus.evaluation.write':return '暂存和最终提交分别确认。';
    case 'campus.enrollment.read':return '使用当前账号读取轮次和教学班。教务连接使用 HTTP（明文）。';
    case 'campus.enrollment.submit':return '按你确认的课程、顺序和时间提交。';
    case 'storage.local':return '只保存当前账号的草稿。';
    case 'campus.evaluation.stage':return permission.description;
  }
}

/** Versioned, structured-clone-safe protocol between the host and a plugin Worker. */
export const PLUGIN_PROTOCOL_VERSION = 1 as const;
export type PluginCapability = 'ui.render' | 'campus.evaluation.read' | 'campus.evaluation.write' | 'storage.local' | 'campus.enrollment.read' | 'campus.enrollment.submit';
// Center-only grant; the Wasm protocol still uses the existing write capability.
export type PluginCenterCapability = PluginCapability | 'campus.evaluation.stage';
export type PluginPermissionMode = 'read' | 'write';
export interface PluginPermission { capability: PluginCenterCapability; mode: PluginPermissionMode; description: string }
export interface PluginCatalogEntry {
  id: string; version: string; name: string; summary: string; publisher: string; category: string;
  permissions: PluginPermission[]; signature: string; packageUrl?: string; wasmBytes?: Uint8Array;
  minHostVersion?: string; incompatibility?: string; unsupportedPermissions?: string[];
}
export interface InstalledPlugin { id: string; name: string; version: string; enabled: boolean; grantedCapabilities: PluginCenterCapability[]; declaredCapabilities?: PluginCenterCapability[]; installedAt: string; lastError?: string }
export interface PluginCenterSnapshot { catalog: PluginCatalogEntry[]; installed: InstalledPlugin[]; loading: boolean; error?: string; installedError?: string }
export type PluginViewNode =
  | {type:'text'; text:string}
  | {type:'datetime'; label:string; epochMs:number}
  | {type:'heading'; level:2|3; text:string}
  | {type:'button'; id:string; label:string; action:string; disabled?:boolean; appearance?:'primary'; fullWidth?:boolean}
  | {type:'field'; id:string; label:string; value:string; placeholder?:string; description?:string; multiline?:boolean; disabled?:boolean; inputType?:'datetime-local'}
  | {type:'panels'; panels:Array<{title:string; count?:number; items:PluginViewNode[]}>}
  | {type:'sortable-list'; id:string; items:Array<{id:string;label:string;note:string}>; noteLimit:number;disabled?:boolean}
  | {type:'select'; appearance?:'tiles'; id:string; label:string; value:string; options:Array<{label:string;value:string}>; disabled?:boolean}
  | {type:'checkbox'; id:string; label:string; checked:boolean; disabled?:boolean}
  | {type:'list'; items:PluginViewNode[]}
  | {type:'actions'; items:PluginViewNode[]}
  | {type:'dialog'; title:string; closeId:string; items:PluginViewNode[]}
  | {type:'table'; headers:string[]; selectAll?:{id:string;checked:boolean;indeterminate:boolean;disabled?:boolean}; rows:Array<{id:string;cells:string[];selection?:{id:string;checked:boolean;disabled?:boolean};action?:{id:string;label:string;disabled?:boolean}}> }
  | {type:'notice'; tone:'info'|'success'|'warning'|'error'; text:string};
export interface PluginViewDescription {protocol:typeof PLUGIN_PROTOCOL_VERSION; title:string; showTitle?:boolean; nodes:PluginViewNode[]}
export type PluginEvaluationPreviewMode = 'read-only' | 'stage-only' | 'normal';
export type PluginControlValue = string | boolean | {id:string;to:number} | {id:string;note:string} | {id:string} | {local:string;epochMs:number|null};
export type PluginHostEvent =
  | {protocol:typeof PLUGIN_PROTOCOL_VERSION; type:'host.init'; pluginId:string; grantedCapabilities:PluginCapability[]; input?:unknown}
  | {protocol:typeof PLUGIN_PROTOCOL_VERSION; type:'host.ui.event'; eventId:string; controlId:string; action:string; value?:PluginControlValue}
  | {protocol:typeof PLUGIN_PROTOCOL_VERSION; type:'host.capability.changed'; capability:PluginCapability}
  | {protocol:typeof PLUGIN_PROTOCOL_VERSION; type:'host.capability.result'; requestId:string; ok:true; value:unknown}
  | {protocol:typeof PLUGIN_PROTOCOL_VERSION; type:'host.capability.result'; requestId:string; ok:false; error:{code:string;message:string}};
export type PluginWorkerEvent =
  | {protocol:typeof PLUGIN_PROTOCOL_VERSION; type:'plugin.ready'}
  | {protocol:typeof PLUGIN_PROTOCOL_VERSION; type:'plugin.view'; view:PluginViewDescription}
  | {protocol:typeof PLUGIN_PROTOCOL_VERSION; type:'plugin.capability.request'; requestId:string; capability:PluginCapability; operation:string; payload:unknown}
  | {protocol:typeof PLUGIN_PROTOCOL_VERSION; type:'plugin.error'; code:string; message:string};
/** Host-only adapter. Catalog, persistence, signature checks and native IPC are replaceable. */
export interface PluginRuntimeContext {pluginId:string; enabled:boolean; grantedCapabilities:PluginCapability[]; wasmBytes:Uint8Array; sessionGeneration?:number}
export interface PluginCenterAdapter {
  listCatalog(): Promise<PluginCatalogEntry[]>;
  getInstalled(): Promise<InstalledPlugin[]>;
  install(pluginId:string,confirmed:true): Promise<InstalledPlugin>;
  reinstall?(pluginId:string,confirmed:true): Promise<InstalledPlugin>;
  uninstall(pluginId:string,confirmed:true): Promise<void>;
  toggle(pluginId:string,enabled:boolean,confirmed:true): Promise<InstalledPlugin>;
  getRuntimeContext(pluginId:string): Promise<PluginRuntimeContext>;
  getEvaluationPreviewMode?(): Promise<PluginEvaluationPreviewMode>;
  /** Legacy simulation adapter support. */
  getPreviewReadOnly?(): Promise<boolean>;
  /** Must independently authorize capability+operation; never accept arbitrary URLs or request details. */
  invokePluginCapability(pluginId:string,capability:PluginCapability,operation:string,payload:unknown,sessionGeneration?:number): Promise<unknown>;
  setCapability?(pluginId:string,capability:PluginCenterCapability,granted:boolean,confirmed:true): Promise<InstalledPlugin>;
}
export const permissionLabel: Record<PluginCenterCapability,string> = {
  'ui.render':'显示插件页面',
  'campus.evaluation.read':'读取本人评教任务',
  'campus.evaluation.write':'暂存和提交课程评价',
  'campus.evaluation.stage':'暂存课程评价（测试）',
  'campus.enrollment.read':'读取本人选课信息',
  'campus.enrollment.submit':'提交选课',
  'storage.local':'保存本机草稿',
};

import { invoke, isTauri } from '@tauri-apps/api/core';
import { LocalPreviewPluginCenterAdapter } from './center/adapter';
import type {
  InstalledPlugin,
  PluginCapability,
  PluginCatalogEntry,
  PluginCenterAdapter,
  PluginCenterCapability,
  PluginEvaluationPreviewMode,
  PluginPermission,
  PluginRuntimeContext,
} from './center/types';

type RustPermissionId = 'ui' | 'evaluation_read' | 'evaluation_stage' | 'evaluation_submit';
type NativePluginPermission = RustPermissionId | PluginCapability;

type NativeInstalledPlugin = Omit<InstalledPlugin, 'grantedCapabilities' | 'name'> & {
  name?: string;
  grantedCapabilities?: NativePluginPermission[];
  grantedPermissions?: RustPermissionId[];
};

type NativeCatalogEntry = Omit<PluginCatalogEntry, 'permissions'> & {
  permissions: Array<Omit<PluginPermission, 'capability'> & { capability: NativePluginPermission }>;
};

type NativeRuntimeContext = {
  pluginId: string;
  enabled: boolean;
  grantedCapabilities?: NativePluginPermission[];
  grantedPermissions?: RustPermissionId[];
  wasmBase64: string;
};

const permissionToCapability: Record<RustPermissionId, PluginCapability> = {
  ui: 'ui.render',
  evaluation_read: 'campus.evaluation.read',
  evaluation_stage: 'campus.evaluation.write',
  evaluation_submit: 'campus.evaluation.write',
};

const capabilityToPermission: Record<PluginCenterCapability, RustPermissionId[]> = {
  'ui.render': ['ui'],
  'campus.evaluation.read': ['evaluation_read'],
  'campus.evaluation.write': ['evaluation_stage', 'evaluation_submit'],
  'campus.evaluation.stage': ['evaluation_stage'],
};

const tauriUnavailableMessage =
  '浏览器本地预览受限：这里只能查看插件目录，无法调用 Tauri 插件存储或校园服务。请在 Windows 客户端中使用此操作。';
const writeRequiresDesktopMessage =
  '浏览器本地预览不执行插件安装、权限变更或学校写入操作。请在 Windows 客户端中使用此操作。';

function mapPermission(value: NativePluginPermission): PluginCapability {
  if (value in permissionToCapability) return permissionToCapability[value as RustPermissionId];
  if (value === 'ui.render' || value === 'campus.evaluation.read' || value === 'campus.evaluation.write') return value;
  throw new Error(`原生插件服务返回了未知权限：${String(value)}`);
}

function centerCapability(value: NativePluginPermission, mode: PluginEvaluationPreviewMode): PluginCenterCapability | undefined {
  const capability = mapPermission(value);
  if (mode !== 'stage-only' || capability !== 'campus.evaluation.write') return capability;
  // Never infer a stage grant from a submit grant or a legacy combined grant.
  return value === 'evaluation_stage' ? 'campus.evaluation.stage' : undefined;
}

function grantsFor(value: Pick<NativeInstalledPlugin,'grantedCapabilities'|'grantedPermissions'>, mode: PluginEvaluationPreviewMode): PluginCenterCapability[] {
  const raw = value.grantedPermissions ?? value.grantedCapabilities ?? [];
  const grants = new Set(raw.flatMap(permission => {
    const capability = centerCapability(permission, mode);
    return capability ? [capability] : [];
  }));
  if (value.grantedPermissions && (!value.grantedPermissions.includes('evaluation_stage') || !value.grantedPermissions.includes('evaluation_submit'))) {
    grants.delete('campus.evaluation.write');
  }
  return [...grants];
}

function mapInstalled(value: NativeInstalledPlugin, mode: PluginEvaluationPreviewMode): InstalledPlugin {
  return { ...value, name: value.name ?? value.id, grantedCapabilities: grantsFor(value, mode) };
}

function mapCatalogEntry(value: NativeCatalogEntry, mode: PluginEvaluationPreviewMode): PluginCatalogEntry {
  const permissions = value.permissions.flatMap(permission => {
    const capability = centerCapability(permission.capability, mode);
    return capability ? [{ ...permission, capability }] : [];
  });
  return { ...value, permissions };
}

function decodeBase64(value: string): Uint8Array {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    throw new Error('原生插件服务返回了无效的 Wasm Base64 数据。');
  }
}

function capabilityForOperation(capability: PluginCapability, operation: string): RustPermissionId {
  if (capability === 'ui.render' && operation === 'publishView') return 'ui';
  if (capability === 'campus.evaluation.read' && (operation === 'listTasks' || operation === 'getTaskDetails')) {
    return 'evaluation_read';
  }
  if (capability === 'campus.evaluation.write' && operation === 'stageCourseEvaluation') return 'evaluation_stage';
  if (capability === 'campus.evaluation.write' && operation === 'submitEvaluationTask') return 'evaluation_submit';
  throw new Error('插件请求的能力或操作组合不受支持。');
}

/** Host-only adapter. Tauri IPC is never passed into the WebAssembly runtime. */
export class NativePluginCenterAdapter implements PluginCenterAdapter {
  private readonly evaluationTokens = new Map<string, string>();
  private readonly preview = new LocalPreviewPluginCenterAdapter();

  async listCatalog(): Promise<PluginCatalogEntry[]> {
    if (!isTauri()) return this.preview.listCatalog();
    const mode = await this.getEvaluationPreviewMode();
    const entries = await invoke<NativeCatalogEntry[]>('plugin_catalog');
    return entries.map(entry => mapCatalogEntry(entry, mode));
  }

  async getInstalled(): Promise<InstalledPlugin[]> {
    if (!isTauri()) return this.preview.getInstalled();
    return this.listNativeInstalled(await this.getEvaluationPreviewMode());
  }

  private async listNativeInstalled(mode: PluginEvaluationPreviewMode): Promise<InstalledPlugin[]> {
    const entries = await invoke<NativeInstalledPlugin[]>('plugin_list_installed');
    return entries.map(entry => mapInstalled(entry, mode));
  }

  async install(pluginId: string, confirmed: true): Promise<InstalledPlugin> {
    if (!isTauri()) throw new Error(writeRequiresDesktopMessage);
    const mode = await this.getEvaluationPreviewMode();
    return mapInstalled(await invoke<NativeInstalledPlugin>('plugin_install', { pluginId, confirmation: { confirmed } }), mode);
  }

  async uninstall(pluginId: string, confirmed: true): Promise<void> {
    if (!isTauri()) throw new Error(writeRequiresDesktopMessage);
    await invoke<void>('plugin_uninstall', { pluginId, confirmation: { confirmed } });
  }

  async toggle(pluginId: string, enabled: boolean, confirmed: true): Promise<InstalledPlugin> {
    if (!isTauri()) throw new Error(writeRequiresDesktopMessage);
    const mode = await this.getEvaluationPreviewMode();
    return mapInstalled(await invoke<NativeInstalledPlugin>('plugin_set_enabled', { pluginId, enabled, confirmation: { confirmed } }), mode);
  }

  async setCapability(pluginId: string, capability: PluginCenterCapability, granted: boolean, confirmed: true): Promise<InstalledPlugin> {
    if (!isTauri()) throw new Error(writeRequiresDesktopMessage);
    const mode = await this.getEvaluationPreviewMode();
    if (mode === 'stage-only' && capability === 'campus.evaluation.write') {
      throw new Error('此预览版禁止最终提交教学任务。');
    }
    if (mode !== 'stage-only' && capability === 'campus.evaluation.stage') {
      throw new Error('此权限仅用于评教暂存测试版。');
    }
    const permissions = capabilityToPermission[capability];
    for (const permission of permissions) {
      await invoke<void>('plugin_set_permission', { pluginId, capability: permission, granted, confirmation: { confirmed } });
    }
    const installed = (await this.listNativeInstalled(mode)).find(plugin => plugin.id === pluginId);
    if (!installed) throw new Error('原生插件服务未返回已安装插件状态。');
    return installed;
  }

  async getEvaluationPreviewMode(): Promise<PluginEvaluationPreviewMode> {
    if (!isTauri()) return 'normal';
    let mode: PluginEvaluationPreviewMode;
    try {
      mode = await invoke<PluginEvaluationPreviewMode>('plugin_evaluation_preview_mode');
    } catch (error) {
      // Older desktop simulations only implement the boolean command.
      const readOnly = await invoke<boolean>('plugin_preview_read_only');
      if (typeof readOnly !== 'boolean') throw error;
      return readOnly ? 'read-only' : 'normal';
    }
    if (mode !== 'read-only' && mode !== 'stage-only' && mode !== 'normal') {
      throw new Error('原生插件服务返回了无效的评教测试模式。');
    }
    return mode;
  }

  async getRuntimeContext(pluginId: string): Promise<PluginRuntimeContext> {
    if (!isTauri()) {
      const previewContext = await this.preview.getRuntimeContext(pluginId);
      throw new Error(`${tauriUnavailableMessage} ${previewContext.pluginId}`);
    }
    const mode = await this.getEvaluationPreviewMode();
    const context = await invoke<NativeRuntimeContext>('plugin_runtime_context', { pluginId });
    return {
      pluginId: context.pluginId,
      enabled: context.enabled,
      // The existing Wasm protocol uses this capability for staging; the runtime
      // and Rust host independently block final submission in stage-only mode.
      grantedCapabilities: grantsFor(context, mode).map(grant =>
        grant === 'campus.evaluation.stage' ? 'campus.evaluation.write' : grant),
      wasmBytes: decodeBase64(context.wasmBase64),
    };
  }

  async invokePluginCapability(
    pluginId: string,
    capability: PluginCapability,
    operation: string,
    payload: unknown,
  ): Promise<unknown> {
    const nativeCapability = capabilityForOperation(capability, operation);
    if (!isTauri()) throw new Error(tauriUnavailableMessage);
    if (capability !== 'campus.evaluation.write' || !isRecord(payload) || typeof payload.taskId !== 'string' || typeof payload.batchId !== 'string' || !Array.isArray(payload.courseIds) || !payload.courseIds.every(id => typeof id === 'string')) {
      return invoke<unknown>('plugin_capability', { pluginId, capability: nativeCapability, operation, payload });
    }
    const courseIds = [...payload.courseIds] as string[];
    const key = `${pluginId}\u0000${payload.taskId}\u0000${payload.batchId}\u0000${[...courseIds].sort().join('\u0001')}`;
    let token = this.evaluationTokens.get(key);
    if (!token) {
      if (operation !== 'stageCourseEvaluation') throw new Error('本评价批次尚未通过 Windows 原生确认。');
      const authorization = await invoke<{confirmationToken:string}>('plugin_capability', { pluginId, capability:'evaluation_stage', operation:'authorizeEvaluationBatch', payload:{taskId:payload.taskId,batchId:payload.batchId,courseIds} });
      token = authorization.confirmationToken;
      if (typeof token !== 'string' || token.length < 20) throw new Error('原生服务没有返回有效的批次确认凭据。');
      this.evaluationTokens.set(key, token);
    }
    const result = await invoke<unknown>('plugin_capability', { pluginId, capability:nativeCapability, operation, payload:{...payload,nativeConfirmationToken:token} });
    if (operation === 'submitEvaluationTask' && isRecord(result) && result.status === 'submitted') this.evaluationTokens.delete(key);
    return result;
  }
}


function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }

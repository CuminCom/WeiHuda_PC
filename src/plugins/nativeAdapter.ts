import { invoke, isTauri } from '@tauri-apps/api/core';
import { LocalPreviewPluginCenterAdapter } from './center/adapter';
import { diagnostics } from '../ui/diagnostics';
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

type EvalSubmitReason = 'staging-record' | 'course-not-pending' | 'answers-incomplete' | 'saved-answers-mismatch' | 'saved-score-mismatch' | 'saved-result-id' | 'saved-answer-shape';
const evalSubmitMessages: Record<EvalSubmitReason, string> = {
  'staging-record': '客户端找不到本批次的暂存记录，已停止后续提交。请返回评教页重新读取学校状态。',
  'course-not-pending': '学校不再标记该课程为待评，已停止后续提交。请刷新课程列表核对。',
  'answers-incomplete': '评价答案尚未填写完整，已停止后续提交。请检查所有选择题和必填项。',
  'saved-answers-mismatch': '学校返回的已存答案与本批次不一致，已停止后续提交。请先到学校平台核对，不要重复暂存。',
  'saved-score-mismatch': '学校返回的已存分数与本批次不一致，已停止后续提交。请先到学校平台核对。',
  'saved-result-id': '学校回读缺少可核对的保存记录标识，已停止后续提交。请先到学校平台核对。',
  'saved-answer-shape': '学校返回的已存答案格式无法识别，已停止后续提交。请导出脱敏诊断日志。',
};
function friendlySubmitError(error: unknown): unknown {
  const message = typeof error === 'string' ? error : error instanceof Error ? error.message : undefined;
  if (typeof message !== 'string') return error;
  const match = /^eval-submit:(staging-record|course-not-pending|answers-incomplete|saved-answers-mismatch|saved-score-mismatch|saved-result-id|saved-answer-shape)$/.exec(message);
  return match && match[0] === message ? new Error(`evaluation-write-stopped: ${evalSubmitMessages[match[1] as EvalSubmitReason]}`) : error;
}

type RustPermissionId = 'ui' | 'evaluation_read' | 'evaluation_stage' | 'evaluation_submit' | 'enrollment_read' | 'enrollment_submit' | 'storage_local';
type NativePluginPermission = RustPermissionId | PluginCenterCapability;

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
  sessionGeneration?: number;
  grantedCapabilities?: NativePluginPermission[];
  grantedPermissions?: RustPermissionId[];
  wasmBase64: string;
};

const permissionToCapability: Record<RustPermissionId, PluginCenterCapability> = {
  ui: 'ui.render',
  evaluation_read: 'campus.evaluation.read',
  evaluation_stage: 'campus.evaluation.write',
  evaluation_submit: 'campus.evaluation.write',
  enrollment_read: 'campus.enrollment.read',
  enrollment_submit: 'campus.enrollment.submit',
  storage_local: 'storage.local',
};

const capabilityToPermission: Record<PluginCenterCapability, RustPermissionId[]> = {
  'ui.render': ['ui'],
  'campus.evaluation.read': ['evaluation_read'],
  'campus.evaluation.write': ['evaluation_stage', 'evaluation_submit'],
  'campus.evaluation.stage': ['evaluation_stage'],
  'campus.enrollment.read': ['enrollment_read'],
  'campus.enrollment.submit': ['enrollment_submit'],
  'storage.local': ['storage_local'],
};

const tauriUnavailableMessage =
  '浏览器本地预览受限：这里只能查看插件目录，无法调用 Tauri 插件存储或校园服务。请在 Windows 客户端中使用此操作。';
const writeRequiresDesktopMessage =
  '浏览器本地预览不执行插件安装、权限变更或学校写入操作。请在 Windows 客户端中使用此操作。';

function mapPermission(value: NativePluginPermission): PluginCenterCapability {
  if (Object.hasOwn(permissionToCapability,value)) return permissionToCapability[value as RustPermissionId];
  if (Object.hasOwn(capabilityToPermission,value)) return value as PluginCenterCapability;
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
  if (capability === 'storage.local' && (operation === 'loadDraft' || operation === 'saveDraft')) return 'storage_local';
  if (capability === 'campus.enrollment.read' && (operation === 'getState' || operation === 'verifyLogin')) return 'enrollment_read';
  if (capability === 'campus.enrollment.submit' && (operation === 'confirmPlan' || operation === 'cancelPlan')) return 'enrollment_submit';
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

  async reinstall(pluginId: string, confirmed: true): Promise<InstalledPlugin> {
    if (!isTauri()) throw new Error(writeRequiresDesktopMessage);
    const mode = await this.getEvaluationPreviewMode();
    return mapInstalled(await invoke<NativeInstalledPlugin>('plugin_install', { pluginId, preserveState: true, confirmation: { confirmed } }), mode);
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
      sessionGeneration: context.sessionGeneration,
      // The existing Wasm protocol uses this capability for staging; the runtime
      // and Rust host independently block final submission in stage-only mode.
      grantedCapabilities: grantsFor(context, mode).flatMap(grant => {
        switch(grant) {
          case 'campus.evaluation.stage': return ['campus.evaluation.write'];
          default: return [grant];
        }
      }),
      wasmBytes: decodeBase64(context.wasmBase64),
    };
  }

  async invokePluginCapability(
    pluginId: string,
    capability: PluginCapability,
    operation: string,
    payload: unknown,
    sessionGeneration?: number,
  ): Promise<unknown> {
    const nativeCapability = capabilityForOperation(capability, operation);
    if (!isTauri()) throw new Error(tauriUnavailableMessage);
    if (capability !== 'campus.evaluation.write' || !isRecord(payload) || typeof payload.taskId !== 'string' || typeof payload.batchId !== 'string' || !Array.isArray(payload.courseIds) || !payload.courseIds.every(id => typeof id === 'string')) {
      return invoke<unknown>('plugin_capability', { pluginId, capability: nativeCapability, operation, payload, sessionGeneration });
    }
    if (operation === 'stageCourseEvaluation' && isRecord(payload.evaluation) && isRecord(payload.evaluation.dimensions) &&
        Object.values(payload.evaluation.dimensions).every(answer => typeof answer === 'string' && !answer.trim())) {
      // Don't ask for native confirmation for an untouched course. Rust enforces this too.
      return diagnostics.run('eval_stage_course', () => { throw new Error('eval-stage:payload-empty'); });
    }
    const courseIds = [...payload.courseIds] as string[];
    const key = `${pluginId}\u0000${payload.taskId}\u0000${payload.batchId}\u0000${[...courseIds].sort().join('\u0001')}`;
    let token = this.evaluationTokens.get(key);
    if (!token) {
      if (operation !== 'stageCourseEvaluation') throw new Error('本评价批次尚未通过 Windows 原生确认。');
      const authorization = await diagnostics.run('eval_authorize_stage', () =>
        invoke<{confirmationToken:string}>('plugin_capability', { pluginId, capability:'evaluation_stage', operation:'authorizeEvaluationBatch', payload:{taskId:payload.taskId,batchId:payload.batchId,courseIds} }),
      );
      token = authorization.confirmationToken;
      if (typeof token !== 'string' || token.length < 20) throw new Error('原生服务没有返回有效的批次确认凭据。');
      this.evaluationTokens.set(key, token);
    }
    const result = operation === 'stageCourseEvaluation'
      ? await diagnostics.run('eval_stage_course', () =>
        invoke<unknown>('plugin_capability', { pluginId, capability:nativeCapability, operation, payload:{...payload,nativeConfirmationToken:token} }),
      )
      : operation === 'submitEvaluationTask'
      ? await (async () => {
        try {
          return await diagnostics.run('eval_submit_task', () =>
            invoke<unknown>('plugin_capability', { pluginId, capability:nativeCapability, operation, payload:{...payload,nativeConfirmationToken:token} }),
          );
        } catch (error) {
          // diagnostics.run records the original wire error before this user-facing translation.
          throw friendlySubmitError(error);
        }
      })()
      : await invoke<unknown>('plugin_capability', { pluginId, capability:nativeCapability, operation, payload:{...payload,nativeConfirmationToken:token} });
    if (operation === 'submitEvaluationTask' && isRecord(result) && result.status === 'submitted') this.evaluationTokens.delete(key);
    return result;
  }
}


function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }

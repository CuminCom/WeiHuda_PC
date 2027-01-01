import {Channel, isTauri} from '@tauri-apps/api/core';
import {useCallback, useRef, useState} from 'react';
import {checkForUpdate, installUpdate, isOfflinePreview, type UpdateInfo, type UpdateProgress} from '../bridge';
import manifest from '../../package.json' with {type: 'json'};
import {Icon} from './Icon';

const releasePage = 'https://github.com/CuminCom/WeiHuda_PC/releases/latest';
// Match the existing native errors only to choose the correct copy and action.
const busyError = '已在处理更新，请稍后重试。';
const staleUpdateError = '暂时没有匹配的应用内更新，请重新检查。';
const nativeInstallError = '下载、签名验证或安装启动失败。可以重试，或前往 GitHub 自行下载安装。';
type UpdateState =
  | {phase: 'idle' | 'checking' | 'current' | 'offlinePreview' | 'staleUpdate'}
  | {phase: 'checkError'; error: string}
  | {phase: 'available'; update: UpdateInfo}
  | {phase: 'installing'; update: UpdateInfo; progress?: UpdateProgress}
  | {phase: 'installError'; update: UpdateInfo; error: string};

export function useUpdates() {
  const [state, setState] = useState<UpdateState>({phase: 'idle'});
  const busy = useRef(false);
  const checkTask = useRef<Promise<UpdateInfo | null> | undefined>(undefined);
  const check = useCallback((): Promise<UpdateInfo | null> => {
    if (!isTauri()) return Promise.resolve(null);
    if (checkTask.current) return checkTask.current;
    if (busy.current) return Promise.resolve(null);
    busy.current = true;
    setState({phase: 'checking'});
    const task = (async () => {
      try {
        if (await isOfflinePreview()) {
          setState({phase: 'offlinePreview'});
          return null;
        }
        const update = await checkForUpdate();
        setState(update ? {phase: 'available', update} : {phase: 'current'});
        return update;
      } catch (error) {
        setState({phase: 'checkError', error: error instanceof Error && error.message === busyError ? '更新处理中，请稍后重试。' : '检查更新失败，请重试。'});
        return null;
      } finally {
        busy.current = false;
      }
    })();
    checkTask.current = task.finally(() => {checkTask.current = undefined;});
    return checkTask.current;
  }, []);

  async function install() {
    if (busy.current || (state.phase !== 'available' && state.phase !== 'installError') || !state.update.canInstall) return;
    const {update} = state;
    busy.current = true;
    setState({phase: 'installing', update});
    try {
      const channel = new Channel<UpdateProgress>();
      channel.onmessage = progress => setState(previous =>
        previous.phase === 'installing' ? {...previous, progress} : previous);
      await installUpdate(update.version, channel);
      // The Windows updater closes the application after starting the installer.
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message === staleUpdateError) setState({phase: 'staleUpdate'});
      else setState({phase: 'installError', update, error: message === busyError ? '更新处理中，请稍后重试。'
        : message === nativeInstallError ? '更新未完成，可重试安装或从 GitHub 下载。' : '安装未完成。'});
    } finally {
      busy.current = false;
    }
  }

  return {state, check, install};
}

function updateMessage(state: UpdateState) {
  switch (state.phase) {
    case 'idle': return isTauri() ? '' : '请在 Windows 客户端检查更新。';
    case 'checking': return '正在检查更新…';
    case 'current': return '未发现新版。';
    case 'offlinePreview': return '离线预览不检查更新。';
    case 'staleUpdate': return '更新已不可用，请重新检查。';
    case 'checkError': return state.error;
    case 'available': return state.update.canInstall
      ? `可更新至 v${state.update.version}。下载后将关闭程序并安装。`
      : `v${state.update.version} 可在 GitHub 下载。`;
    case 'installError': return state.error;
    case 'installing':
      if (state.progress?.stage === 'verifying') return '正在验证安装包签名…';
      if (state.progress?.stage === 'installing') return '正在启动安装程序…';
      return '正在下载安装包…';
  }
}

export function UpdatesPanel({updates}: {updates: ReturnType<typeof useUpdates>}) {
  const {state} = updates;
  const inProgress = state.phase === 'installing';
  const canInstall = (state.phase === 'available' || state.phase === 'installError') && state.update.canInstall;
  const progress = state.phase === 'installing' ? state.progress : undefined;
  const downloading = inProgress && (!progress || progress.stage === 'downloading');
  const percent = progress?.stage === 'downloading' ? progress.percent : undefined;
  return <section className="wh-panel" aria-labelledby="wh-update-title">
    <div className="wh-panel-title"><Icon name="display"/><h2 id="wh-update-title" tabIndex={-1}>软件更新</h2></div>
    <div className="wh-setting-row wh-update-row">
      <div>
        <strong>当前 v{manifest.version}</strong>
        <p role="status">{updateMessage(state)}</p>
        {downloading && <div className="wh-update-progress"><progress max={100} value={percent} aria-label="安装包下载进度"/>{percent !== undefined && <span>{percent}%</span>}</div>}
      </div>
      <div className="wh-update-actions">
        {canInstall && <button type="button" className="wh-btn wh-primary" onClick={() => void updates.install()}>{state.phase === 'installError' ? '重试安装' : '下载并安装'}</button>}
        {isTauri() && state.phase !== 'offlinePreview' && <button type="button" className="wh-btn wh-outline" disabled={inProgress || state.phase === 'checking'} onClick={() => void updates.check()}>检查更新</button>}
        <a className="wh-btn wh-outline" href={releasePage} target="_blank" rel="noreferrer">GitHub 下载</a>
      </div>
    </div>
  </section>;
}

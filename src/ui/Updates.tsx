import {Channel, isTauri} from '@tauri-apps/api/core';
import {useCallback, useEffect, useRef, useState} from 'react';
import {checkForUpdate, installUpdate, type UpdateInfo, type UpdateProgress} from '../bridge';
import manifest from '../../package.json' with {type: 'json'};
import {Icon} from './Icon';

const releasePage = 'https://github.com/CuminCom/WeiHuda_PC/releases/latest';
type UpdateState =
  | {phase: 'idle' | 'checking' | 'current'}
  | {phase: 'checkError'; error: string}
  | {phase: 'available'; update: UpdateInfo}
  | {phase: 'installing'; update: UpdateInfo; progress?: UpdateProgress}
  | {phase: 'installError'; update: UpdateInfo; error: string};

export function useUpdates() {
  const [state, setState] = useState<UpdateState>({phase: 'idle'});
  const [dismissedVersion, setDismissedVersion] = useState('');
  const busy = useRef(false);
  const check = useCallback(async () => {
    if (!isTauri() || busy.current) return;
    busy.current = true;
    setState({phase: 'checking'});
    try {
      const update = await checkForUpdate();
      setState(update ? {phase: 'available', update} : {phase: 'current'});
    } catch (error) {
      setState({phase: 'checkError', error: error instanceof Error ? error.message : '暂时无法检查更新。'});
    } finally {
      busy.current = false;
    }
  }, []);
  useEffect(() => {void check();}, [check]);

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
      setState({phase: 'installError', update, error: error instanceof Error ? error.message : '暂时无法安装更新。'});
    } finally {
      busy.current = false;
    }
  }

  return {state, check, install, dismissedVersion, dismiss: setDismissedVersion};
}

export function UpdateNotice({updates, onOpen}: {updates: ReturnType<typeof useUpdates>; onOpen: () => void}) {
  const {state, dismissedVersion, dismiss} = updates;
  if (state.phase !== 'available' || dismissedVersion === state.update.version) return null;
  return <div className="wh-notice">
    <Icon name="info" size={17}/><span role="status">微湖大 v{state.update.version} 已发布。</span>
    <button type="button" className="wh-text-btn" onClick={onOpen}>查看更新</button>
    <button type="button" className="wh-icon-btn" aria-label="关闭更新提示" onClick={() => dismiss(state.update.version)}><Icon name="close" size={15}/></button>
  </div>;
}

function updateMessage(state: UpdateState) {
  switch (state.phase) {
    case 'idle': return isTauri() ? '启动时会自动检查更新。' : '请在 Windows 客户端检查更新。';
    case 'checking': return '正在检查更新…';
    case 'current': return '已是最新版本。';
    case 'checkError': return state.error;
    case 'available': return state.update.canInstall
      ? `发现新版本 v${state.update.version}。下载完成后程序会关闭并覆盖安装。`
      : `发现新版本 v${state.update.version}，可前往 GitHub 下载安装包。`;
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
        <strong>当前版本 v{manifest.version}</strong>
        <p role="status">{updateMessage(state)}</p>
        {downloading && <div className="wh-update-progress"><progress max={100} value={percent} aria-label="安装包下载进度"/>{percent !== undefined && <span>{percent}%</span>}</div>}
      </div>
      <div className="wh-update-actions">
        {canInstall && <button type="button" className="wh-btn wh-primary" onClick={() => void updates.install()}>{state.phase === 'installError' ? '重试安装' : '下载并安装'}</button>}
        {isTauri() && <button type="button" className="wh-btn wh-outline" disabled={inProgress || state.phase === 'checking'} onClick={() => void updates.check()}>检查更新</button>}
        <a className="wh-btn wh-outline" href={releasePage} target="_blank" rel="noreferrer">前往 GitHub 下载</a>
      </div>
    </div>
  </section>;
}

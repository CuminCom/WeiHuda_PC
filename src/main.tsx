import {createRoot} from 'react-dom/client';
import {useEffect, useState} from 'react';
import {invoke, isTauri} from '@tauri-apps/api/core';
import App from './App';
import {Dialog} from './ui/Dialog';
import './styles.css';

const browserLaunchFailed = '无法启动默认浏览器，可复制来源地址后查看。';

function Desktop() {
  const [unopened, setUnopened] = useState<{address?: string} | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    // Only the native allowlist may authorize opening an external reference.
    function open(event: MouseEvent) {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[target="_blank"]') : null;
      if (!link) return;
      event.preventDefault();
      const url = link.href;
      void invoke('open_reference', {url}).catch(error => {
        // A launcher failure comes after the allowlist check. Do not offer an address for a rejected URL.
        setUnopened(error === browserLaunchFailed ? {address: url} : {});
      });
    }
    document.addEventListener('click', open);
    return () => document.removeEventListener('click', open);
  }, []);
  return <><App/>{unopened && <Dialog title="无法打开链接" onClose={() => setUnopened(null)}>
    {unopened.address && <><p className="wh-dialog-intro">请在浏览器中打开。</p><label className="wh-field">来源地址<input value={unopened.address} readOnly autoFocus onFocus={event => event.currentTarget.select()}/></label></>}
    <div className="wh-dialog-actions"><button className="wh-btn wh-outline" type="button" onClick={() => setUnopened(null)}>关闭</button></div>
  </Dialog>}</>;
}

createRoot(document.getElementById('root')!).render(<Desktop/>);

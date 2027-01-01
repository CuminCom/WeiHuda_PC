import {useId, useRef, useState, useSyncExternalStore} from 'react';
import {diagnostics} from './diagnostics';
import './diagnostics.css';

type Props = {saveReport?: (text: string) => Promise<boolean>};

export function DiagnosticsPanel({saveReport}: Props) {
  const {enabled, count, text} = useSyncExternalStore(diagnostics.subscribe, diagnostics.getSnapshot, diagnostics.getSnapshot);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const exporting = useRef(false);
  const title = useId(), preview = useId();
  async function exportPreview(action: 'copy' | 'save') {
    if (exporting.current || (action === 'save' && !saveReport)) return;
    exporting.current = true;
    setPending(true);
    setNotice('');
    // Use this render's entire, already-safe preview, never a later snapshot.
    try {
      if (action === 'copy') {
        await navigator.clipboard.writeText(text);
        setNotice('日志已复制。');
      } else {
        const saved = await saveReport!(text);
        setNotice(saved ? '日志已保存。' : '已取消保存。');
      }
    } catch {
      setNotice(action === 'copy' ? '复制失败，请选中日志后按 Ctrl+C。' : '保存失败，请重试或另选保存位置。');
    } finally {
      exporting.current = false;
      setPending(false);
    }
  }
  return <section className="wh-panel wh-diagnostics" aria-labelledby={title}>
    <div className="wh-panel-title"><h2 id={title}>脱敏诊断日志</h2></div>
    <p>仅在内存保留最近 150 条。不记录账号、查询内容或登录凭据，不自动保存或上传。</p>
    <label className="wh-setting-row wh-switch-row">
      <span><strong>采集诊断日志</strong><span className="wh-setting-note">关闭会清空已有日志。</span></span>
      <input type="checkbox" role="switch" className="wh-switch" aria-label="采集诊断日志" checked={enabled}
        onChange={event => { diagnostics.setEnabled(event.target.checked); setNotice(''); }}/>
    </label>
    <label htmlFor={preview}><strong>日志预览</strong>（{count} 条）</label>
    <textarea id={preview} readOnly spellCheck={false} rows={6} wrap="off" value={text}/>
    <p>时间为 UTC；1 秒内相邻且相同的记录，只留最后一条。</p>
    <div className="wh-diagnostics-actions">
      <button className="wh-btn wh-outline" type="button" disabled={pending} onClick={() => void exportPreview('copy')}>复制全文</button>
      {saveReport && <button className="wh-btn wh-outline" type="button" disabled={pending} onClick={() => void exportPreview('save')}>另存为 .txt</button>}
      <button className="wh-btn wh-caution" type="button" onClick={() => { diagnostics.clear(); setNotice('日志已清空。'); }}>清空日志</button>
    </div>
    {!saveReport && <p>当前仅支持复制日志。</p>}
    <p role="status">{notice}</p>
  </section>;
}

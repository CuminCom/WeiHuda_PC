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
        setNotice('已复制预览全文。');
      } else {
        const saved = await saveReport!(text);
        setNotice(saved ? '已保存诊断文本。' : '已取消保存。');
      }
    } catch {
      setNotice(action === 'copy' ? '复制失败。可选中预览全文，按 Ctrl+C 复制。' : '保存失败。请检查所选位置是否可写，再试一次。');
    } finally {
      exporting.current = false;
      setPending(false);
    }
  }
  return <section className="wh-panel wh-diagnostics" aria-labelledby={title}>
    <div className="wh-panel-title"><h2 id={title}>脱敏诊断日志</h2></div>
    <p>仅在内存保留最近 150 条，不自动上传或保存。不记录账号、查询内容或登录凭据。</p>
    <label className="wh-setting-row wh-switch-row">
      <span><strong>采集诊断日志</strong><span className="wh-setting-note">关闭即清空；重新开启后只记录新操作。</span></span>
      <input type="checkbox" role="switch" className="wh-switch" aria-label="采集诊断日志" checked={enabled}
        onChange={event => { diagnostics.setEnabled(event.target.checked); setNotice(''); }}/>
    </label>
    <label htmlFor={preview}><strong>导出文本预览</strong>（{count} 条）</label>
    <textarea id={preview} readOnly spellCheck={false} rows={6} wrap="off" value={text}/>
    <p>时间为 UTC。1 秒内相邻、操作和结果（含代码及阶段）相同的记录合并，仅保留最后一次。</p>
    <div className="wh-diagnostics-actions">
      <button className="wh-btn wh-outline" type="button" disabled={pending} onClick={() => void exportPreview('copy')}>复制全文</button>
      <button className="wh-btn wh-outline" type="button" disabled={pending || !saveReport} onClick={() => void exportPreview('save')}>另存为 .txt</button>
      <button className="wh-btn wh-caution" type="button" onClick={() => { diagnostics.clear(); setNotice('日志已清空。'); }}>清空日志</button>
    </div>
    {!saveReport && <p>当前未提供文件保存功能，可复制预览全文。</p>}
    <p role="status">{notice}</p>
  </section>;
}

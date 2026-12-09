import {catalog, type Op} from './catalog';

export function CampusNetworkConsent({op,pending,failed,openSettings}:{op:Op;pending?:boolean;failed?:boolean;openSettings?:()=>void}) {
  const meta = catalog[op];
  return <article className="sv-panel">
    <div className="sv-intro"><span className="sv-overline"><i/>{meta.source}</span><h2>{meta.title}</h2><p>{meta.description}</p></div>
    <div className="sv-state">
      {pending ? <p role="status">正在应用 HTTP 查询设置…</p> : <>
        <p role={failed?'alert':undefined}>{failed?'未能应用 HTTP 查询设置。请前往设置重试。':'此项目使用学校旧流量平台，请在设置中开启「允许通过 HTTP 查询」。'}</p>
        {openSettings && <button type="button" className="sv-btn" onClick={openSettings}>前往设置</button>}
      </>}
    </div>
  </article>;
}

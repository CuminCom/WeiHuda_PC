import {catalog, type Op} from './catalog';

export function CampusNetworkConsent({op,pending,failed,openSettings}:{op:Op;pending?:boolean;failed?:boolean;openSettings?:()=>void}) {
  const meta = catalog[op];
  return <article className="sv-panel">
    <div className="sv-intro"><span className="sv-overline"><i/>{meta.source}</span><h2>{meta.title}</h2></div>
    <div className="sv-state">
      {pending ? <p role="status">正在应用 HTTP 查询设置…</p> : <>
        <p role={failed?'alert':undefined}>{failed ? (openSettings?'未能应用 HTTP 查询设置。':'未能应用 HTTP 查询设置。请在设置中重试。') : '此项查询需要 HTTP。可在设置中开启。'}</p>
        {openSettings && <button type="button" className="sv-btn" onClick={openSettings}>前往设置</button>}
      </>}
    </div>
  </article>;
}

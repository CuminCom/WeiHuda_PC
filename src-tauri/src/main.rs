#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod auth;
mod evaluation;
mod evaluation_auth;
mod evaluation_host;
mod plugin_store;
mod credentials;
mod gym_native;
mod reports;
mod vault;
mod queries;
mod netflow_data;
mod netflow_native;
mod updates;
use credentials::CredentialVault;
use hnu_query::cas::login::CasToken;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use serde_json::Value;
use std::{sync::{Arc, atomic::{AtomicU64, Ordering}}, time::{Duration, Instant}};
use tauri::{Manager,State};
use tokio::{sync::{Mutex, watch},time::timeout};
use vault::Vault;

const NET:&str="network: 连接学校失败。请检查校园网或学校 VPN；客户端要求目标服务支持有效的 HTTPS。";
const EXPIRED:&str="auth-expired: 学校登录已过期，请重新登录。";
const NOT_LOGGED:&str="not-logged-in: 尚未登录学校账号。";
#[derive(Default)]
struct Session {
    active: Option<CasToken>,
    remember: bool,
    sms: Option<auth::Challenge>,
    recovery: Option<auth::Recovery>,
    startup_checked: bool,
    guest_message: Option<&'static str>,
    last_auto_attempt: Option<Instant>,
    traffic: Option<Arc<netflow_native::AuthorizedTraffic>>,
    gym_lifetime: Option<watch::Sender<()>>,
    evaluation_lifetime: Option<watch::Sender<()>>,
}

impl Session {
    fn active_token(&self) -> Result<&CasToken, &'static str> {
        self.active.as_ref().ok_or(if self.recovery.is_some() { EXPIRED } else { NOT_LOGGED })
    }

    async fn revoke_http(&mut self) {
        if let Some(traffic) = self.traffic.take() {
            traffic.close().await;
        }
    }

    async fn clear(&mut self, generation: &AtomicU64) {
        self.active = None;
        self.remember = false;
        self.sms = None;
        self.recovery = None;
        self.guest_message = None;
        generation.fetch_add(1, Ordering::SeqCst);
        self.gym_lifetime.take();
        self.evaluation_lifetime.take();
        self.revoke_http().await;
    }
}
struct AppState {
    session: Mutex<Session>,
    generation: AtomicU64,
    vault: Vault,
    credentials: CredentialVault,
    plugins: Option<plugin_store::PluginStore>,
    evaluation_cache: Mutex<HashMap<(u64, String, String), CachedEvaluationTask>>,
    evaluation_confirmations: Mutex<HashMap<String, EvaluationBatchAuthorization>>,
}

#[derive(Clone)]
struct EvaluationBatchAuthorization {
    plugin_id: String,
    task_id: String,
    batch_id: String,
    course_ids: BTreeSet<String>,
    session_generation: u64,
    expires_at: Instant,
}

#[derive(Clone, Debug, Default)]
struct CachedEvaluationTask {
    course_rows: Vec<Value>,
    course_details: HashMap<String, Value>,
    target_trees: HashMap<String, Value>,
    staged_courses: BTreeSet<String>,
    staging_courses: BTreeSet<String>,
    write_result_unknown: bool,
    batch_id: Option<String>,
    batch_courses: BTreeSet<String>,
}

impl AppState {
    async fn session_at(&self, epoch: u64) -> Result<tokio::sync::MutexGuard<'_, Session>, String> {
        let session = self.session.lock().await;
        if self.generation.load(Ordering::SeqCst) != epoch {
            return Err(netflow_native::CANCELLED.into());
        }
        Ok(session)
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TrafficConfirmation { confirmed: bool }

const TRAFFIC_ARGS: &str = "invalid-args: 校园网查询参数无效。";
const TRAFFIC_CONSENT: &str = "consent-required: 请先确认本次登录的 HTTP 查询风险。";

impl Session {
    async fn traffic_permission(&mut self, op: &str, args: Value) -> Result<Value, String> {
        self.active_token()?;
        match op {
            "net_http_status" if args.as_object().is_some_and(|values| values.is_empty()) => {
                Ok(Value::Bool(self.traffic.is_some()))
            }
            "net_http_enable" => {
                if !args.is_object()
                    || !serde_json::from_value::<TrafficConfirmation>(args).is_ok_and(|request| request.confirmed)
                {
                    return Err(TRAFFIC_ARGS.into());
                }
                self.traffic.get_or_insert_with(|| Arc::new(netflow_native::AuthorizedTraffic::new()));
                Ok(Value::Bool(true))
            }
            "net_http_disable" if args.as_object().is_some_and(|values| values.is_empty()) => {
                self.revoke_http().await;
                Ok(Value::Bool(false))
            }
            _ => Err(TRAFFIC_ARGS.into()),
        }
    }

    fn traffic_access(&self) -> Result<(CasToken, Arc<netflow_native::AuthorizedTraffic>), String> {
        let cas = self.active_token()?;
        let traffic = self.traffic.as_ref().ok_or(TRAFFIC_CONSENT)?;
        Ok((cas.clone(), traffic.clone()))
    }
}

#[tauri::command(async)]
fn query(
    op: String,
    args: Value,
    st: State<'_, AppState>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + '_>> {
    // Keep the combined query state out of Tauri's IPC task on the GUI stack.
    Box::pin(async move { query_with_session(&op, args, st.inner()).await })
}

async fn query_with_session(op: &str, args: Value, st: &AppState) -> Result<Value, String> {
    // Keep queued requests bound to the login that was current when they arrived.
    let epoch = st.generation.load(Ordering::SeqCst);
    if matches!(op, "net_http_status" | "net_http_enable" | "net_http_disable") {
        return st.session_at(epoch).await?.traffic_permission(op, args).await;
    }

    let (result, permission) = if netflow_native::handles(op) {
        let read = netflow_data::request(op, args).map_err(|_| TRAFFIC_ARGS)?;
        let (cas, permission) = st.session_at(epoch).await?.traffic_access()?;
        let result = permission.read(&cas, read).await;
        (result, Some(permission))
    } else if matches!(op, "gym_grade_compatible" | "gym_appointments_compatible") {
        let (cas, permission) = st.session_at(epoch).await?.traffic_access()?;
        let result = permission.run(queries::gym_compatible(&cas, op, args)).await;
        (result, Some(permission))
    } else if op == "electricity_compatible" {
        let (cas, permission) = st.session_at(epoch).await?.traffic_access()?;
        let result = permission.run(queries::electricity_compatible(&cas, args, &permission)).await;
        (result, Some(permission))
    } else {
        let (cas, gym_lifetime) = {
            let mut session = st.session.lock().await;
            if st.generation.load(Ordering::SeqCst) != epoch {
                return Err("账号已切换，本次查询已取消。".into());
            }
            let cas = session.active_token()?.clone();
            let gym_lifetime = matches!(op, "gym_grade" | "gym_appointments").then(|| {
                session.gym_lifetime.get_or_insert_with(|| watch::channel(()).0).subscribe()
            });
            (cas, gym_lifetime)
        };
        let work = queries::query(&cas, op, args);
        let result = if let Some(mut lifetime) = gym_lifetime {
            tokio::select! {
                biased;
                _ = lifetime.changed() => return Err("账号已切换，本次查询已取消。".into()),
                result = work => result,
            }
        } else if queries::has_life_timeouts(op) {
            work.await
        } else {
            timeout(Duration::from_secs(35), work).await.map_err(|_| NET.to_string())?
        };
        (result, None)
    };
    let mut s = st.session.lock().await;
    if permission.is_some_and(|permission| permission.is_closed()) {
        return Err(netflow_native::CANCELLED.into());
    }
    if st.generation.load(Ordering::SeqCst) != epoch { return Err("账号已切换，本次查询已取消。".into()); }
    if result.as_ref().is_err_and(|err| err.starts_with("auth-expired:")) {
        auth::expire_session(st, &mut s).await;
    }
    result
}
#[tauri::command]
fn open_reference(url:String)->Result<(),String>{
    const APPROVED:[&str;11]=[
        "https://pt.hnu.edu.cn/", "https://hqfw.hnu.edu.cn/info/1010/1129.htm", "https://its.hnu.edu.cn/fwzn/xsfwlink/xywyw.htm",
        "https://jwc.hnu.edu.cn/info/1126/11943.htm","https://jwc.hnu.edu.cn/info/1172/14651.htm",
        "https://www.moe.gov.cn/jyb_xxgk/xxgk/neirong/fenlei/sxml_twyjy/twyjy_tyws/tyws_xgzc/201407/t20140708_171692.html",
        "https://www.csh.moe.edu.cn/wtzx/bz/20141226/2c909e854a84301a014a8440b4d2000f.html",
        "https://spe.hnu.edu.cn/xy/jxdw/jxsyzx_x_.htm", "https://github.com/qnxg/hnu_query", "https://github.com/CuminCom/WeiHuda_PC", updates::RELEASE_PAGE
    ];
    if !APPROVED.contains(&url.as_str()){return Err("未列入可信来源的链接。".into())}
    let target:Vec<u16>=url.encode_utf16().chain(Some(0)).collect();
    let result=unsafe{windows_sys::Win32::UI::Shell::ShellExecuteW(std::ptr::null_mut(),std::ptr::null(),target.as_ptr(),std::ptr::null(),std::ptr::null(),1)};
    if (result as isize)<=32{return Err("无法启动默认浏览器，可复制来源地址后查看。".into())}Ok(())
}
#[cfg(test)]
mod traffic_permission_tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn clearing_a_session_closes_the_in_flight_gym_query() {
        let mut session = Session::default();
        let sender = watch::channel(()).0;
        let mut old_query = sender.subscribe();
        session.gym_lifetime = Some(sender);
        let generation = AtomicU64::new(0);
        session.clear(&generation).await;
        assert!(old_query.changed().await.is_err());
        assert!(session.gym_lifetime.is_none());
        assert_eq!(generation.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn permission_requires_exact_confirmation_and_resets_on_session_replacement() {
        let mut session = Session::default();
        assert_eq!(session.traffic_permission("net_http_enable", json!({"confirmed":true})).await, Err(NOT_LOGGED.into()));
        session.active = Some(CasToken::from_cookie_unchecked("dummy=fixture", "fixture-a"));
        assert_eq!(session.traffic_permission("net_http_status", json!({})).await, Ok(Value::Bool(false)));
        assert_eq!(session.traffic_permission("net_http_status", json!({"confirmed":true})).await, Err(TRAFFIC_ARGS.into()));
        for args in [json!([true]), json!({"confirmed":false}), json!({"confirmed":"true"}), json!({}),
            Value::Null, json!({"confirmed":true,"account":"fixture-b"}), json!({"confirmed":true,"url":"http://example.invalid/"})] {
            assert_eq!(session.traffic_permission("net_http_enable", args).await, Err(TRAFFIC_ARGS.into()));
            assert_eq!(session.traffic_access().err().as_deref(), Some(TRAFFIC_CONSENT));
        }
        assert_eq!(session.traffic_permission("net_http_enable", json!({"confirmed":true})).await, Ok(Value::Bool(true)));
        assert_eq!(session.traffic_permission("net_http_status", json!({})).await, Ok(Value::Bool(true)));
        let (_, first) = session.traffic_access().unwrap();
        session.traffic_permission("net_http_enable", json!({"confirmed":true})).await.unwrap();
        assert!(Arc::ptr_eq(&first, &session.traffic_access().unwrap().1));
        let generation = AtomicU64::new(0);
        session.clear(&generation).await;
        assert_eq!(generation.load(Ordering::SeqCst), 1);
        assert!(first.is_closed());
        assert_eq!(session.traffic_access().err().as_deref(), Some(NOT_LOGGED));
        session.active = Some(CasToken::from_cookie_unchecked("dummy=fixture", "fixture-a"));
        assert_eq!(session.traffic_permission("net_http_status", json!({})).await, Ok(Value::Bool(false)));
        assert_eq!(session.traffic_access().err().as_deref(), Some(TRAFFIC_CONSENT));
    }

    #[tokio::test]
    async fn http_commands_share_the_permission_and_return_booleans() {
        let st = AppState {
            session: Mutex::new(Session {
                active: Some(CasToken::from_cookie_unchecked("dummy=fixture", "fixture-a")),
                ..Session::default()
            }),
            generation: AtomicU64::new(0),
            vault: Vault(std::path::PathBuf::new()),
            credentials: CredentialVault::new("weihuda-http-permission-fixture"),
            plugins: None,
            evaluation_cache: Mutex::new(HashMap::new()),
            evaluation_confirmations: Mutex::new(HashMap::new()),
        };
        for op in ["electricity_compatible", "net_usage", "gym_grade_compatible", "gym_appointments_compatible"] {
            assert_eq!(query_with_session(op, json!({}), &st).await, Err(TRAFFIC_CONSENT.into()));
        }
        assert_eq!(query_with_session("net_http_enable", json!({"confirmed":true}), &st).await, Ok(Value::Bool(true)));
        let (_, first) = st.session.lock().await.traffic_access().unwrap();
        assert_eq!(query_with_session("net_http_disable", json!({"confirmed":true}), &st).await, Err(TRAFFIC_ARGS.into()));
        assert_eq!(query_with_session("net_http_status", json!({}), &st).await, Ok(Value::Bool(true)));
        assert!(query_with_session("electricity_compatible", json!({"room":"private"}), &st).await.unwrap_err().starts_with("invalid-args:"));
        for args in [json!({"xn":65535}), json!({"xn":2026,"allow_http":true}), json!({"xn":2026,"account":"private"})] {
            assert!(query_with_session("gym_grade_compatible", args, &st).await.unwrap_err().starts_with("invalid-args:"));
        }
        for args in [json!({"class_id":1}), json!({"allow_http":true}), json!({"account":"private"}), Value::Null] {
            let result = query_with_session("gym_appointments_compatible", args, &st).await;
            assert!(result.unwrap_err().starts_with("invalid-args:"));
        }
        for _ in 0..2 {
            assert_eq!(query_with_session("net_http_disable", json!({}), &st).await, Ok(Value::Bool(false)));
        }
        assert_eq!(query_with_session("net_http_status", json!({}), &st).await, Ok(Value::Bool(false)));
        assert!(first.is_closed());
        assert_eq!(query_with_session("gym_grade_compatible", json!({"xn":2026}), &st).await, Err(TRAFFIC_CONSENT.into()));
        assert_eq!(query_with_session("gym_appointments_compatible", json!({}), &st).await, Err(TRAFFIC_CONSENT.into()));
        assert_eq!(query_with_session("net_http_enable", json!({"confirmed":true}), &st).await, Ok(Value::Bool(true)));
        let (_, second) = st.session.lock().await.traffic_access().unwrap();
        assert!(!second.is_closed());
        assert!(first.is_closed());
    }

    #[tokio::test]
    async fn queued_http_commands_cannot_change_the_replacement_session() {
        use std::{future::Future, pin::pin, task::{Context, Waker}};

        let st = AppState {
            session: Mutex::new(Session {
                active: Some(CasToken::from_cookie_unchecked("dummy=fixture", "fixture-a")),
                ..Session::default()
            }),
            generation: AtomicU64::new(0),
            vault: Vault(std::path::PathBuf::new()),
            credentials: CredentialVault::new("weihuda-http-permission-fixture"),
            plugins: None,
            evaluation_cache: Mutex::new(HashMap::new()),
            evaluation_confirmations: Mutex::new(HashMap::new()),
        };
        for (op, args, replacement_enabled) in [
            ("net_http_enable", json!({"confirmed": true}), false),
            ("net_http_disable", json!({}), true),
        ] {
            let mut session = st.session.lock().await;
            let mut queued = pin!(query_with_session(op, args, &st));
            assert!(queued.as_mut().poll(&mut Context::from_waker(Waker::noop())).is_pending());
            session.clear(&st.generation).await;
            session.active = Some(CasToken::from_cookie_unchecked("dummy=fixture", "fixture-b"));
            if replacement_enabled {
                assert_eq!(session.traffic_permission("net_http_enable", json!({"confirmed": true})).await, Ok(Value::Bool(true)));
            }
            drop(session);

            assert_eq!(queued.await, Err(netflow_native::CANCELLED.into()));
            assert_eq!(query_with_session("net_http_status", json!({}), &st).await, Ok(Value::Bool(replacement_enabled)));
        }
    }

}

const PLUGIN_TRUSTED_KEY: [u8; 32] = [0xbe, 0x38, 0x9f, 0x53, 0x80, 0x23, 0x42, 0x8d, 0xf9, 0x78, 0xb8, 0x82, 0x6e, 0xe8, 0x8f, 0x0b, 0xb4, 0x67, 0xf4, 0xc5, 0x9a, 0x7a, 0x76, 0x2f, 0x75, 0x37, 0x6b, 0xb2, 0xb9, 0x26, 0xc7, 0x43];
const PLUGIN_CONFIRM: &str = "consent-required: 请确认本次插件管理操作。";
const PLUGIN_LIMIT: &str = "invalid-args: 插件请求参数无效或过大。";
const PLUGIN_EVAL_UNAVAILABLE: &str = "capability-unavailable: 此教学评价操作尚未接通。";
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PluginWriteConfirmation { confirmed: bool }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstalledPluginDto { id: String, name: String, version: String, enabled: bool, granted_permissions: BTreeSet<plugin_store::Capability>, installed_at: String }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PluginRuntimeDto { plugin_id: String, enabled: bool, granted_permissions: BTreeSet<plugin_store::Capability>, wasm_base64: String }
fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let a = chunk[0] as usize;
        let b = chunk.get(1).copied().unwrap_or(0) as usize;
        let c = chunk.get(2).copied().unwrap_or(0) as usize;
        out.push(TABLE[a >> 2] as char);
        out.push(TABLE[((a & 3) << 4) | (b >> 4)] as char);
        out.push(if chunk.len() > 1 { TABLE[((b & 15) << 2) | (c >> 6)] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[c & 63] as char } else { '=' });
    }
    out
}
fn plugin_id_ok(id: &str) -> bool { !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_') }
fn plugin_confirm(value: PluginWriteConfirmation) -> Result<(), String> { if value.confirmed { Ok(()) } else { Err(PLUGIN_CONFIRM.into()) } }
fn installed_dto(manifest: plugin_store::Manifest, state: plugin_store::PluginState) -> InstalledPluginDto { InstalledPluginDto { id: manifest.id, name: manifest.name, version: manifest.version, enabled: state.enabled, granted_permissions: state.granted_permissions, installed_at: String::new() } }
const PLUGIN_OFFLINE_PREVIEW: bool = cfg!(feature = "plugin-offline-preview");
const PREVIEW_READ_ONLY: &str = "只读预览禁止向学校暂存或提交评价。";
const STAGE_ONLY_SUBMIT_BLOCKED: &str = "评教暂存测试模式禁止最终提交评价。";
const EVALUATION_WRITE_UNKNOWN: &str = "评教写入结果无法确认，已锁定本任务；请在学校平台人工核对状态；此客户端会话中不会重试该任务。";
const STAGE_DUPLICATE: &str = "本课程已成功暂存，不能重复暂存；如需确认状态，请重新读取学校状态。";
const STAGE_IN_FLIGHT: &str = "本课程暂存请求正在处理中，已拒绝并发请求。";

const EVALUATION_STAGE_ONLY: bool = cfg!(feature = "plugin-evaluation-stage-preview");
fn evaluation_mode() -> &'static str {
    if PLUGIN_OFFLINE_PREVIEW { "read-only" } else if EVALUATION_STAGE_ONLY { "stage-only" } else { "normal" }
}
fn evaluation_capability_access(capability: &plugin_store::Capability, preview: bool) -> Result<(), &'static str> {
    use plugin_store::Capability::{EvaluationStage, EvaluationSubmit};
    if preview && matches!(capability, EvaluationStage | EvaluationSubmit) { return Err(PREVIEW_READ_ONLY); }
    if EVALUATION_STAGE_ONLY && matches!(capability, EvaluationSubmit) { return Err(STAGE_ONLY_SUBMIT_BLOCKED); }
    Ok(())
}

#[tauri::command]
fn plugin_preview_read_only() -> bool { PLUGIN_OFFLINE_PREVIEW }

#[tauri::command]
fn plugin_evaluation_preview_mode() -> &'static str { evaluation_mode() }

#[tauri::command]
async fn plugin_catalog(st: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "系统时间无效。")?.as_secs() as i64;
    let store = st.plugins.as_ref().ok_or("plugin-store-unavailable")?;
    #[cfg(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview"))]
    let catalog = store.offline_preview_catalog(now).map_err(|error| error.to_string())?;
    #[cfg(not(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview")))]
    let catalog = store.fetch_catalog(now).await.map_err(|error| error.to_string())?;
    let mut entries = Vec::with_capacity(catalog.entries.len());
    for entry in catalog.entries {
        let mut permissions = Vec::new();
        let mut has_write = false;
        for capability in &entry.manifest.permissions {
            if evaluation_capability_access(capability, PLUGIN_OFFLINE_PREVIEW).is_err() { continue; }
            let (name, mode, description) = match capability {
                plugin_store::Capability::Ui => ("ui", "read", "在微湖大内显示插件页面。"),
                plugin_store::Capability::EvaluationRead => ("evaluation_read", "read", "读取当前账号可评价任务、课程与评价维度。"),
                plugin_store::Capability::EvaluationStage | plugin_store::Capability::EvaluationSubmit => {
                    if has_write { continue; }
                    has_write = true;
                    ("evaluation_stage", "write", if EVALUATION_STAGE_ONLY { "经你逐次确认后暂存课程评价；此测试模式不会最终提交。" } else { "仅在你确认后暂存课程评价并提交任务。" })
                }
            };
            permissions.push(serde_json::json!({"capability":name,"mode":mode,"description":description}));
        }
        entries.push(serde_json::json!({
            "id":entry.manifest.id,"version":entry.manifest.version,"name":entry.manifest.name,
            "summary":entry.summary,"publisher":entry.publisher,"category":entry.category,
            "signature":if PLUGIN_OFFLINE_PREVIEW { "内置只读预览 · 已通过官方 Ed25519 签名验证" } else { "已通过官方 Ed25519 签名验证" },"permissions":permissions
        }));
    }
    Ok(entries)
}
#[tauri::command]
fn plugin_list_installed(st: State<'_, AppState>) -> Result<Vec<InstalledPluginDto>, String> { st.plugins.as_ref().ok_or("plugin-store-unavailable")?.list().map(|xs| xs.into_iter().map(|(m,s)| installed_dto(m,s)).collect()).map_err(|e| e.to_string()) }
#[tauri::command]
async fn plugin_install(plugin_id: String, confirmation: PluginWriteConfirmation, st: State<'_, AppState>) -> Result<InstalledPluginDto, String> {
    plugin_confirm(confirmation)?;
    if !plugin_id_ok(&plugin_id) { return Err(PLUGIN_LIMIT.into()); }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "系统时间无效。")?.as_secs() as i64;
    let store = st.plugins.as_ref().ok_or("plugin-store-unavailable")?;
    #[cfg(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview"))]
    store.install_offline_preview(now, &plugin_id).map_err(|error| error.to_string())?;
    #[cfg(not(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview")))]
    {
        let catalog = store.fetch_catalog(now).await.map_err(|error| error.to_string())?;
        store.download_and_install(&catalog, &plugin_id).await.map_err(|error| error.to_string())?;
    }
    let (manifest, state) = store.list().map_err(|error| error.to_string())?.into_iter().find(|(manifest, _)| manifest.id == plugin_id).ok_or("插件安装后状态丢失。")?;
    Ok(installed_dto(manifest, state))
}
#[tauri::command]
fn plugin_uninstall(plugin_id: String, confirmation: PluginWriteConfirmation, st: State<'_, AppState>) -> Result<(), String> { plugin_confirm(confirmation)?; if !plugin_id_ok(&plugin_id) { return Err(PLUGIN_LIMIT.into()); } st.plugins.as_ref().ok_or("plugin-store-unavailable")?.uninstall(&plugin_id).map_err(|e| e.to_string()) }
#[tauri::command]
fn plugin_set_enabled(plugin_id: String, enabled: bool, confirmation: PluginWriteConfirmation, st: State<'_, AppState>) -> Result<InstalledPluginDto, String> { plugin_confirm(confirmation)?; if !plugin_id_ok(&plugin_id) { return Err(PLUGIN_LIMIT.into()); } let (_,_,_) = st.plugins.as_ref().ok_or("plugin-store-unavailable")?.read_verified_module(&plugin_id).map_err(|e| e.to_string())?; let state=st.plugins.as_ref().ok_or("plugin-store-unavailable")?.set_state(&plugin_id, enabled, st.plugins.as_ref().ok_or("plugin-store-unavailable")?.list().map_err(|e|e.to_string())?.into_iter().find(|(m,_)|m.id==plugin_id).ok_or("插件未安装")?.1.granted_permissions).map_err(|e|e.to_string())?; let (m,_,_)=st.plugins.as_ref().ok_or("plugin-store-unavailable")?.read_verified_module(&plugin_id).map_err(|e|e.to_string())?; Ok(installed_dto(m,state)) }
#[tauri::command]
fn plugin_set_permission(plugin_id: String, capability: plugin_store::Capability, granted: bool, confirmation: PluginWriteConfirmation, st: State<'_, AppState>) -> Result<InstalledPluginDto, String> { plugin_confirm(confirmation)?; if granted { evaluation_capability_access(&capability, PLUGIN_OFFLINE_PREVIEW)?; } if !plugin_id_ok(&plugin_id) { return Err(PLUGIN_LIMIT.into()); } let state=st.plugins.as_ref().ok_or("plugin-store-unavailable")?.set_permission(&plugin_id, capability, granted).map_err(|e|e.to_string())?; let (m,_,_)=st.plugins.as_ref().ok_or("plugin-store-unavailable")?.read_verified_module(&plugin_id).map_err(|e|e.to_string())?; Ok(installed_dto(m,state)) }
#[tauri::command]
fn plugin_runtime_context(plugin_id: String, st: State<'_, AppState>) -> Result<PluginRuntimeDto, String> { if !plugin_id_ok(&plugin_id) { return Err(PLUGIN_LIMIT.into()); } let (m,s,wasm)=st.plugins.as_ref().ok_or("plugin-store-unavailable")?.read_verified_module(&plugin_id).map_err(|e|e.to_string())?; if !s.enabled { return Err("plugin-disabled: 插件未启用。".into()); } Ok(PluginRuntimeDto { plugin_id:m.id, enabled:s.enabled, granted_permissions:s.granted_permissions, wasm_base64:encode_base64(&wasm) }) }
const EVALUATION_CONFIRMATION_TTL: Duration = Duration::from_secs(10 * 60);
const EVALUATION_CONFIRM_REQUIRED: &str = "请先在 Windows 原生确认窗口中确认本评价批次。";

fn validate_evaluation_confirmation(
    authorization: Option<&EvaluationBatchAuthorization>,
    token: Option<&str>,
    plugin_id: &str,
    task_id: &str,
    batch_id: &str,
    course_ids: &[String],
    session_generation: u64,
    now: Instant,
) -> bool {
    let Some(authorization) = authorization else { return false };
    let requested: BTreeSet<String> = course_ids.iter().cloned().collect();
    token.is_some_and(|token| !token.is_empty())
        && authorization.plugin_id == plugin_id
        && authorization.task_id == task_id
        && authorization.batch_id == batch_id
        && authorization.course_ids == requested
        && requested.len() == course_ids.len()
        && authorization.session_generation == session_generation
        && authorization.expires_at > now
}

#[cfg(windows)]
fn confirm_evaluation_batch_native(plugin_id: &str, task_id: &str, batch_id: &str, course_names: &[String]) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, IDYES};
    let action = if EVALUATION_STAGE_ONLY { "确认后，只会逐门暂存以上课程，不会最终提交。只有点击“是”才会向学校发送暂存请求。" } else { "确认后，客户端将逐门暂存并提交以上课程。只有点击“是”才会向学校发送写入请求。" };
    let message = evaluation_batch_confirmation_text(plugin_id, task_id, batch_id, course_names, action);
    let title = "微湖大：确认评教批次";
    let message: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
    let title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe { MessageBoxW(std::ptr::null_mut(), message.as_ptr(), title.as_ptr(), MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND) == IDYES }
}

#[cfg(not(windows))]
fn confirm_evaluation_batch_native(_: &str, _: &str, _: &str, _: &[String]) -> bool { false }

fn evaluation_batch_confirmation_text(plugin_id: &str, task_id: &str, batch_id: &str, course_names: &[String], action: &str) -> String {
    let courses = course_names.iter().take(20).cloned().collect::<Vec<_>>().join("\n• ");
    let more = if course_names.len() > 20 { format!("\n……另有 {} 门课程", course_names.len() - 20) } else { String::new() };
    format!("插件“{plugin_id}”请求进行期终评价。\n评价任务：{task_id}\n批次：{batch_id}\n课程（{} 门）：\n• {courses}{more}\n\n{action}", course_names.len())
}

#[cfg(windows)]
fn confirm_evaluation_course_native(course_name: &str, detail: &Value, tree: &Value, draft: &evaluation_host::EvaluationDraft, has_prior_staged: bool) -> Result<bool, String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, IDYES};
    let text = evaluation_course_confirmation_text(course_name, tree, draft, has_prior_staged)?;
    let _ = detail;
    let title = "微湖大：确认暂存本课程";
    let text: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    Ok(unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND) == IDYES })
}
#[cfg(not(windows))]
fn confirm_evaluation_course_native(_: &str, _: &Value, _: &Value, _: &evaluation_host::EvaluationDraft, _: bool) -> Result<bool, String> { Ok(false) }

fn evaluation_course_confirmation_text(course_name: &str, tree: &Value, draft: &evaluation_host::EvaluationDraft, has_prior_staged: bool) -> Result<String, String> {
    let dimensions = tree.get("list").and_then(Value::as_array).ok_or_else(|| "评价维度数据无法确认，未发送写请求。".to_owned())?;
    let mut lines = Vec::new();
    for dimension in dimensions {
        let id = dimension.get("zbid").and_then(Value::as_str).ok_or_else(|| "评价维度标识缺失，未发送写请求。".to_owned())?;
        let label = dimension.get("zbmc").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).ok_or_else(|| "评价维度名称缺失，未发送写请求。".to_owned())?;
        let selected = draft.dimensions.get(id).ok_or_else(|| format!("维度“{label}”没有已验证的选项，未发送写请求。"))?;
        let choice_label = selected.as_str().ok_or_else(|| format!("维度“{label}”的选项格式无法确认，未发送写请求。"))?;
        let choices_raw = dimension.get("leveljson").ok_or_else(|| format!("维度“{label}”缺少选项数据，未发送写请求。"))?;
        let choices_value = match choices_raw { Value::String(raw) => serde_json::from_str::<Value>(raw).map_err(|_| format!("维度“{label}”选项无法解析，未发送写请求。"))?, other => other.clone() };
        let choices = choices_value.as_array().ok_or_else(|| format!("维度“{label}”选项格式无效，未发送写请求。"))?;
        let choice = choices.iter().find(|c| c.get("level").and_then(Value::as_str) == Some(choice_label)).ok_or_else(|| format!("维度“{label}”的选项无法映射，未发送写请求。"))?;
        let option = choice.get("level").and_then(Value::as_str).unwrap_or(choice_label);
        let comment = choice.get("dfyy").or_else(|| choice.get("text")).and_then(Value::as_str).unwrap_or("");
        lines.push(if comment.is_empty() { format!("• {label}：{option}") } else { format!("• {label}：{option}；文本：{comment}") });
    }
    if lines.is_empty() { return Err("没有可确认的评价维度，未发送写请求。".into()); }
    let cancel = if has_prior_staged { "取消仅停止本课程；此前已确认暂存的课程仍可能已写入学校。" } else { "取消后不会为本课程发送暂存请求。" };
    Ok(format!("即将暂存课程：{course_name}\n\n将发送的评价：\n{}\n\n确认仅暂存本课程，不会最终提交。{cancel}\n只有点击“是”才会发送本课程写请求。", lines.join("\n")))
}

fn new_evaluation_confirmation_token() -> Result<String, String> {
    use ring::rand::{SecureRandom, SystemRandom};
    let mut bytes = [0u8; 32];
    SystemRandom::new().fill(&mut bytes).map_err(|_| "无法生成评教确认凭据。".to_owned())?;
    Ok(encode_base64(&bytes))
}

#[tauri::command]
async fn plugin_capability(plugin_id: String, capability: plugin_store::Capability, operation: String, payload: Value, st: State<'_, AppState>) -> Result<Value, String> {
    if !plugin_id_ok(&plugin_id) || operation.len() > 64 || payload.to_string().len() > 64 * 1024 { return Err(PLUGIN_LIMIT.into()); }
    let required = match (&capability, operation.as_str()) {
        (plugin_store::Capability::Ui, "publishView") => plugin_store::Capability::Ui,
        (plugin_store::Capability::EvaluationRead, "listTasks" | "getTaskDetails") => plugin_store::Capability::EvaluationRead,
        (plugin_store::Capability::EvaluationStage, "stageCourseEvaluation" | "authorizeEvaluationBatch") => plugin_store::Capability::EvaluationStage,
        (plugin_store::Capability::EvaluationSubmit, "submitEvaluationTask") => plugin_store::Capability::EvaluationSubmit,
        _ => return Err(PLUGIN_LIMIT.into()),
    };
    evaluation_capability_access(&required, PLUGIN_OFFLINE_PREVIEW)?;
    st.plugins.as_ref().ok_or("plugin-store-unavailable")?.authorize(&plugin_id, required).map_err(|e| e.to_string())?;
    if operation == "publishView" { return Ok(Value::Null); }
    let epoch = st.generation.load(Ordering::SeqCst);
    let (cas, cancel) = {
        let mut session = st.session_at(epoch).await?;
        let cas = session.active_token().map_err(str::to_owned)?.clone();
        let cancel = session.evaluation_lifetime.get_or_insert_with(|| watch::channel(()).0).subscribe();
        (cas, cancel)
    };
    let service = evaluation::EvaluationService::new(&cas, cancel)?;
    if operation == "authorizeEvaluationBatch" {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        struct Request { task_id: String, course_ids: Vec<String>, batch_id: String }
        let request: Request = serde_json::from_value(payload).map_err(|_| PLUGIN_LIMIT.to_owned())?;
        let cache_key = (epoch, plugin_id.clone(), request.task_id.clone());
        let names = {
            let cache = st.evaluation_cache.lock().await;
            let task = cache.get(&cache_key).ok_or_else(|| PLUGIN_EVAL_UNAVAILABLE.to_owned())?;
            if !batch_scope_valid(task, &request.batch_id, &request.course_ids) { return Err(PLUGIN_LIMIT.into()); }
            request.course_ids.iter().map(|id| task.course_rows.iter().find(|row| row.get("xspjid").and_then(Value::as_str) == Some(id))
                .and_then(|row| row.get("kcmc")).and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| id.clone())).collect::<Vec<_>>()
        };
        if !confirm_evaluation_batch_native(&plugin_id, &request.task_id, &request.batch_id, &names) {
            return Err("evaluation-confirm-cancelled: 你取消了 Windows 原生评教批次确认。".into());
        }
        if st.generation.load(Ordering::SeqCst) != epoch { return Err("账号已切换，本次评教操作已取消。".into()); }
        let token = new_evaluation_confirmation_token()?;
        let now = Instant::now();
        let mut confirmations = st.evaluation_confirmations.lock().await;
        confirmations.retain(|_, authorization| authorization.expires_at > now && authorization.session_generation == epoch);
        if confirmations.len() >= 256 { return Err("待确认评教批次过多，请重新进入插件后再试。".into()); }
        confirmations.insert(token.clone(), EvaluationBatchAuthorization {
            plugin_id: plugin_id.clone(), task_id: request.task_id, batch_id: request.batch_id,
            course_ids: request.course_ids.into_iter().collect(), session_generation: epoch,
            expires_at: now + EVALUATION_CONFIRMATION_TTL,
        });
        drop(confirmations);
        return Ok(serde_json::json!({"confirmationToken":token}));
    }
    match operation.as_str() {
        "listTasks" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Request { xnxq: String, #[serde(rename = "pjfs")] _legacy_pjfs: Option<String> }
            let request: Request = serde_json::from_value(payload).map_err(|_| PLUGIN_LIMIT.to_owned())?;
            let query = evaluation::EvaluationTaskQuery {
                xnxq: request.xnxq,
                page: evaluation::EvaluationCourseListPageQuery { conditions: String::new(), custom: serde_json::json!({}), order_by: String::new(), pageIndex: 1, pageSize: 100, paginationEnable: true },
            };
            let data = service.list_tasks(&query).await?;
            if st.generation.load(Ordering::SeqCst) != epoch { return Err("账号已切换，本次评教操作已取消。".into()); }
            evaluation_host::normalize_tasks(&data, &query.xnxq).map_err(|e| e.to_string())
        }
        "getTaskDetails" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct Request { task_id: String, xnxq: String, pjfs: String }
            let request: Request = serde_json::from_value(payload).map_err(|_| PLUGIN_LIMIT.to_owned())?;
            if request.task_id.trim().is_empty() { return Err(PLUGIN_LIMIT.into()); }
            let query = evaluation::EvaluationCourseQuery {
                page: evaluation::EvaluationCourseListPageQuery { conditions: String::new(), custom: serde_json::json!({}), order_by: String::new(), pageIndex: 1, pageSize: 100, paginationEnable: true },
                kcmc: String::new(), jgxm: String::new(), taskid: request.task_id.clone(), xnxq: request.xnxq.clone(), pjfs: request.pjfs.clone(),
            };
            let data = service.list_courses(&query, evaluation::CourseDefinitionRoute::Standard).await?;
            let listed_course_rows = raw_rows(&data.0)?;
            let course_rows = match evaluation_pending_course_rows(&listed_course_rows) {
                Ok(rows) => rows,
                Err(error) => {
                    st.evaluation_cache.lock().await.remove(&(epoch, plugin_id, request.task_id));
                    return Err(error);
                }
            };
            if course_rows.is_empty() {
                st.evaluation_cache.lock().await.insert(
                    (epoch, plugin_id, request.task_id), CachedEvaluationTask::default(),
                );
                return Ok(serde_json::json!({"courses":[]}));
            }
            let library_data = service.task_libraries(&request.task_id).await?;
            let libraries = raw_rows(&library_data.0)?;
            let mut targets = std::collections::BTreeMap::new();
            let mut details = HashMap::new();
            let mut normalized_courses = Vec::with_capacity(course_rows.len());
            for course in &course_rows {
                let course_id = course.get("xspjid").and_then(Value::as_str).ok_or_else(|| PLUGIN_LIMIT.to_owned())?;
                let detail_query = evaluation::EvaluationCourseDetailQuery {
                    page: evaluation::EvaluationPageQuery { conditions: String::new(), order_by: String::new(), pageIndex: 1, pageSize: 10, paginationEnable: true },
                    keyword: String::new(), pjfs: request.pjfs.clone(), xnxq: request.xnxq.clone(), xspjid: course_id.to_owned(),
                };
                let detail_data = service.course_detail(&detail_query, evaluation::CourseDefinitionRoute::Standard).await?;
                let mut detail_rows = raw_rows(&detail_data.0)?;
                if detail_rows.len() != 1 { return Err("课程详情返回记录数异常，未执行写入。".into()); }
                let mut detail = detail_rows.remove(0);
                let category = row_string(&detail, "kcsxcode")?.or(row_string(course, "kcsxcode")?);
                let existing_lib = row_string(&detail, "libid")?.or(row_string(course, "libid")?);
                // As on the school page, prefer the assigned library, then the category,
                // then the school's first library for this task (not a local guess).
                let library = existing_lib.or_else(|| {
                    category.as_deref().and_then(|code| libraries.iter().find(|lib| lib.get("kclbcode").and_then(Value::as_str) == Some(code)))
                        .or_else(|| libraries.first())
                        .and_then(|lib| lib.get("id").and_then(Value::as_str))
                        .filter(|id| !id.is_empty()).map(str::to_owned)
                }).ok_or_else(|| "读取评价指标：学校未返回可用的任务指标库。".to_owned())?;
                if let Some(object) = detail.as_object_mut() { object.insert("libid".into(), Value::String(library.clone())); }
                let target_query = evaluation::EvaluationTargetQuery {
                    libid: Some(library), tkid: row_string(&detail, "tkid")?, taskid: course_id.to_owned(),
                    xnxqid: Some(request.xnxq.clone()), evaluation_type: "student_jdp".into(),
                    jxapid: row_string(&detail, "jxapid")?, jg0101id: row_string(&detail, "jg0101id")?,
                    libtaskid: Some(request.task_id.clone()), kkdwid: row_string(&detail, "kkdwid")?,
                    kclbcode: row_string(&detail, "kcsxcode")?,
                };
                let tree = service.target_tree(&target_query).await?;
                normalized_courses.push(evaluation_host::normalize_course(&detail, &tree.0).map_err(|e| e.to_string())?);
                targets.insert(course_id.to_owned(), tree.0);
                details.insert(course_id.to_owned(), serde_json::json!({"items":[detail]}));
            }
            if st.generation.load(Ordering::SeqCst) != epoch { return Err("账号已切换，本次评教操作已取消。".into()); }
            let cache_key = (epoch, plugin_id, request.task_id);
            let mut cache = CachedEvaluationTask { course_rows, course_details: details, target_trees: targets.into_iter().collect(), staged_courses: BTreeSet::new(), staging_courses: BTreeSet::new(), write_result_unknown: false, batch_id: None, batch_courses: BTreeSet::new() };
            let mut evaluation_cache = st.evaluation_cache.lock().await;
            if let Some(previous) = evaluation_cache.get(&cache_key) {
                if !previous.staging_courses.is_empty() { return Err("评教暂存请求仍在处理中，已拒绝并发刷新。".into()); }
                cache.staged_courses = previous.staged_courses.clone();
                cache.write_result_unknown = previous.write_result_unknown;
            }
            evaluation_cache.insert(cache_key, cache);
            Ok(serde_json::json!({"courses":normalized_courses}))
        }
        "stageCourseEvaluation" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct Request { task_id: String, course_id: String, course_ids: Vec<String>, evaluation: evaluation_host::EvaluationDraft, batch_id: String, native_confirmation_token: String }
            let request: Request = serde_json::from_value(payload).map_err(|_| PLUGIN_LIMIT.to_owned())?;
            if !request.course_ids.contains(&request.course_id) { return Err(PLUGIN_LIMIT.into()); }
            let cache_key = (epoch, plugin_id.clone(), request.task_id.clone());
            let token = request.native_confirmation_token.as_str();
            {
                let confirmations = st.evaluation_confirmations.lock().await;
                if !validate_evaluation_confirmation(confirmations.get(token), Some(token), &plugin_id, &request.task_id, &request.batch_id, &request.course_ids, epoch, Instant::now()) {
                    return Err(EVALUATION_CONFIRM_REQUIRED.into());
                }
            }
            let (detail, tree, has_prior_staged) = {
                let mut cache = st.evaluation_cache.lock().await;
                let task = cache.get_mut(&cache_key).ok_or_else(|| PLUGIN_EVAL_UNAVAILABLE.to_owned())?;
                if !batch_scope_valid(task, &request.batch_id, &request.course_ids) { return Err(PLUGIN_LIMIT.into()); }
                stage_course_state(task, &request.course_id).map_err(str::to_owned)?;
                let detail = task.course_details.get(&request.course_id).cloned().ok_or_else(|| PLUGIN_LIMIT.to_owned())?;
                let tree = task.target_trees.get(&request.course_id).cloned().ok_or_else(|| PLUGIN_EVAL_UNAVAILABLE.to_owned())?;
                let has_prior_staged = !task.staged_courses.is_empty();
                task.staging_courses.insert(request.course_id.clone());
                (detail, tree, has_prior_staged)
            };
            if st.generation.load(Ordering::SeqCst) != epoch {
                if let Some(task) = st.evaluation_cache.lock().await.get_mut(&cache_key) { task.staging_courses.remove(&request.course_id); }
                return Err("账号已切换，本次评教操作已取消。".into());
            }
            let write = match evaluation_host::build_course_payload_from_page_rows(&detail, &tree, &request.evaluation) {
                Ok(write) => write,
                Err(error) => { if let Some(task) = st.evaluation_cache.lock().await.get_mut(&cache_key) { task.staging_courses.remove(&request.course_id); } return Err(error.to_string()); }
            };
            let course_name = detail.get("kcmc").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).unwrap_or("（课程名称缺失）");
            match confirm_evaluation_course_native(course_name, &detail, &tree, &request.evaluation, has_prior_staged) {
                Ok(true) => {},
                Ok(false) => { if let Some(task) = st.evaluation_cache.lock().await.get_mut(&cache_key) { task.staging_courses.remove(&request.course_id); } return Err("evaluation-course-confirm-cancelled: 你取消了本课程暂存；".to_owned() + if has_prior_staged { "此前已确认暂存的课程仍可能已写入学校。" } else { "本课程未发送暂存请求。" }); },
                Err(error) => { if let Some(task) = st.evaluation_cache.lock().await.get_mut(&cache_key) { task.staging_courses.remove(&request.course_id); } return Err(error); }
            }
            if st.generation.load(Ordering::SeqCst) != epoch {
                if let Some(task) = st.evaluation_cache.lock().await.get_mut(&cache_key) { task.staging_courses.remove(&request.course_id); }
                return Err("账号已切换，本次操作尚未发送暂存请求。".into());
            }
            let result = service.stage_course(&write).await;
            let mut cache = st.evaluation_cache.lock().await;
            let task = cache.get_mut(&cache_key).ok_or_else(|| EVALUATION_WRITE_UNKNOWN.to_owned())?;
            task.staging_courses.remove(&request.course_id);
            match result {
                Ok(evaluation::EvaluationWriteStatus::Staged) if st.generation.load(Ordering::SeqCst) == epoch => {
                    task.batch_id = Some(request.batch_id); task.batch_courses = request.course_ids.into_iter().collect(); task.staged_courses.insert(request.course_id);
                    Ok(serde_json::json!({"status":"staged"}))
                }
                _ => { task.write_result_unknown = true; Err(EVALUATION_WRITE_UNKNOWN.into()) }
            }
        }
        "submitEvaluationTask" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct Request { task_id: String, course_ids: Vec<String>, batch_id: String, native_confirmation_token: String }
            let request: Request = serde_json::from_value(payload).map_err(|_| PLUGIN_LIMIT.to_owned())?;
            let cache_key = (epoch, plugin_id.clone(), request.task_id.clone());
            let token = request.native_confirmation_token.as_str();
            {
                let confirmations = st.evaluation_confirmations.lock().await;
                if !validate_evaluation_confirmation(confirmations.get(token), Some(token), &plugin_id, &request.task_id, &request.batch_id, &request.course_ids, epoch, Instant::now()) {
                    return Err(EVALUATION_CONFIRM_REQUIRED.into());
                }
            }
            let rows = {
                let cache = st.evaluation_cache.lock().await;
                let task = cache.get(&cache_key).ok_or_else(|| PLUGIN_EVAL_UNAVAILABLE.to_owned())?;
                if task.write_result_unknown { return Err(EVALUATION_WRITE_UNKNOWN.into()); }
                if !batch_ready_to_submit(task, &request.batch_id, &request.course_ids) { return Err(PLUGIN_EVAL_UNAVAILABLE.into()); }
                selected_course_rows(task, &request.course_ids).ok_or_else(|| PLUGIN_EVAL_UNAVAILABLE.to_owned())?
            };
            let submit = evaluation_host::build_submit_payload(&request.task_id, &rows).map_err(|e| e.to_string())?;
            let result = service.submit_task(&submit).await?;
            if st.generation.load(Ordering::SeqCst) != epoch { return Err("账号已切换，本次评教操作已取消。".into()); }
            if result != evaluation::EvaluationWriteStatus::TaskSubmitted { return Err(PLUGIN_EVAL_UNAVAILABLE.into()); }
            st.evaluation_confirmations.lock().await.remove(token);
            Ok(serde_json::json!({"status":"submitted"}))
        }
        _ => Err(PLUGIN_LIMIT.into()),
    }
}

fn batch_scope_valid(task: &CachedEvaluationTask, batch_id: &str, course_ids: &[String]) -> bool {
    let requested: BTreeSet<String> = course_ids.iter().cloned().collect();
    let known: BTreeSet<String> = task.course_rows.iter().filter_map(|row| row.get("xspjid").and_then(Value::as_str).map(str::to_owned)).collect();
    !batch_id.is_empty() && !requested.is_empty() && requested.len()==course_ids.len()
        && requested.is_subset(&known)
        && task.batch_id.as_deref().is_none_or(|id| id==batch_id)
        && (task.batch_courses.is_empty() || task.batch_courses==requested)
}

fn batch_ready_to_submit(task: &CachedEvaluationTask, batch_id: &str, course_ids: &[String]) -> bool {
    let requested: BTreeSet<String> = course_ids.iter().cloned().collect();
    batch_scope_valid(task,batch_id,course_ids)
        && task.batch_id.as_deref()==Some(batch_id)
        && !task.batch_courses.is_empty()
        && task.batch_courses==requested
        && task.staged_courses==requested
}

fn stage_course_state(task: &CachedEvaluationTask, course_id: &str) -> Result<(), &'static str> {
    if task.write_result_unknown { return Err(EVALUATION_WRITE_UNKNOWN); }
    if task.staged_courses.contains(course_id) { return Err(STAGE_DUPLICATE); }
    if task.staging_courses.contains(course_id) { return Err(STAGE_IN_FLIGHT); }
    Ok(())
}

fn selected_course_rows(task: &CachedEvaluationTask, course_ids: &[String]) -> Option<Vec<Value>> {
    let requested: BTreeSet<&str> = course_ids.iter().map(String::as_str).collect();
    if requested.is_empty() || requested.len() != course_ids.len() { return None; }
    let rows: Vec<Value> = task.course_rows.iter().filter(|row| row.get("xspjid").and_then(Value::as_str).is_some_and(|id| requested.contains(id))).cloned().collect();
    (rows.len() == requested.len()).then_some(rows)
}

fn evaluation_pending_course_rows(rows: &[Value]) -> Result<Vec<Value>, String> {
    rows.iter().filter_map(|row| match row.get("issubmit") {
        Some(Value::String(status)) if status == "1" => Some(Ok(row.clone())),
        Some(Value::String(status)) if status == "0" => None,
        Some(Value::String(status)) => Some(Err(format!("课程评价状态无法识别（issubmit={status:?}），已停止加载以保护已完成课程。"))),
        None => Some(Err("课程评价状态缺失（issubmit），已停止加载以保护已完成课程。".into())),
        Some(_) => Some(Err("课程评价状态类型无效（issubmit），仅接受字符串 \"1\" 或 \"0\"；已停止加载。".into())),
    }).collect()
}

fn raw_rows(value: &Value) -> Result<Vec<Value>, String> {
    value.as_array().or_else(|| value.get("items").and_then(Value::as_array)).cloned()
        .ok_or_else(|| "评教服务返回的课程列表格式无法识别。".into())
}

fn row_string(row: &Value, key: &str) -> Result<Option<String>, String> {
    match row.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(Value::Number(value)) => Ok(Some(value.to_string())),
        _ => Err(PLUGIN_LIMIT.into()),
    }
}
#[cfg(test)]
mod evaluation_batch_tests {
    use super::*;

    fn fixture() -> CachedEvaluationTask {
        CachedEvaluationTask {
            course_rows: vec![serde_json::json!({"xspjid":"course-a"}),serde_json::json!({"xspjid":"course-b"})],
            ..CachedEvaluationTask::default()
        }
    }

    #[test]
    fn retry_scope_is_fixed_to_unique_known_courses_and_batch() {
        let mut task=fixture();
        assert!(batch_scope_valid(&task,"batch-a",&["course-a".into(),"course-b".into()]));
        assert!(!batch_scope_valid(&task,"",&["course-a".into()]));
        assert!(!batch_scope_valid(&task,"batch-a",&["course-a".into(),"course-a".into()]));
        assert!(!batch_scope_valid(&task,"batch-a",&["unknown".into()]));
        task.batch_id=Some("batch-a".into());
        task.batch_courses=["course-a".to_owned(),"course-b".to_owned()].into_iter().collect();
        assert!(!batch_scope_valid(&task,"batch-b",&["course-a".into(),"course-b".into()]));
        assert!(!batch_scope_valid(&task,"batch-a",&["course-a".into()]));
    }

    #[test]
    fn confirmation_token_is_bound_to_plugin_task_batch_courses_and_session() {
        let authorization = EvaluationBatchAuthorization {
            plugin_id: "hnu-course-evaluation".into(), task_id: "task-a".into(), batch_id: "batch-a".into(),
            course_ids: ["course-a".to_owned(), "course-b".to_owned()].into_iter().collect(),
            session_generation: 7, expires_at: Instant::now() + Duration::from_secs(60),
        };
        let courses = vec!["course-a".to_owned(), "course-b".to_owned()];
        let now = Instant::now();
        assert!(validate_evaluation_confirmation(Some(&authorization), Some("opaque-token"), "hnu-course-evaluation", "task-a", "batch-a", &courses, 7, now));
        assert!(!validate_evaluation_confirmation(None, None, "hnu-course-evaluation", "task-a", "batch-a", &courses, 7, now));
        assert!(!validate_evaluation_confirmation(Some(&authorization), Some("opaque-token"), "other-plugin", "task-a", "batch-a", &courses, 7, now));
        assert!(!validate_evaluation_confirmation(Some(&authorization), Some("opaque-token"), "hnu-course-evaluation", "task-b", "batch-a", &courses, 7, now));
        assert!(!validate_evaluation_confirmation(Some(&authorization), Some("opaque-token"), "hnu-course-evaluation", "task-a", "batch-b", &courses, 7, now));
        assert!(!validate_evaluation_confirmation(Some(&authorization), Some("opaque-token"), "hnu-course-evaluation", "task-a", "batch-a", &courses, 8, now));
        assert!(!validate_evaluation_confirmation(Some(&authorization), Some("opaque-token"), "hnu-course-evaluation", "task-a", "batch-a", &courses, 7, authorization.expires_at));
        assert!(!validate_evaluation_confirmation(Some(&authorization), Some("opaque-token"), "hnu-course-evaluation", "task-a", "batch-a", &["course-a".into()], 7, now));
    }

    #[test]
    fn final_submit_rows_include_only_the_confirmed_selected_courses() {
        let task = fixture();
        let selected = selected_course_rows(&task, &["course-b".into()]).unwrap();
        assert_eq!(selected.len(), 1);
        assert_eq!(selected[0]["xspjid"], "course-b");
        assert!(selected_course_rows(&task, &["course-b".into(), "course-b".into()]).is_none());
        assert!(selected_course_rows(&task, &["missing".into()]).is_none());
    }

    #[test]
    fn pending_course_filter_keeps_only_explicitly_pending_rows() {
        let rows = vec![
            serde_json::json!({"xspjid":"pending", "issubmit":"1"}),
            serde_json::json!({"xspjid":"completed", "issubmit":"0"}),
        ];
        let pending = evaluation_pending_course_rows(&rows).unwrap();
        assert_eq!(pending, vec![serde_json::json!({"xspjid":"pending", "issubmit":"1"})]);
    }

    #[test]
    fn pending_course_filter_rejects_missing_unknown_and_wrong_type_status() {
        for row in [
            serde_json::json!({"xspjid":"missing"}),
            serde_json::json!({"xspjid":"unknown", "issubmit":"2"}),
            serde_json::json!({"xspjid":"number", "issubmit":1}),
            serde_json::json!({"xspjid":"null", "issubmit":null}),
        ] {
            assert!(evaluation_pending_course_rows(&[row]).is_err());
        }
    }

    #[test]
    fn completed_course_cannot_be_selected_for_submission() {
        let rows = evaluation_pending_course_rows(&[
            serde_json::json!({"xspjid":"pending", "issubmit":"1"}),
            serde_json::json!({"xspjid":"completed", "issubmit":"0"}),
        ]).unwrap();
        let task = CachedEvaluationTask { course_rows: rows, ..CachedEvaluationTask::default() };
        assert!(selected_course_rows(&task, &["completed".into()]).is_none());
        assert_eq!(selected_course_rows(&task, &["pending".into()]).unwrap().len(), 1);
    }

    #[test]
    fn staging_guard_rejects_duplicate_concurrent_and_unknown_writes() {
        let mut task = fixture();
        task.staged_courses.insert("course-a".into());
        assert_eq!(stage_course_state(&task, "course-a"), Err(STAGE_DUPLICATE));
        task.staging_courses.insert("course-b".into());
        assert_eq!(stage_course_state(&task, "course-b"), Err(STAGE_IN_FLIGHT));
        task.write_result_unknown = true;
        assert_eq!(stage_course_state(&task, "course-c"), Err(EVALUATION_WRITE_UNKNOWN));
    }

    #[test]
    fn stage_only_confirmation_text_is_explicit_and_batch_copy_is_testable() {
        let text = evaluation_batch_confirmation_text("hnu-course-evaluation", "task", "batch", &["课程甲".into()], "确认后，只会暂存，不会最终提交。");
        assert!(text.contains("只会暂存，不会最终提交"));
        let tree = serde_json::json!({"list":[{"zbid":"d1","zbmc":"教学态度","leveljson":"[{\"level\":\"非常满意\",\"dfyy\":\"文字意见\"}]"}]});
        let draft = crate::evaluation_host::EvaluationDraft { dimensions: std::collections::BTreeMap::from([("d1".into(), serde_json::json!("非常满意"))]) };
        let text = evaluation_course_confirmation_text("课程甲", &tree, &draft, false).unwrap();
        assert!(text.contains("教学态度：非常满意；文本：文字意见"));
        assert!(text.contains("不会为本课程发送暂存请求"));
        assert!(evaluation_course_confirmation_text("课程甲", &tree, &draft, true).unwrap().contains("此前已确认暂存的课程"));
    }

    #[test]
    fn final_submit_waits_for_every_selected_course_and_retry_skips_successes() {
        let mut task=fixture();
        task.batch_id=Some("batch-a".into());
        task.batch_courses=["course-a".to_owned(),"course-b".to_owned()].into_iter().collect();
        task.staged_courses.insert("course-a".into());
        let selected=vec!["course-a".to_owned(),"course-b".to_owned()];
        assert!(!batch_ready_to_submit(&task,"batch-a",&selected));
        assert!(task.staged_courses.contains("course-a"));
        task.staged_courses.insert("course-b".into());
        assert!(batch_ready_to_submit(&task,"batch-a",&selected));
        assert!(!batch_ready_to_submit(&task,"batch-a",&["course-a".into()]));
    }
}

#[cfg(test)]
mod plugin_host_tests {
    use super::{encode_base64, evaluation_capability_access, evaluation_mode, EVALUATION_STAGE_ONLY, PLUGIN_OFFLINE_PREVIEW, PREVIEW_READ_ONLY, STAGE_ONLY_SUBMIT_BLOCKED};
    use crate::plugin_store::Capability;

    #[test]
    fn read_only_preview_blocks_all_evaluation_write_capabilities() {
        for write in [Capability::EvaluationStage, Capability::EvaluationSubmit] {
            assert_eq!(evaluation_capability_access(&write, true), Err(PREVIEW_READ_ONLY));
            let expected = if EVALUATION_STAGE_ONLY && matches!(write, Capability::EvaluationSubmit) { Err(STAGE_ONLY_SUBMIT_BLOCKED) } else { Ok(()) };
            assert_eq!(evaluation_capability_access(&write, false), expected);
        }
        for read in [Capability::Ui, Capability::EvaluationRead] {
            assert_eq!(evaluation_capability_access(&read, true), Ok(()));
        }
    }

    #[test]
    fn stage_only_mode_rejects_submit_capability_and_mode_is_reported() {
        assert_eq!(evaluation_mode(), if PLUGIN_OFFLINE_PREVIEW { "read-only" } else if EVALUATION_STAGE_ONLY { "stage-only" } else { "normal" });
        if EVALUATION_STAGE_ONLY && !PLUGIN_OFFLINE_PREVIEW {
            assert_eq!(evaluation_capability_access(&Capability::EvaluationSubmit, false), Err(STAGE_ONLY_SUBMIT_BLOCKED));
            assert_eq!(evaluation_capability_access(&Capability::EvaluationStage, false), Ok(()));
            assert_eq!(evaluation_capability_access(&Capability::EvaluationRead, false), Ok(()));
        }
    }

    #[test]
    fn runtime_context_uses_standard_base64() {
        assert_eq!(encode_base64(b"Wasm"), "V2FzbQ==");
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::PendingUpdate::default())
        .setup(|app| {
            app.manage(AppState {
                session: Mutex::new(Session::default()),
                generation: AtomicU64::new(0),
                vault: Vault(app.path().app_local_data_dir()?),
                credentials: CredentialVault::new(&app.config().identifier),
                plugins: Some(plugin_store::PluginStore::new(app.path().app_local_data_dir()?.join(if PLUGIN_OFFLINE_PREVIEW { "plugin-store-offline-preview" } else { "plugin-store" }), vec![PLUGIN_TRUSTED_KEY]).map_err(std::io::Error::other)?),
                evaluation_cache: Mutex::new(HashMap::new()),
                evaluation_confirmations: Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            auth::auth_status, auth::login, auth::verify, auth::logout,
            auth::resume_login, auth::clear_session, auth::enable_auto_relogin, auth::set_auto_relogin_retention, auth::disable_auto_relogin,
            query, open_reference, reports::save_diagnostics,
            updates::check_for_update, updates::install_update,
            plugin_catalog, plugin_list_installed, plugin_install, plugin_uninstall, plugin_set_enabled, plugin_set_permission, plugin_runtime_context, plugin_capability, plugin_preview_read_only, plugin_evaluation_preview_mode,
        ])
        .run(tauri::generate_context!())
        .expect("无法启动校园桌面");
}
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod auth;
mod evaluation;
#[cfg(all(windows, feature = "enrollment-plugin-host"))]
mod enrollment_live;
mod enrollment_plan;
mod enrollment_host;
mod evaluation_auth;
mod evaluation_host;
mod evaluation_ordinary_submit;
mod evaluation_page;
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
use tokio::{sync::{Mutex, watch},time::{sleep, timeout}};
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
    evaluation_profile: Option<[u8; 16]>,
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
        self.evaluation_profile = None;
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
    enrollment_plans: std::sync::Mutex<enrollment_plan::PlanBook>,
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
    final_reads: HashMap<String, FinalCourseRead>,
    staged_payloads: HashMap<String, evaluation::EvaluationCoursePayload>,
    finalizing: bool,
    finalized: bool,
    finalized_courses: BTreeSet<String>,
    staged_courses: BTreeSet<String>,
    staging_courses: BTreeSet<String>,
    write_result_unknown: bool,
    batch_id: Option<String>,
    batch_courses: BTreeSet<String>,
}

#[derive(Clone, Debug)]
struct FinalCourseRead {
    detail: evaluation::EvaluationCourseDetailQuery,
    tree: evaluation::EvaluationTargetQuery,
    loaded_at: Instant,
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

const SNAPSHOT_CANCELLED:&str="账号已切换，本次快照已取消。";

#[tauri::command]
async fn query_snapshot_read(session_generation:Option<u64>,st:State<'_,AppState>)->Result<Vec<vault::QuerySnapshot>,String>{
    let (account,epoch,vault)={
        let session=st.session.lock().await;
        let epoch=st.generation.load(Ordering::SeqCst);
        if session_generation.is_some_and(|expected|expected!=epoch){return Err(SNAPSHOT_CANCELLED.into());}
        let account=session.active_token().map_err(str::to_string)?.stu_id().to_owned();
        (account,epoch,st.vault.clone())
    };
    let snapshots=tokio::task::spawn_blocking(move||vault.read_query_snapshots(&account)).await.map_err(|_|"无法读取本地查询快照。".to_string())??;
    if st.generation.load(Ordering::SeqCst)!=epoch{return Err(SNAPSHOT_CANCELLED.into());}
    Ok(snapshots)
}

#[tauri::command]
async fn query_snapshot_write(key:String,time:u64,value:Value,session_generation:Option<u64>,st:State<'_,AppState>)->Result<(),String>{
    let (account,epoch,vault)={
        let session=st.session.lock().await;
        let epoch=st.generation.load(Ordering::SeqCst);
        if session_generation.is_some_and(|expected|expected!=epoch){return Err(SNAPSHOT_CANCELLED.into());}
        let account=session.active_token().map_err(str::to_string)?.stu_id().to_owned();
        (account,epoch,st.vault.clone())
    };
    tokio::task::spawn_blocking(move||vault.write_query_snapshot(&account,vault::QuerySnapshot{key,time,value})).await.map_err(|_|"无法保存本地查询快照。".to_string())??;
    if st.generation.load(Ordering::SeqCst)!=epoch{return Err(SNAPSHOT_CANCELLED.into());}
    Ok(())
}
#[tauri::command]
async fn clear_query_snapshots(expected_account:Option<String>,st:State<'_,AppState>)->Result<(),String>{
    let (account,vault,plugins)={
        let session=st.session.lock().await;
        let account=match session.active.as_ref() {
            Some(token) => {
                let account=token.stu_id().to_owned();
                if expected_account.as_deref()!=Some(account.as_str()){return Err("账号已切换，本次清除已取消。".into());}
                Some(account)
            }
            None => {
                if expected_account.is_some(){return Err("账号已切换，本次清除已取消。".into());}
                None
            }
        };
        (account,st.vault.clone(),st.plugins.clone())
    };
    tokio::task::spawn_blocking(move||{
        vault.clear_query_snapshots(account.as_deref())?;
        if let Some(plugins)=plugins {
            if let Some(account)=account.as_deref() { plugins.clear_account_query_snapshots(account).map_err(|_|"无法清除插件查询快照。".to_string())?; }
            else { plugins.clear_all_query_snapshots().map_err(|_|"无法清除插件查询快照。".to_string())?; }
        }
        Ok(())
    }).await.map_err(|_|"无法清除本机查询快照。".to_string())?
}async fn query_with_session(op: &str, args: Value, st: &AppState) -> Result<Value, String> {
    // Keep queued requests bound to the login that was current when they arrived.
    let epoch = st.generation.load(Ordering::SeqCst);
    if matches!(op, "net_http_status" | "net_http_enable" | "net_http_disable") {
        return st.session_at(epoch).await?.traffic_permission(op, args).await;
    }

    let (result, permission) = if netflow_native::handles(op) {
        let read = netflow_data::request(op, args).map_err(|_| TRAFFIC_ARGS)?;
        let (cas, permission) = st.session_at(epoch).await?.traffic_access()?;
        let result = permission.read(&cas, read).await;
        let result = permission.run(auth::confirm_traffic_expiry(&cas, result)).await;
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
            enrollment_plans: Default::default(),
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
            enrollment_plans: Default::default(),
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
const PLUGIN_CONFIRM: &str = "consent-required: 请先确认此操作。";
const PLUGIN_LIMIT: &str = "invalid-args: 插件请求无效或过大。";
const PLUGIN_EVAL_UNAVAILABLE: &str = "capability-unavailable: 此教学评价操作尚未接通。";
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PluginWriteConfirmation { confirmed: bool }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstalledPluginDto { id: String, name: String, version: String, enabled: bool, granted_permissions: BTreeSet<plugin_store::Capability>, declared_permissions: BTreeSet<plugin_store::Capability>, installed_at: String }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PluginRuntimeDto {
    plugin_id: String,
    enabled: bool,
    granted_permissions: BTreeSet<plugin_store::Capability>,
    wasm_base64: String,
    session_generation: u64,
}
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
fn installed_dto(manifest: plugin_store::Manifest, state: plugin_store::PluginState) -> InstalledPluginDto {
    let declared_permissions = manifest.permissions.into_iter()
        .filter(|capability| evaluation_capability_access(capability, PLUGIN_OFFLINE_PREVIEW).is_ok())
        .collect();
    InstalledPluginDto { id: manifest.id, name: manifest.name, version: manifest.version, enabled: state.enabled, granted_permissions: state.granted_permissions, declared_permissions, installed_at: String::new() }
}
const PLUGIN_OFFLINE_PREVIEW: bool = cfg!(feature = "plugin-offline-preview");
const PREVIEW_READ_ONLY: &str = "只读预览禁止向学校暂存或提交评价。";
const STAGE_ONLY_SUBMIT_BLOCKED: &str = "评教暂存测试模式禁止最终提交评价。";
const SUBMIT_WORKFLOW_UNVERIFIED: &str = "当前版本只支持暂存。最终提交方式尚未验证，未向学校发送最终提交请求。";
const EVALUATION_WRITE_UNKNOWN: &str = "evaluation-write-result-unknown: 无法确认学校是否已保存。本次登录不会再提交此任务，请到学校评教平台核对。";
const EVALUATION_TASKS_INCOMPLETE: &str = "学校返回的评教任务不完整，请重试。";
const EVALUATION_COURSES_INCOMPLETE: &str = "学校返回的评教课程不完整，请重试。";
const EVALUATION_COURSE_STATUS_UNKNOWN: &str = "无法确认课程是否已评价，请重新查询。";
const STAGE_DUPLICATE: &str = "本课程已成功暂存，不能重复暂存；如需确认状态，请重新读取学校状态。";
const STAGE_IN_FLIGHT: &str = "本任务已有课程暂存请求正在处理中，已拒绝并发请求。";

const EVALUATION_STAGE_ONLY: bool = cfg!(feature = "plugin-evaluation-stage-preview");
const EVALUATION_FINAL_SUBMIT_ENABLED: bool = cfg!(feature = "plugin-evaluation-submit")
    && !PLUGIN_OFFLINE_PREVIEW && !EVALUATION_STAGE_ONLY;
fn evaluation_mode() -> &'static str {
    if PLUGIN_OFFLINE_PREVIEW { "read-only" } else if EVALUATION_FINAL_SUBMIT_ENABLED { "normal" } else { "stage-only" }
}

// Finalization is enabled only by the explicitly selected production or isolated preview feature; offline and stage-only builds stay blocked.
fn evaluation_final_submission_access() -> Result<(), &'static str> {
    if PLUGIN_OFFLINE_PREVIEW { return Err(PREVIEW_READ_ONLY); }
    if EVALUATION_FINAL_SUBMIT_ENABLED { return Ok(()); }
    Err(if EVALUATION_STAGE_ONLY { STAGE_ONLY_SUBMIT_BLOCKED } else { SUBMIT_WORKFLOW_UNVERIFIED })
}

fn evaluation_capability_access(capability: &plugin_store::Capability, preview: bool) -> Result<(), &'static str> {
    use plugin_store::Capability::{EvaluationStage, EvaluationSubmit};
    if preview && matches!(capability, EvaluationStage | EvaluationSubmit) { return Err(PREVIEW_READ_ONLY); }
    if matches!(capability, EvaluationSubmit) { return evaluation_final_submission_access(); }
    if matches!(capability, plugin_store::Capability::EnrollmentRead | plugin_store::Capability::EnrollmentSubmit)
        && (preview || !ENROLLMENT_PLUGIN_HOST) {
        return Err("此版本没有启用选课插件宿主。");
    }
    Ok(())
}

const ENROLLMENT_PLUGIN_HOST: bool = cfg!(feature = "enrollment-plugin-host");

#[cfg(not(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview")))]
async fn current_plugin_directory(store: &plugin_store::PluginStore, now: i64) -> Result<plugin_store::PluginDirectory, String> {
    use plugin_store::Capability::*;
    let candidates = [Ui, EvaluationRead, EvaluationStage, EvaluationSubmit, StorageLocal, EnrollmentRead, EnrollmentSubmit];
    let supported: Vec<_> = candidates.into_iter().filter(|capability| evaluation_capability_access(capability, false).is_ok()).collect();
    store.fetch_directory(now, env!("CARGO_PKG_VERSION"), 1, &supported).await.map_err(|error| error.directory_message().into())
}

#[tauri::command]
fn plugin_preview_read_only() -> bool { PLUGIN_OFFLINE_PREVIEW }

#[tauri::command]
fn plugin_evaluation_preview_mode() -> &'static str { evaluation_mode() }

#[tauri::command]
async fn plugin_catalog(st: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "系统时间无效。")?.as_secs() as i64;
    let store = st.plugins.as_ref().ok_or("plugin-store-unavailable")?;
    #[cfg(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview"))]
    let catalog_entries = store.offline_preview_catalog(now).map_err(|error| error.to_string())?.entries.into_iter().map(plugin_store::DirectoryEntry::from_legacy).collect::<Vec<_>>();
    #[cfg(not(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview")))]
    let catalog_entries = current_plugin_directory(store, now).await?.entries;
    let mut entries = Vec::with_capacity(catalog_entries.len());
    for entry in catalog_entries {
        let mut permissions = Vec::new();
        let mut has_write = false;
        let known_permissions = entry.manifest.known_permissions();
        for capability in &known_permissions {
            if evaluation_capability_access(capability, PLUGIN_OFFLINE_PREVIEW).is_err() { continue; }
            let (name, mode, description) = match capability {
                plugin_store::Capability::Ui => ("ui", "read", "在微湖大内显示插件页面。"),
                plugin_store::Capability::EvaluationRead => ("evaluation_read", "read", "读取本人评教任务，含课程和评价指标。"),
                plugin_store::Capability::EnrollmentRead => ("enrollment_read", "read", "读取本账号的选课轮次和教学班。教务连接使用 HTTP（明文）。"),
                plugin_store::Capability::EnrollmentSubmit => ("enrollment_submit", "write", "按你确认的课程、顺序和时间提交选课。"),
                plugin_store::Capability::StorageLocal => ("storage_local", "write", "仅在本机保存当前账号的草稿。"),
                plugin_store::Capability::EvaluationStage | plugin_store::Capability::EvaluationSubmit => {
                    if has_write { continue; }
                    has_write = true;
                    ("evaluation_stage", "write", if EVALUATION_FINAL_SUBMIT_ENABLED { "暂存和最终提交分别确认。" } else { "经你逐次确认后暂存课程评价；此版本不会最终提交。" })
                }
            };
            permissions.push(serde_json::json!({"capability":name,"mode":mode,"description":description}));
        }
        entries.push(serde_json::json!({
            "id":entry.manifest.id,"version":entry.manifest.version,"name":entry.manifest.name,
            "summary":entry.summary,"publisher":entry.publisher,"category":entry.category,
            "minHostVersion":entry.min_host_version,"incompatibility":entry.incompatibility,
            "unsupportedPermissions":entry.manifest.permissions.iter().filter(|name| !known_permissions.iter().any(|cap| cap.name() == name.as_str())).collect::<Vec<_>>(),
            "signature":if PLUGIN_OFFLINE_PREVIEW { "内置只读预览 · 已通过官方 Ed25519 签名验证" } else { "目录已通过官方签名验证" },"permissions":permissions
        }));
    }
    Ok(entries)
}
#[tauri::command]
fn plugin_list_installed(st: State<'_, AppState>) -> Result<Vec<InstalledPluginDto>, String> { st.plugins.as_ref().ok_or("plugin-store-unavailable")?.list().map(|xs| xs.into_iter().map(|(m,s)| installed_dto(m,s)).collect()).map_err(|e| e.user_message().into()) }
#[tauri::command]
async fn plugin_install(plugin_id: String, preserve_state: Option<bool>, confirmation: PluginWriteConfirmation, st: State<'_, AppState>) -> Result<InstalledPluginDto, String> {
    plugin_confirm(confirmation)?;
    if !plugin_id_ok(&plugin_id) { return Err(PLUGIN_LIMIT.into()); }
    let _mutation = enrollment_host::reserve_plugin_mutation(&st, &plugin_id, false)?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "系统时间无效。")?.as_secs() as i64;
    let store = st.plugins.as_ref().ok_or("plugin-store-unavailable")?;
    #[cfg(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview"))]
    store.install_offline_preview(now, &plugin_id, preserve_state.unwrap_or(false)).map_err(|error| error.to_string())?;
    #[cfg(not(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview")))]
    {
        let directory = current_plugin_directory(store, now).await?;
        if let Some(reason) = directory.entries.iter().find(|entry| entry.manifest.id == plugin_id).and_then(|entry| entry.incompatibility.as_ref()) {
            return Err(reason.clone());
        }
        store.download_directory_and_install(&directory, &plugin_id, preserve_state.unwrap_or(false)).await.map_err(|error| error.user_message())?;
    }
    let (manifest, state) = store.list().map_err(|error| error.user_message())?.into_iter().find(|(manifest, _)| manifest.id == plugin_id).ok_or("无法读取安装结果，请刷新插件中心。")?;
    Ok(installed_dto(manifest, state))
}
#[tauri::command]
fn plugin_uninstall(plugin_id: String, confirmation: PluginWriteConfirmation, st: State<'_, AppState>) -> Result<(), String> {
    plugin_confirm(confirmation)?;
    if !plugin_id_ok(&plugin_id) { return Err(PLUGIN_LIMIT.into()); }
    let _mutation = enrollment_host::reserve_plugin_mutation(&st, &plugin_id, true)?;
    st.plugins.as_ref().ok_or("plugin-store-unavailable")?.uninstall(&plugin_id).map_err(|e| e.user_message().into())
}
#[tauri::command]
fn plugin_set_enabled(plugin_id: String, enabled: bool, confirmation: PluginWriteConfirmation, st: State<'_, AppState>) -> Result<InstalledPluginDto, String> {
    plugin_confirm(confirmation)?;
    if !plugin_id_ok(&plugin_id) { return Err(PLUGIN_LIMIT.into()); }
    let _mutation = enrollment_host::reserve_plugin_mutation(&st, &plugin_id, !enabled)?;
    let store = st.plugins.as_ref().ok_or("plugin-store-unavailable")?;
    let (manifest, state) = store.set_enabled(&plugin_id, enabled, |capability| {
        evaluation_capability_access(capability, PLUGIN_OFFLINE_PREVIEW).is_ok()
    }).map_err(|error| error.user_message())?;
    Ok(installed_dto(manifest, state))
}
#[tauri::command]
fn plugin_set_permission(plugin_id: String, capability: plugin_store::Capability, granted: bool, confirmation: PluginWriteConfirmation, st: State<'_, AppState>) -> Result<InstalledPluginDto, String> {
    plugin_confirm(confirmation)?;
    if granted { evaluation_capability_access(&capability, PLUGIN_OFFLINE_PREVIEW)?; }
    if !plugin_id_ok(&plugin_id) { return Err(PLUGIN_LIMIT.into()); }
    let _mutation = enrollment_host::reserve_plugin_mutation(&st, &plugin_id, false)?;
    let store = st.plugins.as_ref().ok_or("plugin-store-unavailable")?;
    let state = store.set_permission(&plugin_id, capability, granted).map_err(|e| e.user_message())?;
    let (manifest, _, _) = store.read_verified_module(&plugin_id).map_err(|e| e.user_message())?;
    Ok(installed_dto(manifest, state))
}
#[tauri::command]
fn plugin_runtime_context(plugin_id: String, st: State<'_, AppState>) -> Result<PluginRuntimeDto, String> {
    if !plugin_id_ok(&plugin_id) { return Err(PLUGIN_LIMIT.into()); }
    let session_generation = st.generation.load(Ordering::SeqCst);
    let (manifest, state, wasm) = st.plugins.as_ref().ok_or("plugin-store-unavailable")?
        .read_verified_module(&plugin_id).map_err(|error| error.user_message())?;
    if !state.enabled { return Err("plugin-disabled: 插件未启用。".into()); }
    Ok(PluginRuntimeDto {
        plugin_id: manifest.id, enabled: state.enabled, granted_permissions: state.granted_permissions,
        wasm_base64: encode_base64(&wasm), session_generation,
    })
}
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
fn confirm_evaluation_batch_native(course_names: &[String]) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, IDYES};
    let message = evaluation_batch_confirmation_text(course_names, EVALUATION_FINAL_SUBMIT_ENABLED);
    let title = "微湖大：确认评教暂存范围";
    let message: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
    let title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe { MessageBoxW(std::ptr::null_mut(), message.as_ptr(), title.as_ptr(), MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND) == IDYES }
}

#[cfg(not(windows))]
fn confirm_evaluation_batch_native(_: &[String]) -> bool { false }

fn evaluation_batch_confirmation_text(course_names: &[String], final_submission_enabled: bool) -> String {
    let courses = course_names.iter().take(20).cloned().collect::<Vec<_>>().join("\n• ");
    let more = if course_names.len() > 20 { format!("\n……另有 {} 门课程", course_names.len() - 20) } else { String::new() };
    let final_submission = if final_submission_enabled { "最终提交另行确认。" } else { "不会最终提交。" };
    format!("课程（{} 门）：\n• {courses}{more}\n\n将逐门确认并把评价保存为学校草稿。{final_submission}", course_names.len())
}

#[cfg(windows)]
fn confirm_evaluation_course_native(course_name: &str, normalized_course: &Value, payload: &evaluation::EvaluationCoursePayload, has_prior_staged: bool) -> Result<bool, String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, IDYES};
    let text = evaluation_course_confirmation_text(course_name, normalized_course, payload, has_prior_staged)?;
    let title = "微湖大：确认暂存本课程";
    let text: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    Ok(unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND) == IDYES })
}
#[cfg(not(windows))]
fn confirm_evaluation_course_native(_: &str, _: &Value, _: &evaluation::EvaluationCoursePayload, _: bool) -> Result<bool, String> { Ok(false) }

fn safe_confirmation_text(value: &str, field: &str) -> Result<String, String> {
    if value.contains('\0') {
        return Err(format!("{field}包含无效字符，未发送写请求。"));
    }
    // Existing whitespace-only values are sent verbatim, so do not hide them.
    if !value.is_empty() && value.trim().is_empty() {
        return Ok(value.chars().map(|c| format!("\\u{{{:04X}}}", c as u32)).collect());
    }
    let mut escaped = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '\\' => escaped.push_str("\\\\"),
            '\n' => escaped.push_str("\\n"),
            '\r' => escaped.push_str("\\r"),
            '\t' => escaped.push_str("\\t"),
            '\u{2028}' | '\u{2029}'
            | '\u{061c}' | '\u{200e}' | '\u{200f}'
            | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{206f}' => {
                use std::fmt::Write;
                write!(escaped, "\\u{{{:04X}}}", character as u32).expect("writing to String cannot fail");
            }
            character if character.is_control() => {
                use std::fmt::Write;
                write!(escaped, "\\u{{{:04X}}}", character as u32).expect("writing to String cannot fail");
            }
            character => escaped.push(character),
        }
    }
    Ok(escaped)
}

fn required_confirmation_string<'a>(value: &'a Value, field: &str) -> Result<&'a str, String> {
    value.as_str().ok_or_else(|| format!("{field}不是文本，未发送写请求。"))
}

fn evaluation_course_confirmation_text(course_name: &str, normalized_course: &Value, payload: &evaluation::EvaluationCoursePayload, has_prior_staged: bool) -> Result<String, String> {
    let dimensions = normalized_course.get("dimensions").and_then(Value::as_array).ok_or_else(|| "评价维度数据无法确认，未发送写请求。".to_owned())?;
    let mut lines = Vec::with_capacity(payload.resultList.len());
    for row in &payload.resultList {
        let id = row.zbid.as_str().ok_or_else(|| "暂存 DTO 的评价维度标识无法确认，未发送写请求。".to_owned())?;
        let mut dimensions_for_id = dimensions.iter().filter(|dimension| dimension.get("id").and_then(Value::as_str) == Some(id));
        let dimension = dimensions_for_id.next().ok_or_else(|| "评价维度无法映射到已验证显示标签，未发送写请求。".to_owned())?;
        if dimensions_for_id.next().is_some() {
            return Err("评价维度映射不唯一，未发送写请求。".to_owned());
        }
        let label = dimension.get("title").and_then(Value::as_str).filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "评价维度显示标签缺失，未发送写请求。".to_owned())?;
        let label = safe_confirmation_text(label, "评价维度显示标签")?;
        let evaltype = row.evaltype.as_i64().ok_or_else(|| "评价维度类型无法确认，未发送写请求。".to_owned())?;
        match evaltype {
            1 => {
                let retained_text = required_confirmation_string(&row.subjectContent, "评价保留文本")?;
                let retained_text = (!retained_text.is_empty()).then(|| safe_confirmation_text(retained_text, "评价保留文本")).transpose()?;
                let selected_value = required_confirmation_string(&row.dfdj, "评价选择值")?;
                let selected_code = (!selected_value.is_empty()).then_some(selected_value);
                let selected_choice = if let Some(code) = selected_code {
                    let choices = dimension.get("choices").and_then(Value::as_array)
                        .ok_or_else(|| "评价维度的选择项无法确认，未发送写请求。".to_owned())?;
                    let mut choices_for_code = choices.iter().filter(|choice| choice.get("code").and_then(Value::as_str) == Some(code));
                    let choice = choices_for_code.next().ok_or_else(|| "评价维度的选择值无法映射，未发送写请求。".to_owned())?;
                    if choices_for_code.next().is_some() {
                        return Err("评价选择值映射不唯一，未发送写请求。".to_owned());
                    }
                    let choice = choice.get("label").and_then(Value::as_str).filter(|s| !s.trim().is_empty())
                        .ok_or_else(|| "评价选择标签缺失，未发送写请求。".to_owned())?;
                    Some(safe_confirmation_text(choice, "评价选择标签")?)
                } else {
                    None
                };
                match (selected_choice, retained_text) {
                    (Some(choice), Some(retained_text)) => lines.push(format!("• {label}：选项：{choice}；保留文本：{retained_text}")),
                    (Some(choice), None) => lines.push(format!("• {label}：{choice}")),
                    (None, Some(retained_text)) => lines.push(format!("• {label}：文本：{retained_text}（未提供选中选项）")),
                    (None, None) => return Err("评价选择值和保留文本均缺失，未发送写请求。".to_owned()),
                }
            }
            2 => {
                let text = required_confirmation_string(&row.subjectContent, "评价文本")?;
                if text.is_empty() {
                    return Err("评价维度的文本值不在暂存 DTO 中，未发送写请求。".to_owned());
                }
                let text = safe_confirmation_text(text, "评价文本")?;
                lines.push(format!("• {label}：文本：{text}"));
            }
            _ => return Err("评价类型未知，未发送写请求。".to_owned()),
        }
    }
    if lines.is_empty() { return Err("没有可确认的评价维度，未发送写请求。".into()); }
    let course_name = safe_confirmation_text(course_name, "课程名称")?;
    let cancel = if has_prior_staged { "\n\n取消只停止本课程，之前暂存的课程不会撤回。" } else { "" };
    Ok(format!("课程：{course_name}\n\n将以下评价保存为学校草稿，不会最终提交。\n{}{cancel}", lines.join("\n")))
}

fn new_evaluation_confirmation_token() -> Result<String, String> {
    use ring::rand::{SecureRandom, SystemRandom};
    let mut bytes = [0u8; 32];
    SystemRandom::new().fill(&mut bytes).map_err(|_| "无法生成评教确认凭据。".to_owned())?;
    Ok(encode_base64(&bytes))
}

#[tauri::command]
async fn plugin_capability(plugin_id: String, capability: plugin_store::Capability, operation: String, payload: Value, session_generation: Option<u64>, st: State<'_, AppState>, app: tauri::AppHandle) -> Result<Value, String> {
    use evaluation::StageIssue;
    let staging = matches!(operation.as_str(), "authorizeEvaluationBatch" | "stageCourseEvaluation");
    let submitting = operation == "submitEvaluationTask";
    let stage_code = |issue: StageIssue, fallback: String| if staging { issue.wire() } else if submitting { submit_stage_issue(issue) } else { fallback };
    if !plugin_id_ok(&plugin_id) || operation.len() > 64 || payload.to_string().len() > 64 * 1024 { return Err(stage_code(StageIssue::Payload, PLUGIN_LIMIT.into())); }
    use plugin_store::Capability::{StorageLocal, EnrollmentRead, EnrollmentSubmit};
    if matches!(capability, StorageLocal | EnrollmentRead | EnrollmentSubmit) {
        evaluation_capability_access(&capability, PLUGIN_OFFLINE_PREVIEW)?;
        let epoch = session_generation.ok_or("插件缺少登录会话。")?;
        return enrollment_host::invoke(app, &st, epoch, plugin_id, capability, operation, payload).await;
    }
    let required = match (&capability, operation.as_str()) {
        (plugin_store::Capability::Ui, "publishView") => plugin_store::Capability::Ui,
        (plugin_store::Capability::EvaluationRead, "listTasks" | "getTaskDetails") => plugin_store::Capability::EvaluationRead,
        (plugin_store::Capability::EvaluationStage, "stageCourseEvaluation" | "authorizeEvaluationBatch") => plugin_store::Capability::EvaluationStage,
        (plugin_store::Capability::EvaluationSubmit, "submitEvaluationTask") => plugin_store::Capability::EvaluationSubmit,
        _ => return Err(stage_code(StageIssue::Permission, PLUGIN_LIMIT.into())),
    };
    evaluation_capability_access(&required, PLUGIN_OFFLINE_PREVIEW).map_err(|error| stage_code(StageIssue::Permission, error.into()))?;
    st.plugins.as_ref().ok_or_else(|| stage_code(StageIssue::Permission, "plugin-store-unavailable".into()))?.authorize(&plugin_id, required).map_err(|e| stage_code(StageIssue::Permission, e.user_message().into()))?;
    if operation == "publishView" { return Ok(Value::Null); }
    let epoch = st.generation.load(Ordering::SeqCst);
    let (cas, cancel) = {
        let mut session = st.session_at(epoch).await.map_err(|error| stage_code(StageIssue::Auth, error))?;
        let cas = session.active_token().map_err(|error| stage_code(StageIssue::Auth, error.into()))?.clone();
        let cancel = session.evaluation_lifetime.get_or_insert_with(|| watch::channel(()).0).subscribe();
        (cas, cancel)
    };
    let snapshot_account = cas.stu_id().to_owned();
    let snapshot_store = st.plugins.as_ref().ok_or_else(|| stage_code(StageIssue::Permission, "plugin-store-unavailable".into()))?;
    let service = evaluation::EvaluationService::new(&cas, cancel).map_err(|error| stage_code(StageIssue::Network, error))?;
    if operation == "authorizeEvaluationBatch" {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        struct Request { task_id: String, course_ids: Vec<String>, batch_id: String }
        let request: Request = serde_json::from_value(payload).map_err(|_| StageIssue::Payload.wire())?;
        let cache_key = (epoch, plugin_id.clone(), request.task_id.clone());
        let (names, previous) = {
            let cache = st.evaluation_cache.lock().await;
            let task = cache.get(&cache_key).ok_or_else(|| StageIssue::Batch.wire())?;
            let requested: BTreeSet<String> = request.course_ids.iter().cloned().collect();
            let known: BTreeSet<String> = task.course_rows.iter().filter_map(|row| row.get("xspjid").and_then(Value::as_str).map(str::to_owned)).collect();
            let same_batch = batch_scope_valid(task, &request.batch_id, &request.course_ids);
            let new_batch = task.batch_id.as_deref().is_some_and(|id| id != request.batch_id)
                && !task.finalizing && task.staging_courses.is_empty() && !task.write_result_unknown
                && requested.len() == request.course_ids.len() && !requested.is_empty()
                && requested.is_subset(&known) && requested.is_disjoint(&task.finalized_courses);
            if !same_batch && !new_batch { return Err(StageIssue::Batch.wire()); }
            let snapshot = (task.batch_id.clone(), task.batch_courses.clone(), task.staged_courses.clone(),
                task.finalized_courses.clone(), task.finalized, task.finalizing, task.write_result_unknown,
                task.staging_courses.clone());
            let names = request.course_ids.iter().map(|id| task.course_rows.iter().find(|row| row.get("xspjid").and_then(Value::as_str) == Some(id))
                .and_then(|row| row.get("kcmc")).and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| id.clone())).collect::<Vec<_>>();
            (names, snapshot)
        };
        if !confirm_evaluation_batch_native(&names) {
            return Err("evaluation-confirm-cancelled: 已取消本轮评教暂存。".into());
        }
        if st.generation.load(Ordering::SeqCst) != epoch { return Err(StageIssue::Cancelled.wire()); }
        {
            let mut cache = st.evaluation_cache.lock().await;
            let task = cache.get_mut(&cache_key).ok_or_else(|| StageIssue::Batch.wire())?;
            let current = (task.batch_id.clone(), task.batch_courses.clone(), task.staged_courses.clone(),
                task.finalized_courses.clone(), task.finalized, task.finalizing, task.write_result_unknown,
                task.staging_courses.clone());
            if current != previous || task.finalizing || !task.staging_courses.is_empty() || task.write_result_unknown {
                return Err(StageIssue::Batch.wire());
            }
            if task.batch_id.as_deref().is_some_and(|id| id != request.batch_id) {
                let requested: BTreeSet<String> = request.course_ids.iter().cloned().collect();
                if !requested.is_disjoint(&task.finalized_courses) { return Err(StageIssue::Batch.wire()); }
                task.staged_courses.clear();
                task.staged_payloads.clear();
                task.finalized = false;
                task.batch_id = Some(request.batch_id.clone());
                task.batch_courses = requested;
            }
        }
        let token = new_evaluation_confirmation_token().map_err(|_| StageIssue::Confirmation.wire())?;
        let now = Instant::now();
        let mut confirmations = st.evaluation_confirmations.lock().await;
        confirmations.retain(|_, authorization| authorization.expires_at > now && authorization.session_generation == epoch);
        if confirmations.len() >= 256 { return Err(StageIssue::Confirmation.wire()); }
        confirmations.insert(token.clone(), EvaluationBatchAuthorization {
            plugin_id: plugin_id.clone(), task_id: request.task_id, batch_id: request.batch_id,
            course_ids: request.course_ids.into_iter().collect(), session_generation: epoch,
            expires_at: now + EVALUATION_CONFIRMATION_TTL,
        });
        drop(confirmations);
        return Ok(serde_json::json!({"confirmationToken":token}));
    }
    let snapshot_payload = payload.clone();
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
            let mut query = query;
            let mut data = service.list_tasks(&query).await?;
            let mut rows = raw_rows(&data.0).map_err(|_| EVALUATION_TASKS_INCOMPLETE)?;
            if let Some(total) = reported_row_count(&data.0).map_err(|_| EVALUATION_TASKS_INCOMPLETE)? {
                while rows.len() < total {
                    query.page.pageIndex = query.page.pageIndex.checked_add(1).ok_or_else(|| PLUGIN_LIMIT.to_owned())?;
                    let page = service.list_tasks(&query).await?;
                    let next = raw_rows(&page.0).map_err(|_| EVALUATION_TASKS_INCOMPLETE)?;
                    if next.is_empty() { return Err(EVALUATION_TASKS_INCOMPLETE.into()); }
                    rows.extend(next);
                    data = page;
                }
                rows.truncate(total);
                data.0 = Value::Array(rows);
            }
            if st.generation.load(Ordering::SeqCst) != epoch { return Err("账号已切换，本次评教操作已取消。".into()); }
            let result = evaluation_host::normalize_tasks(&data, &query.xnxq).map_err(|_| EVALUATION_TASKS_INCOMPLETE)?;
            let _ = snapshot_store.write_query_snapshot(&plugin_id, &snapshot_account, "listTasks", snapshot_payload.clone(), crate::vault::now_epoch(), result.clone());
            Ok(result)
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
            let mut query = query;
            let data = service.list_courses(&query, evaluation::CourseDefinitionRoute::Standard).await?;
            let mut listed_course_rows = raw_rows(&data.0).map_err(|_| EVALUATION_COURSES_INCOMPLETE)?;
            if let Some(total) = reported_row_count(&data.0).map_err(|_| EVALUATION_COURSES_INCOMPLETE)? {
                while listed_course_rows.len() < total {
                    query.page.pageIndex = query.page.pageIndex.checked_add(1).ok_or_else(|| PLUGIN_LIMIT.to_owned())?;
                    let page = service.list_courses(&query, evaluation::CourseDefinitionRoute::Standard).await?;
                    let next = raw_rows(&page.0).map_err(|_| EVALUATION_COURSES_INCOMPLETE)?;
                    if next.is_empty() { return Err(EVALUATION_COURSES_INCOMPLETE.into()); }
                    listed_course_rows.extend(next);
                }
                listed_course_rows.truncate(total);
            }
            let pending_course_rows = evaluation_pending_course_rows(&listed_course_rows)?;
            let course_rows = listed_course_rows;
            if course_rows.is_empty() {
                if st.generation.load(Ordering::SeqCst) != epoch { return Err("账号已切换，本次评教操作已取消。".into()); }
                return Ok(serde_json::json!({"courses":[]}));
            }
            let library_data = service.task_libraries(&request.task_id).await?;
            let libraries = raw_rows(&library_data.0).map_err(|_| "学校返回的评价指标不完整，请重试。")?;
            let mut targets = std::collections::BTreeMap::new();
            let mut details = HashMap::new();
            let mut final_reads = HashMap::new();
            let mut normalized_courses = Vec::with_capacity(course_rows.len());
            for course in &course_rows {
                let course_id = course.get("xspjid").and_then(Value::as_str).ok_or(EVALUATION_COURSES_INCOMPLETE)?;
                let detail_query = evaluation::EvaluationCourseDetailQuery {
                    page: evaluation::EvaluationPageQuery { conditions: String::new(), order_by: String::new(), pageIndex: 1, pageSize: 10, paginationEnable: true },
                    keyword: String::new(), pjfs: request.pjfs.clone(), xnxq: request.xnxq.clone(), xspjid: course_id.to_owned(),
                };
                let detail_data = service.course_detail(&detail_query, evaluation::CourseDefinitionRoute::Standard).await?;
                let mut detail_rows = raw_rows(&detail_data.0).map_err(|_| EVALUATION_COURSES_INCOMPLETE)?;
                if detail_rows.len() != 1 { return Err(EVALUATION_COURSES_INCOMPLETE.into()); }
                let mut detail = detail_rows.remove(0);
                if detail.get("xspjid") != course.get("xspjid") || detail.get("issubmit") != course.get("issubmit") {
                    return Err("无法核对该课程或评价状态，请重新查询。".into());
                }
                if let Some(detail_object) = detail.as_object_mut() {
                    for field in ["serial", "endDate", "totalScore", "zpf"] {
                        if !detail_object.contains_key(field) {
                            if let Some(value) = course.get(field) { detail_object.insert(field.to_owned(), value.clone()); }
                        }
                    }
                }
                let category = row_string(&detail, "kcsxcode")?.or(row_string(course, "kcsxcode")?);
                let existing_lib = row_string(&detail, "libid")?.or(row_string(course, "libid")?);
                // As on the school page, prefer the assigned library, then the category,
                // then the school's first library for this task (not a local guess).
                let library = existing_lib.or_else(|| {
                    category.as_deref().and_then(|code| libraries.iter().find(|lib| lib.get("kclbcode").and_then(Value::as_str) == Some(code)))
                        .or_else(|| libraries.first())
                        .and_then(|lib| lib.get("id").and_then(Value::as_str))
                        .filter(|id| !id.is_empty()).map(str::to_owned)
                }).ok_or("学校返回的评价指标不完整，请重试。")?;
                if let Some(object) = detail.as_object_mut() { object.insert("libid".into(), Value::String(library.clone())); }
                let mut target_query = evaluation::EvaluationTargetQuery {
                    libid: Some(library), tkid: row_string(&detail, "tkid")?, taskid: course_id.to_owned(),
                    xnxqid: Some(request.xnxq.clone()), evaluation_type: "student_jdp".into(),
                    jxapid: row_string(&detail, "jxapid")?, jg0101id: row_string(&detail, "jg0101id")?,
                    libtaskid: Some(request.task_id.clone()), kkdwid: row_string(&detail, "kkdwid")?,
                    kclbcode: row_string(&detail, "kcsxcode")?,
                };
                if EVALUATION_FINAL_SUBMIT_ENABLED {
                    use_official_evaluation_tree_scope(&mut target_query, &detail)?;
                }
                let tree = service.target_tree(&target_query).await?;
                normalized_courses.push(evaluation_host::normalize_course(&detail, &tree.0).map_err(|_| "学校返回的课程或评价指标不完整，请重试。")?);
                if course["issubmit"] == "1" {
                    targets.insert(course_id.to_owned(), tree.0);
                    details.insert(course_id.to_owned(), serde_json::json!({"items":[detail]}));
                    final_reads.insert(course_id.to_owned(), FinalCourseRead { detail: detail_query, tree: target_query, loaded_at: Instant::now() });
                }
            }
            if st.generation.load(Ordering::SeqCst) != epoch { return Err("账号已切换，本次评教操作已取消。".into()); }
            let cache_key = (epoch, plugin_id.clone(), request.task_id);
            let mut cache = CachedEvaluationTask { course_rows: pending_course_rows, course_details: details, target_trees: targets.into_iter().collect(), final_reads, ..CachedEvaluationTask::default() };
            let mut evaluation_cache = st.evaluation_cache.lock().await;
            if let Some(previous) = evaluation_cache.get(&cache_key) {
                if previous.finalizing || !previous.staging_courses.is_empty() { return Err("评教仍在处理中，请稍后再试。".into()); }
                cache.staged_courses = previous.staged_courses.clone();
                cache.write_result_unknown = previous.write_result_unknown;
                cache.staged_payloads = previous.staged_payloads.clone();
                cache.batch_id = previous.batch_id.clone();
                cache.batch_courses = previous.batch_courses.clone();
                cache.finalized = previous.finalized;
                cache.finalized_courses = previous.finalized_courses.clone();
            }
            evaluation_cache.insert(cache_key, cache);
            let result = serde_json::json!({"courses":normalized_courses});
            let _ = snapshot_store.write_query_snapshot(&plugin_id, &snapshot_account, "getTaskDetails", snapshot_payload.clone(), crate::vault::now_epoch(), result.clone());
            Ok(result)
        }
        "stageCourseEvaluation" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct Request { task_id: String, course_id: String, course_ids: Vec<String>, evaluation: evaluation_host::EvaluationDraft, batch_id: String, native_confirmation_token: String }
            let request: Request = serde_json::from_value(payload).map_err(|_| StageIssue::PayloadDto.wire())?;
            if !request.course_ids.contains(&request.course_id) { return Err(StageIssue::Batch.wire()); }
            let cache_key = (epoch, plugin_id.clone(), request.task_id.clone());
            let token = request.native_confirmation_token.as_str();
            {
                let confirmations = st.evaluation_confirmations.lock().await;
                if !validate_evaluation_confirmation(confirmations.get(token), Some(token), &plugin_id, &request.task_id, &request.batch_id, &request.course_ids, epoch, Instant::now()) {
                    return Err(StageIssue::Confirmation.wire());
                }
            }
            let (detail, tree, has_prior_staged, loaded_at) = {
                let mut cache = st.evaluation_cache.lock().await;
                let task = cache.get_mut(&cache_key).ok_or_else(|| StageIssue::Batch.wire())?;
                if !batch_scope_valid(task, &request.batch_id, &request.course_ids) { return Err(StageIssue::Batch.wire()); }
                stage_course_state(task, &request.course_id).map_err(|error| if error == EVALUATION_WRITE_UNKNOWN { error.to_owned() } else { StageIssue::Batch.wire() })?;
                let detail = task.course_details.get(&request.course_id).cloned().ok_or_else(|| StageIssue::Batch.wire())?;
                let tree = task.target_trees.get(&request.course_id).cloned().ok_or_else(|| StageIssue::Batch.wire())?;
                let has_prior_staged = !task.staged_courses.is_empty();
                task.staging_courses.insert(request.course_id.clone());
                (detail, tree, has_prior_staged, task.final_reads.get(&request.course_id).map(|read| read.loaded_at))
            };
            if st.generation.load(Ordering::SeqCst) != epoch {
                if let Some(task) = st.evaluation_cache.lock().await.get_mut(&cache_key) { task.staging_courses.remove(&request.course_id); }
                return Err(StageIssue::Cancelled.wire());
            }
            let prepared = (|| {
                let mut write = evaluation_host::build_course_payload_from_page_rows(&detail, &tree, &request.evaluation)?;
                if EVALUATION_FINAL_SUBMIT_ENABLED {
                    evaluation_ordinary_submit::check_answer_completeness(&write, &tree).map_err(|_| StageIssue::PayloadAnswer)?;
                }
                if EVALUATION_FINAL_SUBMIT_ENABLED && let Some(loaded_at) = loaded_at {
                    let previous = write.task.pjsc.as_u64().or_else(|| write.task.pjsc.as_str()?.parse().ok())
                        .filter(|seconds| *seconds <= u32::MAX as u64).ok_or(StageIssue::PayloadFields)?;
                    let seconds = previous.checked_add(loaded_at.elapsed().as_secs())
                        .filter(|seconds| *seconds <= u32::MAX as u64).ok_or(StageIssue::PayloadFields)?;
                    write.task.pjsc = Value::from(seconds);
                }
                evaluation::validate_course_payload(&write).map_err(|_| StageIssue::PayloadValidation)?;
                let row = detail.pointer("/items/0").ok_or(StageIssue::PayloadDetail)?;
                let normalized = evaluation_host::normalize_course(row, &tree).map_err(|_| StageIssue::PayloadDetail)?;
                Ok::<_, StageIssue>((write, normalized))
            })();
            let (write, normalized_course) = match prepared {
                Ok(value) => value,
                Err(issue) => {
                    if let Some(task) = st.evaluation_cache.lock().await.get_mut(&cache_key) { task.staging_courses.remove(&request.course_id); }
                    return Err(issue.wire());
                }
            };
            // normalize_course already guarantees a non-empty title; keep a fixed fallback.
            let course_name = normalized_course.get("title").and_then(Value::as_str).unwrap_or("（课程名称缺失）");
            match confirm_evaluation_course_native(course_name, &normalized_course, &write, has_prior_staged) {
                Ok(true) => {},
                Ok(false) => { if let Some(task) = st.evaluation_cache.lock().await.get_mut(&cache_key) { task.staging_courses.remove(&request.course_id); } return Err("evaluation-confirm-cancelled: 已取消本课程暂存。".to_owned() + if has_prior_staged { "之前暂存的课程不会撤回。" } else { "" }); },
                Err(_) => { if let Some(task) = st.evaluation_cache.lock().await.get_mut(&cache_key) { task.staging_courses.remove(&request.course_id); } return Err(StageIssue::Confirmation.wire()); }
            }
            if st.generation.load(Ordering::SeqCst) != epoch {
                if let Some(task) = st.evaluation_cache.lock().await.get_mut(&cache_key) { task.staging_courses.remove(&request.course_id); }
                return Err(StageIssue::Cancelled.wire());
            }
            let result = service.stage_course(&write).await;
            let mut cache = st.evaluation_cache.lock().await;
            let Some(task) = cache.get_mut(&cache_key) else {
                return Err(match result {
                    Err(failure) if !failure.possibly_sent => failure.issue.wire(),
                    Err(failure) => format!("evaluation-write-result-unknown: {}", failure.issue.wire()),
                    Ok(()) => format!("evaluation-write-result-unknown: {}", StageIssue::Cancelled.wire()),
                });
            };
            task.staging_courses.remove(&request.course_id);
            match result {
                Ok(()) if st.generation.load(Ordering::SeqCst) == epoch => {
                    task.batch_id = Some(request.batch_id); task.batch_courses = request.course_ids.into_iter().collect(); task.staged_courses.insert(request.course_id.clone());
                    task.staged_payloads.insert(request.course_id, write);
                    Ok(serde_json::json!({"status":"staged"}))
                }
                Err(failure) if !failure.possibly_sent => Err(failure.issue.wire()),
                Err(failure) => {
                    task.write_result_unknown = true;
                    Err(format!("evaluation-write-result-unknown: {}", failure.issue.wire()))
                }
                Ok(()) => {
                    task.write_result_unknown = true;
                    Err(format!("evaluation-write-result-unknown: {}", StageIssue::Cancelled.wire()))
                }
            }
        }
        "submitEvaluationTask" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct Request { task_id: String, course_ids: Vec<String>, batch_id: String, native_confirmation_token: String }
            let request: Request = serde_json::from_value(payload).map_err(|_| "eval-submit:scope")?;
            let cache_key = (epoch, plugin_id.clone(), request.task_id.clone());
            let token = request.native_confirmation_token.as_str();
            {
                let confirmations = st.evaluation_confirmations.lock().await;
                if !validate_evaluation_confirmation(confirmations.get(token), Some(token), &plugin_id, &request.task_id, &request.batch_id, &request.course_ids, epoch, Instant::now()) {
                    return Err("eval-submit:confirmation".into());
                }
            }
            let courses = {
                let mut cache = st.evaluation_cache.lock().await;
                let task = cache.get_mut(&cache_key).ok_or("eval-submit:batch")?;
                if task.write_result_unknown { return Err("evaluation-write-result-unknown: eval-submit:readback".into()); }
                if !batch_ready_to_submit(task, &request.batch_id, &request.course_ids) { return Err("eval-submit:batch".into()); }
                let courses = request.course_ids.iter().filter(|id| !task.finalized_courses.contains(id.as_str()))
                    .map(|id| Some((id.clone(), task.final_reads.get(id)?.clone(), task.staged_payloads.get(id)?.clone())))
                    .collect::<Option<Vec<_>>>().ok_or("eval-submit:staging-record")?;
                if courses.is_empty() { return Err("eval-submit:batch".into()); }
                task.finalizing = true;
                courses
            };
            let mut verified = Vec::new();
            let result = async {
                let term = &courses[0].1.detail.xnxq;
                if courses.iter().any(|(_, read, _)| &read.detail.xnxq != term) { return Err("eval-submit:scope".into()); }
                let state = service.finalization_state(&request.task_id, term).await.map_err(submit_read_issue)?;
                if !evaluation_ordinary_submit::ordinary_pending_task(&state.0, &request.task_id) { return Err("eval-submit:scope".into()); }
                let rules = service.finalization_rules(&request.task_id).await.map_err(submit_read_issue)?;
                let filter = service.finalization_text_filter().await.map_err(submit_read_issue)?;
                let libraries = service.task_libraries(&request.task_id).await.map_err(submit_read_issue)?;
                let library_rows = raw_rows(&libraries.0).map_err(|_| "eval-submit:rules")?;
                let mut prepared = Vec::with_capacity(courses.len());
                for (id, read, staged) in &courses {
                    let detail = service.course_detail(&read.detail, evaluation::CourseDefinitionRoute::Standard).await.map_err(submit_read_issue)?;
                    let mut detail = exact_final_course_row(&detail.0, id, &request.task_id, term).ok_or("eval-submit:scope")?;
                    let lib_id = read.tree.libid.as_deref().ok_or("eval-submit:rules")?;
                    let mut lib_matches = library_rows.iter().filter(|row| row.get("id").and_then(Value::as_str) == Some(lib_id));
                    let lib = lib_matches.next().ok_or("eval-submit:rules")?;
                    if lib_matches.next().is_some() || detail.get("libid").and_then(Value::as_str) != Some(lib_id) { return Err("eval-submit:rules".into()); }
                    let school_score = lib.get("score").filter(|v| v.is_number() || v.is_string()).ok_or("eval-submit:rules")?;
                    detail.as_object_mut().ok_or("eval-submit:scope")?.insert("score".into(), school_score.clone());
                    let tree = service.target_tree(&read.tree).await.map_err(submit_read_issue)?;
                    let final_payload = evaluation_ordinary_submit::prepare_final(staged, &detail, &tree.0, &rules.0, &filter.0)
                        .map_err(submit_preflight_issue)?;
                    let title = detail.get("kcmc").and_then(Value::as_str).filter(|name| !name.trim().is_empty()).ok_or("eval-submit:scope")?;
                    let teacher = detail.get("jgxm").and_then(Value::as_str).filter(|name| !name.trim().is_empty()).ok_or("eval-submit:scope")?;
                    let title = safe_confirmation_text(&format!("{title} · {teacher}"), "课程及教师").map_err(|_| "eval-submit:confirmation")?;
                    prepared.push((id, read, title, final_payload));
                }
                if st.generation.load(Ordering::SeqCst) != epoch { return Err("eval-submit:cancelled".into()); }
                let names: Vec<_> = prepared.iter().map(|(_, _, name, _)| name.clone()).collect();
                if !confirm_evaluation_final_native(&names)? { return Err("eval-submit:cancelled".into()); }
                for (course_index, (id, read, _, final_payload)) in prepared.into_iter().enumerate() {
                    if st.generation.load(Ordering::SeqCst) != epoch { return Err("eval-submit:cancelled".into()); }
                    // Re-check the exact pending row immediately before each irreversible request.
                    let before = service.course_detail(&read.detail, evaluation::CourseDefinitionRoute::Standard).await.map_err(submit_read_issue)?;
                    let current = exact_final_course_row(&before.0, id, &request.task_id, term).ok_or("eval-submit:scope")?;
                    if current.get("issubmit").and_then(Value::as_str) != Some("1") { return Err("eval-submit:course-not-pending".into()); }
                    let current_tree = service.target_tree(&read.tree).await.map_err(submit_read_issue)?;
                    let (_, _, staged) = courses.iter().find(|(cid, _, _)| cid == id).ok_or("eval-submit:scope")?;
                    let mut current = current;
                    let lib = library_rows.iter().find(|row| row.get("id").and_then(Value::as_str) == read.tree.libid.as_deref()).ok_or("eval-submit:rules")?;
                    current.as_object_mut().ok_or("eval-submit:scope")?.insert("score".into(), lib.get("score").cloned().ok_or("eval-submit:rules")?);
                    let checked = evaluation_ordinary_submit::prepare_final(staged, &current, &current_tree.0, &rules.0, &filter.0)
                        .map_err(submit_preflight_issue)?;
                    if checked != final_payload { return Err("eval-submit:scope".into()); }
                    service.finalize_course(&checked).await.map_err(|err| {
                        let wire = submit_stage_issue(err.issue);
                        if err.possibly_sent { format!("evaluation-write-result-unknown: {wire}") } else { wire }
                    })?;
                    let mut readback_confirmed = false;
                    for retry in 0..=FINAL_READBACK_RETRY_DELAYS_MS.len() {
                        if let Some(delay) = final_readback_retry_delay(retry) {
                            sleep(delay).await;
                        }
                        let after = service.course_detail(&read.detail, evaluation::CourseDefinitionRoute::Standard).await
                            .map_err(|_| "evaluation-write-result-unknown: eval-submit:readback")?;
                        if final_course_readback(&after.0, id, &request.task_id, term) {
                            readback_confirmed = true;
                            break;
                        }
                    }
                    if !readback_confirmed {
                        return Err("evaluation-write-result-unknown: eval-submit:readback".into());
                    }
                    verified.push(id.clone());
                    if course_index + 1 < courses.len() {
                        sleep(final_course_gap()).await;
                    }
                }
                Ok::<_, String>(())
            }.await;
            let mut cache = st.evaluation_cache.lock().await;
            if let Some(task) = cache.get_mut(&cache_key) {
                task.finalizing = false;
                task.finalized_courses.extend(verified);
                task.finalized = result.is_ok();
                task.write_result_unknown |= result.as_ref().err().is_some_and(|err| err.starts_with("evaluation-write-result-unknown:"));
            }
            drop(cache);
            result?;
            st.evaluation_confirmations.lock().await.remove(token);
            Ok(serde_json::json!({"status":"submitted"}))
        }
        _ => Err(PLUGIN_LIMIT.into()),
    }
}

fn submit_stage_issue(issue: evaluation::StageIssue) -> String {
    use evaluation::StageIssue;
    match issue {
        StageIssue::Permission | StageIssue::Batch | StageIssue::Confirmation | StageIssue::Cancelled |
        StageIssue::Auth | StageIssue::Gateway | StageIssue::Timeout | StageIssue::Network |
        StageIssue::Html | StageIssue::BodyTooLarge | StageIssue::ResponseFormat | StageIssue::Http(_) =>
            issue.wire().replacen("eval-stage:", "eval-submit:", 1),
        _ => "eval-submit:rules".into(),
    }
}

fn submit_preflight_issue(reason: &'static str) -> String {
    match reason {
        "staging-record" => "eval-submit:staging-record",
        "course-not-pending" => "eval-submit:course-not-pending",
        "answers-incomplete" => "eval-submit:answers-incomplete",
        "saved-answers-mismatch" => "eval-submit:saved-answers-mismatch",
        "saved-score-mismatch" => "eval-submit:saved-score-mismatch",
        "saved-result-id" => "eval-submit:saved-result-id",
        "saved-answer-shape" => "eval-submit:saved-answer-shape",
        "scope" => "eval-submit:scope",
        _ => "eval-submit:rules",
    }.into()
}

fn submit_read_issue(error: String) -> String {
    let issue = if error.contains("学校访问网关") { "gateway" }
        else if error.contains("超时") { "timeout" }
        else if error.contains("票据") || error.contains("统一认证") { "auth" }
        else if error.contains("账号已切换") { "cancelled" }
        else { "readback" };
    format!("eval-submit:{issue}")
}

fn exact_final_course_row(value: &Value, id: &str, task: &str, term: &str) -> Option<Value> {
    let mut rows = raw_rows(value).ok()?;
    if rows.len() != 1 { return None; }
    let row = rows.pop()?;
    (row.get("xspjid").and_then(Value::as_str) == Some(id)
        && row.get("taskid").and_then(Value::as_str) == Some(task)
        && row.get("xnxqid").and_then(Value::as_str) == Some(term)).then_some(row)
}

const FINAL_READBACK_RETRY_DELAYS_MS: [u64; 3] = [250, 500, 1000];
const FINAL_COURSE_GAP_MS: u64 = 300;

fn final_course_gap() -> Duration {
    Duration::from_millis(FINAL_COURSE_GAP_MS)
}

fn final_readback_retry_delay(retry: usize) -> Option<Duration> {
    FINAL_READBACK_RETRY_DELAYS_MS.get(retry).copied().map(Duration::from_millis)
}

fn final_course_readback(value: &Value, id: &str, task: &str, term: &str) -> bool {
    exact_final_course_row(value, id, task, term)
        .is_some_and(|row| row.get("issubmit").and_then(Value::as_str) == Some("0"))
}

#[cfg(windows)]
fn confirm_evaluation_final_native(names: &[String]) -> Result<bool, String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, IDYES};
    let text: Vec<u16> = final_confirmation_text(names)?.encode_utf16().chain(std::iter::once(0)).collect();
    let title: Vec<u16> = "微湖大：最终提交课程评价".encode_utf16().chain(std::iter::once(0)).collect();
    Ok(unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_YESNO | MB_ICONWARNING | MB_SETFOREGROUND | MB_DEFBUTTON2) == IDYES })
}
#[cfg(not(windows))]
fn confirm_evaluation_final_native(_: &[String]) -> Result<bool, String> { Ok(false) }

fn final_confirmation_text(names: &[String]) -> Result<String, String> {
    let list = names.join("\n• ");
    if names.is_empty() || names.len() > 12 || list.encode_utf16().count() > 1300 { return Err("eval-submit:confirmation".into()); }
    Ok(format!("将向学校提交以下 {} 门课程的已暂存评价：\n\n• {list}\n\n提交后不可修改。学校逐门处理，中途停止也不会撤回已提交的评价。\n选择“否”保留草稿。", names.len()))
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
    !task.finalizing && !task.finalized && !task.write_result_unknown && task.staging_courses.is_empty()
        && batch_scope_valid(task,batch_id,course_ids)
        && task.batch_id.as_deref()==Some(batch_id)
        && !task.batch_courses.is_empty()
        && task.batch_courses==requested
        && task.staged_courses==requested
}

fn stage_course_state(task: &CachedEvaluationTask, course_id: &str) -> Result<(), &'static str> {
    if task.write_result_unknown { return Err(EVALUATION_WRITE_UNKNOWN); }
    if task.finalizing || task.finalized { return Err("该批次正在最终提交或已完成，未发送新的写请求。"); }
    if task.staged_courses.contains(course_id) { return Err(STAGE_DUPLICATE); }
    if !task.staging_courses.is_empty() { return Err(STAGE_IN_FLIGHT); }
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
        _ => Some(Err(EVALUATION_COURSE_STATUS_UNKNOWN.into())),
    }).collect()
}

fn reported_row_count(value: &Value) -> Result<Option<usize>, String> {
    match value.get("rowCount") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(number)) => number.as_u64().and_then(|n| usize::try_from(n).ok())
            .map(Some).ok_or_else(|| "分页总数格式无法识别。".into()),
        _ => Err("分页总数格式无法识别。".into()),
    }
}

fn raw_rows(value: &Value) -> Result<Vec<Value>, String> {
    value.as_array().or_else(|| value.get("items").and_then(Value::as_array)).cloned()
        .ok_or_else(|| "评教服务返回的课程列表格式无法识别。".into())
}

/// Match the school detail page's evaluation tree query: teacher/course scope
/// (dtzblx "2") and department/category scope ("1") are mutually exclusive.
fn use_official_evaluation_tree_scope(query: &mut evaluation::EvaluationTargetQuery, row: &Value) -> Result<(), String> {
    let mode = match row.get("dtzblx") {
        None | Some(Value::Null) => "",
        Some(Value::String(mode)) if matches!(mode.as_str(), "" | "0" | "1" | "2") => mode.as_str(),
        _ => return Err("学校返回的评价指标库范围无法识别。".into()),
    };
    if mode != "2" {
        query.jxapid = Some(String::new());
        query.jg0101id = Some(String::new());
    }
    if mode != "1" {
        query.kkdwid = Some(String::new());
        query.kclbcode = Some(String::new());
    }
    Ok(())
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
            assert_eq!(evaluation_pending_course_rows(&[row]).unwrap_err(), "无法确认课程是否已评价，请重新查询。");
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
        assert_eq!(stage_course_state(&task, "course-c"), Err(STAGE_IN_FLIGHT));
        task.write_result_unknown = true;
        assert_eq!(stage_course_state(&task, "course-c"), Err(EVALUATION_WRITE_UNKNOWN));
    }

    #[test]
    fn batch_confirmation_distinguishes_scope_from_final_submission() {
        let courses: Vec<_> = (1..=22).map(|i| format!("课程{i:02}")).collect();
        let text = evaluation_batch_confirmation_text(&courses, true);
        assert!(text.contains("课程（22 门）"));
        assert!(text.contains("• 课程01") && text.contains("• 课程20") && !text.contains("课程21"));
        assert!(text.contains("另有 2 门课程"));
        assert!(text.ends_with("将逐门确认并把评价保存为学校草稿。最终提交另行确认。"));
        assert!(evaluation_batch_confirmation_text(&courses, false).ends_with("将逐门确认并把评价保存为学校草稿。不会最终提交。"));
    }

    #[test]
    fn course_confirmation_describes_only_validated_outbound_rows() {
        let normalized = serde_json::json!({
            "dimensions": [
                {"id":"choice", "title":"教学态度", "choices":[{"code":"非常满意", "label":"非常满意"}]},
                {"id":"text", "title":"改进建议", "choices":[]}
            ]
        });
        let payload: evaluation::EvaluationCoursePayload = serde_json::from_value(serde_json::json!({
            "resultList": [
                {"id":"r1","taskid":"c1","zbid":"choice","dfdj":"非常满意","subjectContent":"上游保留文本", "xnxqid":"x","zblx":"","rwid":"t","kkdwid":"k","dwid":"d","libid":"l","score":0,"evaltype":1,"mlid":"m","mlmc":"","pjsjid":"p","cpztcode":"","issubmit":0,"isgrading":null,"yzbdid":null,"cyfz":null,"cydj":null,"kqyzzb":null,"sfdx":null,"sfkyd":null,"dbfs":null},
                {"id":"r2","taskid":"c1","zbid":"text","dfdj":"","subjectContent":"只来自 DTO 的意见", "xnxqid":"x","zblx":"","rwid":"t","kkdwid":"k","dwid":"d","libid":"l","score":0,"evaltype":2,"mlid":"m","mlmc":"","pjsjid":"p","cpztcode":"","issubmit":0,"isgrading":null,"yzbdid":null,"cyfz":null,"cydj":null,"kqyzzb":null,"sfdx":null,"sfkyd":null,"dbfs":null}
            ],
            "task": {"id":"c1","zpf":0,"issave":1,"issubmit":0,"libid":"l","dfyy":"原始任务文本不应展示","pjsc":""}
        })).unwrap();
        let text = evaluation_course_confirmation_text("课程甲", &normalized, &payload, false).unwrap();
        assert!(text.contains("教学态度：选项：非常满意；保留文本：上游保留文本"));
        assert!(text.contains("改进建议：文本：只来自 DTO 的意见"));
        assert!(!text.contains("原始任务文本不应展示"));
        assert!(text.contains("将以下评价保存为学校草稿，不会最终提交。"));
        assert!(!text.contains("不会撤回"));
        let prior = evaluation_course_confirmation_text("课程甲", &normalized, &payload, true).unwrap();
        assert!(prior.ends_with("取消只停止本课程，之前暂存的课程不会撤回。"));
    }

    #[test]
    fn course_confirmation_escapes_dialog_control_characters_and_rejects_nul() {
        let normalized = serde_json::json!({
            "dimensions": [{"id":"choice", "title":"教学态度\n伪造确认标签", "choices":[{"code":"满意", "label":"满意"}]}]
        });
        let payload: evaluation::EvaluationCoursePayload = serde_json::from_value(serde_json::json!({
            "resultList": [{"id":"r","taskid":"c","zbid":"choice","dfdj":"满意","subjectContent":"原始\r\n文本", "xnxqid":"x","zblx":"","rwid":"t","kkdwid":"k","dwid":"d","libid":"l","score":0,"evaltype":1,"mlid":"m","mlmc":"","pjsjid":"p","cpztcode":"","issubmit":0,"isgrading":null,"yzbdid":null,"cyfz":null,"cydj":null,"kqyzzb":null,"sfdx":null,"sfkyd":null,"dbfs":null}],
            "task": {"id":"c","zpf":0,"issave":1,"issubmit":0,"libid":"l","dfyy":"","pjsc":""}
        })).unwrap();
        let text = evaluation_course_confirmation_text("课程\n伪造标题", &normalized, &payload, false).unwrap();
        assert!(text.contains("课程\\n伪造标题"));
        assert!(text.contains("教学态度\\n伪造确认标签"));
        assert!(text.contains("保留文本：原始\\r\\n文本"));
        assert!(!text.contains("原始\r\n文本"));

        let mut nul_payload = payload.clone();
        nul_payload.resultList[0].subjectContent = serde_json::json!("不能截断\u{0000}后续");
        assert!(evaluation_course_confirmation_text("课程甲", &normalized, &nul_payload, false).is_err());
    }
    #[test]
    fn course_confirmation_fails_closed_for_unknown_type_or_label() {
        let normalized = serde_json::json!({"dimensions":[{"id":"d1","title":"维度","choices":[]}]});
        let mut payload: evaluation::EvaluationCoursePayload = serde_json::from_value(serde_json::json!({
            "resultList": [{"id":"r","taskid":"c","zbid":"d1","dfdj":"","subjectContent":"文本","xnxqid":"x","zblx":"","rwid":"t","kkdwid":"k","dwid":"d","libid":"l","score":0,"evaltype":9,"mlid":"m","mlmc":"","pjsjid":"p","cpztcode":"","issubmit":0,"isgrading":null,"yzbdid":null,"cyfz":null,"cydj":null,"kqyzzb":null,"sfdx":null,"sfkyd":null,"dbfs":null}],
            "task": {"id":"c","zpf":0,"issave":1,"issubmit":0,"libid":"l","dfyy":"","pjsc":""}
        })).unwrap();
        assert!(evaluation_course_confirmation_text("课程甲", &normalized, &payload, false).is_err());
        payload.resultList[0].evaltype = serde_json::json!(1);
        payload.resultList[0].dfdj = serde_json::json!("未验证选项");
        assert!(evaluation_course_confirmation_text("课程甲", &normalized, &payload, false).is_err());
    }

    #[test]
    fn submit_preview_tree_scope_matches_official_two_exclusive_branches() {
        let fixture = |mode| serde_json::json!({"dtzblx":mode});
        let sample = evaluation::EvaluationTargetQuery { libid: Some("lib".into()), tkid: None, taskid: "course".into(), xnxqid: Some("term".into()), evaluation_type: "student_jdp".into(), libtaskid: Some("task".into()), jxapid: Some("schedule".into()), jg0101id: Some("teacher".into()), kkdwid: Some("unit".into()), kclbcode: Some("category".into()) };
        let mut teacher = sample.clone();
        use_official_evaluation_tree_scope(&mut teacher, &fixture("2")).unwrap();
        assert_eq!(teacher.jxapid, sample.jxapid);
        assert_eq!(teacher.jg0101id, sample.jg0101id);
        assert_eq!(teacher.kkdwid.as_deref(), Some(""));
        assert_eq!(teacher.kclbcode.as_deref(), Some(""));
        let mut unit = sample.clone();
        use_official_evaluation_tree_scope(&mut unit, &fixture("1")).unwrap();
        assert_eq!(unit.kkdwid, sample.kkdwid);
        assert_eq!(unit.kclbcode, sample.kclbcode);
        assert_eq!(unit.jxapid.as_deref(), Some(""));
        assert_eq!(unit.jg0101id.as_deref(), Some(""));
        assert!(use_official_evaluation_tree_scope(&mut unit, &fixture("unknown")).is_err());
    }

    #[test]
    fn final_readback_retries_use_bounded_backoff_after_the_initial_read() {
        assert_eq!(final_readback_retry_delay(0), Some(Duration::from_millis(250)));
        assert_eq!(final_readback_retry_delay(1), Some(Duration::from_millis(500)));
        assert_eq!(final_readback_retry_delay(2), Some(Duration::from_millis(1000)));
        assert_eq!(final_readback_retry_delay(3), None);
        assert_eq!(final_course_gap(), Duration::from_millis(300));
    }

    #[test]
    fn submit_readback_requires_exact_school_identity_and_completed_marker() {
        let complete = serde_json::json!({"items":[{"xspjid":"course-a","taskid":"task-a","xnxqid":"term-1","issubmit":"0"}]});
        assert!(final_course_readback(&complete, "course-a", "task-a", "term-1"));
        assert!(!final_course_readback(&complete, "course-b", "task-a", "term-1"));
        assert!(!final_course_readback(&complete, "course-a", "task-b", "term-1"));
        assert!(!final_course_readback(&complete, "course-a", "task-a", "term-2"));
        let mut pending = complete.clone(); pending["items"][0]["issubmit"] = serde_json::json!("1");
        assert!(!final_course_readback(&pending, "course-a", "task-a", "term-1"));
        assert!(!final_course_readback(&serde_json::json!({"items":[]}), "course-a", "task-a", "term-1"));
    }

    #[test]
    fn submit_confirmation_is_separate_and_refuses_to_truncate_the_course_list() {
        let text = final_confirmation_text(&["课程甲 · 教师甲".into(), "课程乙 · 教师乙".into()]).unwrap();
        assert!(text.contains("不可修改"));
        assert!(text.contains("学校逐门处理，中途停止也不会撤回已提交的评价。"));
        assert!(text.contains("选择“否”保留草稿。"));
        assert!(text.contains("课程甲 · 教师甲") && text.contains("课程乙 · 教师乙"));
        assert!(final_confirmation_text(&vec!["课程".into(); 13]).is_err());
        assert!(final_confirmation_text(&["课".repeat(1400)]).is_err());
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
    use super::{encode_base64, evaluation_capability_access, evaluation_final_submission_access, evaluation_mode, EVALUATION_STAGE_ONLY, EVALUATION_FINAL_SUBMIT_ENABLED, PLUGIN_OFFLINE_PREVIEW, PREVIEW_READ_ONLY, STAGE_ONLY_SUBMIT_BLOCKED};
    use crate::plugin_store::Capability;

    #[test]
    fn read_only_preview_blocks_all_evaluation_write_capabilities() {
        for write in [Capability::EvaluationStage, Capability::EvaluationSubmit] {
            assert_eq!(evaluation_capability_access(&write, true), Err(PREVIEW_READ_ONLY));
            let expected = if matches!(write, Capability::EvaluationSubmit) { evaluation_final_submission_access() } else { Ok(()) };
            assert_eq!(evaluation_capability_access(&write, false), expected);
        }
        for read in [Capability::Ui, Capability::EvaluationRead] {
            assert_eq!(evaluation_capability_access(&read, true), Ok(()));
        }
    }

    #[test]
    fn stage_only_mode_rejects_submit_capability_and_mode_is_reported() {
        assert_eq!(evaluation_mode(), if PLUGIN_OFFLINE_PREVIEW { "read-only" } else if EVALUATION_FINAL_SUBMIT_ENABLED { "normal" } else { "stage-only" });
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

fn main_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    evaluation_page::resize(window, event);
    if window.label() == "main" && matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
        enrollment_host::shutdown(&window.app_handle().state::<AppState>());
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::PendingUpdate::default())
        .on_window_event(main_window_event)
        .setup(|app| {
            app.manage(AppState {
                session: Mutex::new(Session::default()),
                generation: AtomicU64::new(0),
                vault: Vault(app.path().app_local_data_dir()?),
                credentials: CredentialVault::new(&app.config().identifier),
                plugins: Some(plugin_store::PluginStore::new(app.path().app_local_data_dir()?.join(if PLUGIN_OFFLINE_PREVIEW { "plugin-store-offline-preview" } else { "plugin-store" }), vec![PLUGIN_TRUSTED_KEY]).map_err(std::io::Error::other)?),
                evaluation_cache: Mutex::new(HashMap::new()),
                evaluation_confirmations: Mutex::new(HashMap::new()),
                enrollment_plans: Default::default(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            auth::auth_status, auth::login, auth::verify, auth::logout,
            auth::resume_login, auth::clear_session, auth::enable_auto_relogin, auth::set_auto_relogin_retention, auth::disable_auto_relogin,
            query, query_snapshot_read, query_snapshot_write, clear_query_snapshots, open_reference, reports::save_diagnostics, evaluation_page::evaluation_page,
            updates::check_for_update, updates::install_update,
            plugin_catalog, plugin_list_installed, plugin_install, plugin_uninstall, plugin_set_enabled, plugin_set_permission, plugin_runtime_context, plugin_capability, plugin_preview_read_only, plugin_evaluation_preview_mode,
        ])
        .run(tauri::generate_context!())
        .expect("无法启动校园桌面");
}

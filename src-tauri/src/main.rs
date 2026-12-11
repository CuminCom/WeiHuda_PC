#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod auth;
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
use serde::Deserialize;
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
        self.revoke_http().await;
    }
}
struct AppState {
    session: Mutex<Session>,
    generation: AtomicU64,
    vault: Vault,
    credentials: CredentialVault,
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
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            auth::auth_status, auth::login, auth::verify, auth::logout,
            auth::resume_login, auth::clear_session, auth::enable_auto_relogin, auth::set_auto_relogin_retention, auth::disable_auto_relogin,
            query, open_reference, reports::save_diagnostics,
            updates::check_for_update, updates::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("无法启动校园桌面");
}

use super::{AppState, EXPIRED, NET, NOT_LOGGED, Session};
use crate::vault::{now_epoch, AutoReloginPolicy, AutoReloginRetention, PRIVACY_POLICY_VERSION};
use crate::credentials::{valid_account, valid_password};
use hnu_query::cas::{
    login::{AccountIssue, CasToken},
    tfa::{SMSResult, TFAToken, VerifyResult},
};
use serde::Serialize;
use std::{future::Future, pin::Pin, sync::atomic::Ordering, time::{Duration, Instant}};
use tauri::{Manager, State};
use tokio::time::timeout;
use zeroize::Zeroizing;

fn is_false(value: &bool) -> bool { !*value }

const CODE_LIFETIME: Duration = Duration::from_secs(300);
const RECOVERY_INTERVAL: Duration = Duration::from_secs(60);
const CANNOT_VALIDATE: &str = "无法验证保存的会话。请连接校园网或学校 VPN 后重开应用或手动登录。";
const WRONG_ACCOUNT: &str = "自动登录账号不一致，请手动登录。";
const RECENT_RECOVERY: &str = "学校会话再次失效，请手动登录。";
const RECOVERY_UNAVAILABLE: &str = "自动登录失败，请手动登录。";
const UNSAVED_CREDENTIAL: &str = "自动登录密码未删除，请在设置中重试。";
const CONSENT_REQUIRED: &str = "请在设置中重新确认自动登录。";
const AUTO_RELOGIN_EXPIRED: &str = "自动登录期限已到，请重新登录并重新确认。";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Auth {
    state: &'static str,
    account: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'static str>,
    auto_relogin: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_relogin_retention: Option<AutoReloginRetention>,
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_relogin_expires_at: Option<u64>,
    #[serde(skip_serializing_if = "is_false")]
    auto_relogin_consent_required: bool,
}

impl Auth {
    fn new(st: &AppState, state: &'static str, account: &str, message: Option<&'static str>) -> Self {
        let saved = st.credentials.account().ok().flatten();
        let target = if state == "guest" { saved.as_deref().unwrap_or("") } else { account };
        let credential_matches = !target.is_empty() && saved.as_deref() == Some(target);
        let policy = st.vault.auto_relogin().ok().flatten();
        let relevant = policy.as_ref().filter(|policy| policy.account == target);
        let auto_relogin = credential_matches && relevant.is_some_and(|policy| policy.is_usable(target, now_epoch(), PRIVACY_POLICY_VERSION));
        let consent_required = credential_matches && !auto_relogin;
        Self { state, account: account.into(), message, auto_relogin, auto_relogin_retention: relevant.map(|policy| policy.retention), auto_relogin_expires_at: relevant.and_then(|policy| policy.expires_at), auto_relogin_consent_required: consent_required }
    }
}

type VerifyCode = Box<dyn FnOnce(Zeroizing<String>) -> Pin<Box<dyn Future<Output = CodeResult> + Send>> + Send>;

enum CodeResult {
    Verified(CasToken),
    Retry(VerifyCode, &'static str),
    Expired,
}

pub(super) struct Challenge {
    verify: VerifyCode,
    account: String,
    remember: bool,
    message: &'static str,
    started: Instant,
}

pub(super) struct Recovery {
    account: Option<String>,
    remember: bool,
}

enum LoginStart {
    SignedIn(CasToken),
    NeedsCode(VerifyCode, &'static str),
}

struct LoginFailure {
    message: &'static str,
    rejected: bool,
    password_rejected: bool,
}

impl LoginFailure {
    fn temporary(message: &'static str) -> Self { Self { message, rejected: false, password_rejected: false } }

    fn school(error: hnu_query::Error<AccountIssue>) -> Self {
        use hnu_query::Error::{Network, Other};
        let message = match error {
            Network(_) => return Self::temporary(NET),
            Other(AccountIssue::PasswordError) => return Self { message: "学号或密码不正确。", rejected: true, password_rejected: true },
            Other(AccountIssue::PasswordShouldChange) => "学校要求修改密码，请到个人门户修改。",
            Other(AccountIssue::AccountLocked) => "账号已锁定，请到学校个人门户处理。",
            Other(AccountIssue::PhoneNotBound) => "请先在学校个人门户绑定手机号。",
            _ => return Self::temporary("学校认证暂不可用，请稍后重试。"),
        };
        Self { message, rejected: true, password_rejected: false }
    }
}

fn school_verification(token: TFAToken) -> VerifyCode {
    Box::new(move |code| Box::pin(async move {
        let result = timeout(Duration::from_secs(24), token.clone().verify(&code)).await;
        drop(code);
        match result {
            Ok(Ok(VerifyResult::Success(token))) => CodeResult::Verified(token),
            Ok(Ok(VerifyResult::CodeError(token))) => CodeResult::Retry(school_verification(token), "验证码不正确，请重新输入。"),
            Ok(Ok(VerifyResult::Expired)) => CodeResult::Expired,
            Ok(Err(error)) => CodeResult::Retry(school_verification(token), LoginFailure::school(error).message),
            Err(_) => CodeResult::Retry(school_verification(token), NET),
        }
    }))
}

async fn school_login(account: &str, password: Zeroizing<String>) -> Result<LoginStart, LoginFailure> {
    let result = timeout(Duration::from_secs(24), CasToken::acquire_by_login(account, &password)).await;
    drop(password);
    match result.map_err(|_| LoginFailure::temporary(NET))? {
        Ok(token) => Ok(LoginStart::SignedIn(token)),
        Err(hnu_query::Error::Other(AccountIssue::TFARequired(token))) => {
            let sent = timeout(Duration::from_secs(12), token.send_sms())
                .await.map_err(|_| LoginFailure::temporary(NET))?.map_err(LoginFailure::school)?;
            let message = match sent {
                SMSResult::Success => "验证码已发到绑定手机。",
                SMSResult::Valid => "请使用之前收到且仍有效的验证码。",
                SMSResult::Other(_) => return Err(LoginFailure::temporary("学校未能发送验证码，请稍后重试。")),
            };
            Ok(LoginStart::NeedsCode(school_verification(token), message))
        }
        Err(error) => Err(LoginFailure::school(error)),
    }
}

async fn activate(st: &AppState, session: &mut Session, token: CasToken, account: &str, remember: bool, persist: bool) -> Result<Auth, String> {
    if token.stu_id() != account || token.cookie().trim().is_empty() {
        return Err("未能建立当前账号的登录会话。".into());
    }
    let auth = Auth::new(st, "authenticated", account, None);
    if persist && (remember || auth.auto_relogin) {
        st.vault.save(&token, remember)?;
    }
    crate::enrollment_host::shutdown(st);
    session.clear(&st.generation).await;
    session.active = Some(token);
    session.remember = remember;
    Ok(auth)
}

async fn finish_sign_in(st: &AppState, session: &mut Session, account: String, remember: bool, start: LoginStart) -> Result<Auth, String> {
    match start {
        LoginStart::SignedIn(token) => activate(st, session, token, &account, remember, true).await,
        LoginStart::NeedsCode(verify, message) => {
            let auth = Auth::new(st, "sms", &account, Some(message));
            session.sms = Some(Challenge { verify, account, remember, message, started: Instant::now() });
            Ok(auth)
        }
    }
}

fn current_auth(st: &AppState, session: &mut Session) -> Option<Auth> {
    if let Some(token) = &session.active {
        return Some(Auth::new(st, "authenticated", token.stu_id(), None));
    }
    if let Some(challenge) = &session.sms {
        if challenge.started.elapsed() < CODE_LIFETIME {
            return Some(Auth::new(st, "sms", &challenge.account, Some(challenge.message)));
        }
        session.sms = None;
        session.guest_message = Some("本次验证已过期，请手动登录。");
    }
    None
}

fn guest(st: &AppState, session: &mut Session, message: Option<&'static str>) -> Auth {
    session.guest_message = message;
    Auth::new(st, "guest", "", message)
}

async fn recover(
    st: &AppState,
    session: &mut Session,
    recovery: Recovery,
    start: impl AsyncFnOnce(&str, Zeroizing<String>) -> Result<LoginStart, LoginFailure>,
) -> Auth {
    if session.last_auto_attempt.is_some_and(|last| last.elapsed() < RECOVERY_INTERVAL) {
        return guest(st, session, Some(RECENT_RECOVERY));
    }
    if let Some(expected) = recovery.account.as_deref() {
        let policy = st.vault.auto_relogin().ok().flatten();
        if policy.as_ref().is_some_and(|policy| policy.account == expected && policy.expires_at.is_some_and(|expires_at| now_epoch() >= expires_at)) {
            let _ = st.credentials.clear();
            let _ = st.vault.clear_auto_relogin();
            return guest(st, session, Some(AUTO_RELOGIN_EXPIRED));
        }
        let usable = policy.is_some_and(|policy| policy.is_usable(expected, now_epoch(), PRIVACY_POLICY_VERSION));
        if !usable { return guest(st, session, Some(CONSENT_REQUIRED)); }
    }
    let (account, password) = match st.credentials.load() {
        Ok(Some(saved)) => saved,
        Ok(None) => return Auth::new(st, "guest", "", session.guest_message),
        Err(message) => return guest(st, session, Some(message)),
    };
    if recovery.account.as_deref().is_some_and(|expected| expected != account) {
        return guest(st, session, Some(WRONG_ACCOUNT));
    }
    session.last_auto_attempt = Some(Instant::now());
    match start(&account, password).await {
        Ok(start) => match finish_sign_in(st, session, account, recovery.remember, start).await {
            Ok(auth) => auth,
            Err(_) => guest(st, session, Some(RECOVERY_UNAVAILABLE)),
        },
        Err(error) => {
            let message = if error.rejected && st.credentials.clear().is_err() { UNSAVED_CREDENTIAL }
                else if error.password_rejected { "保存的密码已失效，请手动登录。" }
                else { error.message };
            guest(st, session, Some(message))
        }
    }
}

#[derive(Clone, Copy)]
enum TicketState { Valid, Expired, Unverified }

async fn check_ticket(token: &CasToken) -> TicketState {
    // CAS may return a Location containing a legacy service identifier. This
    // probe checks the signed-in state and never navigates to that Location.
    let probe = token.get_ticket_url("https://cas.hnu.edu.cn/cas/login?service=https://pt.hnu.edu.cn/");
    match timeout(Duration::from_secs(12), probe).await {
        Ok(Ok(location)) => classify_ticket_location(&location),
        Ok(Err(hnu_query::Error::Other(_))) => TicketState::Expired,
        _ => TicketState::Unverified,
    }
}

pub(super) async fn confirm_traffic_expiry<T>(token: &CasToken, result: Result<T, String>) -> Result<T, String> {
    confirm_traffic_expiry_with(result, async || check_ticket(token).await).await
}

async fn confirm_traffic_expiry_with<T>(result: Result<T, String>, check: impl AsyncFnOnce() -> TicketState) -> Result<T, String> {
    // The flow platform's own session and its CAS OAuth request are distinct.
    // Do not invalidate the school session on the OAuth response alone.
    if result.as_ref().is_err_and(|error| error == "life:net-sso:interactive")
        && matches!(check().await, TicketState::Expired)
    {
        return Err(EXPIRED.into());
    }
    result
}

fn classify_ticket_location(location: &str) -> TicketState {
    let Ok(url) = tauri::Url::parse(location) else {
        return TicketState::Unverified;
    };
    if !matches!(url.scheme(), "https" | "http")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return TicketState::Unverified;
    }
    match url.host_str() {
        Some("pt.hnu.edu.cn") if url.query_pairs().any(|(key, value)| key == "ticket" && !value.is_empty()) => {
            TicketState::Valid
        }
        Some("cas.hnu.edu.cn") if url.path() == "/cas/login" => TicketState::Expired,
        _ => TicketState::Unverified,
    }
}

async fn startup(
    st: &AppState,
    check: impl AsyncFnOnce(&CasToken) -> TicketState,
    start: impl AsyncFnOnce(&str, Zeroizing<String>) -> Result<LoginStart, LoginFailure>,
) -> Result<Auth, String> {
    let mut session = st.session.lock().await;
    if let Some(auth) = current_auth(st, &mut session) { return Ok(auth); }
    if session.startup_checked {
        return Ok(Auth::new(st, "guest", "", session.guest_message));
    }
    session.startup_checked = true;
    let saved = match st.vault.read() {
        Ok(saved) => saved,
        Err(_) => {
            st.vault.clear()?;
            session.guest_message = Some("保存的会话不可用，请重新登录。");
            None
        }
    };
    let mut recovery = Recovery { account: None, remember: false };
    if let Some(saved) = saved {
        let account = saved.token.stu_id().to_owned();
        if saved.auto_relogin.as_ref().is_some_and(|policy| policy.account == account && policy.expires_at.is_some_and(|expires_at| now_epoch() >= expires_at)) {
            st.credentials.clear()?;
        }
        let auto_saved = st.credentials.account().is_ok_and(|cred| cred.as_deref() == Some(&account)) && saved.auto_relogin.as_ref().is_some_and(|policy| policy.is_usable(&account, now_epoch(), PRIVACY_POLICY_VERSION));
        if saved.remember || auto_saved {
            match check(&saved.token).await {
                TicketState::Valid => return activate(st, &mut session, saved.token, &account, saved.remember, false).await,
                TicketState::Unverified => return Ok(guest(st, &mut session, Some(CANNOT_VALIDATE))),
                TicketState::Expired => {
                    recovery = Recovery { account: Some(account), remember: saved.remember };
                    session.guest_message = Some(EXPIRED);
                }
            }
        } else {
            // An auto-only session from a removed or different credential is not reusable.
            recovery.account = Some(account);
            if saved.auto_relogin.is_some() { session.guest_message = Some(CONSENT_REQUIRED); }
        }
        st.vault.clear_session()?;
    }
    Ok(recover(st, &mut session, recovery, start).await)
}

pub(super) async fn expire_session(st: &AppState, session: &mut Session) {
    let keep_auto_policy = session.active.as_ref().is_some_and(|token| {
        st.vault.auto_relogin().ok().flatten().is_some_and(|policy| policy.is_usable(token.stu_id(), now_epoch(), PRIVACY_POLICY_VERSION))
    });
    let recovery = session.active.as_ref().map(|token| Recovery {
        account: Some(token.stu_id().to_owned()),
        remember: session.remember,
    });
    crate::enrollment_host::shutdown(st);
    session.clear(&st.generation).await;
    // An expired ticket cannot pass the startup probe. A local deletion failure
    // should not hide the authentication error that triggers recovery.
    if !keep_auto_policy { let _ = st.vault.clear_session(); }
    session.recovery = recovery;
    session.guest_message = Some(EXPIRED);
}

async fn resume(
    st: &AppState,
    start: impl AsyncFnOnce(&str, Zeroizing<String>) -> Result<LoginStart, LoginFailure>,
) -> Auth {
    let mut session = st.session.lock().await;
    if let Some(auth) = current_auth(st, &mut session) { return auth; }
    let Some(recovery) = session.recovery.take() else {
        return Auth::new(st, "guest", "", session.guest_message);
    };
    recover(st, &mut session, recovery, start).await
}

fn close_evaluation(session: &Session, window: &tauri::Window, app: &tauri::AppHandle) -> Result<(), String> {
    crate::evaluation_page::close(window, app, session.evaluation_profile)
}

#[tauri::command]
pub async fn auth_status(st: State<'_, AppState>) -> Result<Auth, String> {
    startup(&st, check_ticket, school_login).await
}

#[tauri::command]
pub async fn resume_login(st: State<'_, AppState>, window: tauri::Window) -> Result<Auth, String> {
    {
        let mut session = st.session.lock().await;
        if session.active.is_none() {
            close_evaluation(&session, &window, &window.app_handle())?;
            session.evaluation_profile = None;
        }
    }
    Ok(resume(&st, school_login).await)
}

#[tauri::command]
pub async fn login(account: String, password: String, remember: bool, st: State<'_, AppState>, window: tauri::Window) -> Result<Auth, String> {
    let password = Zeroizing::new(password);
    let account = account.trim().to_owned();
    if !valid_account(&account) || !valid_password(&password) {
        return Err("请输入有效的学校账号与密码。".into());
    }
    let mut session = st.session.lock().await;
    close_evaluation(&session, &window, &window.app_handle())?;
    session.evaluation_profile = None;
    session.startup_checked = true;
    crate::enrollment_host::shutdown(&st);
    session.clear(&st.generation).await;
    session.last_auto_attempt = None;
    st.vault.clear()?;
    if st.credentials.account().is_ok_and(|saved| saved.is_some_and(|saved| saved != account)) {
        st.credentials.clear()?;
    }
    let start = school_login(&account, password).await.map_err(|error| error.message)?;
    finish_sign_in(&st, &mut session, account, remember, start).await
}

async fn submit_code(st: &AppState, code: Zeroizing<String>) -> Result<Auth, String> {
    if !(4..=8).contains(&code.len()) || !code.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("请输入手机收到的数字验证码。".into());
    }
    let mut session = st.session.lock().await;
    let challenge = session.sms.take().ok_or(EXPIRED)?;
    if challenge.started.elapsed() >= CODE_LIFETIME {
        session.guest_message = Some(EXPIRED);
        return Err(EXPIRED.into());
    }
    match (challenge.verify)(code).await {
        CodeResult::Verified(token) => activate(st, &mut session, token, &challenge.account, challenge.remember, true).await,
        CodeResult::Retry(verify, message) => {
            session.sms = Some(Challenge { verify, ..challenge });
            Err(message.into())
        }
        CodeResult::Expired => {
            session.guest_message = Some(EXPIRED);
            Err(EXPIRED.into())
        }
    }
}

#[tauri::command]
pub async fn verify(code: String, st: State<'_, AppState>, window: tauri::Window) -> Result<Auth, String> {
    {
        let mut session = st.session.lock().await;
        close_evaluation(&session, &window, &window.app_handle())?;
        session.evaluation_profile = None;
    }
    submit_code(&st, Zeroizing::new(code)).await
}

async fn clear_login(st: &AppState, forget_password: bool, close_evaluation: impl FnOnce(Option<[u8; 16]>) -> Result<(), String>) -> Result<Auth, String> {
    let mut session = st.session.lock().await;
    close_evaluation(session.evaluation_profile)?;
    session.evaluation_profile = None;
    session.startup_checked = true;
    crate::enrollment_host::shutdown(st);
    session.clear(&st.generation).await;
    let cleared_session = if forget_password { st.vault.clear() } else { st.vault.clear_session() };
    if forget_password {
        st.credentials.clear()?;
        session.last_auto_attempt = None;
    }
    cleared_session?;
    Ok(guest(st, &mut session, None))
}

#[tauri::command]
pub async fn clear_session(st: State<'_, AppState>, window: tauri::Window) -> Result<Auth, String> {
    clear_login(&st, false, |profile| crate::evaluation_page::close(&window, &window.app_handle(), profile)).await
}

#[tauri::command]
pub async fn logout(st: State<'_, AppState>, window: tauri::Window) -> Result<(), String> {
    clear_login(&st, true, |profile| crate::evaluation_page::close(&window, &window.app_handle(), profile)).await.map(|_| ())
}

async fn save_password_with_policy(st: &AppState, password: Zeroizing<String>, retention: AutoReloginRetention, privacy_policy_version: String) -> Result<Auth, String> {
    let epoch = st.generation.load(Ordering::SeqCst);
    let mut session = st.session.lock().await;
    if st.generation.load(Ordering::SeqCst) != epoch { return Err(NOT_LOGGED.into()); }
    let token = session.active.as_ref().ok_or(NOT_LOGGED)?.clone();
    if !valid_password(&password) { return Err("请输入有效的学校密码。".into()); }
    if !session.remember {
        st.vault.save(&token, false)?;
    }
    // An auto-only ticket can only be restored when the matching opt-in credential exists.
    st.credentials.save(token.stu_id(), &password)?;
    let policy = AutoReloginPolicy::new(token.stu_id(), retention, now_epoch(), &privacy_policy_version);
    if let Err(error) = st.vault.save_auto_relogin(policy) { let _ = st.credentials.clear(); return Err(error); }
    session.last_auto_attempt = None;
    let account = token.stu_id().to_owned();
    Ok(Auth::new(st, "authenticated", &account, None))
}

#[cfg(test)]
async fn save_password(st: &AppState, password: Zeroizing<String>) -> Result<bool, String> {
    save_password_with_policy(st, password, AutoReloginRetention::UntilLogout, PRIVACY_POLICY_VERSION.into()).await.map(|_| true)
}

#[tauri::command]
pub async fn enable_auto_relogin(password: String, retention: AutoReloginRetention, privacy_policy_version: String, st: State<'_, AppState>) -> Result<Auth, String> {
    if privacy_policy_version != PRIVACY_POLICY_VERSION { return Err(CONSENT_REQUIRED.into()); }
    save_password_with_policy(&st, Zeroizing::new(password), retention, privacy_policy_version).await
}

async fn forget_password_inner(st: &AppState) -> Result<(String, String), String> {
    let session = st.session.lock().await;
    let state = if session.active.is_some() { "authenticated" } else { "guest" };
    let account = session.active.as_ref().map_or("", |token| token.stu_id()).to_owned();
    st.credentials.clear()?;
    st.vault.clear_auto_relogin()?;
    Ok((state.to_owned(), account))
}

#[cfg(test)]
async fn forget_password(st: &AppState) -> Result<bool, String> {
    forget_password_inner(st).await.map(|_| false)
}

async fn forget_password_auth(st: &AppState) -> Result<Auth, String> {
    let (state, account) = forget_password_inner(st).await?;
    Ok(Auth::new(st, if state == "authenticated" { "authenticated" } else { "guest" }, &account, None))
}

#[tauri::command]
pub async fn disable_auto_relogin(st: State<'_, AppState>) -> Result<Auth, String> {
    forget_password_auth(&st).await
}

#[tauri::command]
pub async fn set_auto_relogin_retention(retention: AutoReloginRetention, privacy_policy_version: String, st: State<'_, AppState>) -> Result<Auth, String> {
    if privacy_policy_version != PRIVACY_POLICY_VERSION { return Err(CONSENT_REQUIRED.into()); }
    let session = st.session.lock().await;
    let token = session.active.as_ref().ok_or(NOT_LOGGED)?.clone();
    let existing = st.vault.auto_relogin()?.ok_or_else(|| CONSENT_REQUIRED.to_string())?;
    if existing.account != token.stu_id() { return Err(CONSENT_REQUIRED.into()); }
    st.vault.save_auto_relogin(AutoReloginPolicy::new(token.stu_id(), retention, now_epoch(), &privacy_policy_version))?;
    Ok(Auth::new(&st, "authenticated", token.stu_id(), None))
}

#[cfg(test)]
mod tests;

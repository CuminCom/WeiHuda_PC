use super::{AppState, EXPIRED, NET, NOT_LOGGED, Session};
use crate::credentials::{valid_account, valid_password};
use hnu_query::cas::{
    login::{AccountIssue, CasToken},
    tfa::{SMSResult, TFAToken, VerifyResult},
};
use serde::Serialize;
use std::{future::Future, pin::Pin, sync::atomic::Ordering, time::{Duration, Instant}};
use tauri::State;
use tokio::time::timeout;
use zeroize::Zeroizing;

const CODE_LIFETIME: Duration = Duration::from_secs(300);
const RECOVERY_INTERVAL: Duration = Duration::from_secs(60);
const CANNOT_VALIDATE: &str = "未能验证已保存的会话。连接校园网后重新打开应用，或手动登录。";
const WRONG_ACCOUNT: &str = "保存的自动登录账号与当前会话不一致，请手动登录。";
const RECENT_RECOVERY: &str = "刚恢复的学校会话再次失效，请手动登录。";
const RECOVERY_UNAVAILABLE: &str = "暂时无法自动重新登录。你可以手动登录，或在设置中关闭自动重新登录。";
const UNSAVED_CREDENTIAL: &str = "未能删除保存的自动登录密码，请在设置中重试。";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Auth {
    state: &'static str,
    account: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'static str>,
    auto_relogin: bool,
}

impl Auth {
    fn new(st: &AppState, state: &'static str, account: &str, message: Option<&'static str>) -> Self {
        let saved = st.credentials.account();
        let auto_relogin = if state == "guest" {
            // Keep the removal control available even when the credential can't be read.
            !matches!(saved, Ok(None))
        } else {
            saved.as_ref().is_ok_and(|saved| saved.as_deref() == Some(account))
        };
        Self { state, account: account.into(), message, auto_relogin }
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
}

impl LoginFailure {
    fn temporary(message: &'static str) -> Self { Self { message, rejected: false } }

    fn school(error: hnu_query::Error<AccountIssue>) -> Self {
        use hnu_query::Error::{Network, Other};
        let message = match error {
            Network(_) => return Self::temporary(NET),
            Other(AccountIssue::PasswordError) => "学号或密码不正确。请使用当前密码登录。",
            Other(AccountIssue::PasswordShouldChange) => "学校要求修改密码，请先前往学校个人门户修改。",
            Other(AccountIssue::AccountLocked) => "学校账号已锁定，请到个人门户处理。",
            Other(AccountIssue::PhoneNotBound) => "学校账号尚未绑定手机号，请先在个人门户绑定。",
            _ => return Self::temporary("学校认证服务暂不可用或页面格式已改变。"),
        };
        Self { message, rejected: true }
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
                SMSResult::Success => "验证码已发送至学校绑定手机。",
                SMSResult::Valid => "请使用绑定手机上仍有效的验证码。",
                SMSResult::Other(_) => return Err(LoginFailure::temporary("学校未能发送验证码，请稍后重试。")),
            };
            Ok(LoginStart::NeedsCode(school_verification(token), message))
        }
        Err(error) => Err(LoginFailure::school(error)),
    }
}

async fn activate(st: &AppState, session: &mut Session, token: CasToken, account: &str, remember: bool, persist: bool) -> Result<Auth, String> {
    if token.stu_id() != account || token.cookie().trim().is_empty() {
        return Err("学校未返回当前账号的有效会话。".into());
    }
    let auth = Auth::new(st, "authenticated", account, None);
    if persist && (remember || auth.auto_relogin) {
        st.vault.save(&token, remember)?;
    }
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
            let message = if error.rejected && st.credentials.clear().is_err() { UNSAVED_CREDENTIAL } else { error.message };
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
        let auto_saved = st.credentials.account().is_ok_and(|cred| cred.as_deref() == Some(&account));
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
        }
        st.vault.clear()?;
    }
    Ok(recover(st, &mut session, recovery, start).await)
}

pub(super) async fn expire_session(st: &AppState, session: &mut Session) {
    let recovery = session.active.as_ref().map(|token| Recovery {
        account: Some(token.stu_id().to_owned()),
        remember: session.remember,
    });
    session.clear(&st.generation).await;
    // An expired ticket cannot pass the startup probe. A local deletion failure
    // should not hide the authentication error that triggers recovery.
    let _ = st.vault.clear();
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

#[tauri::command]
pub async fn auth_status(st: State<'_, AppState>) -> Result<Auth, String> {
    startup(&st, check_ticket, school_login).await
}

#[tauri::command]
pub async fn resume_login(st: State<'_, AppState>) -> Result<Auth, String> {
    Ok(resume(&st, school_login).await)
}

#[tauri::command]
pub async fn login(account: String, password: String, remember: bool, st: State<'_, AppState>) -> Result<Auth, String> {
    let password = Zeroizing::new(password);
    let account = account.trim().to_owned();
    if !valid_account(&account) || !valid_password(&password) {
        return Err("请输入有效的学校账号与密码。".into());
    }
    let mut session = st.session.lock().await;
    session.startup_checked = true;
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
pub async fn verify(code: String, st: State<'_, AppState>) -> Result<Auth, String> {
    submit_code(&st, Zeroizing::new(code)).await
}

async fn clear_login(st: &AppState, forget_password: bool) -> Result<Auth, String> {
    let mut session = st.session.lock().await;
    session.startup_checked = true;
    session.clear(&st.generation).await;
    let cleared_session = st.vault.clear();
    if forget_password {
        st.credentials.clear()?;
        session.last_auto_attempt = None;
    }
    cleared_session?;
    Ok(guest(st, &mut session, None))
}

#[tauri::command]
pub async fn clear_session(st: State<'_, AppState>) -> Result<Auth, String> {
    clear_login(&st, false).await
}

#[tauri::command]
pub async fn logout(st: State<'_, AppState>) -> Result<(), String> {
    clear_login(&st, true).await.map(|_| ())
}

async fn save_password(st: &AppState, password: Zeroizing<String>) -> Result<bool, String> {
    let epoch = st.generation.load(Ordering::SeqCst);
    let mut session = st.session.lock().await;
    if st.generation.load(Ordering::SeqCst) != epoch { return Err(NOT_LOGGED.into()); }
    let token = session.active.as_ref().ok_or(NOT_LOGGED)?;
    if !valid_password(&password) { return Err("请输入有效的学校密码。".into()); }
    if !session.remember {
        st.vault.save(token, false)?;
    }
    // An auto-only ticket can only be restored when the matching opt-in credential exists.
    st.credentials.save(token.stu_id(), &password)?;
    session.last_auto_attempt = None;
    Ok(true)
}

#[tauri::command]
pub async fn enable_auto_relogin(password: String, st: State<'_, AppState>) -> Result<bool, String> {
    save_password(&st, Zeroizing::new(password)).await
}

async fn forget_password(st: &AppState) -> Result<bool, String> {
    let _session = st.session.lock().await;
    // Metadata from versions before this setting is restored as manual opt-in.
    let cleared_ticket = match st.vault.read() {
        Ok(None) => Ok(()),
        Ok(Some(saved)) if saved.remember => Ok(()),
        _ => st.vault.clear(),
    };
    st.credentials.clear()?;
    cleared_ticket?;
    Ok(false)
}

#[tauri::command]
pub async fn disable_auto_relogin(st: State<'_, AppState>) -> Result<bool, String> {
    forget_password(&st).await
}

#[cfg(test)]
mod tests;

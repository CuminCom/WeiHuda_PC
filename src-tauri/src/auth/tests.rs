use super::*;
use crate::{credentials::CredentialVault, vault::{AutoReloginPolicy, AutoReloginRetention, Vault, PRIVACY_POLICY_VERSION}};
use std::{path::PathBuf, sync::atomic::{AtomicU64, AtomicUsize}};
use tokio::sync::Mutex;

const ACCOUNT: &str = "fixture-student";
const PASSWORD: &str = "offline-fixture-password";
const CODE: &str = "193047";

struct Fixture {
    id: String,
    data: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let id = format!("org.weihuda.test.{}.{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        Self { data: std::env::temp_dir().join(&id), id }
    }

    fn app(&self) -> AppState {
        AppState {
            session: Mutex::new(Session::default()),
            generation: AtomicU64::new(0),
            vault: Vault(self.data.clone()),
            credentials: CredentialVault::new(&self.id),
            plugins: None,
            evaluation_cache: Mutex::new(std::collections::HashMap::new()),
            evaluation_confirmations: Mutex::new(std::collections::HashMap::new()),
            enrollment_plans: Default::default(),
        }
    }

    async fn enabled(&self, remember: bool) -> AppState {
        let app = self.app();
        {
            let mut session = app.session.lock().await;
            activate(&app, &mut session, ticket("fixture=old"), ACCOUNT, remember, true).await.unwrap();
        }
        assert!(save_password(&app, Zeroizing::new(PASSWORD.into())).await.unwrap());
        app
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let app = self.app();
        let _ = app.credentials.clear();
        let _ = app.vault.clear();
        let _ = std::fs::remove_dir(&self.data);
    }
}

fn ticket(cookie: &str) -> CasToken {
    CasToken::from_cookie_unchecked(cookie, ACCOUNT)
}

async fn unexpected_login(_: &str, _: Zeroizing<String>) -> Result<LoginStart, LoginFailure> {
    panic!("unexpected automatic password submission")
}

async fn unexpected_check(_: &CasToken) -> TicketState {
    panic!("unexpected CAS ticket probe")
}

async fn mark_expired(app: &AppState) {
    let mut session = app.session.lock().await;
    expire_session(app, &mut session).await;
    assert_eq!(session.active_token().err(), Some(EXPIRED));
    assert!(app.vault.read().unwrap().is_some());
}

fn set_policy(app: &AppState, retention: AutoReloginRetention, accepted_at: u64, version: &str) {
    app.vault.save_auto_relogin(AutoReloginPolicy::new(ACCOUNT, retention, accepted_at, version)).unwrap();
}

#[tokio::test]
async fn expired_startup_ticket_restores_with_saved_password() {
    let fixture = Fixture::new();
    let _enabled = fixture.enabled(false).await;
    let fresh = fixture.app();
    let auth = startup(&fresh, async |token| {
        assert_eq!(token.cookie(), "fixture=old");
        TicketState::Expired
    }, async |account, secret| {
        assert_eq!(account, ACCOUNT);
        assert!(secret.as_str() == PASSWORD);
        Ok(LoginStart::SignedIn(ticket("fixture=new")))
    }).await.unwrap();
    let value = serde_json::to_value(auth).unwrap();
    assert_eq!(value, serde_json::json!({"state": "authenticated", "account": ACCOUNT, "autoRelogin": true, "autoReloginRetention": "until_logout"}));
    let saved = fresh.vault.read().unwrap().unwrap();
    assert!(!saved.remember);
    assert_eq!(saved.token.cookie(), "fixture=new");

    let restarted = fixture.app();
    let auth = startup(&restarted, async |_| TicketState::Valid, unexpected_login).await.unwrap();
    assert_eq!(auth.state, "authenticated");
}

#[tokio::test]
async fn runtime_expiry_consumes_one_recovery_for_concurrent_requests() {
    let fixture = Fixture::new();
    let app = fixture.enabled(false).await;
    mark_expired(&app).await;
    let attempts = AtomicUsize::new(0);
    let recover_once = async |account: &str, secret: Zeroizing<String>| {
        attempts.fetch_add(1, Ordering::Relaxed);
        assert_eq!(account, ACCOUNT);
        assert!(secret.as_str() == PASSWORD);
        tokio::task::yield_now().await;
        Ok(LoginStart::SignedIn(ticket("fixture=new")))
    };
    let (first, second) = tokio::join!(resume(&app, &recover_once), resume(&app, &recover_once));
    assert_eq!(first.state, "authenticated");
    assert_eq!(second.state, "authenticated");
    assert_eq!(attempts.load(Ordering::Relaxed), 1);
    mark_expired(&app).await;
    let auth = resume(&app, unexpected_login).await;
    assert_eq!(auth.state, "guest");
    assert_eq!(auth.message, Some(RECENT_RECOVERY));
    assert!(auth.auto_relogin);
}

fn verify_fixture() -> VerifyCode {
    Box::new(|code| Box::pin(async move {
        if code.as_str() == CODE {
            CodeResult::Verified(ticket("fixture=verified"))
        } else {
            CodeResult::Retry(verify_fixture(), "验证码不正确，请重新输入。")
        }
    }))
}

#[tokio::test]
async fn automatic_login_waits_for_the_sms_code_and_can_retry_it() {
    let fixture = Fixture::new();
    let app = fixture.enabled(false).await;
    mark_expired(&app).await;
    let challenge = resume(&app, async |_, _| {
        Ok(LoginStart::NeedsCode(verify_fixture(), "验证码已发送。"))
    }).await;
    assert_eq!(challenge.state, "sms");
    assert_eq!(challenge.message, Some("验证码已发送。"));
    assert!(challenge.auto_relogin);
    assert!(app.session.lock().await.active.is_none());
    assert_eq!(resume(&app, unexpected_login).await.state, "sms");
    assert!(submit_code(&app, Zeroizing::new("000000".into())).await.is_err());
    let auth = submit_code(&app, Zeroizing::new(CODE.into())).await.unwrap();
    assert_eq!(auth.state, "authenticated");
    assert!(auth.auto_relogin);
    assert!(app.session.lock().await.sms.is_none());
    assert_eq!(app.vault.read().unwrap().unwrap().token.cookie(), "fixture=verified");
}

#[tokio::test]
async fn cancelling_sms_keeps_opt_in_but_explicit_logout_clears_both_stores() {
    let fixture = Fixture::new();
    let app = fixture.enabled(false).await;
    mark_expired(&app).await;
    assert_eq!(resume(&app, async |_, _| Ok(LoginStart::NeedsCode(verify_fixture(), "验证码已发送。"))).await.state, "sms");
    assert!(clear_login(&app, false, |_| Ok(())).await.unwrap().auto_relogin);
    assert!(submit_code(&app, Zeroizing::new(CODE.into())).await.is_err());
    assert_eq!(resume(&app, unexpected_login).await.state, "guest");
    assert_eq!(app.credentials.account().unwrap().as_deref(), Some(ACCOUNT));

    let restarted = fixture.app();
    assert_eq!(startup(&restarted, unexpected_check, async |_, _| Ok(LoginStart::SignedIn(ticket("fixture=new")))).await.unwrap().state, "authenticated");
    assert!(restarted.vault.read().unwrap().is_some());
    assert!(!clear_login(&restarted, true, |_| Ok(())).await.unwrap().auto_relogin);
    assert!(restarted.credentials.load().unwrap().is_none());
    assert!(restarted.vault.read().unwrap().is_none());
    let after_logout = fixture.app();
    let auth = startup(&after_logout, unexpected_check, unexpected_login).await.unwrap();
    assert_eq!(auth.state, "guest");
    assert!(!auth.auto_relogin);
}

#[tokio::test]
async fn disabling_password_keeps_only_an_independently_remembered_ticket() {
    for remember in [false, true] {
        let fixture = Fixture::new();
        let app = fixture.enabled(remember).await;
        assert!(!forget_password(&app).await.unwrap());
        assert!(app.credentials.load().unwrap().is_none());
        assert_eq!(app.vault.read().unwrap().is_some(), remember);
        assert_eq!(app.session.lock().await.active_token().unwrap().stu_id(), ACCOUNT);
    }
}

#[tokio::test]
async fn unverified_ticket_defers_automatic_login_and_rejected_password_is_removed() {
    let fixture = Fixture::new();
    let _enabled = fixture.enabled(false).await;
    let offline = fixture.app();
    let auth = startup(&offline, async |_| TicketState::Unverified, unexpected_login).await.unwrap();
    assert_eq!(auth.message, Some(CANNOT_VALIDATE));
    assert!(auth.auto_relogin);
    assert!(offline.vault.read().unwrap().is_some());

    let restarted = fixture.app();
    let auth = startup(&restarted, async |_| TicketState::Expired, async |_, _| {
        Err(LoginFailure::school(hnu_query::Error::Other(AccountIssue::PasswordError)))
    }).await.unwrap();
    assert_eq!(auth.state, "guest");
    assert_eq!(auth.message, Some("保存的密码已失效，请手动登录。"));
    assert!(!auth.auto_relogin);
    assert!(restarted.credentials.load().unwrap().is_none());
    assert_eq!(startup(&restarted, unexpected_check, unexpected_login).await.unwrap().state, "guest");
}

#[tokio::test]
async fn automatic_login_is_scoped_to_the_expired_account() {
    let fixture = Fixture::new();
    let app = fixture.app();
    // Build the mismatched state directly, without replacing a Windows credential
    // in place and depending on when its old blob stops being visible.
    let old_ticket = ticket("fixture=old");
    app.vault.save(&old_ticket, false).unwrap();
    set_policy(&app, AutoReloginRetention::UntilLogout, now_epoch(), PRIVACY_POLICY_VERSION);
    app.credentials.save("fixture-other-account", PASSWORD).unwrap();
    assert_eq!(app.credentials.account().unwrap().as_deref(), Some("fixture-other-account"));
    {
        let mut session = app.session.lock().await;
        activate(&app, &mut session, old_ticket, ACCOUNT, false, false).await.unwrap();
    }
    mark_expired(&app).await;
    let auth = resume(&app, unexpected_login).await;
    assert_eq!(auth.state, "guest");
    assert_eq!(auth.message, Some(WRONG_ACCOUNT));
}

#[tokio::test]
async fn expired_fixed_retention_clears_saved_password_and_requires_manual_login() {
    for retention in [AutoReloginRetention::Days30, AutoReloginRetention::Days90] {
        let fixture = Fixture::new();
        let app = fixture.enabled(false).await;
        set_policy(&app, retention, 1, PRIVACY_POLICY_VERSION);

        let restarted = fixture.app();
        let auth = startup(&restarted, unexpected_check, unexpected_login).await.unwrap();
        assert_eq!(auth.state, "guest");
        assert_eq!(auth.message, Some(AUTO_RELOGIN_EXPIRED));
        assert!(!auth.auto_relogin);
        assert!(restarted.credentials.load().unwrap().is_none());
        assert!(restarted.vault.auto_relogin().unwrap().is_none());
    }
}

#[tokio::test]
async fn privacy_policy_version_change_keeps_password_but_blocks_recovery_until_consent() {
    let fixture = Fixture::new();
    let app = fixture.enabled(false).await;
    set_policy(&app, AutoReloginRetention::UntilLogout, now_epoch(), "older-policy");

    let restarted = fixture.app();
    let auth = startup(&restarted, unexpected_check, unexpected_login).await.unwrap();
    assert_eq!(auth.state, "guest");
    assert_eq!(auth.message, Some(CONSENT_REQUIRED));
    assert!(!auth.auto_relogin);
    assert!(auth.auto_relogin_consent_required);
    assert_eq!(restarted.credentials.account().unwrap().as_deref(), Some(ACCOUNT));
    assert_eq!(restarted.vault.auto_relogin().unwrap().unwrap().privacy_policy_version, "older-policy");
}

#[test]
fn ticket_probe_distinguishes_portal_ticket_login_redirect_and_other_replies() {
    assert!(matches!(classify_ticket_location("https://pt.hnu.edu.cn/?ticket=fixture"), TicketState::Valid));
    assert!(matches!(classify_ticket_location("https://cas.hnu.edu.cn/cas/login"), TicketState::Expired));
    for location in [
        "https://pt.hnu.edu.cn.example.invalid/?ticket=fixture",
        "https://pt.hnu.edu.cn/",
        "https://cas.hnu.edu.cn:8080/cas/login",
        "https://cas.hnu.edu.cn/cas/maintenance",
    ] {
        assert!(matches!(classify_ticket_location(location), TicketState::Unverified));
    }
}

#[tokio::test]
async fn traffic_login_requires_independent_cas_expiry_confirmation() {
    const INTERACTIVE: &str = "life:net-sso:interactive";
    for (state, expected) in [(TicketState::Valid, INTERACTIVE), (TicketState::Unverified, INTERACTIVE), (TicketState::Expired, EXPIRED)] {
        let result = confirm_traffic_expiry_with::<()>(Err(INTERACTIVE.into()), async || state).await;
        assert_eq!(result, Err(expected.into()));
    }
    for result in [Ok(()), Err("life:net-orders:flow-expired".into()), Err("life:net-validate:interactive".into()), Err("life:net-sso:http-503".into())] {
        let unchanged = confirm_traffic_expiry_with(result.clone(), async || panic!("must not probe the school session")).await;
        assert_eq!(unchanged, result);
    }
}

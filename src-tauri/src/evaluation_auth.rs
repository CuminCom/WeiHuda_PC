//! Native-only CAS ticket exchange for the public evaluation application's SSO flow.
use hnu_query::cas::login::CasToken;
use reqwest::{Client, RequestBuilder, StatusCode, Url, header::{CONTENT_TYPE, COOKIE, HeaderValue, LOCATION}};
use serde::Deserialize;
use reqwest::cookie::{CookieStore, Jar};

/// In-memory cookie store dedicated to one evaluation service instance.
/// It accepts only the observed HDJW application session cookies and never
/// exposes a cookie to CAS, proxies, plugins, or another account session.
#[derive(Default)]
pub(super) struct HdwjCookieStore { jar: Jar }

fn is_hdwj_https(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("hdjw.hnu.edu.cn") && url.port().is_none()
}

fn is_allowed_session_cookie(header: &HeaderValue) -> bool {
    let Ok(text) = header.to_str() else { return false; };
    let Ok(cookie) = cookie::Cookie::parse(text) else { return false; };
    let name = cookie.name();
    if !matches!(name, "sdp_app_session-443" | "sdp_app_session-legacy-443" | "sdp_app_session-80" | "sdp_app_session-legacy-80") { return false; }
    if cookie.domain().is_some_and(|domain| domain.trim_start_matches('.').eq_ignore_ascii_case("hdjw.hnu.edu.cn") == false) { return false; }
    if cookie.path().is_some_and(|path| path != "/" && path != "/pjxt" && path != "/pjxt/") { return false; }
    true
}

impl CookieStore for HdwjCookieStore {
    fn set_cookies(&self, headers: &mut dyn Iterator<Item = &HeaderValue>, url: &Url) {
        if !is_hdwj_https(url) { return; }
        let allowed: Vec<&HeaderValue> = headers.filter(|header| is_allowed_session_cookie(header)).collect();
        self.jar.set_cookies(&mut allowed.iter().copied(), url);
    }

    fn cookies(&self, url: &Url) -> Option<HeaderValue> {
        if !is_hdwj_https(url) { return None; }
        self.jar.cookies(url)
    }
}

const BOOTSTRAP: &str = "https://hdjw.hnu.edu.cn/pjxt/";
const CAS_LOGIN: &str = "https://cas.hnu.edu.cn/cas/login";
// The school's login configuration advertises this legacy service *identifier*. It
// is used only inside a request to HTTPS CAS, never as a request destination.
const SERVICE_ID: &str = "http://hdjw.hnu.edu.cn/pjxt/caslogin";
const VERIFY: &str = "https://hdjw.hnu.edu.cn/api/cas_ticket_verify";
const VERIFY_AJAX_FLAG: &str = "sf_request_type";
const MAX_AUTH_BODY: usize = 64 * 1024;
const MAX_LOCATION_BYTES: usize = 64 * 1024;

fn is_evaluation_callback(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.host_str() == Some("hdjw.hnu.edu.cn")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.path() == "/pjxt/caslogin"
}

fn ticket_from_location(location: &str) -> Option<String> {
    let url = Url::parse(location).ok()?;
    if !is_evaluation_callback(&url) { return None; }
    let mut query = url.query_pairs();
    let (key, value) = query.next()?;
    if !matches!(key.as_ref(), "ticket" | "st") || query.next().is_some()
        || value.is_empty() || value.len() > 4096
        || !value.bytes().all(|b| b.is_ascii_graphic()) || url.fragment().is_some()
    { return None; }
    Some(value.into_owned())
}


/// Build the fixed HTTPS bootstrap request that initializes the HDJW host-only session.
fn bootstrap_request(client: &Client) -> RequestBuilder {
    client.get(BOOTSTRAP)
}

// Expose only fixed wording; never include the raw Location.
fn bootstrap_status_error(status: StatusCode, location: Option<&str>) -> String {
    let category = if status.is_redirection() {
        match location.filter(|value| !value.is_empty() && value.len() <= MAX_LOCATION_BYTES) {
            None => "缺少可用跳转目标",
            Some(value) => match Url::parse(BOOTSTRAP).ok().and_then(|base| base.join(value).ok()) {
                Some(url) if url.scheme() == "https" && url.port().is_none()
                    && url.username().is_empty() && url.password().is_none() => match url.host_str() {
                    Some("webvpn2.hnu.edu.cn") => "学校访问网关",
                    Some("cas.hnu.edu.cn") => "学校统一认证",
                    Some("hdjw.hnu.edu.cn") => "评教平台站内跳转",
                    _ => "其他站点跳转",
                },
                _ => "不受支持的跳转目标",
            },
        }
    } else if status == StatusCode::FORBIDDEN {
        "评教首页拒绝访问"
    } else {
        "评教首页返回非预期状态"
    };
    let message = match category {
        "学校访问网关" => "连接受学校访问网关限制。请通过校园网或学校 VPN 接入后重试。",
        "学校统一认证" => "评教首页返回学校统一认证跳转，未继续访问。",
        "评教首页拒绝访问" => "学校拒绝访问评教首页。",
        _ if status.is_redirection() => "学校返回异常登录跳转，未继续访问。",
        _ => "无法打开学校评教首页。",
    };
    message.into()
}

fn validate_bootstrap_response(status: StatusCode, final_url: &Url, content_type: Option<&str>) -> Result<(), &'static str> {
    if status != StatusCode::OK {
        return Err("学校评教会话初始化未成功；已停止。");
    }
    let expected = Url::parse(BOOTSTRAP).expect("static bootstrap URL");
    if final_url != &expected {
        return Err("学校评教会话初始化地址异常；已停止。");
    }
    let media_type = content_type.and_then(|value| value.split(';').next()).map(str::trim);
    if !media_type.is_some_and(|value| value.eq_ignore_ascii_case("text/html")) {
        return Err("学校评教会话初始化响应格式异常；已停止。");
    }
    Ok(())
}

async fn initialize_session(client: &Client) -> Result<(), String> {
    let response = bootstrap_request(client).send().await
        .map_err(|_| "连接学校评教会话初始化接口失败。")?;
    if response.status() != StatusCode::OK {
        let location = response.headers().get(LOCATION).and_then(|header| header.to_str().ok());
        return Err(bootstrap_status_error(response.status(), location));
    }
    let content_type = response.headers().get(CONTENT_TYPE).and_then(|value| value.to_str().ok());
    // A reachable homepage is not an authenticated session. Some routes issue
    // no cookie here; the fixed CAS ticket exchange below still must succeed.
    validate_bootstrap_response(response.status(), response.url(), content_type).map_err(str::to_owned)
}

/// Build only the observed fixed verification request. The CAS ticket is a
/// query value; the CAS Cookie must never be attached to this API request.
fn verification_request(client: &Client, ticket: &str) -> Result<RequestBuilder, &'static str> {
    if ticket.is_empty() || ticket.len() > 4096
        || !ticket.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err("invalid ticket");
    }
    let mut url = Url::parse(VERIFY).map_err(|_| "invalid verification endpoint")?;
    url.query_pairs_mut()
        .append_pair("ticket", ticket)
        .append_pair(VERIFY_AJAX_FLAG, "ajax");
    Ok(client.get(url)
        .header(CONTENT_TYPE, "application/json")
        .header("X-Tenant-ID", "default"))
}

#[derive(Deserialize)]
struct TicketVerification {
    token: Option<String>,
    flag: Option<serde_json::Value>,
}

fn bearer(body: &[u8]) -> Option<HeaderValue> {
    let response: TicketVerification = serde_json::from_slice(body).ok()?;
    if response.flag.as_ref().is_some_and(|v| v.as_i64() == Some(401) || v.as_str() == Some("401")) { return None; }
    sensitive_bearer(&response.token?)
}

fn sensitive_bearer(token: &str) -> Option<HeaderValue> {
    if token.is_empty() || token.len() > 16 * 1024 || !token.bytes().all(|b| b.is_ascii_graphic()) { return None; }
    let mut header = HeaderValue::from_str(&format!("Bearer {token}")).ok()?;
    header.set_sensitive(true);
    Some(header)
}

#[derive(Deserialize)]
struct CallbackProfile {
    #[serde(rename = "accessToken")]
    access_token: String,
}

fn is_known_gateway_location(location: &str) -> bool {
    let Ok(url) = Url::parse(location) else { return false; };
    url.scheme() == "https"
        && url.host_str() == Some("webvpn2.hnu.edu.cn")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/controller/v1/public/verify"
}

/// Return a safe diagnostic label using response metadata only.
fn forbidden_diagnostic(content_type: Option<&str>, location: Option<&str>) -> &'static str {
    if location.is_some_and(is_known_gateway_location) {
        return "学校访问网关要求交互验证";
    }
    let media_type = content_type
        .and_then(|value| value.split(';').next())
        .map(str::trim)
        .unwrap_or("");
    if media_type.eq_ignore_ascii_case("application/json")
        || media_type.split_once('/').is_some_and(|(kind, subtype)| {
            kind.eq_ignore_ascii_case("application") && subtype.to_ascii_lowercase().ends_with("+json")
        })
    {
        "学校接口返回 JSON 拒绝响应"
    } else if media_type.eq_ignore_ascii_case("text/html") {
        "学校接口返回 HTML 拒绝页面"
    } else {
        "学校接口返回无法识别的拒绝响应"
    }
}

/// The official `/pjxt/caslogin` page also accepts `tokenMap` and stores its
/// `accessToken` directly. Consume only that known credential format from the
/// fixed HTTPS verification endpoint. Never issue a request to Location.
fn read_verification_redirect(location: Option<&str>) -> Result<HeaderValue, &'static str> {
    let location = location.filter(|value| !value.is_empty() && value.len() <= MAX_LOCATION_BYTES)
        .ok_or("缺少有效跳转目标")?;
    let target = Url::parse(VERIFY).ok().and_then(|base| base.join(location).ok())
        .ok_or("无法解析跳转目标")?;
    if is_known_gateway_location(target.as_str()) {
        return Err("学校访问网关要求交互验证");
    }
    if is_evaluation_callback(&target) {
        let mut profile = None;
        for (key, value) in target.query_pairs() {
            match key.as_ref() {
                "tokenMap" if profile.is_none() => profile = Some(value),
                "tokenMap" | "ticket" | "st" => return Err("评教回调凭据不明确"),
                _ => {}
            }
        }
        let raw = profile.ok_or("评教回调未包含会话")?;
        let profile: CallbackProfile = serde_json::from_str(&raw).map_err(|_| "评教回调会话格式无法识别")?;
        sensitive_bearer(&profile.access_token).ok_or("评教回调未返回可用会话")
    } else if target.host_str() == Some("cas.hnu.edu.cn") && target.path() == "/cas/login" {
        Err("平台要求返回统一认证")
    } else if target.host_str() == Some("hdjw.hnu.edu.cn") {
        Err("校内教务的其他跳转")
    } else {
        Err("评教平台以外的跳转")
    }
}

pub(super) async fn acquire(client: &Client, cas: &CasToken) -> Result<HeaderValue, String> {
    // Check the HDJW entry and retain any school-issued cookies before CAS login.
    // Redirects and retries are disabled on this client; unexpected responses stop here.
    initialize_session(client).await?;

    let mut cookie = HeaderValue::from_str(cas.cookie()).map_err(|_| "无法使用当前统一认证会话。")?;
    cookie.set_sensitive(true);
    // `evaluation` supplies a no-redirect, no-retry client. CAS Cookie goes only to CAS.
    let ticket_redirect = client.get(CAS_LOGIN).query(&[("service", SERVICE_ID)])
        .header(COOKIE, cookie).send().await.map_err(|_| "连接学校统一认证失败。")?;
    let status = ticket_redirect.status();
    if status == StatusCode::OK || status == StatusCode::UNAUTHORIZED {
        return Err("学校统一认证没有为评教签发票据。请先退出微湖大并重新登录，再试一次。".into());
    }
    if status != StatusCode::FOUND {
        return Err(format!("学校统一认证未返回评教票据跳转（HTTP {}）。", status.as_u16()));
    }
    let ticket = ticket_redirect.headers().get(LOCATION).and_then(|h| h.to_str().ok())
        .and_then(ticket_from_location).ok_or("学校统一认证返回了无法验证的评教票据跳转；已停止访问。")?;

    // Do not follow the callback URL, even on HTTPS. Redeem only on the fixed API.
    let mut response = verification_request(client, &ticket)
        .map_err(|_| "无法构造学校评教登录请求。")?
        .send().await.map_err(|_| "连接学校评教登录接口失败。")?;
    let status = response.status();
    if matches!(status, StatusCode::FOUND | StatusCode::SEE_OTHER) {
        let location = response.headers().get(LOCATION).and_then(|header| header.to_str().ok());
        return read_verification_redirect(location).map_err(|category| match category {
            "学校访问网关要求交互验证" => "学校访问网关要求验证。请通过校园网或学校 VPN 接入后重试。".into(),
            "平台要求返回统一认证" => "学校要求返回统一认证，未继续访问。请退出微湖大后重新登录。".into(),
            _ => "学校返回异常登录跳转，未继续访问。".into(),
        });
    }
    if status == StatusCode::FORBIDDEN {
        let content_type = response.headers().get(CONTENT_TYPE).and_then(|value| value.to_str().ok());
        let location = response.headers().get(LOCATION).and_then(|value| value.to_str().ok());
        let category = forbidden_diagnostic(content_type, location);
        return Err(if category == "学校访问网关要求交互验证" {
            "学校访问网关要求验证。请通过校园网或学校 VPN 接入后重试。".into()
        } else {
            "学校拒绝本次评教登录。".into()
        });
    }
    if !status.is_success() {
        return Err(format!("学校评教登录未接受票据（HTTP {}）。", status.as_u16()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取学校评教登录响应失败。")? {
        if body.len().saturating_add(chunk.len()) > MAX_AUTH_BODY { return Err("学校评教登录响应大小异常。".into()); }
        body.extend_from_slice(&chunk);
    }
    bearer(&body).ok_or_else(|| "学校评教登录未返回可用的会话。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::redirect::Policy;

    #[test]
    fn bootstrap_request_is_fixed_https_get_without_query_or_cookie() {
        let client = Client::builder().redirect(Policy::none()).build().unwrap();
        let request = bootstrap_request(&client).build().unwrap();
        assert_eq!(request.method(), reqwest::Method::GET);
        assert_eq!(request.url().as_str(), BOOTSTRAP);
        assert!(request.headers().get(COOKIE).is_none());
        assert!(request.url().query().is_none());
    }

    #[test]
    fn bootstrap_diagnostic_reports_status_and_never_echoes_location() {
        let gateway = bootstrap_status_error(StatusCode::FOUND, Some("https://webvpn2.hnu.edu.cn/controller/v1/public/verify?ticket=synthetic-secret"));
        assert!(gateway.contains("学校访问网关"));
        assert!(gateway.contains("学校 VPN"));
        assert!(!gateway.contains("synthetic-secret"));
        assert!(!gateway.contains("webvpn2.hnu.edu.cn"));
        assert_eq!(bootstrap_status_error(StatusCode::TEMPORARY_REDIRECT, Some("/pjxt/login?token=fixture")), "学校返回异常登录跳转，未继续访问。");
        assert_eq!(bootstrap_status_error(StatusCode::FORBIDDEN, None), "学校拒绝访问评教首页。");
    }

    #[test]
    fn bootstrap_rejects_redirects_errors_and_unexpected_urls() {
        let expected = Url::parse(BOOTSTRAP).unwrap();
        assert!(validate_bootstrap_response(StatusCode::OK, &expected, Some("text/html; charset=utf-8")).is_ok());
        assert!(validate_bootstrap_response(StatusCode::OK, &expected, Some("application/json")).is_err());
        assert!(validate_bootstrap_response(StatusCode::OK, &expected, None).is_err());
        assert!(validate_bootstrap_response(StatusCode::FOUND, &expected, Some("text/html")).is_err());
        assert!(validate_bootstrap_response(StatusCode::FORBIDDEN, &expected, Some("text/html")).is_err());
        assert!(validate_bootstrap_response(StatusCode::OK, &Url::parse("http://hdjw.hnu.edu.cn/pjxt/").unwrap(), Some("text/html")).is_err());
        assert!(validate_bootstrap_response(StatusCode::OK, &Url::parse("https://other.example/pjxt/").unwrap(), Some("text/html")).is_err());
    }

    #[test]
    fn cookie_store_is_host_scoped_path_limited_and_instance_local() {
        let first = HdwjCookieStore::default();
        let second = HdwjCookieStore::default();
        let hdjw = Url::parse("https://hdjw.hnu.edu.cn/pjxt/").unwrap();
        let foreign = Url::parse("https://cas.hnu.edu.cn/cas/login").unwrap();
        let insecure = Url::parse("http://hdjw.hnu.edu.cn/pjxt/").unwrap();
        let cookie = HeaderValue::from_static("sdp_app_session-443=synthetic; Path=/; HttpOnly; Secure; SameSite=None");
        first.set_cookies(&mut std::iter::once(&cookie), &hdjw);
        assert!(first.cookies(&hdjw).is_some());
        assert!(first.cookies(&foreign).is_none());
        assert!(first.cookies(&insecure).is_none());
        assert!(second.cookies(&hdjw).is_none());

        let broad_domain = HeaderValue::from_static("sdp_app_session-443=synthetic; Domain=.hnu.edu.cn; Path=/; Secure");
        first.set_cookies(&mut std::iter::once(&broad_domain), &hdjw);
        let wrong_path = HeaderValue::from_static("sdp_app_session-443=synthetic; Domain=other.example; Path=/; Secure");
        first.set_cookies(&mut std::iter::once(&wrong_path), &hdjw);
        let unrelated_name = HeaderValue::from_static("session=synthetic; Path=/; Secure");
        first.set_cookies(&mut std::iter::once(&unrelated_name), &hdjw);
        assert!(!is_allowed_session_cookie(&broad_domain));
        assert!(!is_allowed_session_cookie(&wrong_path));
        assert!(!is_allowed_session_cookie(&unrelated_name));
        let unknown_suffix = HeaderValue::from_static("sdp_app_session-other=value; Path=/; Secure");
        assert!(!is_allowed_session_cookie(&unknown_suffix));
    }

    #[test]
    fn accepts_only_a_ticket_redirect_to_the_configured_callback() {
        assert_eq!(ticket_from_location(&format!("{SERVICE_ID}?ticket=fixture")), Some("fixture".into()));
        assert_eq!(ticket_from_location("https://hdjw.hnu.edu.cn/pjxt/caslogin?st=fixture"), Some("fixture".into()));
        for location in ["https://other.example/pjxt/caslogin?ticket=fixture",
                         "https://hdjw.hnu.edu.cn:123/pjxt/caslogin?st=fixture",
                         "https://user@hdjw.hnu.edu.cn/pjxt/caslogin?st=fixture",
                         "https://hdjw.hnu.edu.cn/pjxt/caslogin?ticket=fixture&ticket=another",
                         "https://hdjw.hnu.edu.cn/pjxt/caslogin?code=fixture"] {
            assert!(ticket_from_location(location).is_none());
        }
    }


    #[test]
    fn builds_fixed_verification_get_with_observed_ajax_flag_and_no_cookie() {
        let client = Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
        let request = verification_request(&client, "synthetic-ticket").unwrap().build().unwrap();
        assert_eq!(request.method(), reqwest::Method::GET);
        let url = request.url();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("hdjw.hnu.edu.cn"));
        assert_eq!(url.path(), "/api/cas_ticket_verify");
        let params = url.query_pairs().collect::<Vec<_>>();
        assert_eq!(params, vec![
            ("ticket".into(), "synthetic-ticket".into()),
            ("sf_request_type".into(), "ajax".into()),
        ]);
        assert!(!request.headers().contains_key(COOKIE));
        assert_eq!(request.headers().get("X-Tenant-ID").unwrap(), "default");
        assert!(verification_request(&client, "").is_err());
    }

    const CALLBACK_PROFILE: &str = "%7B%22accessToken%22%3A%22fixture%22%2C%22refreshToken%22%3A%22ignored%22%7D";

    #[test]
    fn accepts_callback_profile_without_following_the_redirect() {
        for callback in ["/pjxt/caslogin", SERVICE_ID, "https://hdjw.hnu.edu.cn/pjxt/caslogin"] {
            let location = format!("{callback}?tokenMap={CALLBACK_PROFILE}");
            let header = read_verification_redirect(Some(&location)).unwrap();
            assert_eq!(header, "Bearer fixture");
            assert!(header.is_sensitive());
        }
    }

    #[test]
    fn declines_ambiguous_and_unapproved_redirects_without_echoing_locations() {
        for invalid in [
            format!("https://outside.example/pjxt/caslogin?tokenMap={CALLBACK_PROFILE}"),
            format!("https://outside.example@hdjw.hnu.edu.cn/pjxt/caslogin?tokenMap={CALLBACK_PROFILE}"),
            format!("https://hdjw.hnu.edu.cn:8443/pjxt/caslogin?tokenMap={CALLBACK_PROFILE}"),
            format!("/pjxt/caslogin?tokenMap={CALLBACK_PROFILE}&tokenMap={CALLBACK_PROFILE}"),
            format!("/pjxt/caslogin?tokenMap={CALLBACK_PROFILE}&ticket=fixture"),
            format!("/pjxt/caslogin?tokenMap={CALLBACK_PROFILE}#fragment"),
            "/pjxt/caslogin?tokenMap={not-json}".to_owned(),
            "/pjxt/caslogin".to_owned(),
        ] {
            let category = read_verification_redirect(Some(&invalid)).unwrap_err();
            assert!(!category.contains("fixture") && !category.contains("https://"));
        }
        assert_eq!(read_verification_redirect(None).unwrap_err(), "缺少有效跳转目标");
        assert_eq!(read_verification_redirect(Some("https://cas.hnu.edu.cn/cas/login?service=fixture")).unwrap_err(), "平台要求返回统一认证");
    }

    #[test]
    fn classifies_forbidden_responses_from_metadata_only() {
        assert_eq!(forbidden_diagnostic(Some("application/json; charset=utf-8"), None), "学校接口返回 JSON 拒绝响应");
        assert_eq!(forbidden_diagnostic(Some("application/problem+json"), None), "学校接口返回 JSON 拒绝响应");
        assert_eq!(forbidden_diagnostic(Some("text/html; charset=utf-8"), None), "学校接口返回 HTML 拒绝页面");
        assert_eq!(forbidden_diagnostic(Some("text/plain"), None), "学校接口返回无法识别的拒绝响应");
        assert_eq!(forbidden_diagnostic(None, None), "学校接口返回无法识别的拒绝响应");
    }

    #[test]
    fn classifies_only_the_exact_https_school_gateway_location() {
        assert_eq!(forbidden_diagnostic(Some("text/html"), Some("https://webvpn2.hnu.edu.cn/controller/v1/public/verify?fixture=secret")), "学校访问网关要求交互验证");
        for location in [
            "http://webvpn2.hnu.edu.cn/controller/v1/public/verify",
            "https://webvpn2.hnu.edu.cn.evil.example/controller/v1/public/verify",
            "https://user@webvpn2.hnu.edu.cn/controller/v1/public/verify",
            "https://webvpn2.hnu.edu.cn/other",
        ] {
            assert_eq!(forbidden_diagnostic(Some("text/html"), Some(location)), "学校接口返回 HTML 拒绝页面");
        }
    }

    #[test]
    fn forbidden_diagnostic_never_echoes_location_or_body() {
        let label = forbidden_diagnostic(Some("application/json"), Some("https://outside.example/private?ticket=secret"));
        assert!(!label.contains("outside.example") && !label.contains("secret"));
    }
    #[test]
    fn auth_accepts_only_usable_sensitive_bearer_headers() {
        let header = bearer(br#"{"token":"fixture"}"#).unwrap();
        assert_eq!(header, "Bearer fixture");
        assert!(header.is_sensitive());
        assert!(bearer(br#"{"flag":"401","token":"fixture"}"#).is_none());
        assert!(bearer(br#"{"token":"bad\nvalue"}"#).is_none());
        assert!(bearer(b"<html>Login</html>").is_none());
    }
}

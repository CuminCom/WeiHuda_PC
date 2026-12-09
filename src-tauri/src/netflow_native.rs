//! The traffic platform's registered browser OAuth flow, run in the native
//! process. CAS credentials stay on HTTPS CAS. Only the traffic callback and
//! read-only traffic requests may carry traffic credentials over HTTP.

use std::{borrow::Cow, collections::{HashMap, HashSet}, future::Future, sync::LazyLock, time::Duration};

use cookie::{Cookie, time::OffsetDateTime};
use hnu_query::cas::login::CasToken;
use reqwest::{Client, StatusCode, header::{ACCEPT, COOKIE, HeaderMap, HeaderValue, LOCATION, SET_COOKIE}, redirect::Policy};
use serde_json::Value;
use tokio::{sync::{Mutex, watch}, time::timeout};
use url::Url;

use crate::netflow_data::Read;

const CAS: &str = "cas.hnu.edu.cn";
const FLOW: &str = "ll.hnu.edu.cn";
const ENTRY: &str = "http://ll.hnu.edu.cn/OAuth2/Authorize";
const CALLBACK: &str = "http://ll.hnu.edu.cn/OAuth2/Callback";
const CLIENT_ID: &str = "Fp5JmnqjQMw37oMkxR"; // Public registration from the school's entry redirect.
const CAS_AUTHORIZE: &str = "/cas/oauth2.0/authorize";
const CAS_LOGIN: &str = "/cas/login";
const CAS_CALLBACK: &str = "/cas/oauth2.0/callbackAuthorize";
const ENTER: &str = "net-sso";
const VERIFY: &str = "net-validate";
const MAX_BODY: usize = 2 * 1024 * 1024;
const MAX_URL: usize = 24 * 1024;
pub(super) const CANCELLED: &str = "consent-required: 本次 HTTP 查询许可已撤销，查询已取消。";

pub(super) fn handles(op: &str) -> bool {
    matches!(op, "net_usage" | "net_orders" | "net_month_detail" | "net_day_detail" | "net_overdue" | "net_lock")
}

/// A per-login HTTP capability shared by traffic and dorm electricity reads.
pub(super) struct AuthorizedTraffic {
    cookies: Mutex<Option<Cookies>>,
    closed: watch::Sender<bool>,
}

impl AuthorizedTraffic {
    pub(super) fn new() -> Self {
        Self { cookies: Mutex::new(None), closed: watch::channel(false).0 }
    }

    pub(super) async fn close(&self) {
        self.closed.send_replace(true);
        // Cancel the active exchange before waiting for its cookie lock.
        self.cookies.lock().await.take();
    }

    pub(super) fn is_closed(&self) -> bool {
        *self.closed.borrow()
    }

    pub(super) async fn run<T>(
        &self,
        work: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let mut closed = self.closed.subscribe();
        if *closed.borrow() { return Err(CANCELLED.into()); }
        tokio::select! {
            biased;
            _ = closed.changed() => Err(CANCELLED.into()),
            result = work => result,
        }
    }

    pub(super) async fn read(&self, cas: &CasToken, read: Read) -> Result<Value, String> {
        self.read_with(cas.cookie(), read, &send).await
    }

    async fn read_with(
        &self,
        cas_cookie: &str,
        read: Read,
        send: &impl AsyncFn(Request) -> Result<Reply, Failure>,
    ) -> Result<Value, String> {
        let stage = read.stage();
        self.run(async {
            timeout(Duration::from_secs(45), self.read_active(cas_cookie, read, send))
                .await
                .map_err(|_| Failure::new(stage, "timeout").wire())?
                .map_err(Failure::wire)
        }).await
    }

    async fn read_active(
        &self,
        cas_cookie: &str,
        read: Read,
        send: &impl AsyncFn(Request) -> Result<Reply, Failure>,
    ) -> Result<Value, Failure> {
        // Serialize the exchange and any reads that update the same cookies.
        let mut cached = self.cookies.lock().await;
        if let Some(cookies) = cached.as_mut() {
            match fetch(&read, cookies, send).await {
                Err(failure) if failure.cause == "flow-expired" => *cached = None,
                result => return result,
            }
        }
        let mut cookies = authorize(cas_cookie, send).await?;
        let result = fetch(&read, &mut cookies, send).await;
        if !result.as_ref().is_err_and(|failure| failure.cause == "flow-expired") {
            *cached = Some(cookies);
        }
        result
    }
}

// Only stage names, fixed causes and status codes can cross IPC.
#[derive(Debug)]
struct Failure {
    stage: &'static str,
    cause: Cow<'static, str>,
}
impl Failure {
    fn new(stage: &'static str, cause: &'static str) -> Self {
        Self { stage, cause: cause.into() }
    }
    fn status(stage: &'static str, status: StatusCode) -> Self {
        if status.is_client_error() || status.is_server_error() {
            return Self { stage, cause: format!("http-{}", status.as_u16()).into() };
        }
        Self::new(stage, "protocol")
    }
    fn wire(self) -> String { format!("life:{}:{}", self.stage, self.cause) }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Site { Cas, Traffic }
impl Site {
    fn host(self) -> &'static str {
        match self { Self::Cas => CAS, Self::Traffic => FLOW }
    }
    fn accepts(self, url: &Url) -> bool {
        let scheme = match self { Self::Cas => "https", Self::Traffic => "http" };
        fixed_host(url, self.host()) && url.scheme() == scheme
    }
}

fn fixed_host(url: &Url, host: &str) -> bool {
    url.host_str() == Some(host) && url.port().is_none()
        && url.username().is_empty() && url.password().is_none()
}

struct Request {
    url: Url,
    site: Site,
    stage: &'static str,
    cookie: Option<HeaderValue>,
    json: bool,
}
struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
}

fn client(https_only: bool) -> Result<Client, ()> {
    Client::builder()
        .https_only(https_only)
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .referer(false)
        .no_proxy()
        .connect_timeout(Duration::from_secs(7))
        .timeout(Duration::from_secs(12))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36")
        .build()
        .map_err(|_| ())
}

static CAS_CLIENT: LazyLock<Result<Client, ()>> = LazyLock::new(|| client(true));
static TRAFFIC_CLIENT: LazyLock<Result<Client, ()>> = LazyLock::new(|| client(false));

async fn send(request: Request) -> Result<Reply, Failure> {
    let Request { url, site, stage, cookie, json } = request;
    if !site.accepts(&url) || url.fragment().is_some() || (site == Site::Traffic && url.as_str() == ENTRY && cookie.is_some()) {
        return Err(Failure::new(stage, "policy"));
    }
    let http = match site { Site::Cas => &*CAS_CLIENT, Site::Traffic => &*TRAFFIC_CLIENT };
    let http = http.as_ref().map_err(|_| Failure::new(stage, "protocol"))?;
    let mut get = http.get(url);
    if let Some(cookie) = cookie { get = get.header(COOKIE, cookie); }
    if json { get = get.header(ACCEPT, "application/json, text/plain, */*"); }
    let network_error = |error: reqwest::Error| {
        let cause = if error.is_timeout() { "timeout" }
            else if error.is_connect() { "connect" }
            else { "network" };
        Failure::new(stage, cause)
    };
    let mut response = get.send().await.map_err(network_error)?;
    let (status, headers) = (response.status(), response.headers().clone());
    let mut body = Vec::new();
    if json && status == StatusCode::OK {
        while let Some(chunk) = response.chunk().await.map_err(network_error)? {
            if body.len() + chunk.len() > MAX_BODY { return Err(Failure::new(stage, "too-large")); }
            body.extend_from_slice(&chunk);
        }
    }
    Ok(Reply { status, headers, body })
}

struct StoredCookie {
    name: String,
    value: String,
    path: String,
    secure: bool,
    expires: Option<OffsetDateTime>,
}

struct Cookies {
    site: Site,
    values: Vec<StoredCookie>,
}

impl Cookies {
    fn new(site: Site) -> Self { Self { site, values: Vec::new() } }

    fn cas(seed: &str) -> Result<Self, Failure> {
        let mut cookies = Self::new(Site::Cas);
        if seed.is_empty() || seed.len() > MAX_URL { return Err(Failure::new(ENTER, "protocol")); }
        for pair in seed.split(';').map(str::trim).filter(|pair| !pair.is_empty()) {
            let (name, value) = pair.split_once('=').ok_or(Failure::new(ENTER, "protocol"))?;
            if !valid_pair(name, value) { return Err(Failure::new(ENTER, "protocol")); }
            cookies.values.push(StoredCookie {
                name: name.into(), value: value.into(), path: "/cas".into(), secure: true, expires: None,
            });
        }
        Ok(cookies)
    }

    fn header(&self, url: &Url) -> Option<HeaderValue> {
        if !self.site.accepts(url) { return None; }
        let now = OffsetDateTime::now_utc();
        let mut available: Vec<_> = self.values.iter().filter(|cookie| {
            (!cookie.secure || url.scheme() == "https") && cookie.expires.is_none_or(|when| when > now)
                && path_matches(url.path(), &cookie.path)
        }).collect();
        available.sort_by_key(|cookie| std::cmp::Reverse(cookie.path.len()));
        if available.is_empty() { return None; }
        let pairs = available.iter().map(|cookie| format!("{}={}", cookie.name, cookie.value)).collect::<Vec<_>>().join("; ");
        let mut header = HeaderValue::from_str(&pairs).ok()?;
        header.set_sensitive(true);
        Some(header)
    }

    fn receive(&mut self, url: &Url, headers: &HeaderMap) {
        if !self.site.accepts(url) { return; }
        let now = OffsetDateTime::now_utc();
        self.values.retain(|cookie| cookie.expires.is_none_or(|when| when > now));
        for raw in headers.get_all(SET_COOKIE) {
            let Some(raw) = raw.to_str().ok().filter(|value| value.len() <= 8192) else { continue; };
            let Ok(cookie) = Cookie::parse(raw) else { continue; };
            // A parent-domain cookie can be used on its issuing host only.
            if cookie.domain().is_some_and(|domain| !domain.eq_ignore_ascii_case(self.site.host())
                && !domain.eq_ignore_ascii_case("hnu.edu.cn")) || !valid_pair(cookie.name(), cookie.value())
            {
                continue;
            }
            let secure = cookie.secure().unwrap_or(false);
            if secure && url.scheme() != "https" { continue; }
            let path = cookie.path().filter(|path| path.starts_with('/')).unwrap_or_else(|| default_path(url.path()));
            self.values.retain(|entry| !(entry.name == cookie.name() && entry.path == path));
            let expires = cookie.max_age().map_or_else(|| cookie.expires_datetime(), |age| now.checked_add(age));
            if cookie.value().is_empty() || expires.is_some_and(|when| when <= now) || self.values.len() >= 32 {
                continue;
            }
            self.values.push(StoredCookie { name: cookie.name().into(), value: cookie.value().into(), path: path.into(), secure, expires });
        }
    }
}

fn valid_pair(name: &str, value: &str) -> bool {
    !name.is_empty() && name.len() <= 128 && value.len() <= 8192
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte))
        && value.bytes().all(|byte| byte.is_ascii_graphic() && !b";,\\".contains(&byte))
}

fn default_path(path: &str) -> &str {
    path.rsplit_once('/').map_or("/", |(prefix, _)| if prefix.is_empty() { "/" } else { prefix })
}

fn path_matches(path: &str, scope: &str) -> bool {
    path == scope || path.strip_prefix(scope).is_some_and(|suffix| scope.ends_with('/') || suffix.starts_with('/'))
}

async fn exchange(
    send: &impl AsyncFn(Request) -> Result<Reply, Failure>,
    cookies: &mut Cookies,
    url: &Url,
    stage: &'static str,
    json: bool,
) -> Result<Reply, Failure> {
    if !cookies.site.accepts(url) || url.fragment().is_some() {
        return Err(Failure::new(stage, "policy"));
    }
    let response = send(Request { url: url.clone(), site: cookies.site, stage, cookie: cookies.header(url), json }).await?;
    cookies.receive(url, &response.headers);
    Ok(response)
}

fn redirect(status: StatusCode) -> bool { matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) }

fn destination(reply: &Reply, base: &Url, stage: &'static str) -> Result<Url, Failure> {
    if !redirect(reply.status) { return Err(Failure::status(stage, reply.status)); }
    let raw = reply.headers.get(LOCATION).and_then(|value| value.to_str().ok())
        .filter(|raw| !raw.is_empty() && raw.len() <= MAX_URL && raw.bytes().all(|byte| byte.is_ascii_graphic()))
        .ok_or(Failure::new(stage, "protocol"))?;
    base.join(raw).map_err(|_| Failure::new(stage, "protocol"))
}

fn parameters(url: &Url, allowed: &[&str]) -> Option<HashMap<String, String>> {
    if url.fragment().is_some() || url.as_str().len() > MAX_URL { return None; }
    let mut fields = HashMap::new();
    for (key, value) in url.query_pairs() {
        if !allowed.contains(&key.as_ref()) || fields.insert(key.into_owned(), value.into_owned()).is_some() {
            return None;
        }
    }
    Some(fields)
}

fn opaque(value: &str) -> bool {
    !value.is_empty() && value.len() <= 8192 && value.bytes().all(|byte| byte.is_ascii_graphic())
}

fn same_state(fields: &HashMap<String, String>, state: &str) -> bool {
    fields.get("state").map(String::as_str).unwrap_or("") == state
}

fn registered(fields: &HashMap<String, String>) -> bool {
    fields.get("client_id").is_some_and(|value| value == CLIENT_ID)
        && fields.get("redirect_uri").is_some_and(|value| value == CALLBACK)
}

fn cas_transport(mut url: Url) -> Option<Url> {
    if !fixed_host(&url, CAS) || !matches!(url.scheme(), "http" | "https") { return None; }
    url.set_scheme("https").ok()?;
    Some(url)
}

fn authorize_target(url: Url) -> Option<(Url, String)> {
    let url = cas_transport(url)?;
    if url.path() != CAS_AUTHORIZE { return None; }
    let fields = parameters(&url, &["client_id", "redirect_uri", "response_type", "state"])?;
    let state = fields.get("state").map(String::as_str).unwrap_or("");
    if !registered(&fields) || fields.get("response_type").is_none_or(|value| value != "code")
        || (!state.is_empty() && !opaque(state)) { return None; }
    Some((url, state.to_owned()))
}

fn cas_service(url: &Url, state: &str, require_ticket: bool) -> bool {
    if !Site::Cas.accepts(url) || url.path() != CAS_CALLBACK { return false; }
    let allowed: &[&str] = if require_ticket { &["client_id", "redirect_uri", "state", "ticket"] }
        else { &["client_id", "redirect_uri", "state"] };
    parameters(url, allowed).is_some_and(|fields| registered(&fields) && same_state(&fields, state)
        && (!require_ticket || fields.get("ticket").is_some_and(|value| opaque(value))))
}

fn cas_login_target(url: &Url, state: &str) -> bool {
    Site::Cas.accepts(url) && url.path() == CAS_LOGIN && parameters(url, &["service"])
        .and_then(|fields| Url::parse(fields.get("service")?).ok())
        .is_some_and(|service| cas_service(&service, state, false))
}

fn callback_target(url: &Url, state: &str) -> bool {
    Site::Traffic.accepts(url) && url.path() == "/OAuth2/Callback"
        && parameters(url, &["code", "state"]).is_some_and(|fields| {
            same_state(&fields, state) && fields.get("code").is_some_and(|code| opaque(code))
        })
}

fn traffic_landing(url: &Url) -> bool {
    Site::Traffic.accepts(url) && url.query().is_none()
        && matches!(url.path(), "/" | "/pc" | "/pc/" | "/pc/index.html")
        && matches!(url.fragment(), None | Some("/meal"))
}

fn traffic_login(url: &Url) -> bool {
    Site::Traffic.accepts(url) && (url.as_str() == ENTRY || (url.query().is_none()
        && (url.path() == "/login" || (matches!(url.path(), "/" | "/pc" | "/pc/" | "/pc/index.html")
            && url.fragment() == Some("/login")))))
}

async fn authorize(cas_cookie: &str, send: &impl AsyncFn(Request) -> Result<Reply, Failure>) -> Result<Cookies, Failure> {
    let mut traffic = Cookies::new(Site::Traffic);
    let entry = Url::parse(ENTRY).expect("fixed traffic entry");
    let reply = exchange(send, &mut traffic, &entry, ENTER, false).await?;
    let (mut url, state) = authorize_target(destination(&reply, &entry, ENTER)?)
        .ok_or(Failure::new(ENTER, "policy"))?;
    let mut cas = Cookies::cas(cas_cookie)?;
    for _ in 0..6 {
        let reply = exchange(send, &mut cas, &url, ENTER, false).await?;
        if reply.status == StatusCode::UNAUTHORIZED || (reply.status == StatusCode::OK && url.path() == CAS_LOGIN) {
            return Err(Failure::new(ENTER, "interactive"));
        }
        let next = destination(&reply, &url, ENTER)?;
        if callback_target(&next, &state) {
            return finish_authorize(send, traffic, next).await;
        }
        let same_cas = cas_transport(next).filter(|next| {
            cas_login_target(next, &state) || cas_service(next, &state, true)
        }).ok_or(Failure::new(ENTER, "policy"))?;
        url = same_cas;
    }
    Err(Failure::new(ENTER, "redirect"))
}

async fn finish_authorize(
    send: &impl AsyncFn(Request) -> Result<Reply, Failure>, mut cookies: Cookies, callback: Url,
) -> Result<Cookies, Failure> {
    let reply = exchange(send, &mut cookies, &callback, VERIFY, false).await?;
    if redirect(reply.status) {
        let next = destination(&reply, &callback, VERIFY)?;
        if traffic_login(&next) { return Err(Failure::new(VERIFY, "interactive")); }
        if !traffic_landing(&next) { return Err(Failure::new(VERIFY, "policy")); }
    } else if reply.status != StatusCode::OK {
        return Err(Failure::status(VERIFY, reply.status));
    }
    let probe = Read::Lock.url();
    if cookies.header(&probe).is_none() { return Err(Failure::new(VERIFY, "protocol")); }
    Ok(cookies)
}

async fn fetch(
    read: &Read, cookies: &mut Cookies, send: &impl AsyncFn(Request) -> Result<Reply, Failure>,
) -> Result<Value, Failure> {
    let stage = read.stage();
    if !matches!(read, Read::Orders(_)) {
        let body = fetch_body(read, cookies, send).await?;
        return read.decode(&body).map_err(|cause| Failure::new(stage, cause));
    }
    let mut page = None;
    let mut rows = Vec::new();
    let mut previous_rows = HashSet::new();
    loop {
        let current = page.as_ref().unwrap_or(read);
        let body = fetch_body(current, cookies, send).await?;
        let report = current.decode_orders_page(&body).map_err(|cause| Failure::new(stage, cause))?;
        page = current.next_orders_page(&report).map_err(|cause| Failure::new(stage, cause))?;
        // Repeated rows across pages may be a paging client/server mismatch.
        // Keep repeated records within a page, which can be legitimate.
        let current_rows = report.rows.iter().map(Value::to_string).collect::<HashSet<_>>();
        if !previous_rows.is_disjoint(&current_rows) {
            return Err(Failure::new(stage, "pagination"));
        }
        previous_rows.extend(current_rows);
        rows.extend(report.rows);
        if page.is_none() { return Ok(Value::Array(rows)); }
    }
}

async fn fetch_body(
    read: &Read, cookies: &mut Cookies, send: &impl AsyncFn(Request) -> Result<Reply, Failure>,
) -> Result<Vec<u8>, Failure> {
    let url = read.url();
    let stage = read.stage();
    if cookies.header(&url).is_none() { return Err(Failure::new(stage, "flow-expired")); }
    let reply = exchange(send, cookies, &url, stage, true).await?;
    if reply.status == StatusCode::UNAUTHORIZED { return Err(Failure::new(stage, "flow-expired")); }
    if redirect(reply.status) {
        let next = destination(&reply, &url, stage)?;
        return Err(Failure::new(stage, if traffic_login(&next) { "flow-expired" } else { "redirect" }));
    }
    if reply.status != StatusCode::OK { return Err(Failure::status(stage, reply.status)); }
    Ok(reply.body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::netflow_data;
    use serde_json::json;
    use std::cell::Cell;

    const CAS_COOKIE: &str = "JSESSIONID=fixture-initial; CASTGC=fixture-cas; _pv0=fixture-extra";

    fn registered_url(path: &str, ticket: Option<&str>) -> Url {
        let mut url = Url::parse(&format!("https://{CAS}{path}")).unwrap();
        let mut query = url.query_pairs_mut();
        query.append_pair("client_id", CLIENT_ID).append_pair("redirect_uri", CALLBACK);
        if path == CAS_AUTHORIZE { query.append_pair("response_type", "code"); }
        if path == CAS_CALLBACK { query.append_pair("state", ""); }
        if let Some(ticket) = ticket { query.append_pair("ticket", ticket); }
        drop(query);
        url
    }

    fn reply(status: StatusCode, location: Option<&str>, set_cookies: &[&str]) -> Reply {
        let mut headers = HeaderMap::new();
        if let Some(location) = location { headers.insert(LOCATION, location.parse().unwrap()); }
        for cookie in set_cookies { headers.append(SET_COOKIE, cookie.parse().unwrap()); }
        Reply { status, headers, body: Vec::new() }
    }

    fn payload(data: Value) -> Reply {
        Reply { body: serde_json::to_vec(&json!({"code":0,"data":data})).unwrap(),
            ..reply(StatusCode::OK, None, &[]) }
    }

    fn has_cookie(request: &Request, pair: &str) -> bool {
        request.cookie.as_ref().and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.split("; ").any(|entry| entry == pair))
    }

    fn fixtures(request: Request) -> Result<Reply, Failure> {
        assert!(request.site.accepts(&request.url));
        assert!(request.cookie.as_ref().is_none_or(HeaderValue::is_sensitive));
        if request.site == Site::Cas {
            assert!(has_cookie(&request, "CASTGC=fixture-cas"));
            assert!(!has_cookie(&request, ".ASPXAUTH=flow-fixture"));
        } else {
            assert!(!has_cookie(&request, "CASTGC=fixture-cas"));
            assert!(!has_cookie(&request, "JSESSIONID=fixture-initial"));
        }
        let found = StatusCode::FOUND;
        Ok(match request.url.path() {
            "/OAuth2/Authorize" => {
                assert_eq!(request.url.as_str(), ENTRY);
                assert!(request.cookie.is_none());
                let mut authorize = registered_url(CAS_AUTHORIZE, None);
                authorize.set_scheme("http").unwrap();
                reply(found, Some(authorize.as_str()), &[])
            }
            CAS_AUTHORIZE => {
                assert_eq!(request.url, registered_url(CAS_AUTHORIZE, None));
                assert!(has_cookie(&request, "JSESSIONID=fixture-initial"));
                let service = registered_url(CAS_CALLBACK, None);
                let mut login = Url::parse(&format!("https://{CAS}{CAS_LOGIN}")).unwrap();
                login.query_pairs_mut().append_pair("service", service.as_str());
                reply(found, Some(login.as_str()), &["JSESSIONID=fixture-oauth; Path=/cas; HttpOnly"])
            }
            CAS_LOGIN => {
                assert!(cas_login_target(&request.url, ""));
                assert!(has_cookie(&request, "JSESSIONID=fixture-oauth"));
                assert!(!has_cookie(&request, "JSESSIONID=fixture-initial"));
                let target = registered_url(CAS_CALLBACK, Some("ST-fixture"));
                reply(found, Some(target.as_str()), &[])
            }
            CAS_CALLBACK => {
                assert_eq!(request.url, registered_url(CAS_CALLBACK, Some("ST-fixture")));
                reply(found, Some("http://ll.hnu.edu.cn/OAuth2/Callback?code=fixture&state="), &[])
            }
            "/OAuth2/Callback" => {
                assert!(callback_target(&request.url, ""));
                assert!(request.cookie.is_none());
                reply(found, Some("/pc/#/meal"), &[".ASPXAUTH=flow-fixture; Path=/; HttpOnly"])
            }
            "/api/v1/history/getfloatdetailbymonth" | "/api/v1/history/getfloatdetailbyday" => {
                assert!(request.json && has_cookie(&request, ".ASPXAUTH=flow-fixture"));
                payload(json!({"AllTotal":0,"AllUpload":0,"AllDownload":0,"FloatDetailList":[]}))
            }
            "/api/v1/account/getuserinfo" => {
                assert!(request.json && has_cookie(&request, ".ASPXAUTH=flow-fixture"));
                payload(json!({"IsLocked":0, "UnselectedField":"private-fixture"}))
            }
            _ => panic!("unexpected fixture stage"),
        })
    }

    #[tokio::test]
    async fn completes_oauth_with_the_current_cas_session_and_reuses_separate_traffic_cookies() {
        let authorized = AuthorizedTraffic::new();
        let count = Cell::new(0);
        let mock = async |request: Request| {
            count.set(count.get() + 1);
            fixtures(request)
        };
        let month = netflow_data::request("net_month_detail", json!({"year":2026,"month":12})).unwrap();
        let day = netflow_data::request("net_day_detail", json!({"year":2026,"month":12,"day":8})).unwrap();
        let expected = json!({"total":0.0,"upload":0.0,"download":0.0,"items":[]});
        assert_eq!(authorized.read_with(CAS_COOKIE, month, &mock).await.unwrap(), expected);
        assert_eq!(count.get(), 6);
        assert_eq!(authorized.read_with(CAS_COOKIE, day, &mock).await.unwrap(), expected);
        assert_eq!(authorized.read_with(CAS_COOKIE, Read::Lock, &mock).await.unwrap(), "Unlocked");
        assert_eq!(count.get(), 8);
    }

    #[tokio::test]
    async fn stops_if_a_credential_bearing_hop_is_not_the_registered_flow() {
        for bad in ["http://ll.hnu.edu.cn/OAuth2/Callback?code=fixture&password=private-fixture",
            "http://ll.hnu.edu.cn/OAuth2/Callback?code=fixture&state=other",
            "https://cas.hnu.edu.cn/cas/login?service=https://example.invalid/",
            "http://cas.hnu.edu.cn.example.invalid/cas/oauth2.0/authorize?fixture"] {
            let hits = Cell::new(0);
            let mock = async |request: Request| {
                hits.set(hits.get() + 1);
                if request.url.path() == CAS_AUTHORIZE { Ok(reply(StatusCode::FOUND, Some(bad), &[])) }
                else { fixtures(request) }
            };
            let error = AuthorizedTraffic::new().read_with(CAS_COOKIE, Read::Lock, &mock).await.unwrap_err();
            assert_eq!(error, "life:net-sso:policy");
            assert_eq!(hits.get(), 2);
        }
    }

    #[tokio::test]
    async fn interactive_login_is_a_traffic_error_and_never_submits_a_password() {
        let mock = async |request: Request| {
            if request.url.path() == CAS_LOGIN { return Ok(reply(StatusCode::OK, None, &[])); }
            assert_ne!(request.url.path(), CAS_CALLBACK);
            fixtures(request)
        };
        let result = AuthorizedTraffic::new().read_with(CAS_COOKIE, Read::Lock, &mock).await;
        assert_eq!(result, Err("life:net-sso:interactive".into()));
    }

    #[tokio::test]
    async fn reauthorizes_once_after_a_cached_service_session_expires() {
        let authorized = AuthorizedTraffic::new();
        let entries = Cell::new(0);
        let expired = Cell::new(false);
        let mock = async |request: Request| {
            if request.url.path() == "/OAuth2/Authorize" { entries.set(entries.get() + 1); }
            if request.url.path() == "/api/v1/account/getuserinfo" && expired.get() {
                return Ok(reply(StatusCode::UNAUTHORIZED, None, &[]));
            }
            fixtures(request)
        };
        assert_eq!(authorized.read_with(CAS_COOKIE, Read::Lock, &mock).await.unwrap(), "Unlocked");
        expired.set(true);
        assert_eq!(authorized.read_with(CAS_COOKIE, Read::Lock, &mock).await.unwrap_err(), "life:net-lock:flow-expired");
        assert_eq!(entries.get(), 2);
        expired.set(false);
        assert_eq!(authorized.read_with(CAS_COOKIE, Read::Lock, &mock).await.unwrap(), "Unlocked");
        assert_eq!(entries.get(), 3);
    }

    #[tokio::test]
    async fn closing_while_traffic_and_electricity_are_pending_cancels_both_and_clears_cookies() {
        let authorized = AuthorizedTraffic::new();
        authorized.read_with(CAS_COOKIE, Read::Lock, &async |request| fixtures(request)).await.unwrap();
        assert!(authorized.cookies.lock().await.is_some());

        let (traffic_started, traffic_ready) = tokio::sync::oneshot::channel();
        let (electricity_started, electricity_ready) = tokio::sync::oneshot::channel();
        let traffic_started = Cell::new(Some(traffic_started));
        let mock = async |_request: Request| {
            traffic_started.take().unwrap().send(()).unwrap();
            std::future::pending::<Result<Reply, Failure>>().await
        };
        let electricity = authorized.run(async {
            electricity_started.send(()).unwrap();
            std::future::pending::<Result<Value, String>>().await
        });
        let disable = async {
            traffic_ready.await.unwrap();
            electricity_ready.await.unwrap();
            authorized.close().await;
        };
        let (traffic, electricity, ()) = timeout(Duration::from_secs(2), async {
            tokio::join!(authorized.read_with(CAS_COOKIE, Read::Lock, &mock), electricity, disable)
        }).await.unwrap();
        assert_eq!(traffic, Err(CANCELLED.into()));
        assert_eq!(electricity, Err(CANCELLED.into()));
        assert!(authorized.cookies.lock().await.is_none());
        let unopened = async |_: Request| -> Result<Reply, Failure> { panic!("closed session requested a page"); };
        assert_eq!(authorized.read_with(CAS_COOKIE, Read::Lock, &unopened).await, Err(CANCELLED.into()));
    }

    #[test]
    fn cookies_cannot_cross_origins_or_outlive_a_server_clear() {
        let callback = Url::parse(CALLBACK).unwrap();
        let mut cookies = Cookies::new(Site::Traffic);
        cookies.receive(&callback, &reply(StatusCode::FOUND, None, &[
            "root=fixture; Path=/", "narrow=fixture; Path=/OAuth2",
            "secure=fixture; Path=/; Secure", "foreign=fixture; Path=/; Domain=example.invalid",
            "expired=fixture; Path=/; Max-Age=0",
        ]).headers);
        let read = Read::Lock.url();
        assert_eq!(cookies.header(&read).unwrap(), "root=fixture");
        assert!(cookies.header(&Url::parse("https://cas.hnu.edu.cn/cas/login").unwrap()).is_none());
        cookies.receive(&callback, &reply(StatusCode::FOUND, None, &["root=; Path=/; Max-Age=0"]).headers);
        assert!(cookies.header(&read).is_none());
        assert!(cookies.header(&callback).is_some());
    }
}

//! Read fitness grades and existing appointments using one application-specific CAS exchange.
//! HTTP requires either the active settings permission or explicit consent for the request.

use chrono::NaiveDate;
use cookie::{Cookie, time::OffsetDateTime};
use hnu_query::cas::login::CasToken;
use reqwest::{Client, RequestBuilder, StatusCode, header::{COOKIE, HeaderMap, HeaderValue, ORIGIN, SET_COOKIE}, redirect::Policy};
use serde_json::{Map, Value, json};
use std::{future::Future, sync::LazyLock, time::Duration};

const SITE: &str = "gymos.hnu.edu.cn";
const ROOT: &str = "/bdlp_api_fitness_test_student_h5";
const LOGIN_PAGE: &str = "/view/login/loginPage.html";
const LOGIN: &str = "/public/index.php/index/Login/ticketLogin";
const SCORE: &str = "/public/index.php/index/Report/getStudentScore";
const EYES: &str = "/public/index.php/index/Report/getEyeDetails";
const APPOINTMENTS: &str = "/public/index.php/index/Appoint/getStudentClass";
const LOGIN_STEP: &str = "gym-login";
const APPOINTMENTS_STEP: &str = "gym-appointments";
const SCORE_STEP: &str = "gym-score";
const HTTP_REQUIRED: &str = "gym-http-required";
const SESSION_EXPIRED: &str = "service-expired: 体测平台会话已失效，请重新查询。";
const MAX_BODY: usize = 256 * 1024;

static CLIENT: LazyLock<Result<Client, reqwest::Error>> = LazyLock::new(|| {
    Client::builder()
        .redirect(Policy::none())
        .referer(false)
        .retry(reqwest::retry::never())
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .build()
});

#[derive(Clone, Copy)]
pub(super) enum Read {
    Grades(u16),
    Appointments,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Transport { Https, Http }

impl Transport {
    fn scheme(self) -> &'static str {
        match self { Self::Https => "https", Self::Http => "http" }
    }

    fn origin(self) -> String { format!("{}://{SITE}", self.scheme()) }

    fn url(self, path: &str) -> String { format!("{}{ROOT}{path}", self.origin()) }

    fn post(self, client: &Client, path: &str) -> RequestBuilder {
        client.post(self.url(path))
            .header(ORIGIN, self.origin())
            .header("X-Requested-With", "XMLHttpRequest")
    }
}

struct Reply {
    headers: HeaderMap,
    json: Value,
}

fn issue(stage: &str, cause: &str) -> String { format!("life:{stage}:{cause}") }

fn network(stage: &str, error: reqwest::Error) -> String {
    let cause = if error.is_timeout() { "timeout" }
        else if error.is_connect() { "connect" }
        else { "network" };
    issue(stage, cause)
}

async fn send(request: RequestBuilder, stage: &'static str, read_json: bool) -> Result<Reply, String> {
    let mut response = request.send().await.map_err(|error| network(stage, error))?;
    let status = response.status();
    if status.is_redirection() { return Err(issue(stage, "redirect")); }
    if status.is_client_error() || status.is_server_error() {
        return Err(issue(stage, &format!("http-{}", status.as_u16())));
    }
    if status != StatusCode::OK { return Err(issue(stage, "protocol")); }

    let headers = response.headers().clone();
    let mut json = Value::Null;
    if read_json {
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|error| network(stage, error))? {
            if body.len() + chunk.len() > MAX_BODY { return Err(issue(stage, "format")); }
            body.extend_from_slice(&chunk);
        }
        json = serde_json::from_slice(body.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&body))
            .map_err(|_| issue(stage, "format"))?;
    }
    Ok(Reply { headers, json })
}

// Only send a gym cookie on a permitted path. With no Path attribute it
// defaults to the Login directory, which does not cover any of our reads.
fn gym_cookie(transport: Transport, headers: &HeaderMap, path: &str) -> Option<HeaderValue> {
    let now = OffsetDateTime::now_utc();
    let request_path = format!("{ROOT}{path}");
    let mut pairs = Vec::new();
    for header in headers.get_all(SET_COOKIE) {
        let Ok(raw) = header.to_str() else { continue; };
        let Ok(cookie) = Cookie::parse(raw) else { continue; };
        let Some(path) = cookie.path().filter(|path| path.starts_with('/')) else { continue; };
        let covers_request = request_path == path || request_path.strip_prefix(path)
            .is_some_and(|suffix| path.ends_with('/') || suffix.starts_with('/'));
        let same_site = cookie.domain().is_none_or(|domain| {
            domain.eq_ignore_ascii_case(SITE) || domain.eq_ignore_ascii_case("hnu.edu.cn")
        });
        let expired = cookie.max_age().map_or_else(
            || cookie.expires_datetime().is_some_and(|expires| expires <= now),
            |age| !age.is_positive(),
        );
        if !covers_request || !same_site || expired || cookie.value().is_empty()
            || (transport == Transport::Http && cookie.secure() == Some(true))
        {
            continue;
        }
        pairs.push((path.len(), format!("{}={}", cookie.name(), cookie.value())));
    }
    if pairs.is_empty() { return None; }
    pairs.sort_by_key(|(path_len, _)| std::cmp::Reverse(*path_len));
    let pairs: Vec<_> = pairs.into_iter().map(|(_, pair)| pair).collect();
    let mut header = HeaderValue::from_str(&pairs.join("; ")).ok()?;
    header.set_sensitive(true);
    Some(header)
}

fn integer(value: &Value) -> Option<i64> {
    value.as_i64().or_else(|| value.as_str()?.parse().ok())
}

fn matches_account(report: &Value, account: &str) -> bool {
    report.get("student_num").is_none_or(|id| {
        id.as_str() == Some(account) || id.as_u64().is_some_and(|id| id.to_string() == account)
    })
}

fn summary<'a>(reply: &'a Value, account: &str) -> Result<Option<&'a Value>, String> {
    match integer(&reply["status"]) {
        Some(1) if reply["data"].as_array().is_some_and(Vec::is_empty) => Ok(None),
        Some(1) if !reply["data"].is_object() => Err(issue(SCORE_STEP, "format")),
        Some(1) if !matches_account(&reply["data"], account) => Err(issue(SCORE_STEP, "policy")),
        Some(1) => Ok(Some(&reply["data"])),
        Some(-1) => Err(SESSION_EXPIRED.into()),
        Some(-2) => Err(issue(SCORE_STEP, "incomplete-profile")),
        Some(-3) => Err(issue(SCORE_STEP, "exempt")),
        Some(0) => Err(issue(SCORE_STEP, "rejected")),
        _ => Err(issue(SCORE_STEP, "format")),
    }
}

fn detail<'a>(reply: &'a Value, account: &str) -> Option<&'a Value> {
    let data = &reply["data"];
    (integer(&reply["status"]) == Some(1) && data.is_object() && matches_account(data, account))
        .then_some(data)
}

fn text(value: &Value) -> Option<String> {
    match value {
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn appointment_text(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|text| !text.is_empty())
}

// The school's "My appointments" list already contains the displayed fields.
// Keep its order and omit IDs and other fields the client does not use.
fn appointment_list(reply: &Value, account: &str, transport: Transport) -> Result<Value, String> {
    let stage = APPOINTMENTS_STEP;
    match integer(&reply["status"]) {
        Some(1) => {}
        Some(-1) => return Err(SESSION_EXPIRED.into()),
        Some(0) => return Err(issue(stage, "rejected")),
        _ => return Err(issue(stage, "format")),
    }
    let data = reply["data"].as_array().ok_or_else(|| issue(stage, "format"))?;
    let mut items = Vec::with_capacity(data.len());
    for row in data {
        let name = appointment_text(&row["class_name"]).ok_or_else(|| issue(stage, "format"))?;
        if !matches_account(row, account) {
            return Err(issue(stage, "policy"));
        }
        let date = appointment_text(&row["class_time"])
            .and_then(|date| NaiveDate::parse_from_str(date, "%Y-%m-%d").ok());
        let test_type = integer(&row["test_type"]).map(Value::from)
            .or_else(|| appointment_text(&row["test_type"]).map(Value::from));
        items.push(json!({
            "name": name,
            "date": date,
            "show_date": appointment_text(&row["show_time"]),
            "time": appointment_text(&row["test_time"]),
            "test_type": test_type,
            "status": integer(&row["button_status"]),
            "desc": appointment_text(&row["class_desc"]),
        }));
    }
    Ok(json!({"transport": transport.scheme(), "items": items}))
}

fn number(value: &Value) -> Option<f64> {
    value.as_f64().or_else(|| value.as_str()?.trim().parse().ok()).filter(|n| n.is_finite())
}

const ITEMS: [(&str, &str, Option<&str>); 7] = [
    ("short_run", "50m", None),
    ("bmi", "bmi", None),
    ("jump", "jump", None),
    ("pull_and_sit", "pull_and_sit", Some("extra_score_pull_or_sit_up")),
    ("run", "run", Some("extra_score_run")),
    ("sit_and_reach", "sit_and_reach", None),
    ("vc", "vc", None),
];

// If the summary has no formatted measurement, use the raw value and the
// units documented by hnu_query. Invalid or absent measurements stay absent.
fn measurement(detail: &Value, item: &str) -> Option<String> {
    match item {
        "bmi" => {
            let height = number(&detail["height"])?;
            let weight = number(&detail["weight"])?;
            Some(format!("{height}厘米/{weight}千克"))
        }
        "run" => {
            let seconds: u32 = text(&detail["run"])?.parse().ok()?;
            Some(format!("{}'{:02}\"", seconds / 60, seconds % 60))
        }
        _ => {
            let unit = match item {
                "50m" => "秒",
                "jump" | "sit_and_reach" => "厘米",
                "pull_and_sit" => "次",
                "vc" => "毫升",
                _ => return None,
            };
            number(&detail[item])?;
            Some(format!("{}{unit}", text(&detail[item])?))
        }
    }
}

fn eye(detail: &Value) -> Value {
    if text(&detail["eyesight_left"]).is_none() && text(&detail["eyesight_right"]).is_none() {
        return Value::Null;
    }
    let mut eye = Map::new();
    for key in ["eyesight_left", "eyesight_right", "eye_mirror_right", "eye_mirror_left",
        "eye_ametropia_right", "eye_ametropia_left"]
    {
        eye.insert(key.into(), json!(text(&detail[key])));
        let description = format!("{key}_detail");
        if let Some(value) = text(&detail[&description]) { eye.insert(description, json!(value)); }
    }
    Value::Object(eye)
}

fn report(summary: &Value, detail: &Value, transport: Transport) -> Result<Value, String> {
    let missing_total = integer(&summary["lack_show_score_msg"]) == Some(1);
    let score = if missing_total { None } else {
        number(&summary["total_score"]).or_else(|| number(&detail["total_score"]))
    };
    let grade = text(&summary["total_grade"]).or_else(|| text(&detail["total_grade"]));
    let mut report = json!({
        "transport": transport.scheme(), "score": score, "grade": grade, "eye": eye(detail),
        "report_status": text(&summary["report_status"]), "report_desc": text(&summary["report_desc"]),
        "report_type": text(&summary["report_type"]),
    });
    let mut has_results = missing_total || score.is_some() || grade.is_some();
    for (item, upstream, bonus) in ITEMS {
        let score_key = format!("{upstream}_score");
        let rank_key = format!("{upstream}_grade");
        let grade = text(&summary[&score_key]).or_else(|| measurement(detail, upstream));
        let rank = text(&summary[&rank_key]).or_else(|| text(&detail[&rank_key]));
        let base_score = number(&detail[&score_key]);
        // The national standard weights the base score. Its additional points
        // are separate and must never be multiplied by the weight again.
        let bonus_score = match bonus {
            Some(key) => number(&detail[key]),
            None => Some(0.0),
        };
        let score = base_score.map(|base| base + bonus_score.unwrap_or(0.0));
        let color = match summary[format!("{upstream}_class")].as_str() {
            Some("green") => Some("Green"),
            Some("red") => Some("Red"),
            _ => None,
        };
        has_results |= grade.is_some() || rank.is_some() || score.is_some();
        report[item] = json!({"grade": grade, "rank": rank, "score": score, "color": color,
            "base_score": base_score, "bonus_score": bonus_score});
    }
    if !has_results { return Err(issue(SCORE_STEP, "format")); }
    Ok(report)
}

pub(super) async fn query(cas: &CasToken, operation: Read, allow_http: bool) -> Result<Value, String> {
    let transport = if allow_http { Transport::Http } else { Transport::Https };
    query_over(cas, operation, transport).await
}

async fn query_over(cas: &CasToken, operation: Read, transport: Transport) -> Result<Value, String> {
    let client = CLIENT.as_ref().map_err(|_| issue(LOGIN_STEP, "protocol"))?;
    let ticket = super::queries::gym_ticket(cas);
    read(client, transport, cas.stu_id(), operation, ticket, send).await
}

pub(super) async fn query_compatible(cas: &CasToken, operation: Read) -> Result<Value, String> {
    with_http_fallback(|transport| query_over(cas, operation, transport)).await
}

// Call only within the settings' live HTTP permission. An HTTP attempt is
// created only after the anonymous HTTPS check reports a connection failure.
async fn with_http_fallback<F>(read: impl Fn(Transport) -> F) -> Result<Value, String>
where
    F: Future<Output = Result<Value, String>>,
{
    let mut transport = Transport::Https;
    loop {
        match read(transport).await {
            Err(error) if transport == Transport::Https && error == HTTP_REQUIRED => {
                transport = Transport::Http;
            }
            result => return result,
        }
    }
}

async fn read<F>(
    client: &Client,
    transport: Transport,
    account: &str,
    operation: Read,
    ticket: impl Future<Output = Result<String, String>>,
    send: impl Fn(RequestBuilder, &'static str, bool) -> F,
) -> Result<Value, String>
where
    F: Future<Output = Result<Reply, String>>,
{
    // Verify the selected transport anonymously before acquiring a CAS ticket.
    send(client.get(transport.url(LOGIN_PAGE)), LOGIN_STEP, false).await.map_err(|error| {
        match (transport, error.as_str()) {
            (Transport::Https, "life:gym-login:connect" | "life:gym-login:timeout") => HTTP_REQUIRED.into(),
            _ => error,
        }
    })?;

    let ticket = ticket.await?;
    let login = send(transport.post(client, LOGIN)
        .form(&[("login_id", account), ("s_ticket", ticket.as_str())]), LOGIN_STEP, true).await?;
    if integer(&login.json["status"]) != Some(1) { return Err(issue(LOGIN_STEP, "rejected")); }
    let year = match operation {
        Read::Grades(year) => year,
        Read::Appointments => {
            let cookie = gym_cookie(transport, &login.headers, APPOINTMENTS)
                .ok_or_else(|| issue(LOGIN_STEP, "protocol"))?;
            let request = transport.post(client, APPOINTMENTS).header(COOKIE, cookie);
            let response = send(request, APPOINTMENTS_STEP, true).await?;
            return appointment_list(&response.json, account, transport);
        }
    };
    let cookie = gym_cookie(transport, &login.headers, SCORE).ok_or_else(|| issue(LOGIN_STEP, "protocol"))?;
    let request = |path, cookie| transport.post(client, path).header(COOKIE, cookie).form(&[("year_num", year)]);
    let scores = send(request(SCORE, cookie), SCORE_STEP, true).await?;
    let Some(summary) = summary(&scores.json, account)? else { return Ok(Value::Null); };

    // The official page reads the score before the optional eye-detail page.
    // An eye-detail failure still leaves all the school-reported summary data.
    let eyes = if let Some(cookie) = gym_cookie(transport, &login.headers, EYES) {
        send(request(EYES, cookie), SCORE_STEP, true).await.ok()
    } else { None };
    let detail = eyes.as_ref().and_then(|eyes| detail(&eyes.json, account)).unwrap_or(&Value::Null);
    report(summary, detail, transport)
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::{Method, Request};
    use std::cell::Cell;

    fn reply(json: Value) -> Reply {
        Reply { headers: HeaderMap::new(), json }
    }

    fn form(request: &Request) -> Vec<(String, String)> {
        let body = request.body().and_then(reqwest::Body::as_bytes).unwrap();
        url::form_urlencoded::parse(body).into_owned().collect()
    }

    #[tokio::test]
    async fn settings_permission_falls_back_only_when_https_needs_http() {
        let ready = std::future::ready;
        let absent = with_http_fallback(|transport| {
            assert!(transport == Transport::Https, "empty HTTPS result must not use HTTP");
            ready(Ok(Value::Null))
        }).await;
        assert_eq!(absent, Ok(Value::Null));
        for code in ["auth-expired", "life:gym-score:format", "life:gym-login:rejected", "life:gym-appointments:rejected"] {
            let result = with_http_fallback(|transport| {
                assert!(transport == Transport::Https, "business failure must not use HTTP");
                ready(Err(code.into()))
            }).await;
            assert_eq!(result, Err(code.into()));
        }
        let result = with_http_fallback(|transport| ready(match transport {
            Transport::Https => Err(HTTP_REQUIRED.into()),
            Transport::Http => Ok(json!({"transport":"http"})),
        })).await;
        assert_eq!(result, Ok(json!({"transport":"http"})));
    }

    #[tokio::test]
    async fn default_query_probes_only_https_before_obtaining_a_ticket() {
        let client = Client::new();
        let send = |request: RequestBuilder, stage: &'static str, read_json: bool| {
            let request = request.build().unwrap();
            assert_eq!(stage, LOGIN_STEP);
            assert_eq!(request.method(), Method::GET);
            assert_eq!(request.url().scheme(), "https");
            assert_eq!(request.url().host_str(), Some(SITE));
            assert!(request.url().query().is_none());
            assert!(request.headers().get(COOKIE).is_none());
            assert!(!read_json);
            std::future::ready(Err(issue(LOGIN_STEP, "connect")))
        };
        let ticket = async { panic!("queried CAS despite the failed probe") };
        let result = read(&client, Transport::Https, "fixture", Read::Grades(2026), ticket, send).await;
        assert_eq!(result, Err(HTTP_REQUIRED.into()));
    }

    #[tokio::test]
    async fn confirmed_query_sends_only_the_gym_ticket_and_selected_year() {
        let client = Client::new();
        let calls = Cell::new(0);
        let send = |request: RequestBuilder, stage: &'static str, read_json: bool| {
            let request = request.build().unwrap();
            let url = request.url();
            assert_eq!(url.scheme(), "http");
            assert_eq!(url.host_str(), Some(SITE));
            assert!(url.query().is_none());
            let call = calls.replace(calls.get() + 1);
            let result = match call {
                0 => {
                    assert!(url.path().ends_with(LOGIN_PAGE));
                    assert_eq!(request.method(), Method::GET);
                    assert!(!read_json);
                    assert!(request.headers().get(COOKIE).is_none());
                    Ok(reply(Value::Null))
                }
                1 => {
                    assert_eq!(stage, LOGIN_STEP);
                    assert!(url.path().ends_with(LOGIN));
                    assert_eq!(request.method(), Method::POST);
                    assert!(read_json);
                    assert!(request.headers().get(COOKIE).is_none());
                    assert_eq!(form(&request), [
                        ("login_id".into(), "fixture".into()),
                        ("s_ticket".into(), "ticket+a/b==".into()),
                    ]);
                    let mut result = reply(json!({"status": 1}));
                    result.headers.append(SET_COOKIE, HeaderValue::from_static("sport=session==; Path=/; HttpOnly"));
                    result.headers.append(SET_COOKIE, HeaderValue::from_static("tls=secret; Path=/; Secure"));
                    result.headers.append(SET_COOKIE, HeaderValue::from_static("other=secret; Path=/; Domain=elsewhere.invalid"));
                    Ok(result)
                }
                2 | 3 => {
                    assert_eq!(stage, SCORE_STEP);
                    assert_eq!(request.method(), Method::POST);
                    assert!(read_json);
                    assert_eq!(request.headers()[COOKIE], "sport=session==");
                    assert_eq!(form(&request), [("year_num".into(), "2026".into())]);
                    if call == 2 {
                        assert!(url.path().ends_with(SCORE));
                        Ok(reply(json!({"status": 1, "data": {
                            "student_num": "fixture", "total_score": 0,
                            "total_grade": "合成等级", "50m_score": "10.5秒", "50m_grade": "合成等级"
                        }})))
                    } else {
                        assert!(url.path().ends_with(EYES));
                        Err(issue(SCORE_STEP, "timeout"))
                    }
                }
                _ => panic!("unexpected request"),
            };
            std::future::ready(result)
        };
        let result = read(&client, Transport::Http, "fixture", Read::Grades(2026), async {
            assert_eq!(calls.get(), 1);
            Ok("ticket+a/b==".into())
        }, send).await.unwrap();
        assert_eq!(calls.get(), 4);
        assert_eq!(result["transport"], "http");
        assert_eq!(result["score"], 0.0);
        assert_eq!(result["short_run"]["grade"], "10.5秒");
        assert!(result["short_run"]["score"].is_null());
        assert!(result["eye"].is_null());
        assert!(result.get("student_num").is_none());
    }

    #[tokio::test]
    async fn appointments_use_only_the_current_session_and_my_appointments_list() {
        let client = Client::new();
        let calls = Cell::new(0);
        let send = |request: RequestBuilder, stage: &'static str, read_json: bool| {
            let request = request.build().unwrap();
            let url = request.url();
            assert_eq!(url.host_str(), Some(SITE));
            assert!(url.query().is_none());
            let call = calls.replace(calls.get() + 1);
            let result = match call {
                0 | 1 => {
                    assert_eq!(stage, LOGIN_STEP);
                    assert!(url.path().ends_with(LOGIN_PAGE));
                    assert_eq!(request.method(), Method::GET);
                    assert!(!read_json);
                    assert!(request.headers().get(COOKIE).is_none());
                    if call == 0 {
                        assert_eq!(url.scheme(), "https");
                        Err(issue(LOGIN_STEP, "connect"))
                    } else {
                        assert_eq!(url.scheme(), "http");
                        Ok(reply(Value::Null))
                    }
                }
                2 => {
                    assert_eq!(stage, LOGIN_STEP);
                    assert_eq!(url.scheme(), "http");
                    assert!(url.path().ends_with(LOGIN));
                    assert_eq!(request.method(), Method::POST);
                    assert!(read_json);
                    assert!(request.headers().get(COOKIE).is_none());
                    assert_eq!(form(&request), [
                        ("login_id".into(), "fixture".into()),
                        ("s_ticket".into(), "gym-only-ticket".into()),
                    ]);
                    let mut response = reply(json!({"status": 1}));
                    response.headers.append(SET_COOKIE, HeaderValue::from_static("sport=fixture==; Path=/; HttpOnly"));
                    response.headers.append(SET_COOKIE, HeaderValue::from_static("tls=fixture; Path=/; Secure"));
                    response.headers.append(SET_COOKIE, HeaderValue::from_static("scoped=fixture; Path=/login"));
                    Ok(response)
                }
                3 => {
                    assert_eq!(stage, APPOINTMENTS_STEP);
                    assert_eq!(url.scheme(), "http");
                    assert_eq!(url.path(), format!("{ROOT}{APPOINTMENTS}"));
                    assert_eq!(request.method(), Method::POST);
                    assert!(read_json);
                    assert!(request.body().is_none());
                    assert_eq!(request.headers()[COOKIE], "sport=fixture==");
                    Ok(reply(json!({"status":1,"data":[{
                        "student_num":"fixture", "class_id":123,"class_name":"合成测试点",
                        "class_time":"2026-12-18","show_time":"2026年12月18号（周五）",
                        "test_time":"10:00 - 11:30","test_type":"肺活量、立定跳远","button_status":"2",
                        "extra_info":"should not cross IPC"
                    }]})))
                }
                _ => panic!("unexpected request after reading the appointment list"),
            };
            std::future::ready(result)
        };
        let result = with_http_fallback(|transport| {
            read(&client, transport, "fixture", Read::Appointments, async {
                assert_eq!(calls.get(), 2);
                Ok("gym-only-ticket".into())
            }, send)
        }).await.unwrap();
        assert_eq!(calls.get(), 4);
        assert_eq!(result, json!({"transport":"http","items":[{
            "name":"合成测试点","date":"2026-12-18","show_date":"2026年12月18号（周五）",
            "time":"10:00 - 11:30","test_type":"肺活量、立定跳远","status":2,"desc":null
        }]}));
    }

    #[test]
    fn appointments_distinguish_empty_expired_rejected_and_malformed_replies() {
        let parse = |reply| appointment_list(&reply, "fixture", Transport::Https);
        assert_eq!(parse(json!({"status":"1","data":[]})), Ok(json!({"transport":"https","items":[]})));
        for (status, expected) in [(-1, SESSION_EXPIRED), (0, "life:gym-appointments:rejected"),
            (99, "life:gym-appointments:format")]
        {
            assert_eq!(parse(json!({"status":status,"info":"private payload","data":[]})), Err(expected.into()));
        }
        assert_eq!(parse(json!({"status":1,"data":{}})), Err(issue(APPOINTMENTS_STEP, "format")));
        assert_eq!(parse(json!({"status":1,"data":[{"class_name":" "}]})), Err(issue(APPOINTMENTS_STEP, "format")));
        assert_eq!(parse(json!({"status":1,"data":[{"class_name":"离线样例","student_num":"other"}]})),
            Err(issue(APPOINTMENTS_STEP, "policy")));
        let record = parse(json!({"status":1,"data":[{"class_name":"离线样例","class_time":"无效日期",
            "show_time":"学校显示的日期","test_type":"9","button_status":0}]})).unwrap();
        let item = &record["items"][0];
        assert!(item["date"].is_null());
        assert_eq!(item["show_date"], "学校显示的日期");
        assert_eq!(item["test_type"], 9);
        assert_eq!(item["status"], 0);
        assert!(item["time"].is_null());
    }

    #[test]
    fn report_status_does_not_turn_an_expiry_or_rejection_into_empty_data() {
        for (status, expected) in [
            (-1, SESSION_EXPIRED), (-2, "life:gym-score:incomplete-profile"),
            (-3, "life:gym-score:exempt"), (0, "life:gym-score:rejected"),
        ] {
            let school = json!({"status": status, "data": [], "info": "private upstream message"});
            assert_eq!(summary(&school, "fixture"), Err(expected.into()));
        }
        assert_eq!(summary(&json!({"status": 1, "data": []}), "fixture"), Ok(None));
        let school = json!({"status": 1, "data": {"student_num": "another-account", "total_score": 90}});
        assert_eq!(summary(&school, "fixture"), Err("life:gym-score:policy".into()));
        assert!(detail(&school, "fixture").is_none());
    }

    #[test]
    fn reports_keep_measured_values_and_do_not_invent_a_missing_total() {
        let summary = json!({"lack_show_score_msg": 1, "total_score": 0, "run_score": "4'19\""});
        let detail = json!({"run_score": "85", "extra_score_run": 4, "eyesight_left": "5.0", "vc": 3200, "jump": "0"});
        let result = report(&summary, &detail, Transport::Https).unwrap();
        assert!(result["score"].is_null());
        assert_eq!(result["run"]["grade"], "4'19\"");
        assert_eq!(result["run"]["score"], 89.0);
        assert_eq!(result["run"]["base_score"], 85.0);
        assert_eq!(result["run"]["bonus_score"], 4.0);
        assert!(result["pull_and_sit"]["bonus_score"].is_null());
        assert_eq!(result["vc"]["grade"], "3200毫升");
        assert_eq!(result["jump"]["grade"], "0厘米");
        assert!(result["bmi"]["grade"].is_null());
        assert_eq!(result["eye"]["eyesight_left"], "5.0");
        assert!(result["eye"]["eyesight_right"].is_null());
    }
}

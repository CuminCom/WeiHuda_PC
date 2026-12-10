//! Read-only school-query IPC contract (hnu_query 5.2.2, 7892da98).
//! Legacy traffic uses per-login consent. The fitness report accepts explicit consent for a single query.
//! `query(&CasToken, op, args)` never acquires the user's CAS session. Only the
//! requested service exchanges the existing CAS ticket; no retries or caching here.
//! Success = bare JSON, upstream snake_case fields, ISO dates, unmodified nulls and
//! empty lists. Independent ops; network/parser failures never become empty results.
//!
//! Planner: `get_term_info {date:"YYYY-MM-DD"}` -> TermInfo (campus civil date);
//! `get_class_table`, `get_class_table_extra`, `get_exam_schedule` take `{xn,xq}`
//! -> Course[], ExtraCourse[], ExamSchedule[]. `get_lab_schedule {}` -> restricted.
//! Course times are SMALL periods. Day 1=Mon, 7=Sun; week 0 is valid.
//! Today/tomorrow/next and account-local events are composed by planner, not here.
//!
//! Services (empty arguments = `{}`):
//! | op | args | success (upstream type or scalar) |
//! |---|---|---|
//! | grades, exams | xn,xq | Grade[] / ExamSchedule[] |
//! | grade_detail | jx0404id from a grade | GradeDetailItem[] |
//! | rank | selection:[[xn,xq],...], range:Major/Minor, data_source:Total/Execution, display:Max/Initial | Rank {all,must,core}; [] explicitly means all terms |
//! | credential_rank | | ca::grade_rank::Rank |
//! | empty_classrooms | xn,xq,building_id,week,day,time:[1..5] (BIG periods) | EmptyClassroom[] |
//! | gym_grade | xn, optional allow_http | fitness report with transport and optional detail, or null when absent |
//! | gym_grade_compatible | xn | same report, native HTTP permission required |
//! | gym_appointments | optional allow_http | {transport,items} for current user's appointment records |
//! | gym_appointments_compatible | | same list, native HTTP permission required |
//! | card_balance | | pt::card::CardInfo {id,balance} |
//! | card_history | year,month,history_type:Consumption/Recharge | {total,count,items} (yuan) |
//! | electricity | | string including upstream unit, current user's dorm only |
//! | electricity_compatible | {} (requires native HTTP permission) | {value,transport}; HTTPS first, HTTP fallback |
//! | net_portal_usage, email_portal_unread | | {value,unit} or null / number or null (count unavailable) |
//! | calendar_source | xn | {title,version,publisher,url,scope} for that verified academic year |
//! | fitness_standards | | versioned official source record; not a current scoring calculator |
//! | lab_schedule, lab_semesters, lab_courses, lab_grades, lab_virtual_grades | - | restricted; use official platform manually |
//!
//! Errors = `code: 中文提示`. Only `auth-expired` (typed CAS expiry reported by
//! upstream) is for the global session handler. `service-expired` affects only
//! that service. `network`, `upstream-unavailable`, `invalid-args`, `restricted`,
//! `no-record`, `unknown-op` never trigger logout. Missing CAS = caller's
//! not-logged-in state, not an empty response. Disable upstream `tracing` in releases.

#[path = "card_history.rs"]
mod card_history;
use chrono::{NaiveDate, NaiveDateTime};
use hnu_query::{ca, cas::login::CasToken, gym, hdjw, iportal, pt, wxpay, xgxt};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use crate::{gym_native, netflow_native::AuthorizedTraffic};
use serde_json::{Value, json};
use std::{convert::Infallible, error::Error as StdError};

const NOT_LOGGED: &str = "not-logged-in: 尚未登录学校账号。";
const AUTH: &str = "auth-expired: 学校统一认证票据已失效，请重新登录。";
const SERVICE: &str = "service-expired: 本项服务的票据已失效，请单独重试此项查询。";
const NETWORK: &str = "network: 无法连接学校服务，请检查校园网或学校 VPN 后重试。";
const UPSTREAM: &str = "upstream-unavailable: 学校服务暂不可用或返回的数据无法解析，请稍后重试。";
const ARGS: &str = "invalid-args: 查询条件无效，请检查日期、学期、编号或筛选范围。";
const LAB: &str = "restricted: 大物实验平台使用独立认证，本版不接收实验平台口令，请到学校官方实验平台人工查看。";
const UNKNOWN: &str = "unknown-op: 不支持此查询操作。";

// Exhaustively classify ONLY the specific Other types allowed across this boundary.
// Never format an upstream error: even Display/source() can expose response bodies.
trait QueryIssue: StdError { fn safe(self) -> &'static str; }
impl QueryIssue for hnu_query::cas::error::TokenExpired { fn safe(self) -> &'static str { AUTH } }
impl QueryIssue for hdjw::error::TokenExpired { fn safe(self) -> &'static str { SERVICE } }
impl QueryIssue for iportal::error::IPortalTokenExpired { fn safe(self) -> &'static str { SERVICE } }
impl QueryIssue for Infallible { fn safe(self) -> &'static str { match self {} } }
fn safe_error<E: QueryIssue>(e: hnu_query::Error<E>) -> String {
    match e {
        hnu_query::Error::Other(issue) => issue.safe(),
        hnu_query::Error::Network(_) => NETWORK,
        hnu_query::Error::Unexpected(_) | hnu_query::Error::Parse(_) => UPSTREAM,
    }.into()
}
fn output<T: Serialize, E: QueryIssue>(r: Result<T, hnu_query::Error<E>>) -> Result<Value, String> {
    serde_json::to_value(r.map_err(safe_error)?).map_err(|_| UPSTREAM.into())
}

// Only compile-time stage names and a finite cause vocabulary cross IPC. Never format the
// original error: even its Display and URL may contain a ticket or the user's records.
fn life_error<E: QueryIssue>(stage: &'static str, e: hnu_query::Error<E>) -> String {
    use hnu_query::Error::*;
    let cause=match e {
        Other(issue)=>return issue.safe().into(),
        Network(e) if e.is_timeout()=>"timeout",
        Network(e) if e.is_connect()=>"connect",
        // Only classify what reqwest reports; a request failure does not identify TLS.
        Network(e) if stage == "dorm-power" && e.is_body()=>"body",
        Network(e) if stage == "dorm-power" && e.is_decode()=>"decode",
        Network(e) if stage == "dorm-power" && e.is_request()=>"request",
        Network(_)=>"network",
        Unexpected(e) if e.access_gateway() && matches!(stage, "hdjw-login" | "hdjw-read") => "access-gateway",
        Unexpected(e)=>match e.status(){
            Some(300..=399)=>"redirect",
            Some(n @ 400..=599)=>return format!("life:{stage}:http-{n}"),
            _ if e.returned_html()=>"html",
            _ if e.service_rejected()=>"rejected",
            _ if e.blocked_destination()=>"policy",
            _=>"protocol",
        },
        Parse(e)=>{
            let body=e.data().trim_start_matches('\u{feff}').trim_start();
            if ["<!doctype html","<html","<head","<body"].iter().any(|tag|body.get(..tag.len()).is_some_and(|prefix|prefix.eq_ignore_ascii_case(tag))){"html"}else{"format"}
        }
    };
    format!("life:{stage}:{cause}")
}
async fn life_step<T,E:QueryIssue>(stage:&'static str, work:impl Future<Output=Result<T,hnu_query::Error<E>>>)->Result<T,String>{
    tokio::time::timeout(std::time::Duration::from_secs(30),work).await
        .map_err(|_|format!("life:{stage}:timeout"))?.map_err(|e|life_error(stage,e))
}
async fn life_read<T:Serialize,E:QueryIssue>(stage:&'static str, work:impl Future<Output=Result<T,hnu_query::Error<E>>>)->Result<Value,String>{
    serde_json::to_value(life_step(stage,work).await?).map_err(|_|format!("life:{stage}:format"))
}
pub fn has_life_timeouts(op:&str)->bool{matches!(op,"net_portal_usage"|"email_portal_unread"|"card_balance"|"card_history"|"electricity")}

// A different schema is not an authorization failure. Only that specific error is eligible
// for a second read, using the same account and a separate, authenticated HNU balance API.
async fn with_balance_fallback<F:Future<Output=Result<Value,String>>>(primary:Result<Value,String>,fallback:F)->Result<Value,String>{
    match primary { Err(ref code) if code=="life:card-balance:format"=>fallback.await, other=>other }
}
fn iportal_balance(c:iportal::card::CardInfo)->Result<Value,String>{
    if c.account.trim().is_empty() || !c.balance.is_finite(){return Err("life:card-iportal-balance:format".into())}
    // iPortal returns yuan, not cents. The account is an opaque string, not an integer.
    Ok(json!({"id":c.account,"balance":c.balance,"source":"iportal"}))
}
async fn current_balance(cas:&CasToken)->Result<Value,String>{
    let pt=life_step("portal-login",pt::login::PtToken::acquire_by_cas_login(cas)).await?;
    let primary=life_step("card-balance",pt::get_card_info(&pt)).await.map(|c|json!({"id":c.id,"balance":c.balance,"source":"pt"}));
    with_balance_fallback(primary,async{
        let token=life_step("card-iportal-login",iportal::login::IPortalToken::acquire_by_cas_login(cas)).await?;
        iportal_balance(life_step("card-iportal-balance",iportal::get_card_info(&token)).await?)
    }).await
}
// Parse and validate the entire argument object before any ticket exchange. In
// particular, no caller-supplied account, room, URL or credential is forwarded.
fn read<T: DeserializeOwned>(args: Value) -> Result<T, String> {
    if !args.is_object() { return Err(ARGS.into()); }
    serde_json::from_value(args).map_err(|_| ARGS.into())
}
#[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Empty {}
#[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Term { xn: u16, xq: u8 }
#[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Year { xn: u16 }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GymGrade {
    xn: u16,
    #[serde(default)]
    allow_http: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GymAppointments {
    #[serde(default)]
    allow_http: bool,
}
#[derive(Deserialize)] #[serde(deny_unknown_fields)] struct DateArg { date: String }
#[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Id { jx0404id: String }
#[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Rooms {
    xn: u16, xq: u8, building_id: String, week: u8, day: u8, time: Vec<u8>,
}
#[derive(Deserialize)] #[serde(deny_unknown_fields)] struct RankArgs {
    selection: Vec<(u16, u8)>, range: hdjw::rank::Range,
    data_source: hdjw::rank::DataSource, display: hdjw::rank::Display,
}
#[derive(Deserialize)] #[serde(deny_unknown_fields)] struct History {
    year: u16, month: u8, history_type: pt::card::CardHistoryType,
    #[serde(default)] source: HistorySource,
}
#[derive(Deserialize, Default, PartialEq)]
#[serde(rename_all="lowercase")]
enum HistorySource { #[default] Iportal, Pt }
fn check(ok: bool) -> Result<(), String> { if ok { Ok(()) } else { Err(ARGS.into()) } }
fn valid_year(y: u16) -> bool { (1000..=9998).contains(&y) } // upstream formats xn+1
fn term(xn: u16, xq: u8) -> bool { valid_year(xn) && (1..=3).contains(&xq) }
fn date(y: u16, m: u8, d: u8) -> bool {
    valid_year(y) && NaiveDate::from_ymd_opt(y.into(), m.into(), d.into()).is_some()
}
fn id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}
fn campus_noon(s: &str) -> Result<NaiveDateTime, String> {
    check(s.len() == 10)?;
    let d = NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| ARGS)?;
    // get_term_info treats its NaiveDateTime as UTC. Noon in Changsha = 04:00 UTC.
    d.and_hms_opt(4, 0, 0).ok_or_else(|| ARGS.into())
}
fn validate_rooms(a: &Rooms) -> Result<(), String> {
    check(term(a.xn, a.xq) && id(&a.building_id) && a.week <= 53 && (1..=7).contains(&a.day)
        && !a.time.is_empty() && a.time.len() <= 5 && a.time.iter().enumerate()
            .all(|(i, t)| (1..=5).contains(t) && !a.time[..i].contains(t)))
}
fn calendar(xn: u16) -> Result<Value, String> {
    let (version, url) = match xn {
        2026 => ("2026-2027", "https://jwc.hnu.edu.cn/info/1172/14651.htm"),
        _ => return Err("restricted: 本版未核实该学年的教学周历，请到教务处查阅。".into()),
    };
    Ok(json!({"title":"湖南大学教学周历", "publisher":"湖南大学教务处", "version":version,
        "url":url,"scope":"仅适用于所列学年；具体周次使用该日期的学校门户查询结果。"}))
}
fn fitness_source() -> Value {
    json!({"title":"国家学生体质健康标准（2014年修订）", "publisher":"教育部",
        "version":"教体艺〔2014〕5号，2014年修订", "url":"https://www.moe.gov.cn/jyb_xxgk/xxgk/neirong/fenlei/sxml_twyjy/twyjy_tyws/tyws_xgzc/201407/t20140708_171692.html",
        "scope":"大学组：本条仅标明2014年国家标准，不能据此推定某学年的学校实施办法。"})
}

async fn electricity_dorm(
    session: Option<&CasToken>,
    args: Value,
) -> Result<xgxt::personal_info::Dormitory, String> {
    read::<Empty>(args)?;
    let cas = session.ok_or(NOT_LOGGED)?;
    let token = life_step("dorm-login", xgxt::login::XgxtToken::acquire_by_cas_login(cas)).await?;
    let dorm = life_step("dorm-record", xgxt::get_own_dormitory(&token)).await?
        .ok_or("no-record: 学工系统未登记宿舍，暂无可查询的宿舍电量。")?;
    if !dorm.successfully_parsed() || dorm.room().trim().is_empty() {
        return Err("restricted: 暂不能识别学校登记的宿舍，请到官方平台查看电量。".into());
    }
    Ok(dorm)
}

pub(super) async fn electricity_compatible(
    session: &CasToken,
    args: Value,
    permission: &AuthorizedTraffic,
) -> Result<Value, String> {
    let dorm = electricity_dorm(Some(session), args).await?;
    let https = life_step("dorm-power", wxpay::get_electricity(dorm.clone()));
    compatible_power(https, permission.run(async {
        // The upstream error contains only fixed categories and HTTP status codes.
        wxpay::get_electricity_http_once(dorm).await.map_err(|error| format!("life:dorm-power-http:{error}"))
    })).await
}

async fn compatible_power(
    https: impl Future<Output = Result<String, String>>,
    http: impl Future<Output = Result<String, String>>,
) -> Result<Value, String> {
    match https.await {
        Ok(value) => Ok(json!({"value": value, "transport": "https"})),
        Err(_) => http.await.map(|value| json!({"value": value, "transport": "http"})),
    }
}

async fn hdjw_login(session: Option<&CasToken>) -> Result<hdjw::login::HdjwToken, String> {
    let cas = session.ok_or(NOT_LOGGED)?;
    life_step("hdjw-login", hdjw::login::HdjwToken::acquire_by_cas_login(cas)).await
}

pub(super) async fn gym_compatible(cas: &CasToken, op: &str, args: Value) -> Result<Value, String> {
    let operation = match op {
        "gym_grade_compatible" => {
            let a: Year = read(args)?;
            check(valid_year(a.xn))?;
            gym_native::Read::Grades(a.xn)
        }
        "gym_appointments_compatible" => {
            read::<Empty>(args)?;
            gym_native::Read::Appointments
        }
        _ => return Err(UNKNOWN.into()),
    };
    gym_native::query_compatible(cas, operation).await
}

pub(super) async fn gym_ticket(cas: &CasToken) -> Result<String, String> {
    life_step("gym-sso", gym::login::GymToken::request_cas_service_ticket(cas)).await
}

pub async fn query(session: &CasToken, op: &str, args: Value) -> Result<Value, String> {
    dispatch(Some(session), op, args).await
}

// No-session tests exercise the production dispatch/validation paths without
// constructing credentials or allowing a request to reach an upstream service.
async fn dispatch(session: Option<&CasToken>, op: &str, args: Value) -> Result<Value, String> {
    // These functions exchange an existing ticket, never a password. Only invoke
    // them AFTER validating the arguments and only for the selected operation.
    macro_rules! ticket { ($ty:path) => { <$ty>::acquire_by_cas_login(session.ok_or(NOT_LOGGED)?).await.map_err(safe_error)? }; }
    match op {
        "get_term_info" => {
            let a: DateArg = read(args)?;
            let t = campus_noon(&a.date)?;
            let token = ticket!(iportal::login::IPortalToken);
            output(iportal::get_term_info(&token, t).await)
        }
        "get_class_table" | "get_class_table_extra" | "get_exam_schedule" | "exams" | "grades" | "get_grade" => {
            let a: Term = read(args)?;
            check(term(a.xn, a.xq))?;
            let token = hdjw_login(session).await?;
            match op {
                "get_class_table" => life_read("hdjw-read", hdjw::get_class_table(&token, a.xn, a.xq)).await,
                "get_class_table_extra" => life_read("hdjw-read", hdjw::get_class_table_extra(&token, a.xn, a.xq)).await,
                "exams" | "get_exam_schedule" => life_read("hdjw-read", hdjw::get_exam_schedule(&token, a.xn, a.xq)).await,
                _ => life_read("hdjw-read", hdjw::get_grade(&token, a.xn, a.xq)).await,
            }
        }
        "grade_detail" => {
            let a: Id = read(args)?;
            // Upstream interpolates the ID into a URL without escaping it.
            check(id(&a.jx0404id))?;
            let token = hdjw_login(session).await?;
            life_read("hdjw-read", hdjw::get_grade_detail(&token, &a.jx0404id)).await
        }
        "rank" => {
            let a: RankArgs = read(args)?;
            check(a.selection.len() <= 64 && a.selection.iter().all(|&(y,q)| term(y,q)))?;
            let token = hdjw_login(session).await?;
            life_read("hdjw-read", hdjw::get_rank(&token, &a.selection, a.range, a.data_source, a.display)).await
        }
        "empty_classrooms" => {
            let a: Rooms = read(args)?;
            validate_rooms(&a)?;
            let token = hdjw_login(session).await?;
            life_read("hdjw-read", hdjw::get_empty_classroom(&token, &a.building_id, a.week, a.day, &a.time, a.xn, a.xq)).await
        }
        "credential_rank" => {
            read::<Empty>(args)?;
            let token = ticket!(ca::login::CaToken);
            output(ca::get_grade_rank(&token).await)
        }
        "gym_grade" => {
            let a: GymGrade = read(args)?;
            check(valid_year(a.xn))?;
            gym_native::query(session.ok_or(NOT_LOGGED)?, gym_native::Read::Grades(a.xn), a.allow_http).await
        }
        "gym_appointments" => {
            let a: GymAppointments = read(args)?;
            gym_native::query(session.ok_or(NOT_LOGGED)?, gym_native::Read::Appointments, a.allow_http).await
        }
        "card_balance" => { read::<Empty>(args)?; current_balance(session.ok_or(NOT_LOGGED)?).await }
        "net_portal_usage" | "email_portal_unread" => {
            read::<Empty>(args)?;
            let token=life_step("summary-login",iportal::login::IPortalToken::acquire_by_cas_login(session.ok_or(NOT_LOGGED)?)).await?;
            if op=="net_portal_usage" {
                // No netflow token or ll.hnu.edu.cn request. Never derive billing/account data here.
                let item=life_step("summary-network",iportal::personal::get_network_usage(&token)).await?;
                Ok(item.map(|s|json!({"value":s.value,"unit":s.unit})).unwrap_or(Value::Null))
            }else{
                life_read("summary-mail",iportal::personal::get_mail_unread(&token)).await
            }
        }
        "card_history" => {
            let a: History = read(args)?;
            check(date(a.year, a.month, 1))?;
            if a.source==HistorySource::Iportal {
                return card_history::history(session.ok_or(NOT_LOGGED)?,a.year,a.month,a.history_type).await;
            }
            let token = life_step("portal-login",pt::login::PtToken::acquire_by_cas_login(session.ok_or(NOT_LOGGED)?)).await?;
            let mut rows=life_read("card-history",pt::get_card_history(&token, a.year, a.month, a.history_type)).await?;
            rows["source"]=json!("pt"); Ok(rows)
        }
        "electricity" => {
            let dorm = electricity_dorm(session, args).await?;
            life_read("dorm-power", wxpay::get_electricity(dorm)).await
        }
        "get_lab_schedule" | "lab_schedule" | "lab_semesters" | "lab_courses" | "lab_grades" | "lab_virtual_grades" => Err(LAB.into()),
        "calendar_source" => calendar(read::<Year>(args)?.xn),
        "fitness_standards" => { read::<Empty>(args)?; Ok(fitness_source()) }
        _ => Err(UNKNOWN.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn alternate_balance_only_runs_on_the_reported_format_error(){
        let fallback=|| async { iportal_balance(iportal::card::CardInfo{account:"00042".into(),balance:7.25}) };
        let never=|| async { panic!("a valid answer, logout or access failure must not trigger fallback") };
        assert_eq!(with_balance_fallback(Err("life:card-balance:format".into()),fallback()).await.unwrap(),json!({"id":"00042","balance":7.25,"source":"iportal"}));
        let original=json!({"id":42,"balance":0,"source":"pt"});
        assert_eq!(with_balance_fallback(Ok(original.clone()),never()).await.unwrap(),original);
        for code in [AUTH,SERVICE,"life:card-balance:rejected","life:card-balance:http-403","life:card-balance:timeout","life:card-balance:policy"]{
            assert_eq!(with_balance_fallback(Err(code.into()),never()).await.unwrap_err(),code);
        }
        assert_eq!(with_balance_fallback(Err("life:card-balance:format".into()),async{Err("life:card-iportal-balance:format".into())}).await.unwrap_err(),"life:card-iportal-balance:format");
    }
    #[tokio::test]
    async fn all_live_operations_validate_before_the_first_request() {
        let t = json!({"xn":2026,"xq":1});
        let cases = [
            ("get_term_info", json!({"date":"2026-12-07"})),
            ("get_class_table", t.clone()), ("get_class_table_extra", t.clone()),
            ("get_exam_schedule", t.clone()), ("exams", t.clone()),
            ("grades", t.clone()), ("get_grade", t),
            ("grade_detail", json!({"jx0404id":"TB001-155"})),
            ("rank", json!({"selection":[],"range":"Major","data_source":"Total","display":"Max"})),
            ("credential_rank", json!({})),
            ("empty_classrooms", json!({"xn":2026,"xq":2,"building_id":"106","week":0,"day":7,"time":[1,5]})),
            ("gym_grade",json!({"xn":2026})),
            ("gym_grade",json!({"xn":2026,"allow_http":true})), ("gym_appointments",json!({})),
            ("gym_appointments",json!({"allow_http":true})),
            ("card_balance",json!({})), ("electricity",json!({})),
            ("net_portal_usage",json!({})), ("email_portal_unread",json!({})),
            ("card_history",json!({"year":2024,"month":2,"history_type":"Recharge"})),
            ("card_history",json!({"year":2024,"month":2,"history_type":"Recharge","source":"pt"})),
        ];
        for (op, args) in cases {
            assert_eq!(dispatch(None,op,args).await.unwrap_err(),NOT_LOGGED,"{op}");
            assert_eq!(dispatch(None,op,json!({"unexpected_field":"private"})).await.unwrap_err(),ARGS,"{op}");
        }
    }

    #[tokio::test]
    async fn retired_email_operation_is_rejected_before_any_request() {
        assert!(!has_life_timeouts("email_unread"));
        assert!(has_life_timeouts("email_portal_unread"));
        let cas = CasToken::from_cookie_unchecked("dummy=offline", "synthetic");
        for session in [None, Some(&cas)] {
            assert_eq!(dispatch(session, "email_unread", json!({})).await, Err(UNKNOWN.into()));
        }
    }

    #[tokio::test]
    async fn compatible_electricity_uses_https_first_and_reports_the_actual_transport() {
        let never = async { panic!("HTTPS success must not start an HTTP query") };
        let result = compatible_power(async { Ok("0度".into()) }, never).await;
        assert_eq!(result, Ok(json!({"value":"0度","transport":"https"})));

        let failed = || async { Err("life:dorm-power:timeout".into()) };
        let result = compatible_power(failed(), async { Ok("12.50元".into()) }).await;
        assert_eq!(result, Ok(json!({"value":"12.50元","transport":"http"})));
        let result = compatible_power(failed(), async { Err("life:dorm-power-http:connect".into()) }).await;
        assert_eq!(result, Err("life:dorm-power-http:connect".into()));
    }

    #[tokio::test]
    async fn compatible_electricity_rejects_caller_supplied_fields_before_login() {
        let cas = CasToken::from_cookie_unchecked("dummy=offline", "synthetic");
        let permission = AuthorizedTraffic::new();
        for args in [Value::Null, json!([]), json!({"confirmed":true}), json!({"room":"private"})] {
            assert_eq!(electricity_compatible(&cas, args, &permission).await, Err(ARGS.into()));
        }
        for legacy_op in ["electricity_http_once", "electricity_compatible"] {
            assert_eq!(dispatch(Some(&cas), legacy_op, json!({})).await, Err(UNKNOWN.into()));
        }
    }

    #[tokio::test]
    async fn rejects_invalid_inputs_without_echoing_them() {
        for (op, args) in [
            ("get_grade",json!({"xn":65535,"xq":1})), ("get_grade",json!({"xn":2026,"xq":4})),
            ("get_grade",json!({"xn":"2026","xq":1})), ("gym_grade",Value::Null),
            ("gym_grade",json!({"xn":2026,"allow_http":"true"})),
            ("gym_grade",json!({"xn":65535,"allow_http":true})),
            ("gym_grade",json!({"xn":2026,"allow_http":true,"account":"someone-else"})),
            ("gym_appointments",json!({"allow_http":"true"})),
            ("gym_appointments",json!({"allow_http":true,"class_id":1})),
            ("gym_appointments",json!({"account":"someone-else"})),
            ("grade_detail",json!({"jx0404id":"abc&account=private"})),
            ("card_history",json!({"year":2026,"month":0,"history_type":"Recharge"})),
            ("card_history",json!({"year":2026,"month":9,"history_type":"Invalid"})),
            ("rank",json!({"selection":[[65535,1]],"display":"Initial","range":"Minor","data_source":"Total"})),
            ("get_term_info",json!({"date":"2026-06-31"})), ("get_term_info",json!({"date":"2026-1-01"})),
            ("electricity",json!({"room":"not the current user's room"})),
        ] { assert_eq!(dispatch(None,op,args).await.unwrap_err(),ARGS,"{op}"); }
        assert_eq!(dispatch(None,"<private>",json!({})).await.unwrap_err(),UNKNOWN);
    }

    #[tokio::test]
    async fn life_codes_are_scoped_and_a_service_expiry_does_not_log_out_the_user(){
        let err=life_step("portal-login",async { Err::<(),_>(hnu_query::Error::Other(hnu_query::cas::error::TokenExpired)) }).await;
        assert_eq!(err.unwrap_err(),AUTH);
        assert_eq!(life_error("dorm-record",hnu_query::Error::Other(hnu_query::hdjw::error::TokenExpired)),SERVICE);
        assert!(has_life_timeouts("net_portal_usage")); assert!(!has_life_timeouts("grades"));
    }
    #[test]
    fn room_query_uses_big_periods_not_timetable_periods() {
        let mut a: Rooms = read(json!({"xn":2026,"xq":1,"week":0,"day":1,"building_id":"106","time":[1,2]})).unwrap();
        for bad in [vec![],vec![0],vec![6],vec![1,1],vec![11]] {
            a.time = bad;
            assert!(validate_rooms(&a).is_err());
        }
        a.time = vec![5]; a.day = 0;
        assert!(validate_rooms(&a).is_err());
    }

    #[test]
    fn only_a_cas_expiry_is_global_and_empty_data_is_not_an_error() {
        use hnu_query::Error::Other;
        assert_eq!(safe_error(Other(hnu_query::cas::error::TokenExpired)), AUTH);
        assert_eq!(safe_error(Other(hdjw::error::TokenExpired)), SERVICE);
        assert_eq!(safe_error(Other(iportal::error::IPortalTokenExpired)), SERVICE);
        assert_eq!(output::<_,Infallible>(Ok(Vec::<u8>::new())).unwrap(),json!([]));
        assert_eq!(output::<_,Infallible>(Ok(None::<u32>)).unwrap(),Value::Null);
        assert_eq!(output::<_,Infallible>(Ok(Some(0u32))).unwrap(),json!(0));
    }

    #[tokio::test]
    async fn restricted_lab_never_requests_a_ticket_and_references_are_versioned() {
        for op in ["get_lab_schedule","lab_schedule","lab_semesters","lab_courses","lab_grades","lab_virtual_grades"] {
            assert_eq!(dispatch(None,op,json!({})).await.unwrap_err(),LAB);
        }
        let c = dispatch(None,"calendar_source",json!({"xn":2026})).await.unwrap();
        assert_eq!(c["version"],"2026-2027");
        assert_eq!(c["url"],"https://jwc.hnu.edu.cn/info/1172/14651.htm");
        assert!(calendar(2040).unwrap_err().starts_with("restricted:"));
        assert_eq!(fitness_source()["publisher"],"教育部");
        assert_eq!(campus_noon("2024-02-29").unwrap().to_string(),"2024-02-29 04:00:00");
    }
}

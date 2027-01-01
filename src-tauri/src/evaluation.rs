//! Fixed, typed HDJW end-of-term evaluation API.
//!
//! All URLs, methods, headers, and JSON envelopes are owned by this module. Callers provide
//! the active CAS token and typed evaluation data only; they cannot provide a URL, method,
//! Cookie, or arbitrary request body. Read payloads remain raw JSON until the UI has enough
//! verified metadata to interpret school-specific fields and choice encodings.

use hnu_query::cas::login::CasToken;
use reqwest::{
    Client, StatusCode,
    header::{AUTHORIZATION, CONTENT_TYPE, HeaderValue},
    redirect::Policy,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{sync::{OnceCell, watch}, time::timeout};

const HDJW_ORIGIN: &str = "https://hdjw.hnu.edu.cn";
const COURSES_PATH: &str = "/api/TSysDdJxapController/tSysDdJxap/findJdpXqByTaskid";
const COURSES_HZ_PATH: &str = "/api/TSysDdJxapController/tSysDdJxap/findJdpXqByTaskidHZ";
const TARGET_TREE_PATH: &str = "/api/TSysDdEvalTargetController/queryEvalTargetTreeForEval";
const TASK_LIBRARIES_PATH: &str = "/api/TSysDdKbxxController/getTasklib/";
const SAVE_COURSE_PATH: &str = "/api/TSysDdEvalResultJdpController/tSysDdEvalResultJdp/saveJdp";
// The grouped endpoint is not used by ordinary course submissions.
#[cfg(test)]
const SUBMIT_TASK_PATH: &str = "/api/TSysDdJxapController/saveJdpjg";
const TASK_STATE_PATH: &str = "/api/TSysDdJxapController/findPjTaskState";
const TASK_RULES_PATH: &str = "/api/TSysDdJxapBcpController/queryKzInfo";
const TEXT_FILTER_PATH: &str = "/api/TSysMgcFilterController/getInterceptorInfo";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(25);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(7);
const MAX_BODY_BYTES: usize = 1024 * 1024;
const CANCELLED: &str = "账号已切换，本次评教操作已取消。";
const TIMEOUT_ERROR: &str = "评教服务连接超时，请稍后重试。";
const NETWORK_ERROR: &str = "评教服务暂不可用，请稍后重试。";
const FORMAT_ERROR: &str = "评教服务返回内容无法识别，未确认本次操作结果。";
const RESPONSE_REJECTED: &str = "学校评教服务未接受本次操作。";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EvaluationProxyRouting {
    SystemConfigured,
    Direct,
}

impl EvaluationProxyRouting {
    fn for_evaluation_mode(_read_only: bool, _stage_only: bool) -> Self {
        Self::SystemConfigured
    }
}

fn evaluation_client() -> Result<Client, reqwest::Error> {
    let routing = EvaluationProxyRouting::for_evaluation_mode(super::PLUGIN_OFFLINE_PREVIEW, super::EVALUATION_STAGE_ONLY || super::EVALUATION_FINAL_SUBMIT_ENABLED);
    let cookies = Arc::new(super::evaluation_auth::HdwjCookieStore::default());
    let builder = Client::builder();
    let builder = match routing {
        EvaluationProxyRouting::SystemConfigured => builder,
        EvaluationProxyRouting::Direct => builder.no_proxy(),
    };
    builder
        .cookie_provider(cookies)
        .redirect(Policy::none())
        .referer(false)
        .retry(reqwest::retry::never())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .build()

}

/// Inputs to the student evaluation task list observed in the page bundle.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationTaskQuery {
    pub page: EvaluationCourseListPageQuery,
    pub xnxq: String,
}

/// Selects one of the two known course/definition read routes.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CourseDefinitionRoute {
    Standard,
    Hz,
}

/// Fixed query input for the course/definition read routes.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationCourseQuery {
    pub page: EvaluationCourseListPageQuery,
    pub kcmc: String,
    pub jgxm: String,
    pub taskid: String,
    pub xnxq: String,
    pub pjfs: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationCourseListPageQuery {
    pub conditions: String,
    pub custom: Value,
    #[serde(rename = "orderBy")]
    pub order_by: String,
    pub pageIndex: u32,
    pub pageSize: u32,
    pub paginationEnable: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationCourseDetailQuery {
    pub page: EvaluationPageQuery,
    pub keyword: String,
    pub pjfs: String,
    pub xnxq: String,
    pub xspjid: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationPageQuery {
    pub conditions: String,
    #[serde(rename = "orderBy")]
    pub order_by: String,
    pub pageIndex: u32,
    pub pageSize: u32,
    pub paginationEnable: bool,
}

/// Exact query parameters used by the page when loading a course's evaluation tree.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationTargetQuery {
    pub libid: Option<String>,
    pub tkid: Option<String>,
    pub taskid: String,
    pub xnxqid: Option<String>,
    #[serde(rename = "type")]
    pub evaluation_type: String,
    pub jxapid: Option<String>,
    pub jg0101id: Option<String>,
    pub libtaskid: Option<String>,
    pub kkdwid: Option<String>,
    pub kclbcode: Option<String>,
}

/// Uninterpreted `data` returned by a successful fixed evaluation read endpoint.
/// The wrapper code is validated before this value is exposed.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(transparent)]
pub struct EvaluationReadData(pub Value);

/// The page's per-dimension object. All known fields are required and retained in their
/// original JSON scalar form: this module does not guess field encodings or score types.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationResultItem {
    pub id: Value,
    pub taskid: Value,
    pub zbid: Value,
    pub dfdj: Value,
    pub subjectContent: Value,
    pub xnxqid: Value,
    pub zblx: Value,
    pub rwid: Value,
    pub kkdwid: Value,
    pub dwid: Value,
    pub libid: Value,
    pub score: Value,
    pub evaltype: Value,
    pub mlid: Value,
    pub mlmc: Value,
    pub pjsjid: Value,
    pub cpztcode: Value,
    pub issubmit: Value,
    pub isgrading: Value,
    pub yzbdid: Value,
    pub cyfz: Value,
    pub cydj: Value,
    pub kqyzzb: Value,
    pub sfdx: Value,
    pub sfkyd: Value,
    pub dbfs: Value,
}

/// The task object required by the page's per-course `saveJdp` call.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationTaskPayload {
    pub id: Value,
    pub zpf: Value,
    pub issave: Value,
    pub issubmit: Value,
    pub libid: Value,
    pub dfyy: Value,
    pub pjsc: Value,
}

/// Exact per-course staging payload mapped by the page before its save request.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationCoursePayload {
    pub resultList: Vec<EvaluationResultItem>,
    pub task: EvaluationTaskPayload,
}

/// One raw task row for the page's task-level `saveJdpjg` call. The page spreads each
/// source row and then overrides `xnxqid`, `id`, and `issubmit`; retain the captured fields.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(transparent)]
pub struct EvaluationSubmitRow(pub Value);

/// Task-level final submission body in the shape used by the page.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationSubmitPayload {
    pub ismydtz: i64,
    pub pjsjxs: Vec<EvaluationSubmitRow>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EvaluationWriteStatus {
    Staged,
    TaskSubmitted,
}

/// No server-controlled text can become part of the staging diagnostic.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum StageIssue {
    Permission, Batch, Payload, PayloadDto, PayloadDetail, PayloadAnswer,
    RulesMode, RulesAverage, RulesDimensions, RulesFlag, RulesWeighted,
    RulesChoiceScore, RulesWeight, RulesPoints, RulesSavedAnswer,
    PayloadFields, PayloadValidation, PayloadEncoding, PayloadEmpty, Confirmation, Cancelled, Auth, Gateway,
    Timeout, Network, Html, BodyTooLarge, ResponseFormat, Http(StatusCode),
}

impl StageIssue {
    pub(super) fn wire(self) -> String {
        let reason = match self {
            Self::Permission => "permission", Self::Batch => "batch", Self::Payload => "payload",
            Self::PayloadDto => "payload-dto", Self::PayloadDetail => "payload-detail",
            Self::PayloadAnswer => "payload-answer",
            Self::RulesMode => "rules-mode", Self::RulesAverage => "rules-average",
            Self::RulesDimensions => "rules-dimensions", Self::RulesFlag => "rules-flag",
            Self::RulesWeighted => "rules-weighted", Self::RulesChoiceScore => "rules-choice-score",
            Self::RulesWeight => "rules-weight", Self::RulesPoints => "rules-points",
            Self::RulesSavedAnswer => "rules-saved-answer",
            Self::PayloadFields => "payload-fields", Self::PayloadValidation => "payload-validation",
            Self::PayloadEncoding => "payload-encoding", Self::PayloadEmpty => "payload-empty",
            Self::Confirmation => "confirmation", Self::Cancelled => "cancelled", Self::Auth => "auth",
            Self::Gateway => "gateway", Self::Timeout => "timeout", Self::Network => "network",
            Self::Html => "html", Self::BodyTooLarge => "body-too-large", Self::ResponseFormat => "response-format",
            Self::Http(status) => return format!("eval-stage:http-{}", status.as_u16()),
        };
        format!("eval-stage:{reason}")
    }

    fn transport(error: reqwest::Error) -> Self {
        if error.is_timeout() { Self::Timeout } else { Self::Network }
    }
}

#[derive(Debug)]
pub(super) struct StageFailure { pub(super) issue: StageIssue, pub(super) possibly_sent: bool }
impl StageFailure {
    fn before(issue: StageIssue) -> Self { Self { issue, possibly_sent: false } }
    fn after(issue: StageIssue) -> Self { Self { issue, possibly_sent: true } }
}

/// Service bound to the active account. The receiver must be signalled on logout or account
/// replacement; every in-flight login exchange and HTTP operation is cancelled on change.
pub struct EvaluationService<'a> {
    cas: &'a CasToken,
    account_changed: watch::Receiver<()>,
    read_authorization: OnceCell<HeaderValue>,
    client: Client,
}

impl<'a> EvaluationService<'a> {
    pub fn new(cas: &'a CasToken, account_changed: watch::Receiver<()>) -> Result<Self, String> {
        let client = evaluation_client().map_err(|_| NETWORK_ERROR.to_owned())?;
        Ok(Self { cas, account_changed, read_authorization: OnceCell::new(), client })
    }

    // A details operation may read many courses. Exchange one ticket for the whole
    // operation, and never persist the bearer or share it across session generations.
    async fn read_session(&self, client: &Client) -> Result<&HeaderValue, String> {
        self.read_authorization.get_or_try_init(|| super::evaluation_auth::acquire(client, self.cas)).await
    }

    /// Read the student evaluation task list using the page's HZ list route and request shape.
    pub async fn list_tasks(
        &self,
        query: &EvaluationTaskQuery,
    ) -> Result<EvaluationReadData, String> {
        validate_nonempty("xnxq", &query.xnxq)?;
        self.post_read(COURSES_HZ_PATH, serde_json::to_value(query).map_err(|_| FORMAT_ERROR.to_owned())?)
            .await
    }

    /// Read a task's courses and evaluation definitions from one of the two fixed routes.
    pub async fn list_courses(
        &self,
        query: &EvaluationCourseQuery,
        route: CourseDefinitionRoute,
    ) -> Result<EvaluationReadData, String> {
        validate_nonempty("taskid", &query.taskid)?;
        validate_nonempty("xnxq", &query.xnxq)?;
        validate_nonempty("pjfs", &query.pjfs)?;
        let path = match route {
            CourseDefinitionRoute::Standard => COURSES_PATH,
            CourseDefinitionRoute::Hz => COURSES_HZ_PATH,
        };
        self.post_read(
            path,
            json!({"page": query.page, "kcmc": query.kcmc, "jgxm": query.jgxm, "taskid": query.taskid, "xnxq": query.xnxq, "pjfs": query.pjfs}),
        )
        .await
    }

    pub async fn course_detail(&self, query: &EvaluationCourseDetailQuery, route: CourseDefinitionRoute) -> Result<EvaluationReadData, String> {
        validate_nonempty("xspjid", &query.xspjid)?;
        validate_nonempty("xnxq", &query.xnxq)?;
        validate_nonempty("pjfs", &query.pjfs)?;
        let path = match route { CourseDefinitionRoute::Standard => COURSES_PATH, CourseDefinitionRoute::Hz => COURSES_HZ_PATH };
        self.post_read(path, serde_json::to_value(query).map_err(|_| FORMAT_ERROR.to_owned())?).await
    }

    pub async fn task_libraries(&self, task_id: &str) -> Result<EvaluationReadData, String> {
        if task_id.is_empty() || task_id.len() > 80 || !task_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') { return Err(FORMAT_ERROR.to_owned()); }
        self.post_read_dynamic(format!("{TASK_LIBRARIES_PATH}{task_id}"), json!({})).await
    }

    pub(super) async fn finalization_state(&self, task: &str, term: &str) -> Result<EvaluationReadData, String> {
        validate_nonempty("taskid", task)?;
        validate_nonempty("xnxqid", term)?;
        self.post_read(TASK_STATE_PATH, json!({"taskid": task, "xnxqid": term})).await
    }

    pub(super) async fn finalization_rules(&self, task: &str) -> Result<EvaluationReadData, String> {
        validate_nonempty("taskid", task)?;
        self.post_read(TASK_RULES_PATH, json!({"taskid": task})).await
    }

    pub(super) async fn finalization_text_filter(&self) -> Result<EvaluationReadData, String> {
        // This endpoint reads the interceptor policy; no evaluation text is sent.
        self.post_read(TEXT_FILTER_PATH, Value::Null).await
    }

    /// Read a course's evaluation dimensions using the page's fixed POST-with-query
    /// parameters. No URL or request metadata is accepted from the caller.
    pub async fn target_tree(
        &self,
        query: &EvaluationTargetQuery,
    ) -> Result<EvaluationReadData, String> {
        validate_nonempty("taskid", &query.taskid)?;
        validate_nonempty("type", &query.evaluation_type)?;
        let mut account_changed = self.account_changed.clone();
        if account_changed.has_changed().unwrap_or(true) {
            return Err(CANCELLED.to_owned());
        }
        let work = async {
            let client = &self.client;
            let auth = self.read_session(client).await?;
            let response = client.post(format!("{HDJW_ORIGIN}{TARGET_TREE_PATH}"))
                .header(AUTHORIZATION, auth.clone())
                .header("X-Tenant-ID", "default")
                .header(CONTENT_TYPE, "application/json")
                .query(query)
                .send().await
                .map_err(|error| if error.is_timeout() { TIMEOUT_ERROR.to_owned() } else { NETWORK_ERROR.to_owned() })?;
            checked_response(response, None).await
        };
        tokio::select! {
            biased;
            changed = account_changed.changed() => { let _ = changed; Err(CANCELLED.to_owned()) },
            result = timeout(REQUEST_TIMEOUT, work) => {
                let envelope = result.unwrap_or_else(|_| Err(TIMEOUT_ERROR.to_owned())).map_err(|error| read_stage(TARGET_TREE_PATH, error))?;
                read_data(envelope).map_err(|error| read_stage(TARGET_TREE_PATH, error))
            }
        }
    }

    /// Save one course's evaluation answers. This is staging only; it does not submit the
    /// task. Require the exact success body observed for this endpoint.
    pub(super) async fn stage_course(
        &self,
        payload: &EvaluationCoursePayload,
    ) -> Result<(), StageFailure> {
        if super::PLUGIN_OFFLINE_PREVIEW { return Err(StageFailure::before(StageIssue::Permission)); }
        validate_course_payload(payload).map_err(|_| StageFailure::before(StageIssue::PayloadValidation))?;
        self.send_course_write(payload).await
    }

    /// Perform the normal page's per-course saveJdp(1), not the grouped saveJdpjg.
    pub(super) async fn finalize_course(&self, payload: &EvaluationCoursePayload) -> Result<(), StageFailure> {
        super::evaluation_final_submission_access().map_err(|_| StageFailure::before(StageIssue::Permission))?;
        if payload.task.issave.as_str() != Some("0") {
            return Err(StageFailure::before(StageIssue::PayloadValidation));
        }
        validate_course_payload_with_marker(payload, 0).map_err(|_| StageFailure::before(StageIssue::PayloadValidation))?;
        self.send_course_write(payload).await
    }

    async fn send_course_write(&self, payload: &EvaluationCoursePayload) -> Result<(), StageFailure> {
        let bytes = serde_json::to_vec(payload).map_err(|_| StageFailure::before(StageIssue::PayloadEncoding))?;
        if bytes.len() > MAX_BODY_BYTES { return Err(StageFailure::before(StageIssue::PayloadEncoding)); }
        let mut changed = self.account_changed.clone();
        if changed.has_changed().unwrap_or(true) { return Err(StageFailure::before(StageIssue::Cancelled)); }
        let deadline = tokio::time::Instant::now() + REQUEST_TIMEOUT;
        let credential = tokio::select! {
            biased;
            _ = changed.changed() => return Err(StageFailure::before(StageIssue::Cancelled)),
            auth = tokio::time::timeout_at(deadline, self.read_session(&self.client)) => match auth {
                Ok(Ok(value)) => value.clone(),
                // The authentication layer returns only maintained diagnostic text, not remote bodies or URLs.
                Ok(Err(message)) if message.contains("学校访问网关") => return Err(StageFailure::before(StageIssue::Gateway)),
                Ok(Err(_)) => return Err(StageFailure::before(StageIssue::Auth)),
                Err(_) => return Err(StageFailure::before(StageIssue::Timeout)),
            }
        };
        let request = json_request(&self.client, SAVE_COURSE_PATH, AUTHORIZATION, credential, bytes)
            .build().map_err(|_| StageFailure::before(StageIssue::PayloadEncoding))?;
        let work = async {
            let response = self.client.execute(request).await.map_err(StageIssue::transport)?;
            check_stage_response(response).await
        };
        // Once the request may have been sent, even an invalid/partial response is
        // uncertain. Never re-send it automatically or fall back to another credential.
        tokio::select! {
            biased;
            _ = changed.changed() => Err(StageFailure::after(StageIssue::Cancelled)),
            result = tokio::time::timeout_at(deadline, work) => match result {
                Ok(result) => result.map_err(StageFailure::after),
                Err(_) => Err(StageFailure::after(StageIssue::Timeout)),
            }
        }
    }

    async fn post_read(&self, path: &'static str, body: Value) -> Result<EvaluationReadData, String> {
        let envelope = self.request(path, body).await.map_err(|error| read_stage(path, error))?;
        read_data(envelope).map_err(|error| read_stage(path, error))
    }

    async fn post_read_dynamic(&self, path: String, body: Value) -> Result<EvaluationReadData, String> {
        let envelope = self.request(&path, body).await.map_err(|error| read_stage(&path, error))?;
        read_data(envelope).map_err(|error| read_stage(&path, error))
    }

    async fn request(&self, path: &str, body: Value) -> Result<Value, String> {
        let mut account_changed = self.account_changed.clone();
        if account_changed.has_changed().unwrap_or(true) {
            return Err(CANCELLED.to_owned());
        }
        let work = async {
            let client = &self.client;
            let credential = self.read_session(client).await?.clone();
            let response = send_json(client, path, AUTHORIZATION, credential, body).await?;
            checked_response(response, None).await
        };
        tokio::select! {
            biased;
            changed = account_changed.changed() => {
                let _ = changed;
                Err(CANCELLED.to_owned())
            },
            result = timeout(REQUEST_TIMEOUT, work) => {
                result.unwrap_or_else(|_| Err(TIMEOUT_ERROR.to_owned()))
            },
        }
    }
}

fn submit_body(payload: &EvaluationSubmitPayload) -> Value {
    let rows = payload.pjsjxs.iter().map(|row| {
        let mut row = row.0.as_object().cloned().unwrap_or_default();
        if let Some(xnxqid) = row.get("xnxqid").cloned() { row.insert("xnxqid".into(), xnxqid); }
        if let Some(xspjid) = row.get("xspjid").cloned() { row.insert("id".into(), xspjid); }
        row.insert("issubmit".into(), Value::String("0".into()));
        Value::Object(row)
    }).collect::<Vec<_>>();
    json!({"ismydtz": 1, "pjsjxs": rows})
}

fn empty_string() -> Value { Value::String(String::new()) }

fn deserialize_resultid<'de, D>(deserializer: D) -> Result<Value, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?.unwrap_or_else(empty_string);
    let is_falsy = match &value {
        Value::Null | Value::Bool(false) => true,
        Value::String(text) => text.is_empty(),
        Value::Number(number) => number.as_i64() == Some(0) || number.as_f64() == Some(0.0),
        _ => false,
    };
    Ok(if is_falsy { empty_string() } else { value })
}

fn validate_nonempty(name: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > 256 {
        return Err(format!("评教参数无效：{name}。"));
    }
    Ok(())
}

fn validate_scalar(name: &str, value: &Value) -> Result<(), String> {
    match value {
        Value::Null => Ok(()),
        Value::String(text) if text.len() <= 16 * 1024 => Ok(()),
        Value::Number(_) | Value::Bool(_) => Ok(()),
        _ => Err(format!("评教字段缺失或类型无效：{name}。")),
    }
}

pub(super) fn validate_course_payload(payload: &EvaluationCoursePayload) -> Result<(), String> {
    validate_course_payload_with_marker(payload, 1)
}

fn validate_course_payload_with_marker(payload: &EvaluationCoursePayload, marker: i64) -> Result<(), String> {
    if payload.resultList.is_empty() || payload.resultList.len() > 256 {
        return Err("评价维度数量无效，未发送保存请求。".into());
    }
    if payload.task.issubmit.as_i64() != Some(marker) || payload.resultList.iter().any(|row| row.issubmit.as_i64() != Some(marker)) {
        return Err("课程不是待评状态，未发送暂存请求。".into());
    }
    for (index, row) in payload.resultList.iter().enumerate() {
        macro_rules! scalar { ($field:ident) => { validate_scalar(concat!("resultList.", stringify!($field)), &row.$field)?; } }
        scalar!(id);

        scalar!(taskid);
        scalar!(zbid);
        scalar!(dfdj);
        scalar!(subjectContent);
        scalar!(xnxqid);
        scalar!(zblx);
        scalar!(rwid);
        scalar!(kkdwid);
        scalar!(dwid);
        scalar!(libid);
        scalar!(score);
        scalar!(evaltype);
        scalar!(mlid);
        scalar!(mlmc);
        scalar!(pjsjid);
        scalar!(cpztcode);
        scalar!(issubmit);
        scalar!(isgrading);
        scalar!(yzbdid);
        scalar!(cyfz);
        scalar!(cydj);
        scalar!(kqyzzb);
        scalar!(sfdx);
        scalar!(sfkyd);
        scalar!(dbfs);
        if index > 0 && row.taskid != payload.resultList[0].taskid {
            return Err("单课保存内容包含多个任务，未发送请求。".into());
        }
    }
    let task = &payload.task;
    for (name, value) in [
        ("task.id", &task.id), ("task.zpf", &task.zpf), ("task.issave", &task.issave),
        ("task.issubmit", &task.issubmit),
        ("task.libid", &task.libid), ("task.dfyy", &task.dfyy), ("task.pjsc", &task.pjsc),
    ] {
        validate_scalar(name, value)?;
    }
    if task.id != payload.resultList[0].taskid {
        return Err("课程评价与任务标识不匹配，未发送请求。".into());
    }
    Ok(())
}

fn validate_submit_payload(payload: &EvaluationSubmitPayload) -> Result<(), String> {
    if payload.ismydtz != 1 || payload.pjsjxs.is_empty() || payload.pjsjxs.len() > 256 {
        return Err("任务提交内容无效，未发送请求。".into());
    }
    for row in &payload.pjsjxs {
        let row = row.0.as_object().ok_or_else(|| "任务提交课程行无效，未发送请求。".to_owned())?;
        for field in ["xnxqid", "xspjid", "taskid"] {
            validate_scalar("pjsjxs.course field", row.get(field).ok_or_else(|| FORMAT_ERROR.to_owned())?)?;
        }
    }
    Ok(())
}

fn read_stage(path: &str, error: String) -> String {
    let stage = match path {
        COURSES_PATH => "读取课程评价",
        COURSES_HZ_PATH => "读取评教任务",
        TARGET_TREE_PATH => "读取评价指标",
        _ => "读取任务指标库",
    };
    format!("{stage}：{error}")
}

fn response_status_error(status: StatusCode) -> Option<String> {
    if status.is_success() {
        None
    } else if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        Some("学校未接受本次评教会话。".into())
    } else if status.is_redirection() {
        Some("学校返回异常登录跳转，未继续访问。".into())
    } else {
        Some(format!("{RESPONSE_REJECTED}（HTTP {}）", status.as_u16()))
    }
}

async fn send_json(
    client: &Client,
    path: &str,
    header: reqwest::header::HeaderName,
    credential: HeaderValue,
    body: Value,
) -> Result<reqwest::Response, String> {
    let encoded = serde_json::to_vec(&body).map_err(|_| FORMAT_ERROR.to_owned())?;
    if encoded.len() > MAX_BODY_BYTES { return Err(FORMAT_ERROR.into()); }
    json_request(client, path, header, credential, encoded).send().await
        .map_err(|error| if error.is_timeout() { TIMEOUT_ERROR.into() } else { NETWORK_ERROR.into() })
}

fn json_request(client: &Client, path: &str, header: reqwest::header::HeaderName, mut credential: HeaderValue, encoded: Vec<u8>) -> reqwest::RequestBuilder {
    credential.set_sensitive(true);
    let request = client.post(format!("{HDJW_ORIGIN}{path}"));
    let request = if header == AUTHORIZATION { request.header("X-Tenant-ID", "default") } else { request };
    request.header(header, credential).header(CONTENT_TYPE, "application/json").body(encoded)
}

fn check_stage_metadata(status: StatusCode, content_type: Option<&HeaderValue>) -> Result<(), StageIssue> {
    if !status.is_success() {
        return Err(if (300..=599).contains(&status.as_u16()) { StageIssue::Http(status) } else { StageIssue::ResponseFormat });
    }
    if content_type.and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next()).is_some_and(|value| value.trim().eq_ignore_ascii_case("text/html")) {
        return Err(StageIssue::Html);
    }
    Ok(())
}

async fn check_stage_response(mut response: reqwest::Response) -> Result<(), StageIssue> {
    check_stage_metadata(response.status(), response.headers().get(CONTENT_TYPE))?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(StageIssue::transport)? {
        if bytes.len().saturating_add(chunk.len()) > MAX_BODY_BYTES { return Err(StageIssue::BodyTooLarge); }
        bytes.extend_from_slice(&chunk);
    }
    decode_response_body(&bytes, Some(EvaluationWriteStatus::Staged))
        .map(|_| ()).map_err(|_| StageIssue::ResponseFormat)
}

async fn checked_response(mut response: reqwest::Response, write: Option<EvaluationWriteStatus>) -> Result<Value, String> {
    if let Some(error) = response_status_error(response.status()) { return Err(error); }
    if !matches!(write, Some(EvaluationWriteStatus::TaskSubmitted)) && response.headers().get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("text/html"))
    {
        return Err("学校返回的是网页而非评教数据（可能是登录页或访问网关）。".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| {
        if error.is_timeout() { TIMEOUT_ERROR.to_owned() } else { NETWORK_ERROR.to_owned() }
    })? {
        if bytes.len().saturating_add(chunk.len()) > MAX_BODY_BYTES { return Err(FORMAT_ERROR.into()); }
        bytes.extend_from_slice(&chunk);
    }
    decode_response_body(&bytes, write)
}

fn decode_response_body(bytes: &[u8], write: Option<EvaluationWriteStatus>) -> Result<Value, String> {
    let body = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    if write.is_some() && body == b"success" {
        return Ok(json!({"code": 200, "message": "success"}));
    }
    if matches!(write, Some(EvaluationWriteStatus::Staged)) { return Err(FORMAT_ERROR.into()); }
    let value: Value = serde_json::from_slice(body).map_err(|_| FORMAT_ERROR.to_owned())?;
    if value.is_array() && write.is_none() { return Ok(value); }
    let object = value.as_object().ok_or_else(|| FORMAT_ERROR.to_owned())?;
    let code = wrapper_code(object.get("code"));
    if matches!(code, 401 | 403) { return Err("学校未接受本次评教会话。".into()); }
    if code != 200 {
        return Err(if (100..=599).contains(&code) { format!("{RESPONSE_REJECTED}（业务状态 {code}）") } else { RESPONSE_REJECTED.into() });
    }
    Ok(value)
}

// The evaluation pages consume raw paginated objects, indicator objects, and library
// arrays. Also preserve support for explicit data envelopes without interpreting an
// error envelope without a payload as an empty result; operation DTOs check shape.
fn read_data(value: Value) -> Result<EvaluationReadData, String> {
    let data = match value {
        Value::Object(mut object) if object.contains_key("data") => object.remove("data").unwrap_or(Value::Null),
        Value::Object(ref object) if object.contains_key("code")
            && !object.contains_key("items") && !object.contains_key("list") => return Err(FORMAT_ERROR.into()),
        other => other,
    };
    if data.is_object() || data.is_array() { Ok(EvaluationReadData(data)) } else { Err(FORMAT_ERROR.into()) }
}

/// Match the page wrapper's JavaScript `data.code || 200` defaulting while still requiring
/// an explicit, unambiguous numeric 200 after that fallback.
fn wrapper_code(code: Option<&Value>) -> i64 {
    match code {
        None | Some(Value::Null) | Some(Value::Bool(false)) => 200,
        Some(Value::String(text)) if text.is_empty() => 200,
        Some(Value::Number(number)) if number.as_i64() == Some(0) || number.as_f64() == Some(0.0) => 200,
        Some(Value::Number(number)) => number.as_i64()
            .or_else(|| number.as_f64().filter(|value| value.fract() == 0.0).map(|value| value as i64))
            .unwrap_or(-1),
        _ => -1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn school_read_diagnostics_are_staged_and_sanitized() {
        let error = read_stage(COURSES_HZ_PATH, response_status_error(StatusCode::FOUND).unwrap());
        assert_eq!(error, "读取评教任务：学校返回异常登录跳转，未继续访问。");
        assert_eq!(response_status_error(StatusCode::FORBIDDEN).as_deref(), Some("学校未接受本次评教会话。"));
        assert_eq!(decode_response_body(br#"{"code":401}"#, None).unwrap_err(), "学校未接受本次评教会话。");
        assert!(response_status_error(StatusCode::OK).is_none());
    }

    #[test]
    fn task_list_query_matches_the_page_hz_route_body() {
        let query = EvaluationTaskQuery {
            page: EvaluationCourseListPageQuery {
                conditions: String::new(),
                custom: json!({}),
                order_by: String::new(),
                pageIndex: 1,
                pageSize: 20,
                paginationEnable: false,
            },
            xnxq: "2030-2031-1".into(),
        };
        let body = serde_json::to_value(query).unwrap();
        let keys: std::collections::BTreeSet<_> = body.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(keys, ["page", "xnxq"].into_iter().collect());
        let page_keys: std::collections::BTreeSet<_> = body["page"].as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(page_keys, ["conditions", "custom", "orderBy", "pageIndex", "pageSize", "paginationEnable"].into_iter().collect());
        assert_eq!(COURSES_HZ_PATH, "/api/TSysDdJxapController/tSysDdJxap/findJdpXqByTaskidHZ");
    }

    #[test]
    fn both_local_evaluation_previews_use_the_same_campus_route() {
        assert_eq!(EvaluationProxyRouting::for_evaluation_mode(true, false), EvaluationProxyRouting::SystemConfigured);
        assert_eq!(EvaluationProxyRouting::for_evaluation_mode(false, true), EvaluationProxyRouting::SystemConfigured);
        assert_eq!(EvaluationProxyRouting::for_evaluation_mode(false, false), EvaluationProxyRouting::SystemConfigured);
    }

    #[test]
    fn staging_diagnostics_distinguish_http_html_and_pre_send_failure() {
        let metadata = check_stage_metadata(StatusCode::FORBIDDEN, None).unwrap_err();
        assert_eq!(metadata.wire(), "eval-stage:http-403");
        let html = HeaderValue::from_static("text/html; private-fixture=bad");
        let metadata = check_stage_metadata(StatusCode::OK, Some(&html)).unwrap_err();
        assert_eq!(metadata.wire(), "eval-stage:html");
        assert!(!StageFailure::before(StageIssue::Auth).possibly_sent);
        assert!(StageFailure::after(StageIssue::ResponseFormat).possibly_sent);
    }

    #[test]
    fn staging_accepts_only_the_observed_success_body() {
        let write = Some(EvaluationWriteStatus::Staged);
        assert!(decode_response_body(b"success", write).is_ok());
        for body in ["", "{}", "{\"code\":200}", "{\"message\":\"error\"}", "<html>login</html>"] {
            assert!(decode_response_body(body.as_bytes(), write).is_err());
        }
    }
    #[test]
    fn course_list_query_keeps_the_platform_page_and_filter_fields() {
        let query = EvaluationCourseQuery {
            page: EvaluationCourseListPageQuery { conditions: String::new(), custom: json!({}), order_by: String::new(), pageIndex: 1, pageSize: 100, paginationEnable: true },
            kcmc: String::new(), jgxm: String::new(), taskid: "synthetic-task".into(), xnxq: "2030-2031-1".into(), pjfs: "4".into(),
        };
        let body = serde_json::to_value(query).unwrap();
        let keys: std::collections::BTreeSet<_> = body.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(keys, ["jgxm", "kcmc", "page", "pjfs", "taskid", "xnxq"].into_iter().collect());
        let page_keys: std::collections::BTreeSet<_> = body["page"].as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(page_keys, ["conditions", "custom", "orderBy", "pageIndex", "pageSize", "paginationEnable"].into_iter().collect());
    }

    #[test]    fn wrapper_code_uses_page_default_and_rejects_ambiguous_codes() {
        assert_eq!(wrapper_code(None), 200);
        assert_eq!(wrapper_code(Some(&Value::Null)), 200);
        assert_eq!(wrapper_code(Some(&json!(0))), 200);
        assert_eq!(wrapper_code(Some(&json!(200))), 200);
        assert_eq!(wrapper_code(Some(&json!(200.0))), 200);
        assert_eq!(wrapper_code(Some(&json!(0.0))), 200);
        assert_eq!(wrapper_code(Some(&json!(401))), 401);
        assert_eq!(wrapper_code(Some(&json!(500))), 500);
        assert_eq!(wrapper_code(Some(&json!("200"))), -1);
    }

    #[test]
    fn read_data_supports_raw_page_tree_and_libraries_without_accepting_missing_data() {
        let page = json!({"rowCount": 1, "items": [{"taskid":"fixture"}]});
        let tree = json!({"list":[{"zbid":"fixture"}]});
        let libraries = json!([{"id":"fixture"}]);
        for response in [page, tree, libraries] {
            assert_eq!(read_data(response.clone()).unwrap().0, response);
            assert_eq!(read_data(json!({"code":200, "data":response})).unwrap().0, response);
        }
        assert!(read_data(json!({"code":200})).is_err());
        assert!(read_data(json!({"code":200, "data":null})).is_err());
    }

    #[test]
    fn synthetic_success_envelope_preserves_unknown_read_fields() {
        let fixture = json!({"code": 200, "data": [{"syntheticField": "fixture"}]});
        let object = fixture.as_object().unwrap();
        assert_eq!(wrapper_code(object.get("code")), 200);
        assert_eq!(object.get("data").unwrap()[0]["syntheticField"], "fixture");
    }

    #[test]
    fn staging_dto_matches_captured_page_payload_and_allows_observed_nulls() {
        let fixture = json!({
            "resultList": [{
                "id": "dimension", "taskid": "task", "zbid": "criterion", "dfdj": "choice",
                "subjectContent": "item", "xnxqid": "term", "zblx": "type", "rwid": "work",
                "kkdwid": "unit", "dwid": "department", "libid": "library", "score": "score",
                "evaltype": "evaluation", "mlid": "catalog", "mlmc": "catalog-name",
                "pjsjid": "evaluation-id", "cpztcode": "status", "issubmit": 1,
                "isgrading": "0", "yzbdid": "rule", "cyfz": "weight", "cydj": "level",
                "kqyzzb": null, "sfdx": null, "sfkyd": 0, "dbfs": null
            }],
            "task": {"id":"task", "zpf":0, "issave":"0", "issubmit":1,
                "libid":"library", "dfyy":"", "pjsc":0}
        });
        let parsed: EvaluationCoursePayload = serde_json::from_value(fixture.clone()).unwrap();
        assert_eq!(parsed.resultList[0].id, json!("dimension"));
        assert_eq!(parsed.resultList[0].sfdx, Value::Null);
        validate_course_payload(&parsed).unwrap();
        let mut completed: EvaluationCoursePayload = serde_json::from_value(fixture.clone()).unwrap();
        completed.task.issubmit = json!(0);
        assert!(validate_course_payload(&completed).is_err());
        completed.task.issubmit = json!(1);
        completed.resultList[0].issubmit = json!(0);
        assert!(validate_course_payload(&completed).is_err());
        let mut unknown = fixture.clone();
        unknown["task"]["unexpected"] = json!("fixture");
        assert!(serde_json::from_value::<EvaluationCoursePayload>(unknown).is_err());
        let mut missing = fixture;
        missing["resultList"][0].as_object_mut().unwrap().remove("score");
        assert!(serde_json::from_value::<EvaluationCoursePayload>(missing).is_err());
    }

    #[test]
    fn final_submit_fixture_forces_observed_submit_marker() {
        let payload = EvaluationSubmitPayload {
            ismydtz: 1,
            pjsjxs: vec![EvaluationSubmitRow(json!({
                "xnxqid":"term", "taskid":"task", "xspjid":"course", "kcmc":"synthetic",
                "issubmit":"1", "id":"old-id"
            }))],
        };
        validate_submit_payload(&payload).unwrap();
        let body = submit_body(&payload);
        assert_eq!(body["ismydtz"], 1);
        assert_eq!(body["pjsjxs"][0]["issubmit"], "0");
        assert_eq!(body["pjsjxs"][0]["id"], "course");
        assert_eq!(body["pjsjxs"][0]["kcmc"], "synthetic");
        assert_eq!(SUBMIT_TASK_PATH, "/api/TSysDdJxapController/saveJdpjg");
    }
}

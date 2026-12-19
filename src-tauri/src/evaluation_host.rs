//! Pure normalization helpers for the evaluation host.
//!
//! This module intentionally does not perform I/O or infer missing school fields. The
//! canonical read shape matches 独立插件仓库 `evaluation/src/lib.rs`. Write payload creation is
//! limited to mappings directly evidenced by the captured page code and typed DTOs.

use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

use super::evaluation::{
    EvaluationCoursePayload, EvaluationReadData, EvaluationResultItem, EvaluationSubmitPayload,
    EvaluationSubmitRow, EvaluationTaskPayload, StageIssue,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NormalizeError(pub String);

impl std::fmt::Display for NormalizeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for NormalizeError {}

fn missing(context: &str, field: &str) -> NormalizeError {
    NormalizeError(format!("{context}: 缺少已确认的上游字段 {field}"))
}

fn required_string<'a>(value: &'a Value, context: &str, field: &str) -> Result<&'a str, NormalizeError> {
    value.get(field).and_then(Value::as_str).filter(|s| !s.trim().is_empty())
        .ok_or_else(|| missing(context, field))
}

fn scalar(value: &Value, context: &str, field: &str) -> Result<Value, NormalizeError> {
    match value {
        Value::String(_) | Value::Number(_) | Value::Bool(_) => Ok(value.clone()),
        _ => Err(missing(context, field)),
    }
}

fn data_array<'a>(data: &'a EvaluationReadData, context: &str) -> Result<&'a Vec<Value>, NormalizeError> {
    data.0.as_array().ok_or_else(|| NormalizeError(format!("{context}: 返回值不是已确认的数组结构")))
}

/// Normalize the task rows returned by the verified task query into the plugin's
/// `{tasks:[{id,term,title}]}` shape. The task list is scoped by the requested term;
/// the platform's paginated rows need not repeat that term on each row.
pub fn normalize_tasks(data: &EvaluationReadData, term: &str) -> Result<Value, NormalizeError> {
    let rows = data_array(data, "评价任务").or_else(|_| {
        data.0.get("items").and_then(Value::as_array)
            .ok_or_else(|| NormalizeError("评价任务: 返回值既不是数组也没有已确认的 items 数组".into()))
    })?;
    let tasks = rows.iter().enumerate().map(|(i, row)| {
        let ctx = format!("评价任务第 {} 项", i + 1);
        let mut task = json!({
            "id": required_string(row, &ctx, "taskid")?,
            "term": term,
            "title": required_string(row, &ctx, "taskname")?,
        });
        if let Some(pjfs) = row.get("pjfs").filter(|value| value.is_string() || value.is_number()) {
            task["pjfs"] = pjfs.clone();
        }
        Ok(task)
    }).collect::<Result<Vec<_>, NormalizeError>>()?;
    Ok(json!({"tasks": tasks}))
}

fn choice_levels(row: &Value, context: &str) -> Result<Vec<Value>, NormalizeError> {
    let raw = row.get("leveljson").ok_or_else(|| missing(context, "leveljson"))?;
    let levels = match raw {
        Value::String(text) => serde_json::from_str::<Value>(text)
            .map_err(|_| NormalizeError(format!("{context}: leveljson 不是有效 JSON")))?,
        Value::Array(_) => raw.clone(),
        _ => return Err(missing(context, "leveljson(JSON 字符串或数组)")),
    };
    match levels { Value::Array(levels) => Ok(levels), _ => Err(NormalizeError(format!("{context}: leveljson 解码后不是数组"))) }
}

fn parse_choices(row: &Value, context: &str) -> Result<Vec<Value>, NormalizeError> {
    let levels = choice_levels(row, context)?;

    levels.iter().enumerate().map(|(index, choice)| {
        let cctx = format!("{context} 的第 {} 个选项", index + 1);
        let label = required_string(choice, &cctx, "level")?;
        // djfz is captured as the platform score weight. Keep it as the opaque canonical
        // value; do not calculate or reinterpret it.
        let code = choice.get("djfz").or_else(|| choice.get("weight"))
            .ok_or_else(|| missing(&cctx, "djfz"))?;
        let _ = scalar(code, &cctx, "djfz")?;
        let mut normalized = json!({"code": label, "label": label});
        if let Some(weight) = choice.get("weight") {
            normalized["weight"] = scalar(weight, &cctx, "weight")?;
        }
        Ok(normalized)
    }).collect()
}

fn dimension_required(row: &Value, context: &str) -> Result<bool, NormalizeError> {
    match row.get("sfbt") {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(v)) => Ok(*v),
        Some(Value::Number(n)) if n.as_i64() == Some(0) => Ok(false),
        Some(Value::Number(n)) if n.as_i64() == Some(1) => Ok(true),
        _ => Err(missing(context, "sfbt(0/1 requiredness)")),
    }
}

/// Normalize one course's response row plus its raw target-tree response. The response
/// sample directly identifies course title/teacher (`kcmc`,`jgxm`) and evaluation IDs;
/// target dimensions use `zbid`,`zbmc`,`sfbt`,`evaltype`,`leveljson`.
pub fn normalize_course(course: &Value, targets: &Value) -> Result<Value, NormalizeError> {
    let ctx = "课程";
    let id = required_string(course, ctx, "xspjid")?;
    let title = required_string(course, ctx, "kcmc")?;
    let teacher = required_string(course, ctx, "jgxm")?;
    let rows = targets.get("list").and_then(Value::as_array)
        .ok_or_else(|| NormalizeError("评价维度: 缺少已确认的 list 数组".into()))?;
    let mut dimensions = Vec::with_capacity(rows.len());
    for (index, row) in rows.iter().enumerate() {
        let dctx = format!("评价维度第 {} 项", index + 1);
        let did = required_string(row, &dctx, "zbid")?;
        let label = required_string(row, &dctx, "zbmc")?;
        let evaltype = row.get("evaltype").and_then(Value::as_i64)
            .ok_or_else(|| missing(&dctx, "evaltype(integer)"))?;
        // The page validates requiredness with `sfbt === 1`; null and 0 therefore
        // mean optional in the captured response, while only 1 is required.
        let required = dimension_required(row, &dctx)?;
        let choices = if evaltype == 1 { parse_choices(row, &dctx)? } else { Vec::new() };
        dimensions.push(json!({
            "id": did,
            "title": label,
            "required": required,
            "choices": choices,
            "current": { "choice": row.get("dfdj").cloned().unwrap_or(Value::Null), "text": row.get("result").cloned().unwrap_or(Value::Null) },
            "source": row,
        }));
    }
    let submitted = match course.get("issubmit") {
        Some(Value::String(status)) if status == "0" => true,
        Some(Value::String(status)) if status == "1" => false,
        _ => return Err(missing(ctx, "issubmit status")),
    };
    let mut normalized = json!({"id": id, "title": title, "teacher": teacher, "dimensions": dimensions, "submitted": submitted});
    for field in ["serial", "endDate", "totalScore"] {
        let display_value = |key| course.get(key).filter(|value| value.is_string() || value.is_number());
        if let Some(value) = display_value(field).or_else(|| match field {
            "totalScore" => display_value("zpf"),
            _ => None,
        }) {
            normalized[field] = value.clone();
        }
    }
    Ok(normalized)
}

/// Normalize course rows and a per-course target-tree map into the plugin's `{courses:[..]}`
/// result. `targets_by_course` keys are upstream `xspjid` values.
pub fn normalize_courses(courses: &EvaluationReadData, targets_by_course: &BTreeMap<String, Value>) -> Result<Value, NormalizeError> {
    let rows = data_array(courses, "课程").or_else(|_| {
        courses.0.get("items").and_then(Value::as_array)
            .ok_or_else(|| NormalizeError("课程: 返回值既不是数组也没有已确认的 items 数组".into()))
    })?;
    let mut normalized = Vec::with_capacity(rows.len());
    for row in rows {
        let id = required_string(row, "课程", "xspjid")?;
        let targets = targets_by_course.get(id)
            .ok_or_else(|| NormalizeError("评价维度: 缺少该课程对应的已读取目标树".into()))?;
        normalized.push(normalize_course(row, targets)?);
    }
    Ok(json!({"courses": normalized}))
}

/// Typed draft accepted from the plugin: `{ "dimensions": { dimension_id: choice_code } }`.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct EvaluationDraft {
    pub dimensions: BTreeMap<String, Value>,
}

/// Build the task-finalization DTO. The captured page explicitly maps each task row to
/// `xnxqid`, `id = xspjid`, and `issubmit = "0"`; Rust's final submit wrapper then emits
/// the page-observed final marker. Task identifiers are matched to prevent cross-task rows.
pub fn build_submit_payload(task_id: &str, course_rows: &[Value]) -> Result<EvaluationSubmitPayload, NormalizeError> {
    if task_id.trim().is_empty() { return Err(missing("任務提交", "taskid")); }
    if course_rows.is_empty() { return Err(NormalizeError("任务提交: 课程列表为空".into())); }
    let mut pjsjxs = Vec::with_capacity(course_rows.len());
    for (index, row) in course_rows.iter().enumerate() {
        let ctx = format!("任务提交课程第 {} 项", index + 1);
        let row_task = required_string(row, &ctx, "taskid")?;
        if row_task != task_id { return Err(NormalizeError(format!("{ctx}: taskid 与所选任务不匹配"))); }
        let _ = required_string(row, &ctx, "xnxqid")?;
        let _ = required_string(row, &ctx, "xspjid")?;
        pjsjxs.push(EvaluationSubmitRow(row.clone()));
    }
    Ok(EvaluationSubmitPayload { ismydtz: 1, pjsjxs })
}

// The school treats null/missing/empty zbdffs as the normal score sum. We
// still reject explicit modes other than the sampled ordinary scoring mode.
fn validate_total_rules(targets: &Value) -> Result<(), StageIssue> {
    match targets.get("zbdffs") {
        None | Some(Value::Null) => {},
        Some(Value::String(mode)) if matches!(mode.as_str(), "" | "1") => {},
        _ => return Err(StageIssue::RulesMode),
    }
    match targets.get("dlzbavg") {
        None | Some(Value::Null) => Ok(()),
        Some(Value::String(mode)) if matches!(mode.as_str(), "" | "0") => Ok(()),
        Some(Value::Number(n)) if n.as_i64() == Some(0) => Ok(()),
        _ => Err(StageIssue::RulesAverage),
    }
}

fn zero_or_unset_flag(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => true,
        Some(Value::Number(n)) => n.as_i64() == Some(0),
        Some(Value::String(s)) => s == "0",
        _ => false,
    }
}

// The captured page computes a single-choice score as weight / 100 * fz;
// djfz is not that weight (the highest option in the sample had djfz == 0).
fn draft_choice_score(tree: &Value, label: &str) -> Result<f64, StageIssue> {
    if tree.get("isgrading").and_then(Value::as_i64) != Some(1)
        || !zero_or_unset_flag(tree.get("sfdx"))
        || !zero_or_unset_flag(tree.get("sfkyd"))
        || !(zero_or_unset_flag(tree.get("dxdxzb")) || tree.get("dxdxzb").and_then(Value::as_i64) == Some(2)) {
        return Err(StageIssue::RulesChoiceScore);
    }
    let levels = choice_levels(tree, "暂存评分规则").map_err(|_| StageIssue::RulesDimensions)?;
    let mut entries = levels.iter().filter(|choice| choice.get("level").and_then(Value::as_str) == Some(label));
    let choice = entries.next().filter(|_| entries.next().is_none())
        .ok_or(StageIssue::PayloadAnswer)?;
    let number = |value: Option<&Value>, max: f64| value.and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok()))
        .filter(|n| n.is_finite() && *n >= 0.0 && *n <= max);
    let weight = number(choice.get("weight"), 100.0).ok_or(StageIssue::RulesWeight)?;
    let points = number(tree.get("fz"), 100_000.0).ok_or(StageIssue::RulesPoints)?;
    Ok(weight / 100.0 * points)
}

/// Build the page-shaped `saveJdp` payload from the verified course detail row and
/// target-tree rows. The page's table initialization derives each source result row
/// from a tree row; only fields present in these inputs are copied into the fixed DTO.
pub fn build_course_payload_from_page_rows(
    detail_response: &Value,
    targets: &Value,
    draft: &EvaluationDraft,
) -> Result<EvaluationCoursePayload, StageIssue> {
    let detail_rows = response_items(detail_response, "课程详情").map_err(|_| StageIssue::PayloadDetail)?;
    if detail_rows.len() != 1 { return Err(StageIssue::PayloadDetail); }
    let detail = &detail_rows[0];
    let course_eval_id = required_string(detail, "课程详情", "xspjid").map_err(|_| StageIssue::PayloadDetail)?;
    let task_id = required_string(detail, "课程详情", "taskid").map_err(|_| StageIssue::PayloadDetail)?;
    if detail.get("issubmit").and_then(Value::as_str) != Some("1") {
        return Err(StageIssue::PayloadDetail);
    }
    let tree_rows = targets.get("list").and_then(Value::as_array)
        .ok_or(StageIssue::RulesDimensions)?;
    if tree_rows.is_empty() { return Err(StageIssue::RulesDimensions); }

    validate_total_rules(targets)?;
    // An untouched course must not be sent just because it was checked in the list.
    if !draft.dimensions.values().any(|value| !matches!(value, Value::String(text) if text.trim().is_empty())) {
        return Err(StageIssue::PayloadEmpty);
    }
    let mut result_list = Vec::with_capacity(tree_rows.len());
    let mut total_score = 0.0;
    let mut seen = BTreeMap::<String, ()>::new();
    for (index, tree) in tree_rows.iter().enumerate() {
        let ctx = format!("课程暂存维度第 {} 项", index + 1);
        let zbid = required_string(tree, &ctx, "zbid").map_err(|_| StageIssue::RulesDimensions)?;
        if seen.insert(zbid.to_owned(), ()).is_some() { return Err(StageIssue::RulesDimensions); }
        let evaltype = tree.get("evaltype").and_then(Value::as_i64).ok_or(StageIssue::RulesDimensions)?;
        let required = dimension_required(tree, &ctx).map_err(|_| StageIssue::RulesFlag)?;
        let selected = draft.dimensions.get(zbid).filter(|value| !matches!(value, Value::String(text) if text.trim().is_empty()));
        let selected_text = selected.and_then(Value::as_str).filter(|s| !s.is_empty());
        if (selected.is_some() && selected_text.is_none()) || !matches!(evaltype, 1 | 2) {
            return Err(StageIssue::PayloadAnswer);
        }
        let existing_rating = tree.get("dfdj").and_then(Value::as_str).filter(|s| !s.is_empty());
        let existing_text = match tree.get("result") {
            None | Some(Value::Null) => None,
            Some(Value::String(text)) if !text.contains('\0') && text.len() <= 16 * 1024 => {
                Some(text.as_str()).filter(|s| !s.is_empty())
            }
            _ => return Err(StageIssue::RulesSavedAnswer),
        };
        // saveJdp maps dfdj and result independently. Preserve the school's existing
        // text verbatim even when the user changes the rating on the same row.
        let rating = if evaltype == 1 { selected_text.or(existing_rating) } else { None };
        let subject = if evaltype == 2 { selected_text.or(existing_text) } else { existing_text };
        if required && (if evaltype == 1 { rating.is_none() } else { subject.is_none() }) {
            return Err(StageIssue::PayloadAnswer);
        }
        if rating.is_none() && subject.is_none() { continue; }
        if !zero_or_unset_flag(tree.get("kqyzzb")) {
            return Err(StageIssue::RulesWeighted);
        }
        let rating_value = if evaltype == 1 { rating.unwrap_or("") } else { "" };
        let score = match (evaltype, rating_value) {
            // The platform computes the numeric score from the current selection,
            // not from a possibly null or stale course-level score.
            (1, label) if !label.is_empty() => Some(draft_choice_score(tree, label)?),
            // A previously saved, optional text-only row carries no rating score.
            (1, _) if subject.is_some() => None,
            (2, _) if selected.is_none() => None,
            _ => return Err(StageIssue::PayloadAnswer),
        };
        total_score += score.unwrap_or(0.0);
        let mut row = Map::<String, Value>::new();
        row.insert("id".into(), tree.get("resultid").filter(|v| v.is_string()).cloned().unwrap_or_else(|| json!("")));
        row.insert("taskid".into(), json!(course_eval_id));
        row.insert("rwid".into(), json!(task_id));
        row.insert("zbid".into(), json!(zbid));
        row.insert("dfdj".into(), json!(rating_value));
        row.insert("subjectContent".into(), json!(subject.unwrap_or("")));
        row.insert("evaltype".into(), json!(evaltype));
        row.insert("zblx".into(), tree.get("zblx").filter(|v| !v.is_null()).cloned().unwrap_or_else(|| json!("")));
        row.insert("mlid".into(), tree.get("ts1id").or_else(|| tree.get("mlid")).filter(|value| !value.is_null()).cloned().unwrap_or_else(|| json!("")));
        row.insert("mlmc".into(), tree.get("systemname1").or_else(|| tree.get("mlmc")).filter(|value| !value.is_null()).cloned().unwrap_or_else(|| json!("")));
        row.insert("score".into(), json!(score));
        for field in ["xnxqid", "kkdwid", "dwid", "libid", "pjsjid", "cpztcode", "issubmit"] {
            let value = detail.get(field).or_else(|| tree.get(field)).ok_or(StageIssue::PayloadFields)?;
            row.insert(field.into(), if field == "issubmit" { numeric_flag(value, &ctx, field).map_err(|_| StageIssue::PayloadFields)? } else { value.clone() });
        }
        for field in ["isgrading", "yzbdid", "cyfz", "cydj", "kqyzzb", "sfdx", "sfkyd", "dbfs"] {
            let value = tree.get(field).or_else(|| detail.get(field)).cloned().unwrap_or(Value::Null);
            row.insert(field.into(), value);
        }
        let parsed: EvaluationResultItem = serde_json::from_value(Value::Object(row))
            .map_err(|_| StageIssue::PayloadFields)?;
        if parsed.taskid != json!(course_eval_id) { return Err(StageIssue::PayloadFields); }
        result_list.push(parsed);
    }
    if result_list.is_empty() { return Err(StageIssue::PayloadEmpty); }
    if draft.dimensions.keys().any(|id| !tree_rows.iter().any(|row| row.get("zbid").and_then(Value::as_str)==Some(id))) { return Err(StageIssue::PayloadAnswer); }

    let mut task_obj = Map::<String, Value>::new();
    task_obj.insert("id".into(), json!(course_eval_id));
    task_obj.insert("zpf".into(), json!(total_score));
    // `1` is the observed unstarted course state, not a SAVE payload value.
    // Preserve existing draft states; use the page's incomplete-draft flag for a new draft.
    let save_flag = match detail.get("issave").and_then(Value::as_str) {
        Some("0") => "0",
        Some("1" | "2") => "2",
        _ => return Err(StageIssue::PayloadDetail),
    };
    task_obj.insert("issave".into(), json!(save_flag));
    for field in ["issubmit", "libid", "dfyy", "pjsc"] {
        let value = detail.get(field).or_else(|| targets.get("task").and_then(|task| task.get(field)))
            .ok_or(StageIssue::PayloadFields)?;
        task_obj.insert(field.into(), match field { "issubmit" => numeric_flag(value, "课程暂存 task", field).map_err(|_| StageIssue::PayloadFields)?, "dfyy" if value.is_null() => json!(""), "pjsc" if value.is_null() => json!(0), _ => value.clone() });
    }
    let task: EvaluationTaskPayload = serde_json::from_value(Value::Object(task_obj))
        .map_err(|_| StageIssue::PayloadFields)?;
    if result_list.iter().any(|row| row.taskid != task.id) { return Err(StageIssue::PayloadFields); }
    Ok(EvaluationCoursePayload { resultList: result_list, task })
}

fn numeric_flag(value: &Value, context: &str, field: &str) -> Result<Value, NormalizeError> {
    let parsed = value.as_i64().or_else(|| value.as_str().and_then(|text| text.parse::<i64>().ok()))
        .filter(|value| matches!(value, 0 | 1))
        .ok_or_else(|| missing(context, &format!("{field}(0/1 integer)")))?;
    Ok(json!(parsed))
}

fn response_items(value: &Value, context: &str) -> Result<Vec<Value>, NormalizeError> {
    let items = value.get("items").and_then(Value::as_array)
        .ok_or_else(|| NormalizeError(format!("{context}: 返回值缺少已确认的 items 数组")))?;
    Ok(items.clone())
}
#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_course() -> Value {
        json!({"taskid":"task-x","xnxqid":"term-x","xspjid":"course-x","kcmc":"合成课程","jgxm":"合成教师","taskname":"合成任务","issubmit":"1"})
    }

    fn synthetic_targets() -> Value {
        json!({"list":[{"zbid":"dimension-x","zbmc":"合成维度","sfbt":1,"evaltype":1,
            "leveljson":"[{\"level\":\"选项甲\",\"djfz\":7,\"weight\":80}]"}]})
    }

    #[test]
    fn normalizes_tasks_and_courses_with_synthetic_fields() {
        let task_data = EvaluationReadData(json!({"rowCount":1,"items":[{"taskid":"task-x","taskname":"测试任务","pjfs":"4"}]}));
        let tasks = normalize_tasks(&task_data, "2030-2031-1").unwrap();
        assert_eq!(tasks["tasks"][0]["id"], "task-x");
        assert_eq!(tasks["tasks"][0]["term"], "2030-2031-1");
        let mut trees = BTreeMap::new(); trees.insert("course-x".into(), synthetic_targets());
        let courses = normalize_courses(&EvaluationReadData(json!([synthetic_course()])), &trees).unwrap();
        assert_eq!(courses["courses"][0]["dimensions"][0]["choices"][0]["label"], "选项甲");
        assert_eq!(courses["courses"][0]["dimensions"][0]["choices"][0]["weight"], 80);
    }

    #[test]
    fn overview_normalizes_submitted_state_and_optional_display_metadata() {
        let mut course = synthetic_course();
        course["issubmit"] = json!("0");
        course["serial"] = json!(3);
        course["endDate"] = json!("2030-12-31");
        course["totalScore"] = json!(98);
        let normalized = normalize_course(&course, &synthetic_targets()).unwrap();
        assert_eq!(normalized["submitted"], json!(true));
        assert_eq!(normalized["serial"], json!(3));
        assert_eq!(normalized["endDate"], json!("2030-12-31"));
        assert_eq!(normalized["totalScore"], json!(98));
        assert_eq!(normalized["dimensions"][0]["current"]["choice"], json!(null));
        course["issubmit"] = json!("1");
        assert_eq!(normalize_course(&course, &synthetic_targets()).unwrap()["submitted"], json!(false));
    }

    #[test]
    fn normalized_tasks_preserve_pjfs_when_the_school_returns_it() {
        let data = EvaluationReadData(json!({"items":[{"taskid":"task-x","taskname":"合成任务","pjfs":"4"}]}));
        assert_eq!(normalize_tasks(&data, "2030-2031-1").unwrap()["tasks"][0]["pjfs"], json!("4"));
    }

    #[test]
    fn refuses_unknown_requiredness_and_missing_display_fields() {
        let mut tree = synthetic_targets(); tree["list"][0]["sfbt"] = Value::Null;
        assert!(!normalize_course(&synthetic_course(), &tree).unwrap()["dimensions"][0]["required"].as_bool().unwrap());
        let mut course = synthetic_course(); course.as_object_mut().unwrap().remove("kcmc");
        assert!(normalize_course(&course, &synthetic_targets()).unwrap_err().0.contains("kcmc"));
    }

    #[test]
    fn constructs_final_submit_only_from_captured_row_fields() {
        let payload = build_submit_payload("task-x", &[synthetic_course()]).unwrap();
        assert_eq!(payload.ismydtz, 1);
        assert_eq!(payload.pjsjxs[0].0["xspjid"], json!("course-x"));
        let mut wrong = synthetic_course(); wrong["taskid"] = json!("another-task");
        assert!(build_submit_payload("task-x", &[wrong]).is_err());
    }

    fn synthetic_page_detail() -> Value {
        json!({"items":[{"taskid":"task-x","xspjid":"course-x","xnxqid":"term-x","zblx":"1",
            "kkdwid":"unit-x","dwid":"dept-x","libid":"lib-x","score":null,
            "pjsjid":"student-course-x","cpztcode":"1","issubmit":"1","zpf":null,
            "issave":"1","dfyy":null,"pjsc":null}]})
    }

    fn synthetic_write_tree() -> Value {
        json!({"zbdffs":"1","dlzbavg":null,"list":[
            {"zbid":"dimension-choice","resultid":null,"result":"","evaltype":1,"fz":20,
             "leveljson":"[{\"level\":\"非常满意\",\"djfz\":0,\"weight\":100},{\"level\":\"一般\",\"djfz\":0,\"weight\":60}]",
             "taskid":"task-x","zblx":"1","rwid":"work-x","kkdwid":"unit-x","dwid":"dept-x",
             "libid":"lib-x","score":null,"mlid":null,"mlmc":"合成指标库","pjsjid":"student-course-x",
             "cpztcode":"1","issubmit":1,"isgrading":1,"yzbdid":null,"cyfz":null,"cydj":null,
             "kqyzzb":null,"sfdx":null,"sfkyd":0,"dbfs":null},
            {"zbid":"dimension-bottom","resultid":null,"result":null,"evaltype":2,"sfkyd":0,"sfdx":1,
             "taskid":"task-x","zblx":"1","rwid":"work-x","kkdwid":"unit-x","dwid":"dept-x",
             "libid":"lib-x","score":null,"mlid":"catalog-x","mlmc":"合成指标库","pjsjid":"student-course-x",
             "cpztcode":"1","issubmit":1,"isgrading":1,"yzbdid":null,"cyfz":null,"cydj":null,
             "kqyzzb":null,"dbfs":null}
        ]})
    }

    #[test]
    fn builds_save_payload_from_detail_items_and_target_dimensions() {
        let draft = EvaluationDraft { dimensions: BTreeMap::from([("dimension-choice".into(), json!("非常满意"))]) };
        let payload = build_course_payload_from_page_rows(&synthetic_page_detail(), &synthetic_write_tree(), &draft).unwrap();
        let json = serde_json::to_value(payload).unwrap();
        assert_eq!(json["resultList"].as_array().unwrap().len(), 1);
        assert_eq!(json["resultList"][0]["id"], "");
        assert_eq!(json["resultList"][0]["issubmit"], 1);
        assert_eq!(json["resultList"][0]["mlid"], "");
        assert_eq!(json["task"]["issubmit"], 1);
        assert_eq!(json["task"]["issave"], "2");
        assert_eq!(json["task"]["pjsc"], 0);
        assert_eq!(json["task"]["zpf"].as_f64(), Some(20.0));
        assert_eq!(json["resultList"][0]["score"].as_f64(), Some(20.0));
        assert_eq!(json["task"]["dfyy"], "");
        assert_eq!(json["resultList"][0]["taskid"], "course-x");
        assert_eq!(json["resultList"][0]["rwid"], "task-x");
        assert_eq!(json["resultList"][0]["dfdj"], "非常满意");
        assert_eq!(json["resultList"][0]["subjectContent"], "");
        assert_eq!(json["task"]["id"], "course-x");
    }

    #[test]
    fn regular_sum_accepts_school_defaults_but_rejects_special_modes() {
        let draft = EvaluationDraft { dimensions: BTreeMap::from([("dimension-choice".into(), json!("一般"))]) };
        let detail = synthetic_page_detail();
        let mut tree = synthetic_write_tree();
        for mode in [None, Some(json!(null)), Some(json!("")), Some(json!("1"))] {
            let root = tree.as_object_mut().unwrap();
            if let Some(mode) = mode { root.insert("zbdffs".into(), mode); }
            else { root.remove("zbdffs"); }
            tree["dlzbavg"] = json!(0);
            tree["list"][0]["sfdx"] = json!("0");
            tree["list"][0]["kqyzzb"] = json!("0");
            let payload = build_course_payload_from_page_rows(&detail, &tree, &draft).unwrap();
            assert_eq!(payload.task.zpf.as_f64(), Some(12.0));
        }
        tree["zbdffs"] = json!("2");
        assert_eq!(build_course_payload_from_page_rows(&detail, &tree, &draft), Err(StageIssue::RulesMode));
        tree["zbdffs"] = json!("1");
        tree["dlzbavg"] = json!("1");
        assert_eq!(build_course_payload_from_page_rows(&detail, &tree, &draft), Err(StageIssue::RulesAverage));
    }

    #[test]
    fn choice_with_saved_text_keeps_text_and_changes_only_the_rating() {
        let detail = synthetic_page_detail();
        let mut tree = synthetic_write_tree();
        let row = &mut tree["list"][0];
        row["resultid"] = json!("saved-fixture");
        row["dfdj"] = json!("非常满意");
        row["result"] = json!(" 合成已有文本\n第二行 ");
        let draft = EvaluationDraft { dimensions: BTreeMap::from([("dimension-choice".into(), json!("一般"))]) };
        let write = build_course_payload_from_page_rows(&detail, &tree, &draft).unwrap();
        let answer = &write.resultList[0];
        assert_eq!(answer.id, json!("saved-fixture"));
        assert_eq!(answer.dfdj, json!("一般"));
        assert_eq!(answer.subjectContent, json!(" 合成已有文本\n第二行 "));
        assert_eq!(answer.score.as_f64(), Some(12.0));
        assert_eq!(write.task.zpf.as_f64(), Some(12.0));
        assert_eq!(write.task.issubmit, json!(1));
        super::super::evaluation::validate_course_payload(&write).unwrap();
    }

    #[test]
    fn existing_text_only_row_is_preserved_without_fabricating_a_rating() {
        let detail = synthetic_page_detail();
        let mut tree = synthetic_write_tree();
        let mut saved = tree["list"][0].clone();
        saved["zbid"] = json!("text-only");
        saved["resultid"] = json!("saved-fixture");
        saved["result"] = json!("合成已有文本");
        tree["list"].as_array_mut().unwrap().push(saved);
        let draft = EvaluationDraft { dimensions: BTreeMap::from([("dimension-choice".into(), json!("一般"))]) };
        let write = build_course_payload_from_page_rows(&detail, &tree, &draft).unwrap();
        assert_eq!(write.resultList[1].dfdj, json!(""));
        assert_eq!(write.resultList[1].subjectContent, json!("合成已有文本"));
        assert_eq!(write.resultList[1].score, Value::Null);
        assert_eq!(write.task.zpf.as_f64(), Some(12.0));
        tree["list"][2]["sfbt"] = json!(1);
        assert_eq!(build_course_payload_from_page_rows(&detail, &tree, &draft), Err(StageIssue::PayloadAnswer));
    }

    #[test]
    fn unsupported_or_malformed_scoring_data_keeps_distinct_diagnostic_codes() {
        let draft = EvaluationDraft { dimensions: BTreeMap::from([("dimension-choice".into(), json!("一般"))]) };
        let detail = synthetic_page_detail();
        for (key, value, expected) in [
            ("leveljson", json!("not a rule"), StageIssue::RulesDimensions),
            ("sfbt", json!("invalid"), StageIssue::RulesFlag),
            ("kqyzzb", json!(1), StageIssue::RulesWeighted),
            ("dxdxzb", json!(1), StageIssue::RulesChoiceScore),
            ("fz", json!(null), StageIssue::RulesPoints),
            ("result", json!({"unexpected":"fixture text"}), StageIssue::RulesSavedAnswer),
            ("leveljson", json!([{"level":"一般","weight":null}]), StageIssue::RulesWeight),
        ] {
            let mut tree = synthetic_write_tree();
            tree["list"][0][key] = value;
            assert_eq!(build_course_payload_from_page_rows(&detail, &tree, &draft), Err(expected), "{key}");
        }
    }

    #[test]
    fn changes_score_with_choice_and_rejects_unknown_scoring_rules() {
        let draft = EvaluationDraft { dimensions: BTreeMap::from([("dimension-choice".into(), json!("一般"))]) };
        let detail = synthetic_page_detail();
        let mut tree = synthetic_write_tree();
        let write = build_course_payload_from_page_rows(&detail, &tree, &draft).unwrap();
        assert_eq!(write.resultList[0].score.as_f64(), Some(12.0));
        assert_eq!(write.task.zpf.as_f64(), Some(12.0));
        tree["dlzbavg"] = json!("1");
        assert!(build_course_payload_from_page_rows(&detail, &tree, &draft).is_err());
        tree = synthetic_write_tree();
        tree["list"][0]["kqyzzb"] = json!(1);
        assert!(build_course_payload_from_page_rows(&detail, &tree, &draft).is_err());
    }

    #[test]
    fn staging_replays_the_sample_shape_with_synthetic_course_and_options() {
        let detail = synthetic_page_detail();
        let mut tree = synthetic_write_tree();
        let example = tree["list"][0].clone();
        let optional_comment = tree["list"][1].clone();
        let mut items = Vec::new();
        let mut dimensions = BTreeMap::new();
        for i in 0..11 {
            let id = format!("fixture-{i}");
            let mut row = example.clone();
            row["zbid"] = json!(id);
            row["fz"] = json!(if i < 10 { 10 } else { 0 });
            row["sfbt"] = json!(null);
            if i == 10 {
                row["leveljson"] = json!([{"level":"愿意","weight":0,"djfz":0}]);
            } else {
                dimensions.insert(id, json!(if i == 0 { "一般" } else { "非常满意" }));
            }
            items.push(row);
        }
        dimensions.insert("dimension-bottom".into(), json!("  "));
        items.push(optional_comment);
        tree["list"] = json!(items);
        let payload = build_course_payload_from_page_rows(&detail, &tree, &EvaluationDraft { dimensions }).unwrap();
        assert_eq!(payload.resultList.len(), 10);
        assert_eq!(payload.resultList[0].score.as_f64(), Some(6.0));
        assert_eq!(payload.task.zpf.as_f64(), Some(96.0));
        assert_eq!(payload.task.issubmit, json!(1));
        assert!(super::super::evaluation::validate_course_payload(&payload).is_ok());
    }

    #[test]
    fn stage_failures_expose_only_stable_subcategories() {
        let detail = synthetic_page_detail();
        let tree = synthetic_write_tree();
        let build = |d: &Value, t: &Value, entries| build_course_payload_from_page_rows(d, t, &EvaluationDraft { dimensions: entries });
        let valid = || BTreeMap::from([("dimension-choice".into(), json!("非常满意"))]);
        assert_eq!(build(&detail, &tree, BTreeMap::new()), Err(StageIssue::PayloadEmpty));
        assert_eq!(build(&detail, &tree, BTreeMap::from([("dimension-choice".into(), json!("not-a-choice"))])), Err(StageIssue::PayloadAnswer));
        let mut bad = tree.clone(); bad["zbdffs"] = json!("unsupported");
        assert_eq!(build(&detail, &bad, valid()), Err(StageIssue::RulesMode));
        let mut completed = detail.clone(); completed["items"][0]["issubmit"] = json!("0");
        assert_eq!(build(&completed, &tree, valid()), Err(StageIssue::PayloadDetail));
        let mut missing = detail.clone(); missing["items"][0].as_object_mut().unwrap().remove("pjsc");
        assert_eq!(build(&missing, &tree, valid()), Err(StageIssue::PayloadFields));
    }

    #[test]
    fn rejects_course_response_without_items_and_draft_with_unknown_dimension() {
        let draft = EvaluationDraft { dimensions: BTreeMap::from([("dimension-choice".into(), json!("非常满意"))]) };
        assert!(build_course_payload_from_page_rows(&json!([]), &synthetic_write_tree(), &draft).is_err());
        let mut completed = synthetic_page_detail();
        completed["items"][0]["issubmit"] = json!("0");
        assert!(build_course_payload_from_page_rows(&completed, &synthetic_write_tree(), &draft).is_err());
        let bad = EvaluationDraft { dimensions: BTreeMap::from([("unknown".into(), json!("非常满意"))]) };
        assert!(build_course_payload_from_page_rows(&synthetic_page_detail(), &synthetic_write_tree(), &bad).is_err());
    }
}

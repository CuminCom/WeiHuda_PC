//! Pure normalization helpers for the evaluation host.
//!
//! This module intentionally does not perform I/O or infer missing school fields. The
//! canonical read shape matches `plugins/evaluation/src/lib.rs`. Write payload creation is
//! limited to mappings directly evidenced by the captured page code and typed DTOs.

use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

use super::evaluation::{
    EvaluationCoursePayload, EvaluationReadData, EvaluationResultItem, EvaluationSubmitPayload,
    EvaluationSubmitRow, EvaluationTaskPayload,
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
        Ok(json!({
            "id": required_string(row, &ctx, "taskid")?,
            "term": term,
            "title": required_string(row, &ctx, "taskname")?,
        }))
    }).collect::<Result<Vec<_>, NormalizeError>>()?;
    Ok(json!({"tasks": tasks}))
}

fn parse_choices(row: &Value, context: &str) -> Result<Vec<Value>, NormalizeError> {
    let raw = row.get("leveljson").ok_or_else(|| missing(context, "leveljson"))?;
    let levels = match raw {
        Value::String(text) => serde_json::from_str::<Value>(text)
            .map_err(|_| NormalizeError(format!("{context}: leveljson 不是有效 JSON")))?,
        Value::Array(_) => raw.clone(),
        _ => return Err(missing(context, "leveljson(JSON 字符串或数组)")),
    };
    let levels = levels.as_array().ok_or_else(|| NormalizeError(format!("{context}: leveljson 解码后不是数组")))?;
    levels.iter().enumerate().map(|(index, choice)| {
        let cctx = format!("{context} 的第 {} 个选项", index + 1);
        let label = required_string(choice, &cctx, "level")?;
        // djfz is captured as the platform score weight. Keep it as the opaque canonical
        // value; do not calculate or reinterpret it.
        let code = choice.get("djfz").or_else(|| choice.get("weight"))
            .ok_or_else(|| missing(&cctx, "djfz"))?;
        let _ = scalar(code, &cctx, "djfz")?;
        Ok(json!({"code": label, "label": label}))
    }).collect()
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
        let required = match row.get("sfbt") {
            None | Some(Value::Null) => false,
            Some(Value::Bool(v)) => *v,
            Some(Value::Number(n)) if n.as_i64() == Some(0) => false,
            Some(Value::Number(n)) if n.as_i64() == Some(1) => true,
            _ => return Err(missing(&dctx, "sfbt(0/1 requiredness)")),
        };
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
    Ok(json!({"id": id, "title": title, "teacher": teacher, "dimensions": dimensions}))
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

/// Build the page-shaped `saveJdp` payload from the verified course detail row and
/// target-tree rows. The page's table initialization derives each source result row
/// from a tree row; only fields present in these inputs are copied into the fixed DTO.
pub fn build_course_payload_from_page_rows(
    detail_response: &Value,
    targets: &Value,
    draft: &EvaluationDraft,
) -> Result<EvaluationCoursePayload, NormalizeError> {
    let detail_rows = response_items(detail_response, "课程详情")?;
    if detail_rows.len() != 1 { return Err(NormalizeError("课程详情: 需要且只能有一条详情记录".into())); }
    let detail = &detail_rows[0];
    let course_eval_id = required_string(detail, "课程详情", "xspjid")?;
    let task_id = required_string(detail, "课程详情", "taskid")?;
    let tree_rows = targets.get("list").and_then(Value::as_array)
        .ok_or_else(|| NormalizeError("评价维度: 缺少已确认的 list 数组".into()))?;
    if tree_rows.is_empty() { return Err(NormalizeError("评价维度: list 为空".into())); }

    let mut result_list = Vec::with_capacity(tree_rows.len());
    let mut seen = BTreeMap::<String, ()>::new();
    for (index, tree) in tree_rows.iter().enumerate() {
        let ctx = format!("课程暂存维度第 {} 项", index + 1);
        let zbid = required_string(tree, &ctx, "zbid")?;
        let evaltype = tree.get("evaltype").and_then(Value::as_i64).ok_or_else(|| missing(&ctx, "evaltype(integer)"))?;
        let required = matches!(tree.get("sfbt"), Some(Value::Number(n)) if n.as_i64()==Some(1));
        let selected = draft.dimensions.get(zbid);
        let selected_text = selected.and_then(Value::as_str).filter(|s| !s.is_empty());
        let existing_rating = tree.get("dfdj").and_then(Value::as_str).filter(|s| !s.is_empty());
        let existing_text = tree.get("result").and_then(Value::as_str).filter(|s| !s.is_empty());
        let rating = if evaltype == 1 { selected_text.or(existing_rating) } else { existing_rating };
        let subject = if evaltype == 2 { selected_text.or(existing_text) } else { existing_text };
        if required && rating.is_none() && subject.is_none() { return Err(NormalizeError(format!("{ctx}: 草稿缺少必填内容"))); }
        if rating.is_none() && subject.is_none() { continue; }
        let rating_value = if evaltype == 1 { rating.unwrap_or("").to_owned() } else { String::new() };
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
        for field in ["xnxqid", "kkdwid", "dwid", "libid", "score", "pjsjid", "cpztcode", "issubmit"] {
            let value = detail.get(field).or_else(|| tree.get(field)).ok_or_else(|| missing(&ctx, field))?;
            row.insert(field.into(), if field == "issubmit" { numeric_flag(value, &ctx, field)? } else { value.clone() });
        }
        for field in ["isgrading", "yzbdid", "cyfz", "cydj", "kqyzzb", "sfdx", "sfkyd", "dbfs"] {
            let value = tree.get(field).or_else(|| detail.get(field)).cloned().unwrap_or(Value::Null);
            row.insert(field.into(), value);
        }
        let parsed: EvaluationResultItem = serde_json::from_value(Value::Object(row))
            .map_err(|_| NormalizeError(format!("{ctx}: 原始字段无法匹配严格 EvaluationResultItem DTO")))?;
        if parsed.taskid != json!(course_eval_id) { return Err(NormalizeError(format!("{ctx}: 评价行 taskid 与课程评价 ID 不匹配"))); }
        if seen.insert(zbid.to_owned(), ()).is_some() { return Err(NormalizeError(format!("{ctx}: zbid 重复"))); }
        result_list.push(parsed);
    }
    if result_list.is_empty() { return Err(NormalizeError("课程暂存: 没有可提交的评价内容".into())); }
    if draft.dimensions.keys().any(|id| !tree_rows.iter().any(|row| row.get("zbid").and_then(Value::as_str)==Some(id))) { return Err(NormalizeError("课程暂存: 草稿含当前原始维度集合中不存在的维度".into())); }

    let mut task_obj = Map::<String, Value>::new();
    task_obj.insert("id".into(), json!(course_eval_id));
    for field in ["zpf", "issave", "issubmit", "libid", "dfyy", "pjsc"] {
        let value = detail.get(field).or_else(|| targets.get("task").and_then(|task| task.get(field)))
            .ok_or_else(|| missing("课程暂存 task", field))?;
        task_obj.insert(field.into(), match field { "issubmit" => numeric_flag(value, "课程暂存 task", field)?, "dfyy" if value.is_null() => json!(""), _ => value.clone() });
    }
    let task: EvaluationTaskPayload = serde_json::from_value(Value::Object(task_obj))
        .map_err(|_| NormalizeError("课程暂存: task 无法匹配严格 EvaluationTaskPayload".into()))?;
    if result_list.iter().any(|row| row.taskid != task.id) { return Err(NormalizeError("课程暂存: task.id 与评价行 taskid 不匹配".into())); }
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
        json!({"taskid":"task-x","xnxqid":"term-x","xspjid":"course-x","kcmc":"合成课程","jgxm":"合成教师","taskname":"合成任务"})
    }

    fn synthetic_targets() -> Value {
        json!({"list":[{"zbid":"dimension-x","zbmc":"合成维度","sfbt":1,"evaltype":1,
            "leveljson":"[{\"level\":\"选项甲\",\"djfz\":7}]"}]})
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
            "kkdwid":"unit-x","dwid":"dept-x","libid":"lib-x","score":0,
            "pjsjid":"student-course-x","cpztcode":"1","issubmit":"0","zpf":0,
            "issave":"0","dfyy":null,"pjsc":0}]})
    }

    fn synthetic_write_tree() -> Value {
        json!({"list":[
            {"zbid":"dimension-choice","resultid":null,"result":"","evaltype":1,
             "taskid":"task-x","zblx":"1","rwid":"work-x","kkdwid":"unit-x","dwid":"dept-x",
             "libid":"lib-x","score":0,"mlid":null,"mlmc":"合成指标库","pjsjid":"student-course-x",
             "cpztcode":"1","issubmit":0,"isgrading":0,"yzbdid":null,"cyfz":null,"cydj":null,
             "kqyzzb":null,"sfdx":null,"sfkyd":1,"dbfs":null},
            {"zbid":"dimension-bottom","resultid":null,"result":null,"evaltype":2,"sfkyd":0,"sfdx":1,
             "taskid":"task-x","zblx":"1","rwid":"work-x","kkdwid":"unit-x","dwid":"dept-x",
             "libid":"lib-x","score":0,"mlid":"catalog-x","mlmc":"合成指标库","pjsjid":"student-course-x",
             "cpztcode":"1","issubmit":0,"isgrading":0,"yzbdid":null,"cyfz":null,"cydj":null,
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
        assert_eq!(json["resultList"][0]["issubmit"], 0);
        assert_eq!(json["resultList"][0]["mlid"], "");
        assert_eq!(json["task"]["issubmit"], 0);
        assert_eq!(json["task"]["dfyy"], "");
        assert_eq!(json["resultList"][0]["taskid"], "course-x");
        assert_eq!(json["resultList"][0]["rwid"], "task-x");
        assert_eq!(json["resultList"][0]["dfdj"], "非常满意");
        assert_eq!(json["resultList"][0]["subjectContent"], "");
        assert_eq!(json["task"]["id"], "course-x");
    }

    #[test]
    fn rejects_course_response_without_items_and_draft_with_unknown_dimension() {
        let draft = EvaluationDraft { dimensions: BTreeMap::from([("dimension-choice".into(), json!("非常满意"))]) };
        assert!(build_course_payload_from_page_rows(&json!([]), &synthetic_write_tree(), &draft).is_err());
        let bad = EvaluationDraft { dimensions: BTreeMap::from([("unknown".into(), json!("非常满意"))]) };
        assert!(build_course_payload_from_page_rows(&synthetic_page_detail(), &synthetic_write_tree(), &bad).is_err());
    }
}

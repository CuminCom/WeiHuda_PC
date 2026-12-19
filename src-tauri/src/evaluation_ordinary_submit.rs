//! Pure offline preparation for ordinary-course finalization.
//!
//! This module deliberately performs no I/O. It only reconciles a staged course payload
//! with freshly fetched course/tree/rule values and returns the exact DTO that may be sent
//! by the caller after its normal confirmation flow.

use serde_json::{Map, Value};
use std::collections::BTreeMap;

use super::evaluation::{EvaluationCoursePayload, EvaluationResultItem};

/// A task is eligible for ordinary-course finalization only when the page's exact pending
/// markers are present. In particular, this does not apply any group-task interpretation.
pub(super) fn ordinary_pending_task(task_state: &Value, task_id: &str) -> bool {
    let Some(object) = task_state.as_object() else { return false };
    object.get("id").and_then(Value::as_str) == Some(task_id)
        && exact_flag(object.get("ismydtz"), "0")
        && exact_flag(object.get("fdpjfs"), "0")
        && exact_flag(object.get("issubmit"), "1")
}

/// Fail before staging in final-submit mode if the known draft lacks answers the
/// finalizer will require. Standalone staging can still save a partial draft.
pub(super) fn check_answer_completeness(staged: &EvaluationCoursePayload, tree: &Value) -> Result<(), &'static str> {
    let rows = tree.get("list").and_then(Value::as_array).ok_or("rules")?;
    for row in rows {
        let id = required_string(row, "zbid")?;
        let answer = staged.resultList.iter().find(|answer| answer.zbid.as_str() == Some(id));
        let complete = match integer_field(row, "evaltype") {
            Some(1) => answer.is_some_and(|v| v.dfdj.as_str().is_some_and(|s| !s.trim().is_empty())),
            Some(2) if required_flag(row.get("sfbt"))? => answer.is_some_and(|v| v.subjectContent.as_str().is_some_and(|s| !s.trim().is_empty())),
            Some(2) => true,
            _ => return Err("rules"),
        };
        if !complete { return Err("answers-incomplete"); }
    }
    Ok(())
}

/// Reconcile an already staged ordinary course with fresh server rows.
///
/// The returned payload preserves every staged answer and saved field except for the fresh
/// per-dimension `resultid`, `issave = "0"`, and numeric `issubmit = 0` markers. No result
/// row is invented and no text is normalized.
pub(super) fn prepare_final(
    staged: &super::evaluation::EvaluationCoursePayload,
    detail: &Value,
    tree: &Value,
    rules: &Value,
    text_filter: &Value,
) -> Result<super::evaluation::EvaluationCoursePayload, &'static str> {
    if staged.resultList.is_empty() || staged.resultList.len() > 256 {
        return Err("staging-record");
    }
    if staged.task.issubmit.as_i64() != Some(1)
        || staged.resultList.iter().any(|row| row.issubmit.as_i64() != Some(1))
    {
        return Err("staging-record");
    }

    let detail = detail.as_object().ok_or("scope")?;
    let tree_rows = tree.get("list").and_then(Value::as_array).ok_or("scope")?;
    if tree_rows.is_empty() || tree_rows.len() > 256 {
        return Err("scope");
    }
    validate_identity(staged, detail)?;
    if !pending_detail(detail) {
        return Err("course-not-pending");
    }
    validate_ordinary_rules(tree, tree_rows)?;
    let score = positive_or_zero_number(Some(&staged.task.zpf)).ok_or("rules")?;
    let duration = validate_course_rules(detail, rules, score, &staged.task.dfyy)?;
    let filter = text_filter_mode(text_filter)?;
    validate_option_scope(rules.get("ispjxx").or_else(|| detail.get("ispjxx")), tree_rows)?;

    let staged_by_id = staged
        .resultList
        .iter()
        .map(|row| row.zbid.as_str().ok_or("staging-record").map(|id| (id, row)))
        .collect::<Result<BTreeMap<_, _>, _>>()?;
    if staged_by_id.len() != staged.resultList.len() {
        return Err("staging-record");
    }

    let mut fresh_by_id = BTreeMap::new();
    for row in tree_rows {
        let id = required_string(row, "zbid")?;
        if fresh_by_id.insert(id.to_owned(), row).is_some() {
            return Err("scope");
        }
    }

    // Every ordinary choice dimension must have a staged answer. Text dimensions are
    // carried only when staged already contains them; an untouched optional text row is
    // not created during finalization.
    let mut choice_scores = Vec::new();
    for (id, fresh) in &fresh_by_id {
        let evaltype = integer_field(fresh, "evaltype").ok_or("rules")?;
        let required = required_flag(fresh.get("sfbt"))?;
        let staged_row = staged_by_id.get(id.as_str()).copied();
        let text = match staged_row {
            Some(row) => nonempty_text(&row.subjectContent)?,
            None => None,
        };
        if evaltype == 1 {
            let rating = match staged_row {
                Some(row) => nonempty_text(&row.dfdj)?,
                None => None,
            };
            if rating.is_none() {
                return Err("answers-incomplete");
            }
            let row = staged_row.unwrap();
            validate_answer_equality(fresh, row)?;
            choice_scores.push(validate_choice(fresh, row)?);
        } else if evaltype == 2 {
            if required && text.is_none() {
                return Err("answers-incomplete");
            }
            if let Some(row) = staged_row {
                validate_answer_equality(fresh, row)?;
            } else if !answer_text(fresh.get("result"))?.is_empty() || !answer_text(fresh.get("dfdj"))?.is_empty() {
                return Err("saved-answers-mismatch");
            }
            if required && let Some(limit) = fresh.get("xzzs").filter(|v| !v.is_null()) {
                let min = positive_or_zero_number(Some(limit)).ok_or("rules")?;
                if (text.unwrap_or("").encode_utf16().count() as f64) < min { return Err("rules"); }
            }
            if text.is_some() {
                match filter {
                    TextFilter::Disabled => {}
                    TextFilter::Enabled | TextFilter::Unknown => return Err("rules"),
                }
            }
        } else {
            return Err("rules");
        }
    }

    if !numbers_match(score, choice_scores.iter().sum()) { return Err("rules"); }
    if let Some(first) = tree_rows.iter().find(|row| integer_field(row, "evaltype") == Some(1)) {
        validate_choice_counts(first, &staged_by_id)?;
    }

    // Staged rows may omit untouched optional text dimensions, but can never contain a row
    // absent from the fresh tree.
    if staged_by_id.keys().any(|id| !fresh_by_id.contains_key(*id)) {
        return Err("staging-record");
    }

    let mut result_list = Vec::with_capacity(staged.resultList.len());
    for old in &staged.resultList {
        let id = old.zbid.as_str().ok_or("staging-record")?;
        let fresh = fresh_by_id.get(id).ok_or("staging-record")?;
        let resultid = required_string(fresh, "resultid").map_err(|_| "saved-result-id")?;
        let mut row = old.clone();
        row.id = Value::String(resultid.to_owned());
        row.issubmit = Value::Number(0.into());
        result_list.push(row);
    }

    let mut output = staged.clone();
    output.resultList = result_list;
    output.task.issave = Value::String("0".into());
    output.task.pjsc = duration;
    output.task.issubmit = Value::Number(0.into());
    Ok(output)
}

fn validate_identity(
    staged: &EvaluationCoursePayload,
    detail: &Map<String, Value>,
) -> Result<(), &'static str> {
    let first = staged.resultList.first().ok_or("staging-record")?;
    let course_id = detail.get("xspjid").and_then(Value::as_str).filter(|text| !text.trim().is_empty()).ok_or("scope")?;
    let task_id = detail.get("taskid").and_then(Value::as_str).filter(|text| !text.trim().is_empty()).ok_or("scope")?;
    if staged.task.id.as_str() != Some(course_id)
        || first.taskid.as_str() != Some(course_id)
    {
        return Err("scope");
    }
    for row in &staged.resultList {
        if row.taskid.as_str() != Some(course_id) || row.rwid.as_str() != Some(task_id) {
            return Err("scope");
        }
        for field in ["xnxqid", "kkdwid", "dwid", "libid", "pjsjid", "cpztcode"] {
            if let (Some(fresh), Some(saved)) = (detail.get(field), field_value(row, field)) {
                if fresh != saved {
                    return Err("scope");
                }
            }
        }
    }
    Ok(())
}

fn required_flag(value: Option<&Value>) -> Result<bool, &'static str> {
    match value {
        None | Some(Value::Null) => Ok(false),
        Some(Value::String(flag)) if flag.is_empty() || flag == "0" => Ok(false),
        Some(Value::String(flag)) if flag == "1" => Ok(true),
        Some(Value::Number(n)) if n.as_i64() == Some(0) => Ok(false),
        Some(Value::Number(n)) if n.as_i64() == Some(1) => Ok(true),
        _ => Err("rules"),
    }
}

fn pending_detail(detail: &Map<String, Value>) -> bool {
    exact_flag(detail.get("issubmit"), "1")
}

fn validate_ordinary_rules(rules: &Value, rows: &[Value]) -> Result<(), &'static str> {
    let root = rules.as_object().ok_or("rules")?;
    // queryKzInfo's ordinary sum mode is absent/null/empty/"1". Other values are
    // explicit alternate modes and are never guessed here.
    if !ordinary_mode(root.get("zbdffs"), &["", "1"]) || !ordinary_mode(root.get("dlzbavg"), &["", "0"]) {
        return Err("rules");
    }
    for row in rows {
        let object = row.as_object().ok_or("rules")?;
        for key in ["kqyzzb", "sfdx", "sfkyd"] {
            if !disabled_flag(object.get(key))? {
                return Err("rules");
            }
        }
        if let Some(value) = object.get("dxdxzb") {
            if !(exact_scalar_or_number(Some(value), "2") || disabled_flag(Some(value))?) {
                return Err("rules");
            }
        }
        if integer_field(row, "evaltype") == Some(1) && !exact_scalar_or_number(object.get("isgrading"), "1") {
            return Err("rules");
        }
    }
    Ok(())
}

fn validate_option_scope(value: Option<&Value>, rows: &[Value]) -> Result<(), &'static str> {
    let Some(value) = value else { return Ok(()) };
    if !enabled_or_disabled(value)? {
        return Err("rules");
    }
    if exact_scalar(value, "1") {
        let applicable = rows.iter().filter(|row| integer_field(row, "evaltype") == Some(1)).count();
        if applicable > 3 {
            return Err("scope");
        }
    }
    Ok(())
}

fn validate_course_rules(detail: &Map<String, Value>, rules: &Value, score: f64, reason: &Value) -> Result<Value, &'static str> {
    if !rules.is_object() || !disabled_flag(rules.get("ismydtz"))? { return Err("rules"); }
    let max_score = positive_or_zero_number(detail.get("score")).ok_or("rules")?;
    if max_score > 0.0 && (score <= 0.0 || score > max_score + 1e-8) { return Err("rules"); }
    if !disabled_flag(rules.get("sfkqdgfkz"))? && max_score > 0.0 {
        let cap = positive_or_zero_number(rules.get("gffs")).ok_or("rules")?;
        if score > cap { return Err("rules"); }
    }
    if !disabled_flag(rules.get("sfkqddfbt"))? {
        let threshold = positive_or_zero_number(rules.get("dffs")).ok_or("rules")?;
        if score < threshold {
            let text = nonempty_text(reason)?.filter(|s| !s.trim().is_empty()).ok_or("rules")?;
            let length = positive_or_zero_number(rules.get("dfzs")).ok_or("rules")?;
            if (text.trim().encode_utf16().count() as f64) < length { return Err("rules"); }
        }
    }
    let time = match detail.get("pjsc") {
        None | Some(Value::Null) => 0.0,
        Some(value) => positive_or_zero_number(Some(value)).filter(|seconds| seconds.fract() == 0.0 && *seconds <= u32::MAX as f64).ok_or("rules")?,
    };
    if !disabled_flag(rules.get("sfkqpjsjkz"))? {
        let min = positive_or_zero_number(rules.get("pjsj")).ok_or("rules")?;
        if time < min { return Err("rules"); }
    }
    Ok(Value::from(time as u32))
}

fn validate_choice_counts(first: &Value, staged: &BTreeMap<&str, &EvaluationResultItem>) -> Result<(), &'static str> {
    for level in choice_levels(first)? {
        let Some(operator) = level.get("fsgz").filter(|v| !v.is_null()) else { continue };
        let operator = operator.as_str().ok_or("rules")?;
        if operator.is_empty() { continue; }
        let label = required_string(&level, "level").map_err(|_| "rules")?;
        let count = staged.values().filter(|row| row.dfdj.as_str() == Some(label)).count() as f64;
        let limit = positive_or_zero_number(level.get("fs")).ok_or("rules")?;
        let allowed = match operator { ">=" => count >= limit, ">" => count > limit, "=" => count == limit,
            "<=" => count <= limit, "<" => count < limit, _ => false };
        if !allowed { return Err("rules"); }
    }
    Ok(())
}

fn numbers_match(a: f64, b: f64) -> bool { (a - b).abs() <= 1e-8 }

fn validate_choice(fresh: &Value, staged: &EvaluationResultItem) -> Result<f64, &'static str> {
    let label = nonempty_text(&staged.dfdj)?.ok_or("staging-record")?;
    let levels = choice_levels(fresh)?;
    let mut matches = levels.iter().filter(|choice| choice.get("level").and_then(Value::as_str) == Some(label));
    let choice = matches.next().ok_or("rules")?;
    if matches.next().is_some() {
        return Err("rules");
    }
    let weight = positive_or_zero_number(choice.get("weight")).ok_or("rules")?;
    let points = positive_or_zero_number(fresh.get("fz")).ok_or("rules")?;
    let computed = weight / 100.0 * points;
    let saved = positive_or_zero_number(Some(&staged.score)).ok_or("rules")?;
    if weight > 100.0 || !numbers_match(computed, saved) { return Err("rules"); }
    Ok(computed)
}

fn validate_answer_equality(fresh: &Value, staged: &EvaluationResultItem) -> Result<(), &'static str> {
    if answer_text(fresh.get("dfdj"))? != answer_text(Some(&staged.dfdj))?
        || answer_text(fresh.get("result"))? != answer_text(Some(&staged.subjectContent))?
    {
        return Err("saved-answers-mismatch");
    }
    if let Some(fresh_score) = fresh.get("score") {
        if !same_score(fresh_score, &staged.score)? {
            return Err("saved-score-mismatch");
        }
    }
    Ok(())
}

fn answer_text(value: Option<&Value>) -> Result<&str, &'static str> {
    match value {
        None | Some(Value::Null) => Ok(""),
        Some(Value::String(text)) if !text.contains('\0') && text.len() <= 16 * 1024 => Ok(text),
        _ => Err("saved-answer-shape"),
    }
}

fn same_score(fresh: &Value, staged: &Value) -> Result<bool, &'static str> {
    match (fresh, staged) {
        (Value::Null, Value::Null) => Ok(true),
        (Value::Null, Value::Number(n)) if n.as_f64() == Some(0.0) => Ok(true),
        _ if let (Some(a), Some(b)) = (positive_or_zero_number(Some(fresh)), positive_or_zero_number(Some(staged))) => Ok(numbers_match(a, b)),
        _ => Err("rules"),
    }
}

fn choice_levels(row: &Value) -> Result<Vec<Value>, &'static str> {
    let raw = row.get("leveljson").ok_or("rules")?;
    let decoded = match raw {
        Value::String(text) => serde_json::from_str::<Value>(text).map_err(|_| "rules")?,
        Value::Array(_) => raw.clone(),
        _ => return Err("rules"),
    };
    decoded.as_array().cloned().ok_or("rules")
}

#[derive(Clone, Copy)]
enum TextFilter { Disabled, Enabled, Unknown }

fn text_filter_mode(value: &Value) -> Result<TextFilter, &'static str> {
    if value.is_null() { return Ok(TextFilter::Unknown); }

    Ok(match value.get("sfkq").and_then(Value::as_str) {
        Some("0") => TextFilter::Disabled,
        Some("1") => TextFilter::Enabled,
        _ => TextFilter::Unknown,
    })
}

fn required_string<'a>(value: &'a Value, field: &str) -> Result<&'a str, &'static str> {
    value.get(field).and_then(Value::as_str).filter(|text| !text.trim().is_empty()).ok_or("staging-record")
}

fn nonempty_text(value: &Value) -> Result<Option<&str>, &'static str> {
    match value {
        Value::String(text) if !text.contains('\0') && text.len() <= 16 * 1024 => Ok((!text.is_empty()).then_some(text.as_str())),
        Value::Null => Ok(None),
        _ => Err("saved-answer-shape"),
    }
}

fn field_value<'a>(row: &'a EvaluationResultItem, field: &str) -> Option<&'a Value> {
    match field {
        "xnxqid" => Some(&row.xnxqid), "kkdwid" => Some(&row.kkdwid), "dwid" => Some(&row.dwid),
        "libid" => Some(&row.libid), "pjsjid" => Some(&row.pjsjid), "cpztcode" => Some(&row.cpztcode), _ => None,
    }
}

fn integer_field(value: &Value, field: &str) -> Option<i64> {
    value.get(field).and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
}

fn positive_or_zero_number(value: Option<&Value>) -> Option<f64> {
    value.and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok())).filter(|n: &f64| n.is_finite() && *n >= 0.0)
}

fn exact_flag(value: Option<&Value>, expected: &str) -> bool { value.and_then(Value::as_str) == Some(expected) }
fn exact_scalar(value: &Value, expected: &str) -> bool { value.as_str() == Some(expected) }
fn exact_scalar_or_number(value: Option<&Value>, expected: &str) -> bool {
    value.is_some_and(|v| exact_scalar(v, expected) || v.as_i64().is_some_and(|n| n.to_string() == expected))
}

fn ordinary_mode(value: Option<&Value>, accepted: &[&str]) -> bool {
    match value {
        None | Some(Value::Null) => true,
        Some(Value::String(text)) => accepted.iter().any(|candidate| *candidate == text),
        Some(Value::Number(n)) => n.as_i64().is_some_and(|n| accepted.contains(&n.to_string().as_str())),
        _ => false,
    }
}

fn disabled_flag(value: Option<&Value>) -> Result<bool, &'static str> {
    match value {
        None | Some(Value::Null) => Ok(true),
        Some(Value::String(text)) if text.is_empty() || text == "0" => Ok(true),
        Some(Value::String(text)) if text == "1" => Ok(false),
        Some(Value::Number(n)) if n.as_i64() == Some(0) => Ok(true),
        Some(Value::Number(n)) if n.as_i64() == Some(1) => Ok(false),
        _ => Err("rules"),
    }
}

fn enabled_or_disabled(value: &Value) -> Result<bool, &'static str> {
    match value {
        Value::String(text) if text == "0" || text == "1" || text.is_empty() => Ok(true),
        Value::Null => Ok(true),
        _ => Err("rules"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn staged() -> EvaluationCoursePayload {
        serde_json::from_value(json!({"resultList":[{"id":"old","taskid":"course","zbid":"choice","dfdj":"满意","subjectContent":"原文","xnxqid":"term","zblx":"1","rwid":"task","kkdwid":"unit","dwid":"dept","libid":"lib","score":4,"evaltype":1,"mlid":"m","mlmc":"库","pjsjid":"p","cpztcode":"1","issubmit":1,"isgrading":1,"yzbdid":null,"cyfz":null,"cydj":null,"kqyzzb":null,"sfdx":null,"sfkyd":null,"dbfs":null}],"task":{"id":"course","zpf":4,"issave":"2","issubmit":1,"libid":"lib","dfyy":"","pjsc":""}})).unwrap()
    }
    fn detail() -> Value { json!({"taskid":"task","xspjid":"course","xnxqid":"term","kkdwid":"unit","dwid":"dept","libid":"lib","pjsjid":"p","cpztcode":"1","issubmit":"1","score":8,"pjsc":11}) }
    fn tree() -> Value { json!({"list":[{"zbid":"choice","resultid":"fresh","evaltype":1,"sfbt":1,"dfdj":"满意","result":"原文","score":4,"leveljson":"[{\"level\":\"满意\",\"weight\":50}]","fz":8,"isgrading":1,"kqyzzb":"0","sfdx":"0","sfkyd":"0","dxdxzb":"0"}]}) }

    #[test]
    fn pending_requires_exact_string_markers_and_id() {
        assert!(ordinary_pending_task(&json!({"id":"t","ismydtz":"0","fdpjfs":"0","issubmit":"1"}), "t"));
        assert!(!ordinary_pending_task(&json!({"id":"t","ismydtz":0,"fdpjfs":"0","issubmit":"1"}), "t"));
        assert!(!ordinary_pending_task(&json!({"id":"other","ismydtz":"0","fdpjfs":"0","issubmit":"1"}), "t"));
    }

    #[test]
    fn final_uses_fresh_resultid_and_numeric_zero_flags() {
        let out = prepare_final(&staged(), &detail(), &tree(), &json!({}), &Value::Null).unwrap();
        assert_eq!(out.resultList[0].id, json!("fresh"));
        assert_eq!(out.resultList[0].subjectContent, json!("原文"));
        assert_eq!(out.resultList[0].issubmit, json!(0));
        assert_eq!(out.task.issave, json!("0"));
        assert_eq!(out.task.issubmit, json!(0));
    }

    #[test]
    fn checks_real_saved_time_and_rejects_stale_scores_before_writing() {
        let rules = json!({"sfkqpjsjkz":"1", "pjsj":10});
        let out = prepare_final(&staged(), &detail(), &tree(), &rules, &Value::Null).unwrap();
        assert_eq!(out.task.pjsc, json!(11));
        let mut short = detail(); short["pjsc"] = json!(2);
        assert_eq!(prepare_final(&staged(), &short, &tree(), &rules, &Value::Null), Err("rules"));
        let mut changed = tree(); changed["list"][0]["fz"] = json!(9);
        assert_eq!(prepare_final(&staged(), &detail(), &changed, &rules, &Value::Null), Err("rules"));
        let mut changed = tree(); changed["list"][0]["dfdj"] = json!("一般");
        assert_eq!(prepare_final(&staged(), &detail(), &changed, &rules, &Value::Null), Err("saved-answers-mismatch"));
    }

    #[test]
    fn final_accepts_zero_point_choice_and_requires_explicit_text_policy_for_comments() {
        let mut staged = staged();
        let mut fresh = tree();
        let mut zero = staged.resultList[0].clone();
        zero.zbid = json!("zero"); zero.score = json!(0);
        zero.id = json!("new-zero"); zero.subjectContent = json!("");
        let mut zero_fresh = fresh["list"][0].clone();
        zero_fresh["zbid"] = json!("zero"); zero_fresh["fz"] = json!(0);
        zero_fresh["resultid"] = json!("new-zero"); zero_fresh["score"] = json!(0);
        zero_fresh["result"] = Value::Null;
        let mut comment = zero.clone();
        comment.zbid = json!("text"); comment.id = json!("new-text"); comment.evaltype = json!(2);
        comment.dfdj = json!(""); comment.subjectContent = json!("原文保留"); comment.score = Value::Null;
        fresh["list"].as_array_mut().unwrap().extend([zero_fresh, json!({"zbid":"text", "resultid":"new-text", "evaltype":2, "result":"原文保留"})]);
        staged.resultList.extend([zero, comment]);
        assert_eq!(prepare_final(&staged, &detail(), &fresh, &json!({}), &json!({})), Err("rules"));
        assert_eq!(prepare_final(&staged, &detail(), &fresh, &json!({}), &json!({"sfkq":"1"})), Err("rules"));
        let payload = prepare_final(&staged, &detail(), &fresh, &json!({}), &json!({"sfkq":"0"})).unwrap();
        assert_eq!(payload.resultList[1].score, json!(0));
        assert_eq!(payload.resultList[2].subjectContent, json!("原文保留"));
    }

    #[test]
    fn a_successful_partial_stage_is_not_ready_for_final_submission() {
        let saved = staged();
        let mut fresh = tree();
        let mut missing = fresh["list"][0].clone();
        missing["zbid"] = json!("not-yet-answered");
        missing["dfdj"] = Value::Null;
        fresh["list"].as_array_mut().unwrap().push(missing);
        assert_eq!(check_answer_completeness(&saved, &fresh), Err("answers-incomplete"));
        assert_eq!(prepare_final(&saved, &detail(), &fresh, &json!({}), &Value::Null), Err("answers-incomplete"));
        assert!(check_answer_completeness(&saved, &tree()).is_ok());
    }

    #[test]
    fn invalid_saved_readbacks_do_not_get_folded_into_missing_answers() {
        let saved = staged();
        let mut completed = detail(); completed["issubmit"] = json!("0");
        assert_eq!(prepare_final(&saved, &completed, &tree(), &json!({}), &Value::Null), Err("course-not-pending"));
        let check = |fresh: &Value| prepare_final(&saved, &detail(), fresh, &json!({}), &Value::Null);
        let mut fresh = tree(); fresh["list"][0]["score"] = json!(3);
        assert_eq!(check(&fresh), Err("saved-score-mismatch"));
        let mut fresh = tree(); fresh["list"][0]["result"] = json!({"unsupported":"text"});
        assert_eq!(check(&fresh), Err("saved-answer-shape"));
    }

    #[test]
    fn rejects_missing_fresh_reference_special_rules_and_scope() {
        let mut bad_tree = tree(); bad_tree["list"][0]["resultid"] = json!("");
        assert_eq!(prepare_final(&staged(), &detail(), &bad_tree, &json!({}), &Value::Null), Err("saved-result-id"));
        let mut special = tree(); special["list"][0]["kqyzzb"] = json!("1");
        assert_eq!(prepare_final(&staged(), &detail(), &special, &json!({}), &Value::Null), Err("rules"));
        let mut scoped = tree();
        for i in 0..4 { let mut row = scoped["list"][0].clone(); row["zbid"] = json!(format!("c{i}")); row["resultid"] = json!(format!("r{i}")); scoped["list"].as_array_mut().unwrap().push(row); }
        assert_eq!(prepare_final(&staged(), &detail(), &scoped, &json!({"ispjxx":"1"}), &Value::Null), Err("scope"));
    }
}

use crate::{AppState, enrollment_plan::{Phase, PlanBook, PlanOwner}, plugin_store::{Capability, PluginStore}};
use serde_json::{Value, json};
use std::sync::{MutexGuard, atomic::Ordering};
use tauri::AppHandle;

const DRAFT: &str = "plugin-draft-v1";
const RESULT: &str = "enrollment-result-v1";

pub(crate) fn plans(st: &AppState) -> Result<MutexGuard<'_, PlanBook>, String> {
    st.enrollment_plans.lock().map_err(|_| "无法访问本机选课计划。".into())
}

pub(crate) struct PluginMutationGuard<'a> {
    st: &'a AppState,
    plugin_id: String,
}

impl Drop for PluginMutationGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut book) = self.st.enrollment_plans.lock() {
            book.release_plugin_mutation(&self.plugin_id);
        }
    }
}

pub(crate) fn reserve_plugin_mutation<'a>(
    st: &'a AppState,
    plugin_id: &str,
    cancel_active: bool,
) -> Result<PluginMutationGuard<'a>, String> {
    let mut book = plans(st)?;
    let cancelled = book.reserve_plugin_mutation(plugin_id, cancel_active).map_err(str::to_owned)?;
    if let Some((owner, snapshot)) = cancelled {
        if let Err(error) = write_local(st, &owner, RESULT, json!(snapshot)) {
            book.release_plugin_mutation(plugin_id);
            return Err(error);
        }
    }
    Ok(PluginMutationGuard { st, plugin_id: plugin_id.to_owned() })
}

pub(crate) fn shutdown(st: &AppState) {
    let Ok(mut book) = plans(st) else { return; };
    if let Some((owner, snapshot)) = book.cancel_all() {
        let _ = write_local(st, &owner, RESULT, json!(snapshot));
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn store(st: &AppState) -> Result<&PluginStore, String> {
    st.plugins.as_ref().ok_or_else(|| "plugin-store-unavailable".into())
}

fn read_local(st: &AppState, owner: &PlanOwner, key: &str) -> Result<Value, String> {
    store(st)?.read_query_snapshot(&owner.plugin_id, &owner.account, key, &Value::Null)
        .map(|entry| entry.map_or(Value::Null, |(_, value)| value)).map_err(|error| error.snapshot_message().into())
}

fn write_local(st: &AppState, owner: &PlanOwner, key: &str, value: Value) -> Result<(), String> {
    store(st)?.write_query_snapshot(&owner.plugin_id, &owner.account, key, Value::Null, now_ms(), value)
        .map_err(|error| error.snapshot_message().into())
}

fn restore_result(mut value: Value) -> Value {
    if matches!(value["phase"].as_str(), Some("waiting" | "preparing" | "running")) {
        value["phase"] = json!("stopped");
        value["message"] = json!("上次计划已停止。请核对结果；再次运行需重新确认。");
        if let Some(rows) = value["rows"].as_array_mut() {
            for row in rows {
                if row["status"] == "pending" { row["status"] = json!("not-attempted"); }
                if row["status"] == "processing" { row["status"] = json!("unconfirmed"); }
            }
        }
    }
    value
}

pub(crate) async fn invoke(
    app: AppHandle, st: &AppState, epoch: u64, plugin_id: String, capability: Capability,
    operation: String, payload: Value,
) -> Result<Value, String> {
    use Capability::{EnrollmentRead, EnrollmentSubmit, StorageLocal, Ui};
    let (owner, token, prepared) = {
        let session = st.session_at(epoch).await?;
        let token = session.active_token()?.clone();
        let mut book = plans(st)?;
        let store = store(st)?;
        store.authorize(&plugin_id, Ui).map_err(|error| error.user_message())?;
        store.authorize(&plugin_id, capability.clone()).map_err(|error| error.user_message())?;
        let (manifest, _, _) = store.read_verified_module(&plugin_id).map_err(|error| error.user_message())?;
        let owner = PlanOwner { account: token.stu_id().to_owned(), session_generation: epoch,
            plugin_id, plugin_version: manifest.version };
        let empty = payload.as_object().is_some_and(|args| args.is_empty());
        let prepared = match (capability, operation.as_str()) {
            (StorageLocal, "loadDraft") if empty => return read_local(st, &owner, DRAFT),
            (StorageLocal, "saveDraft") => {
                #[derive(serde::Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Draft { value: Value }
                let draft: Draft = serde_json::from_value(payload).map_err(|_| "插件草稿格式无效。")?;
                write_local(st, &owner, DRAFT, draft.value)?;
                return Ok(Value::Null);
            }
            (EnrollmentRead, "getState") if empty => {
                let snapshot = book.snapshot(&owner);
                if snapshot.phase == Phase::Idle {
                    let previous = read_local(st, &owner, RESULT)?;
                    if !previous.is_null() { return Ok(restore_result(previous)); }
                }
                return Ok(json!(snapshot));
            }
            (EnrollmentSubmit, "cancelPlan") if empty => {
                if let Some(id) = book.active_id(&owner) { book.cancel(&owner, id)?; }
                let snapshot = json!(book.snapshot(&owner));
                if snapshot["phase"] != "idle" { write_local(st, &owner, RESULT, snapshot.clone())?; }
                return Ok(snapshot);
            }
            (EnrollmentSubmit, "confirmPlan") => {
                let request = serde_json::from_value(payload).map_err(|_| "选课计划参数无效。")?;
                Some(book.prepare(owner.clone(), request, now_ms())?)
            }
            (EnrollmentRead, "verifyLogin") if empty => None,
            _ => return Err("插件请求的选课或存储操作不受支持。".into()),
        };
        (owner, token, prepared)
    };
    school_operation(app, st, owner, token, prepared).await
}

#[cfg(not(all(windows, feature = "enrollment-plugin-host")))]
async fn school_operation(_: AppHandle, _: &AppState, _: PlanOwner,
    _: hnu_query::cas::login::CasToken, _: Option<crate::enrollment_plan::PreparedPlan>) -> Result<Value, String> {
    Err("此客户端未启用学校选课服务。".into())
}

#[cfg(all(windows, feature = "enrollment-plugin-host"))]
use {
    crate::{enrollment_live::SchoolSession, enrollment_plan::{PlanId, PreparedPlan, StopReason}},
    hnu_query::cas::login::CasToken,
    std::{io::Write, path::Path, time::Duration},
    tauri::Manager,
};

#[cfg(all(windows, feature = "enrollment-plugin-host"))]
fn verify_owner(st: &AppState, owner: &PlanOwner, capability: Capability) -> Result<(), String> {
    if st.generation.load(Ordering::SeqCst) != owner.session_generation { return Err("学校会话已切换。".into()); }
    let store = store(st)?;
    store.authorize(&owner.plugin_id, Capability::Ui).map_err(|error| error.user_message())?;
    store.authorize(&owner.plugin_id, capability).map_err(|error| error.user_message())?;
    let (manifest, _, _) = store.read_verified_module(&owner.plugin_id).map_err(|error| error.user_message())?;
    if manifest.version != owner.plugin_version { return Err("插件版本已变化。".into()); }
    Ok(())
}

#[cfg(all(windows, feature = "enrollment-plugin-host"))]
async fn school_operation(app: AppHandle, st: &AppState, owner: PlanOwner,
    token: CasToken, prepared: Option<PreparedPlan>) -> Result<Value, String> {
    let resources = app.path().resource_dir().ok();
    let Some(prepared) = prepared else {
        let check = SchoolSession::connect(&token, 0, 0, resources.as_deref(), None);
        tokio::pin!(check);
        loop {
            tokio::select! {
                result = &mut check => {
                    let school = result.map_err(StopReason::message)?;
                    verify_owner(st, &owner, Capability::EnrollmentRead)?;
                    return Ok(json!({"message":"教务选课登录验证通过。",
                        "selectedCount":school.selected_count,"roundEndsAt":school.round_ends_at}));
                }
                _ = tokio::time::sleep(Duration::from_millis(250)) => {
                    verify_owner(st, &owner, Capability::EnrollmentRead)?;
                }
            }
        }
    };
    let (start, end) = (prepared.start_ms(), prepared.end_ms());
    let text = confirmation_text(&owner, &prepared);
    if !tokio::task::spawn_blocking(move || confirm_native(&text)).await.map_err(|_| "无法打开 Windows 确认窗口。")? {
        return Err("已取消确认，计划未启动。".into());
    }
    let (id, value, module) = {
        let session = st.session_at(owner.session_generation).await?;
        if session.active_token()?.stu_id() != owner.account { return Err("学校账号已切换。".into()); }
        let mut book = plans(st)?;
        verify_owner(st, &owner, Capability::EnrollmentSubmit)?;
        let (_, _, module) = store(st)?.read_verified_module(&owner.plugin_id).map_err(|error| error.user_message())?;
        if module.len() > crate::enrollment_live::MAX_POLICY_BYTES {
            return Err("选课规则模块超过大小限制。".into());
        }
        let id = book.arm(prepared, &owner, now_ms())?;
        let value = json!(book.snapshot(&owner));
        if let Err(error) = write_local(st, &owner, RESULT, value.clone()) {
            book.cancel(&owner, id)?;
            return Err(error);
        }
        (id, value, module)
    };
    tauri::async_runtime::spawn(async move {
        let st = app.state::<AppState>();
        if let Err(reason) = run(&st, &owner, id, start, end, token, resources.as_deref(), &module).await {
            if let Ok(mut book) = plans(&st) {
                if let Some(snapshot) = book.stop(&owner, id, reason) {
                    let _ = write_local(&st, &owner, RESULT, json!(snapshot));
                }
            }
        }
    });
    Ok(value)
}

#[cfg(all(windows, feature = "enrollment-plugin-host"))]
async fn run(st: &AppState, owner: &PlanOwner, id: PlanId, start: u64, end: u64,
    token: CasToken, resources: Option<&Path>, module: &[u8]) -> Result<(), StopReason> {
    let lock = || plans(st).map_err(|_| StopReason::TransportFailed);
    let active = || {
        lock().is_ok_and(|book| book.active_id(owner) == Some(id))
            && st.generation.load(Ordering::SeqCst) == owner.session_generation
    };
    let check = || verify_owner(st, owner, Capability::EnrollmentSubmit).map_err(|_| StopReason::LoginRequired);
    let wait_cancelled = || async {
        while active() { tokio::time::sleep(Duration::from_millis(100)).await; }
    };
    loop {
        if !active() { return Err(StopReason::LoginRequired); }
        if lock()?.prepare_session(owner, id, now_ms()).map_err(|_| StopReason::Deadline)? { break; }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    check()?;
    let mut school = tokio::select! {
        result = SchoolSession::connect(&token, start, end, resources, Some(module)) => result?,
        _ = wait_cancelled() => return Err(StopReason::LoginRequired),
    };
    while now_ms() < start && active() { tokio::time::sleep(Duration::from_millis(100)).await; }
    while active() {
        check()?;
        let section = lock()?.begin_attempt(owner, id, now_ms()).map_err(|_| StopReason::Deadline)?;
        let Some(section) = section else { break; };
        let permit = |runner: &mut std::process::ChildStdin| {
            let Ok(mut book) = lock() else { return false; };
            if check().is_err() || book.authorize_dispatch(owner, id, &section, now_ms()).is_err() { return false; }
            write_local(st, owner, RESULT, json!(book.snapshot(owner))).is_ok()
                && st.generation.load(Ordering::SeqCst) == owner.session_generation
                && now_ms() < end
                && writeln!(runner, "permit").is_ok()
        };
        let outcome = tokio::select! {
            result = school.attempt(&section, permit) => result?,
            _ = wait_cancelled() => return Err(StopReason::LoginRequired),
        };
        let mut book = lock()?;
        book.complete_attempt(owner, id, &section, outcome).map_err(|_| StopReason::TransportFailed)?;
        write_local(st, owner, RESULT, json!(book.snapshot(owner))).map_err(|_| StopReason::TransportFailed)?;
    }
    let book = lock()?;
    let snapshot = book.snapshot(owner);
    if snapshot.phase == Phase::Completed {
        write_local(st, owner, RESULT, json!(snapshot)).map_err(|_| StopReason::TransportFailed)?;
    }
    Ok(())
}

#[cfg(all(windows, feature = "enrollment-plugin-host"))]
fn confirmation_text(owner: &PlanOwner, plan: &PreparedPlan) -> String {
    let local_time = |ms| chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ms as i64)
        .map(|time| time.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M:%S %:z").to_string())
        .unwrap_or_default();
    let courses = plan.sections().iter().enumerate().map(|(index, section)| format!("{}. {section}", index + 1))
        .collect::<Vec<_>>().join("\n");
    format!("学校账号 {}\n开始 {}\n最晚结束 {}\n\n将按以下顺序向学校提交：\n{courses}\n\n学校接受后即更新选课结果。教务连接使用 HTTP（明文）。",
        owner.account, local_time(plan.start_ms()), local_time(plan.end_ms()))
}

#[cfg(all(windows, feature = "enrollment-plugin-host"))]
fn confirm_native(text: &str) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, IDYES};
    let wide = |text: &str| text.encode_utf16().chain(std::iter::once(0)).collect::<Vec<_>>();
    let message = wide(text);
    let title = wide("微湖大 · 确认选课计划");
    unsafe { MessageBoxW(std::ptr::null_mut(), message.as_ptr(), title.as_ptr(), MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND) == IDYES }
}

#[cfg(test)]
mod tests {
    use super::restore_result;
    use serde_json::json;

    #[cfg(all(windows, feature = "enrollment-plugin-host"))]
    #[test]
    fn confirmation_lists_the_account_order_and_plaintext_school_write() {
        use super::{confirmation_text, PlanBook, PlanOwner};
        let owner = PlanOwner { account: "fixture-account".into(), session_generation: 1,
            plugin_id: "fixture-plugin".into(), plugin_version: "1.0.0".into() };
        let request = serde_json::from_value(json!({"startMs": 100000, "sections": ["Z-02", "A-01"]})).unwrap();
        let prepared = PlanBook::default().prepare(owner.clone(), request, 0).unwrap();
        let text = confirmation_text(&owner, &prepared);
        assert!(text.contains("学校账号 fixture-account\n开始 ") && text.contains("\n最晚结束 "));
        assert!(text.contains("将按以下顺序向学校提交：\n1. Z-02\n2. A-01"));
        assert!(text.contains("学校接受后即更新选课结果。教务连接使用 HTTP（明文）。"));
    }

    #[test]
    fn restart_retains_receipts_and_requires_a_new_confirmation() {
        let restored = restore_result(json!({
            "phase": "running",
            "rows": [
                {"id": "A-01", "status": "selected"},
                {"id": "B-01", "status": "processing"},
                {"id": "C-01", "status": "pending"}
            ]
        }));
        assert_eq!(restored["phase"], "stopped");
        assert_eq!(restored["message"], "上次计划已停止。请核对结果；再次运行需重新确认。");
        assert_eq!(restored["rows"], json!([
            {"id": "A-01", "status": "selected"},
            {"id": "B-01", "status": "unconfirmed"},
            {"id": "C-01", "status": "not-attempted"}
        ]));
        assert_eq!(restore_result(restored.clone()), restored);
    }
}

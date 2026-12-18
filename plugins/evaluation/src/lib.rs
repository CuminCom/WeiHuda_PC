use serde_json::{json, Value};
use std::alloc::{alloc as heap_alloc, Layout};
use std::{str, sync::Mutex};

const MAX_MESSAGE: usize = 1_000_000;

#[cfg(not(test))]
#[link(wasm_import_module = "whuda_host")]
extern "C" {
    fn emit(ptr: u32, len: u32);
    fn read_input(ptr: u32, capacity: u32) -> u32;
    fn write_output(ptr: u32, len: u32) -> u32;
}

#[no_mangle]
pub extern "C" fn alloc(len: u32) -> u32 {
    if len == 0 || len as usize > MAX_MESSAGE { return 0; }
    let layout = match Layout::from_size_align(len as usize, 8) { Ok(v) => v, Err(_) => return 0 };
    unsafe { heap_alloc(layout) as u32 }
}

#[cfg(test)]
#[no_mangle]
pub extern "C" fn emit(_ptr: u32, _len: u32) {}
#[cfg(test)]
#[no_mangle]
pub extern "C" fn read_input(_ptr: u32, _capacity: u32) -> u32 { 0 }
#[cfg(test)]
#[no_mangle]
pub extern "C" fn write_output(_ptr: u32, _len: u32) -> u32 { 0 }

#[derive(Default)]
struct App {
    tasks: Vec<Value>, selected_task: Option<String>, courses: Vec<Value>,
    xnxq: String, pjfs: String,
    selected: Vec<String>, expanded: Option<String>, drafts: serde_json::Map<String, Value>,
    batch_label: String, notice: String, tone: &'static str,
    batch_id: String, batch_nonce: String, next_batch: u64, confirmation_summary: Vec<String>,
    staged: Vec<String>, failed: Vec<String>, submit_pending: bool, final_submitted: bool, stage_only: bool, result_unknown: bool,
    waiting_request: Option<String>, next_request: u64, in_flight_course: Option<String>, in_flight_final: bool,
}

static APP: Mutex<Option<App>> = Mutex::new(None);

#[no_mangle]
pub extern "C" fn plugin_start() {
    let mut app = App { tone: "info", notice: "请填写学年学期与评价方式后查询待评价任务。".into(), ..App::default() };
    let input_ptr = alloc(65_536);
    if input_ptr != 0 { let input_len = unsafe { read_input(input_ptr, 65_536) }; if input_len > 0 && input_len <= 65_536 { let bytes = unsafe { std::slice::from_raw_parts(input_ptr as *const u8, input_len as usize) }; if let Ok(input) = serde_json::from_slice::<Value>(bytes) { if input.get("tasks").is_some() { app.tasks = input.get("tasks").and_then(Value::as_array).cloned().unwrap_or_default(); } if let Some(stage_only)=input.get("stageOnly").and_then(Value::as_bool).or_else(|| input.pointer("/runtimeInput/stageOnly").and_then(Value::as_bool)) { app.stage_only=stage_only; } if let Some(term)=input.get("currentTerm").and_then(Value::as_str) { app.xnxq=term.chars().take(32).collect(); } if let Some(mode)=input.get("pjfs").and_then(Value::as_str) { app.pjfs=mode.chars().take(16).collect(); } if let Some(nonce)=input.get("batchNonce").and_then(Value::as_str) { app.batch_nonce=nonce.chars().filter(|c| c.is_ascii_alphanumeric() || *c=='-').take(64).collect(); } } } }
    if let Ok(mut state) = APP.lock() { *state = Some(app); }
    emit_json(json!({"protocol":1,"type":"plugin.ready"}));
    if let Ok(mut state) = APP.lock() { if let Some(app)=state.as_mut() { if !app.xnxq.trim().is_empty() && !app.pjfs.trim().is_empty() { app.read("listTasks",json!({"xnxq":app.xnxq.trim(),"pjfs":app.pjfs.trim()})); } } }

    render();
}

#[no_mangle]
pub extern "C" fn on_host_message(ptr: u32, len: u32) {
    if len == 0 || len as usize > MAX_MESSAGE { return; }
    let bytes = unsafe { std::slice::from_raw_parts(ptr as *const u8, len as usize) };
    let Ok(message) = serde_json::from_slice::<Value>(bytes) else { return; };
    {
        let Ok(mut state) = APP.lock() else { return; };
        let Some(app) = state.as_mut() else { return; };
        match message.get("type").and_then(Value::as_str) {
            Some("host.ui.event") => handle_ui(app, &message),
            Some("host.capability.result") => handle_result(app, &message),
            _ => return,
        }
    }
    render();
}

impl App {
    fn request(&mut self, capability: &str, operation: &str, payload: Value) {
        self.next_request += 1;
        let id = format!("eval-{}", self.next_request);
        self.waiting_request = Some(id.clone());
        emit_json(json!({"protocol":1,"type":"plugin.capability.request","requestId":id,"capability":capability,"operation":operation,"payload":payload}));
    }
    fn read(&mut self, operation: &str, payload: Value) { self.request("campus.evaluation.read", operation, payload); }
    fn write(&mut self, operation: &str, payload: Value) { self.request("campus.evaluation.write", operation, payload); }
}

fn handle_ui(app: &mut App, event: &Value) {
    let id = event.get("controlId").and_then(Value::as_str).unwrap_or("");
    let action = event.get("action").and_then(Value::as_str).unwrap_or("");
    let value = event.get("value");
    if app.result_unknown && !(id == "query-tasks" && action == "click") { return; }
    if app.submit_pending && !(id == "retry" && action == "click") { return; }
    match (id, action) {
        ("xnxq", "change") => { if let Some(term)=value.and_then(Value::as_str) { app.xnxq=term.chars().take(32).collect(); } }
        ("pjfs", "change") => { if let Some(mode)=value.and_then(Value::as_str) { app.pjfs=mode.chars().take(16).collect(); } }
        ("query-tasks", "click") => {
            let term=app.xnxq.trim(); let mode=app.pjfs.trim();
            if term.is_empty() || mode.is_empty() { app.notice="请先填写学年学期和评价方式。".into(); app.tone="warning"; }
            else { app.tasks.clear(); app.selected_task=None; app.courses.clear(); app.selected.clear(); app.drafts.clear(); app.staged.clear(); app.failed.clear(); app.result_unknown=false; app.notice="正在查询待评价任务…".into(); app.tone="info"; app.read("listTasks",json!({"xnxq":term,"pjfs":mode})); }
        }
        ("task", "change") => {
            if let Some(task_id) = value.and_then(Value::as_str) {
                app.selected_task = Some(task_id.to_owned());
                app.courses.clear(); app.drafts.clear(); app.selected.clear(); app.staged.clear(); app.failed.clear(); app.result_unknown=false;
                app.notice = "正在读取课程与评价维度…".into(); app.tone = "info";
                app.read("getTaskDetails", json!({"taskId":task_id,"xnxq":app.xnxq.trim(),"pjfs":app.pjfs.trim()}));
            }
        }
        ("select-all", "change") => {
            app.selected = if value.and_then(Value::as_bool).unwrap_or(false) { app.courses.iter().filter_map(course_id).collect() } else { vec![] };
        }
        ("batch-rating", "change") => {
            if let Some(label) = value.and_then(Value::as_str) {
                app.batch_label = label.to_owned();
                for course in &app.courses {
                    let Some(cid) = course_id(course) else { continue };
                    if !app.selected.contains(&cid) { continue; }
                    let dimensions = course.get("dimensions").and_then(Value::as_array).cloned().unwrap_or_default();
                    let draft = app.drafts.entry(cid).or_insert_with(|| json!({"dimensions":{}}));
                    let target = draft.get_mut("dimensions").and_then(Value::as_object_mut);
                    if let Some(target) = target {
                        for dimension in dimensions {
                            let Some(did) = dimension.get("id").and_then(Value::as_str) else { continue };
                            let code = dimension.get("choices").and_then(Value::as_array).and_then(|choices| choices.iter().find(|c| c.get("label").and_then(Value::as_str)==Some(label))).and_then(|c| c.get("code")).cloned();
                            if let Some(code) = code { target.insert(did.to_owned(), code); }
                        }
                    }
                }
            }
        }
        ("submit", "click") => submit(app),
        ("retry", "click") => retry(app),
        _ if id.starts_with("toggle-course:") && action == "change" => {
            let cid = &id["toggle-course:".len()..];
            if value.and_then(Value::as_bool).unwrap_or(false) { if !app.selected.iter().any(|v| v == cid) { app.selected.push(cid.to_owned()); } } else { app.selected.retain(|v| v != cid); }
        }
        _ if action.starts_with("expand-course:") => {
            let cid = &action["expand-course:".len()..];
            app.expanded = if app.expanded.as_deref() == Some(cid) { None } else { Some(cid.to_owned()) };
        }
        _ if id.starts_with("dimension:") && action == "change" => {
            let mut parts = id.splitn(3, ':'); let _ = parts.next();
            if let (Some(cid), Some(did), Some(code)) = (parts.next(), parts.next(), value.and_then(Value::as_str)) {
                let canonical = app.courses.iter()
                    .find(|course| course_id(course).as_deref() == Some(cid))
                    .and_then(|course| course.get("dimensions"))
                    .and_then(Value::as_array).into_iter().flatten()
                    .find(|dimension| dimension.get("id").and_then(Value::as_str) == Some(did))
                    .and_then(|dimension| dimension.get("choices"))
                    .and_then(Value::as_array).into_iter().flatten()
                    .find(|choice| choice.get("code").and_then(code_label).as_deref() == Some(code))
                    .and_then(|choice| choice.get("code")).cloned().unwrap_or_else(|| json!(code));
                let draft = app.drafts.entry(cid.to_owned()).or_insert_with(|| json!({"dimensions":{}}));
                if let Some(dimensions) = draft.get_mut("dimensions").and_then(Value::as_object_mut) { dimensions.insert(did.to_owned(), canonical); }
            }
        }
        _ => {}
    }
}

fn submit(app: &mut App) {
    if app.selected.is_empty() || app.selected_task.is_none() || app.final_submitted { return; }
    if let Some(missing) = missing_required(app) { app.notice=format!("请先完成必填评价维度：{}。",missing); app.tone="warning"; return; }
    app.failed.clear(); app.staged.clear(); app.result_unknown=false; app.submit_pending = true;
    app.next_batch += 1; app.batch_id = format!("evaluation-batch-{}-{}", app.batch_nonce, app.next_batch);
    app.confirmation_summary = evaluation_summary(app);
    app.notice = if app.stage_only { "暂存测试：以下草稿将逐门暂存，不会执行任务最终提交。" } else { "提交确认：以下草稿将逐门暂存，全部成功后提交评教任务。" }.into(); app.tone = "info";
    stage_next(app);
}
fn retry(app: &mut App) {
    if app.final_submitted { return; }
    if app.submit_pending {
        if app.failed.is_empty() && app.staged.len() == app.selected.len() {
            if app.stage_only { finish_stage_only(app); return; }
            let Some(task_id) = app.selected_task.clone() else { return };
            app.notice = "等待宿主确认后，提交整个评价任务…".into();
            app.in_flight_final = true; app.in_flight_course = None;
            app.write("submitEvaluationTask", json!({"taskId":task_id,"courseIds":app.staged,"batchId":app.batch_id}));
        } else {
            app.failed.clear(); app.notice = "正在重试未暂存成功的课程…".into(); stage_next(app);
        }
    }
}
fn finish_stage_only(app: &mut App) {
    app.submit_pending = false;
    app.in_flight_final = false;
    app.in_flight_course = None;
    app.failed.clear();
    app.notice = "学校已确认课程暂存；任务尚未最终提交".into();
    app.tone = "success";
}
fn stage_next(app: &mut App) {
    let Some(cid) = app.selected.iter().find(|id| !app.staged.contains(id) && !app.failed.contains(id)).cloned() else {
        if app.failed.is_empty() && app.staged.len() == app.selected.len() {
            if app.stage_only { finish_stage_only(app); return; }
            let Some(task_id) = app.selected_task.clone() else { return };
            app.notice = "所有课程已暂存，等待宿主确认最终提交…".into(); app.tone = "success";
            app.in_flight_final = true; app.in_flight_course = None;
            app.write("submitEvaluationTask", json!({"taskId":task_id,"courseIds":app.staged,"batchId":app.batch_id}));
        } else { app.notice = "部分课程暂存失败，可仅重试失败课程。".into(); app.tone = "error"; }
        return;
    };
    let Some(task_id) = app.selected_task.clone() else { return };
    let draft = app.drafts.get(&cid).cloned().unwrap_or_else(|| json!({"dimensions":{}}));
    app.in_flight_course = Some(cid.clone()); app.in_flight_final = false;
    app.write("stageCourseEvaluation", json!({"taskId":task_id,"courseId":cid,"courseIds":app.selected,"evaluation":draft,"batchId":app.batch_id}));
}
fn handle_result(app: &mut App, msg: &Value) {
    let request_id = msg.get("requestId").and_then(Value::as_str).unwrap_or("");
    if app.waiting_request.as_deref() != Some(request_id) { return; }
    app.waiting_request = None;
    if msg.get("ok").and_then(Value::as_bool) != Some(true) {
        if is_unknown_write_result(msg) {
            app.result_unknown = true;
            app.submit_pending = false;
            app.in_flight_final = false;
            app.in_flight_course = None;
            app.failed.clear();
            app.notice = "结果未知，请重新查询学校状态后再开始新批次".into();
            app.tone = "error";
            return;
        }
        let cancelled = msg.pointer("/error/code").and_then(Value::as_str) == Some("USER_CANCELLED");
        app.notice = msg.pointer("/error/message").and_then(Value::as_str).unwrap_or("操作失败。可检查后重试。 ").to_owned(); app.tone = if cancelled { "warning" } else { "error" };
        if cancelled { app.submit_pending=false; app.in_flight_final=false; app.in_flight_course=None; app.failed.clear(); if app.staged.is_empty() { app.notice.push_str(" 本地草稿保留，尚未有课程暂存成功。"); } else { app.notice=format!("{}；此前已暂存 {} 门课程仍在学校端。", app.notice, app.staged.len()); } return; }
        if app.submit_pending { if app.in_flight_final { app.in_flight_final = false; app.notice.push_str("请使用重试，仅重试最终提交。"); } else if let Some(cid) = app.in_flight_course.take() { if !app.failed.contains(&cid) { app.failed.push(cid); } stage_next(app); } }
        return;
    }
    let value = msg.get("value").cloned().unwrap_or(Value::Null);
    if app.submit_pending && app.in_flight_final { app.in_flight_final = false; app.final_submitted=true; app.submit_pending=false; app.notice="评教任务已由平台确认提交完成。".into(); app.tone="success"; return; }
    if app.submit_pending { if let Some(cid)=app.in_flight_course.take() { if !app.staged.contains(&cid) { app.staged.push(cid); } stage_next(app); return; } }
    match value.get("kind").and_then(Value::as_str) {
        Some("tasks") => {
            app.tasks = value.get("tasks").or_else(|| if value.is_array(){Some(&value)}else{None}).and_then(Value::as_array).cloned().unwrap_or_default();
            app.selected_task=None; app.courses.clear(); app.selected.clear(); app.drafts.clear();
            if app.tasks.is_empty() { app.notice="当前条件下没有待评价的教学任务。".into(); app.tone="info"; }
            else { app.notice="请选择评价任务以载入课程详情。".into(); app.tone="success"; }
        }
        Some("details") => {
            app.courses = value.get("courses").and_then(Value::as_array).cloned().unwrap_or_default();
            app.selected = app.courses.iter().filter_map(course_id).collect();
            app.notice = format!("已载入 {} 门待评价课程。修改只保存在本地草稿中。", app.courses.len()); app.tone="success";
        }
        Some("staged") => {
            let cid = msg.pointer("/value/courseId").and_then(Value::as_str).or_else(|| app.selected.iter().find(|id| !app.staged.contains(id) && !app.failed.contains(id)).map(String::as_str)).map(str::to_owned);
            if let Some(cid)=cid { if !app.staged.contains(&cid) { app.staged.push(cid); } }
            stage_next(app);
        }
        Some("submitted") => { app.final_submitted=true; app.submit_pending=false; app.notice="评教任务已由平台确认提交完成。".into(); app.tone="success"; }
        _ => {
            // Typed host adapters may return canonical data directly without a kind tag.
            if value.get("tasks").is_some() || value.is_array() { app.tasks=value.get("tasks").or_else(|| if value.is_array(){Some(&value)}else{None}).and_then(Value::as_array).cloned().unwrap_or_default(); app.selected_task=None; app.courses.clear(); app.selected.clear(); app.drafts.clear(); if app.tasks.is_empty() { app.notice="当前条件下没有待评价的教学任务。".into(); app.tone="info"; } else { app.notice="请选择评价任务以载入课程详情。".into(); app.tone="success"; } }
            else if value.get("courses" ).is_some() { app.courses=value.get("courses").and_then(Value::as_array).cloned().unwrap_or_default(); app.selected=app.courses.iter().filter_map(course_id).collect(); app.drafts.clear(); for course in &app.courses { let Some(cid)=course_id(course) else {continue}; let mut dimensions=serde_json::Map::new(); if let Some(items)=course.get("dimensions").and_then(Value::as_array) { for d in items { let Some(id)=d.get("id").and_then(Value::as_str) else {continue}; let choice=d.get("current").and_then(|v|v.get("choice")).and_then(Value::as_str).filter(|s|!s.is_empty()); let text=d.get("current").and_then(|v|v.get("text")).and_then(Value::as_str).filter(|s|!s.is_empty()); if let Some(choice)=choice { if let Some(code)=d.get("choices").and_then(Value::as_array).and_then(|xs|xs.iter().find(|x|x.get("label").and_then(Value::as_str)==Some(choice))).and_then(|x|x.get("code")).cloned(){ dimensions.insert(id.to_owned(),code); } } else if let Some(text)=text { dimensions.insert(id.to_owned(),json!(text)); } } } app.drafts.insert(cid,json!({"dimensions":dimensions})); } app.notice=format!("已载入 {} 门待评价课程。修改只保存在本地草稿中。",app.courses.len()); app.tone="success"; }

        }
    }
}
fn is_unknown_write_result(msg: &Value) -> bool {
    let code = msg.pointer("/error/code").and_then(Value::as_str).unwrap_or("");
    let message = msg.pointer("/error/message").and_then(Value::as_str).unwrap_or("");
    code.starts_with("evaluation-write-result-unknown") || message.starts_with("evaluation-write-result-unknown")
}
fn course_id(course: &Value) -> Option<String> { course.get("id").and_then(Value::as_str).map(str::to_owned) }
fn code_label(value: &Value) -> Option<String> { match value { Value::String(s) => Some(s.clone()), Value::Number(n) => Some(n.to_string()), Value::Bool(b) => Some(b.to_string()), _ => None } }
fn evaluation_summary(app: &App) -> Vec<String> {
    app.selected.iter().filter_map(|cid| {
        let course=app.courses.iter().find(|course|course_id(course).as_deref()==Some(cid.as_str()))?;
        let title=course.get("title").and_then(Value::as_str).unwrap_or("课程");
        let teacher=course.get("teacher").and_then(Value::as_str).unwrap_or("");
        let mut answers=Vec::new();
        if let Some(dimensions)=course.get("dimensions").and_then(Value::as_array) { for d in dimensions {
            let (Some(id),Some(label))=(d.get("id").and_then(Value::as_str),d.get("title").and_then(Value::as_str)) else {continue};
            let value=app.drafts.get(cid).and_then(|x|x.get("dimensions")).and_then(|x|x.get(id));
            if let Some(value)=value {
                if let Some(text)=value.as_str() { if text.trim().is_empty(){continue} let display=d.get("choices").and_then(Value::as_array).and_then(|xs|xs.iter().find(|choice|choice.get("code").and_then(code_label).as_deref()==Some(text))).and_then(|choice|choice.get("label")).and_then(Value::as_str).unwrap_or(text); answers.push(format!("{}：{}",label,display)); }
            } else if let Some(current)=d.get("current").and_then(|x|x.get("choice")).and_then(Value::as_str).filter(|x|!x.is_empty()) { answers.push(format!("{}：{}",label,current)); }
        }}
        Some(format!("{}{}{}｜{}",title,if teacher.is_empty(){""}else{" · "},teacher,if answers.is_empty(){"未填写可选维度".to_owned()}else{answers.join("；")}))
    }).collect()
}

fn missing_required(app: &App) -> Option<String> {
    for cid in &app.selected {
        let course=app.courses.iter().find(|course| course_id(course).as_deref()==Some(cid.as_str()))?;
        let Some(dimensions)=course.get("dimensions").and_then(Value::as_array) else { continue };
        for dimension in dimensions {
            if dimension.get("required").and_then(Value::as_bool)!=Some(true) { continue; }
            let Some(id)=dimension.get("id").and_then(Value::as_str) else { continue };
            let selected=app.drafts.get(cid).and_then(|d|d.get("dimensions")).and_then(|d|d.get(id));
            if selected.is_none() || selected.is_some_and(|v| v.as_str().is_some_and(|s|s.trim().is_empty())) { return dimension.get("title").and_then(Value::as_str).map(str::to_owned).or_else(||Some("必填维度".into())); }
        }
    }
    None
}
fn emit_json(value: Value) {
    let Ok(bytes)=serde_json::to_vec(&value) else { return; };
    let ptr=alloc(bytes.len() as u32); if ptr==0 { return; }
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(),ptr as *mut u8,bytes.len()); let _ = write_output(ptr,bytes.len() as u32); emit(ptr,bytes.len() as u32); }
}
fn emit_view(title: &str, nodes: Vec<Value>) { emit_json(json!({"protocol":1,"type":"plugin.view","view":{"protocol":1,"title":title,"nodes":nodes}})); }
fn render() {
    let Ok(state)=APP.lock() else { return; };
    let Some(app)=state.as_ref() else { return; };
        let mut nodes=vec![json!({"type":"notice","tone":app.tone,"text":app.notice})];
        if app.submit_pending { nodes.extend(app.confirmation_summary.iter().map(|line|json!({"type":"text","text":line}))); }
        nodes.push(json!({"type":"field","id":"xnxq","label":"学年学期","value":app.xnxq,"placeholder":"例如 2026-2027-1","disabled":app.submit_pending}));
        nodes.push(json!({"type":"field","id":"pjfs","label":"评价方式代码","value":app.pjfs,"placeholder":"填写学校页面参数 pjfs","disabled":app.submit_pending}));
        nodes.push(json!({"type":"button","id":"query-tasks","label":"查询待评价任务","action":"click","disabled":app.submit_pending}));
        if !app.tasks.is_empty() {
            let options:Vec<Value>=std::iter::once(json!({"value":"","label":"请选择评价任务"})).chain(app.tasks.iter().map(|t| json!({"value":t.get("id").and_then(Value::as_str).unwrap_or(""),"label":format!("{} · {}",t.get("term").and_then(Value::as_str).unwrap_or("学期未标注"),t.get("title").and_then(Value::as_str).unwrap_or("教学评价任务"))}))).collect();
            nodes.push(json!({"type":"select","id":"task","label":"评价任务","value":app.selected_task.as_deref().unwrap_or(""),"options":options,"disabled":app.submit_pending}));
        }
        if !app.courses.is_empty() {
            nodes.push(json!({"type":"checkbox","id":"select-all","label":"全选课程","checked":app.selected.len()==app.courses.len(),"disabled":app.submit_pending}));
            let choices=app.courses.iter().flat_map(|c| c.get("dimensions").and_then(Value::as_array).into_iter().flatten()).flat_map(|d|d.get("choices").and_then(Value::as_array).into_iter().flatten()).filter_map(|c| {let label=c.get("label")?.as_str()?;Some((label.to_owned(),label.to_owned()))}).fold(Vec::<(String,String)>::new(),|mut acc,item|{if !acc.iter().any(|x|x.0==item.0){acc.push(item)}acc});
            if !choices.is_empty() { nodes.push(json!({"type":"select","id":"batch-rating","label":"对所有课程批量设置评价","value":app.batch_label,"options":choices.iter().map(|(label,value)|json!({"label":label,"value":value})).collect::<Vec<_>>(),"disabled":app.submit_pending})); }
            for course in &app.courses {
                let Some(cid)=course_id(course) else {continue};
                let checked=app.selected.contains(&cid); let title=course.get("title").and_then(Value::as_str).unwrap_or("课程"); let teacher=course.get("teacher").and_then(Value::as_str).unwrap_or("");
                nodes.push(json!({"type":"checkbox","id":format!("toggle-course:{}",cid),"label":format!("{} · {}",title,teacher),"checked":checked,"disabled":app.submit_pending}));
                nodes.push(json!({"type":"button","id":format!("expand-course:{}",cid),"label":if app.expanded.as_deref()==Some(&cid){"收起维度"}else{"调整本课程维度"},"action":format!("expand-course:{}",cid),"disabled":app.submit_pending}));
                if app.expanded.as_deref()==Some(&cid) {
                    if let Some(dimensions)=course.get("dimensions").and_then(Value::as_array) { for d in dimensions {
                        let (Some(did),Some(label))=(d.get("id").and_then(Value::as_str),d.get("title").and_then(Value::as_str)) else {continue};
                        let current=app.drafts.get(&cid).and_then(|x|x.get("dimensions")).and_then(Value::as_object).and_then(|m|m.get(did)).and_then(code_label).unwrap_or_default();
                        let options=d.get("choices").and_then(Value::as_array).cloned().unwrap_or_default();
                        if options.is_empty() { nodes.push(json!({"type":"field","id":format!("dimension:{}:{}",cid,did),"label":label,"value":current,"placeholder":"填写本维度评价内容","multiline":true,"disabled":app.submit_pending})); } else { nodes.push(json!({"type":"select","id":format!("dimension:{}:{}",cid,did),"label":label,"value":current,"options":options.iter().filter_map(|o|Some(json!({"value":code_label(o.get("code")?)?,"label":o.get("label")?.as_str()?}))).collect::<Vec<_>>(),"disabled":app.submit_pending})); }
                    }}
                }
            }
            nodes.push(json!({"type":"button","id":"submit","label":if app.stage_only{"确认暂存所选课程"}else if app.final_submitted{"已完成提交"}else{"提交所选课程评价"},"action":"click","disabled":app.final_submitted||app.selected.is_empty()||app.submit_pending}));
            if app.submit_pending && !app.result_unknown { nodes.push(json!({"type":"button","id":"retry","label":"重试失败步骤","action":"click","disabled":app.waiting_request.is_some()})); }
            if !app.staged.is_empty() || !app.failed.is_empty() { nodes.push(json!({"type":"text","text":format!("已暂存 {} 门课程；失败 {} 门。{}",app.staged.len(),app.failed.len(),if app.stage_only{"逐门暂存，不会执行任务最终提交。"}else{""})})); }
        }
        emit_view("湖南大学期终评教",nodes);
}


#[cfg(test)]
mod tests {
    use super::*;

    fn stage_only_app() -> App {
        App {
            stage_only: true,
            selected: vec!["course-1".into()],
            staged: vec!["course-1".into()],
            selected_task: Some("task-1".into()),
            submit_pending: true,
            tone: "info",
            ..App::default()
        }
    }

    #[test]
    fn stage_only_finishes_without_task_submission() {
        let mut app = stage_only_app();
        stage_next(&mut app);
        assert!(!app.submit_pending);
        assert!(!app.in_flight_final);
        assert_eq!(app.notice, "学校已确认课程暂存；任务尚未最终提交");
        assert_eq!(app.staged, ["course-1"]);
    }

    #[test]
    fn unknown_write_result_locks_batch_and_retry() {
        let mut app = stage_only_app();
        app.waiting_request = Some("eval-1".into());
        app.in_flight_course = Some("course-2".into());
        let result = json!({
            "requestId":"eval-1", "ok":false,
            "error":{"code":"evaluation-write-result-unknown:timeout","message":"timeout"}
        });
        handle_result(&mut app, &result);
        assert!(app.result_unknown);
        assert!(!app.submit_pending);
        assert!(app.failed.is_empty());
        assert_eq!(app.notice, "结果未知，请重新查询学校状态后再开始新批次");
        retry(&mut app);
        assert!(app.result_unknown);
        assert_eq!(app.staged, ["course-1"]);
    }

    #[test]
    fn unknown_result_prefix_in_message_is_recognized() {
        assert!(is_unknown_write_result(&json!({"error":{"message":"evaluation-write-result-unknown: connection lost"}})));
        assert!(!is_unknown_write_result(&json!({"error":{"code":"validation-error"}})));
    }

    #[test]
    fn cancellation_preserves_successful_stage_count() {
        let mut app = stage_only_app();
        app.waiting_request = Some("eval-1".into());
        let result = json!({"requestId":"eval-1","ok":false,"error":{"code":"USER_CANCELLED","message":"用户取消"}});
        handle_result(&mut app, &result);
        assert!(!app.submit_pending);
        assert_eq!(app.staged.len(), 1);
        assert!(app.notice.contains("此前已暂存 1 门课程仍在学校端"));
    }
}

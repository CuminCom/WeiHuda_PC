use serde::Deserialize;
use tauri::{State, ipc::Channel};

#[derive(Deserialize, serde::Serialize)]
pub(crate) struct Event {
    phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(rename = "creditLimit", skip_serializing_if = "Option::is_none")]
    credit_limit: Option<f64>,
    #[serde(rename = "httpStatus", skip_serializing_if = "Option::is_none")]
    http_status: Option<u16>,
}

#[tauri::command]
pub async fn enrollment_live_start(
    id: String,
    start_ms: u64,
    progress: Channel<Event>,
    st: State<'_, super::AppState>,
) -> Result<(), String> {
    #[cfg(all(windows, feature = "enrollment-live-preview"))]
    return windows::start(id, start_ms, progress, st).await;
    #[cfg(not(all(windows, feature = "enrollment-live-preview")))]
    {
        let _ = (id, start_ms, progress, st);
        Err("此版本未开启选课联机验收。".into())
    }
}

#[tauri::command]
pub fn enrollment_live_cancel() {
    #[cfg(all(windows, feature = "enrollment-live-preview"))]
    windows::cancel();
}

#[cfg(all(windows, feature = "enrollment-live-preview"))]
mod windows {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        os::windows::process::CommandExt,
        path::PathBuf,
        process::{ChildStdin, Command, Stdio},
        sync::{Mutex, atomic::Ordering},
        time::{Duration, SystemTime, UNIX_EPOCH},
    };
    use url::Url;
    use zeroize::Zeroizing;

    const SCHOOL_SERVICE: &str = "http://hdjw.hnu.edu.cn/jsxsd/sso.jsp";
    const SCHOOL_CAS: &str = "https://cas.hnu.edu.cn/cas/login";
    const PREPARE_BEFORE_MS: u64 = 25_000;
    const SUBMIT_WINDOW_MS: u64 = 30_000;
    const RUNNER: &str = concat!(
        "const embeddedNavigation = (() => { const module = {exports:{}};\n",
        include_str!("../../enrollment-preview/live-navigation.cjs"),
        "\nreturn module.exports; })();\n",
        include_str!("../../enrollment-preview/live-school.cjs")
    );

    #[derive(Default)]
    struct Active {
        input: Option<ChildStdin>,
        cancelled: bool,
    }

    static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);

    struct ActiveGuard;

    impl ActiveGuard {
        fn reserve() -> Result<Self,String> {
            let mut active = ACTIVE.lock().map_err(|_| "无法访问联机验收状态。")?;
            if active.is_some() {
                return Err("已有一次联机验收正在运行。".into());
            }
            *active = Some(Active::default());
            Ok(Self)
        }
    }

    impl Drop for ActiveGuard {
        fn drop(&mut self) {
            if let Ok(mut active) = ACTIVE.lock() { active.take(); }
        }
    }

    pub(super) fn cancel() {
        if let Ok(mut slot) = ACTIVE.lock()
            && let Some(active) = slot.as_mut()
        {
            active.cancelled = true;
            if let Some(mut input) = active.input.take() {
                let _ = input.write_all(b"cancel\n");
            }
        }
    }

    fn timestamp_ms() -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
    }

    fn stopped(guard_epoch: u64, st: &super::super::AppState) -> bool {
        st.generation.load(Ordering::SeqCst) != guard_epoch
            || ACTIVE.lock().map_or(true, |slot| slot.as_ref().is_none_or(|run| run.cancelled))
    }

    fn valid_section(id: &str) -> bool {
        id.len() <= 128 && id.rsplit_once('-').is_some_and(|(key, seq)| {
            !key.is_empty() && key.chars().all(|ch| ch.is_alphanumeric() || matches!(ch,'-'|'_'))
                && !seq.is_empty() && seq.bytes().all(|ch| ch.is_ascii_digit())
        })
    }

    fn school_service_callback(raw: &str) -> Option<Url> {
        let url = Url::parse(raw).ok()?;
        if url.scheme() != "http"
            || url.host_str() != Some("hdjw.hnu.edu.cn")
            || url.path() != "/jsxsd/sso.jsp" || url.port().is_some()
            || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some()
        {
            return None;
        }
        {
            let mut query = url.query_pairs();
            if !matches!(query.next(), Some((name,ticket)) if name=="ticket" && !ticket.is_empty() && ticket.len()<=1024)
                || query.next().is_some()
            {
                return None;
            }
        }
        Some(url)
    }

    async fn school_callback(token: &hnu_query::cas::login::CasToken) -> Result<Zeroizing<String>,String> {
        let mut endpoint = Url::parse(SCHOOL_CAS).expect("fixed HTTPS CAS endpoint");
        endpoint.query_pairs_mut().append_pair("service", SCHOOL_SERVICE);
        match token.get_ticket_url(endpoint.as_str()).await {
            Ok(raw) => {
                let raw = Zeroizing::new(raw);
                let url = school_service_callback(&raw).ok_or("学校没有返回预期的教务选课入口。")?;
                return Ok(Zeroizing::new(url.into()));
            }
            Err(hnu_query::Error::Other(_)) => Err("微湖大的学校登录已过期，请重新登录。".into()),
            Err(_) => Err("统一认证未为选课入口签发票据。".into()),
        }
    }

    fn shell_paths() -> Result<(PathBuf, PathBuf),String> {
        let node = PathBuf::from(std::env::var_os("ProgramFiles").ok_or("无法定位 Windows 程序目录。")?)
            .join("nodejs").join("node.exe");
        if !node.is_file() {
            return Err("联机预览需要安装到 Windows 默认目录的 Node.js。".into());
        }
        let exe = std::env::current_exe().map_err(|_| "无法定位联机预览程序。")?;
        let bundled = exe.with_file_name("node_modules").join("playwright");
        let playwright = [Some(bundled), option_env!("WEIHUDA_ENROLLMENT_PLAYWRIGHT")
            .filter(|path| !path.is_empty()).map(PathBuf::from)]
            .into_iter().flatten()
            .find(|path| path.is_absolute() && path.join("package.json").is_file()
                && path.with_file_name("playwright-core").join("package.json").is_file())
            .ok_or("未找到 Playwright。请解压完整的联机预览包，再从解压目录打开 EXE。")?;
        Ok((node,playwright))
    }

    pub(super) async fn start(
        id: String,
        start_ms: u64,
        progress: Channel<Event>,
        st: State<'_, super::super::AppState>,
    ) -> Result<(), String> {
        let probe = id.is_empty() && start_ms==0;
        if !probe && (!valid_section(&id) || start_ms<=timestamp_ms()) {
            return Err("请核对完整教学班编号和开放时间。".into());
        }
        let (node, playwright) = shell_paths()?;
        let guard = ActiveGuard::reserve()?;
        let epoch = st.generation.load(Ordering::SeqCst);
        st.session_at(epoch).await?.active_token()?;
        if !probe {
            let begin = start_ms.saturating_sub(PREPARE_BEFORE_MS);
            let _ = progress.send(Event {
                phase:"waiting".into(), kind:None, code:Some("scheduled".into()), credit_limit:None,
                http_status:None
            });
            while timestamp_ms()<begin {
                if stopped(epoch,&st) { return Err("联机验收已取消。".into()); }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            if timestamp_ms()>start_ms.saturating_add(SUBMIT_WINDOW_MS) {
                return Err("已超过本次联机验收的时间，未提交。".into());
            }
        }
        if stopped(epoch,&st) { return Err("联机验收已取消。".into()); }
        let token = st.session_at(epoch).await?.active_token()?.clone();
        let account = token.stu_id().to_owned();
        let _ = progress.send(Event {
            phase:"waiting".into(),kind:None,code:Some("cas-request".into()),credit_limit:None,http_status:None
        });
        let ticket = tokio::time::timeout(Duration::from_secs(22), school_callback(&token))
            .await.map_err(|_|"统一认证没有及时返回选课中心票据。")??;
        drop(st.session_at(epoch).await?);

        let payload = Zeroizing::new(serde_json::json!({"ticketUrl":ticket.as_str(),"account":account}).to_string());
        let (requests, mut pending) = tokio::sync::mpsc::unbounded_channel();
        let mut job = tokio::task::spawn_blocking(move || {
            let _guard = guard;
            let mut child;
            {
                let mut slot = ACTIVE.lock().map_err(|_|"无法访问联机验收状态。")?;
                let active = slot.as_mut().ok_or("联机验收已取消。")?;
                if active.cancelled { return Err("联机验收已取消。".to_owned()); }
                child = Command::new(node)
                    .creation_flags(0x0800_0000)
                    .arg("-e").arg(RUNNER).arg("--").arg(id).arg(start_ms.to_string())
                    .env("WEIHUDA_PLAYWRIGHT",playwright)
                    .env_remove("NODE_OPTIONS")
                    .env_remove("NODE_PATH")
                    .env_remove("PWDEBUG")
                    .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
                    .spawn().map_err(|_|"无法启动本机联机窗口。")?;
                let mut input = child.stdin.take().ok_or("无法建立联机会话。")?;
                if writeln!(input,"{}",payload.as_str()).is_err() {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("无法建立联机会话。".to_owned());
                }
                active.input = Some(input);
            }
            let stdout = child.stdout.take().ok_or("无法读取联机验收结果。")?;
            let mut terminal = false;
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if line.len()>4096 {continue}
                let Ok(mut event) = serde_json::from_str::<Event>(&line) else {continue};
                event.credit_limit = event.credit_limit
                    .filter(|limit| event.kind.as_deref()==Some("credit-limit") && (0.0..=999.999).contains(limit));
                event.http_status = event.http_status
                    .filter(|status| event.code.as_deref()==Some("submission-http-error") && (300..=599).contains(status));
                if event.phase=="authorize" {
                    let _ = requests.send(());
                } else if matches!(event.phase.as_str(),"waiting"|"ready"|"dispatching"|"done"|"blocked") {
                    terminal |= event.phase=="done" || event.phase=="blocked" || (probe && event.phase=="ready");
                    let _ = progress.send(event);
                }
            }
            let _ = child.wait();
            if terminal {Ok(())} else {Err("联机验收已结束，未取得学校回执。请勿自动重试。".into())}
        });
        let mut monitor = tokio::time::interval(Duration::from_millis(150));
        let mut permitted = false;
        loop {
            tokio::select! {
                result = &mut job => return result.map_err(|_|"联机验收进程异常。")?,
                Some(()) = pending.recv() => {
                    let now = timestamp_ms();
                    if permitted || probe || now < start_ms || now > start_ms.saturating_add(SUBMIT_WINDOW_MS) {
                        cancel();
                        continue;
                    }
                    permitted = true;
                    let current = st.session_at(epoch).await;
                    if let Ok(session) = current {
                        if session.active_token().is_err() { cancel(); continue }
                        if let Ok(mut active) = ACTIVE.lock()
                            && let Some(run) = active.as_mut()
                            && !run.cancelled
                            && let Some(input) = run.input.as_mut()
                            && input.write_all(b"permit\n").is_err()
                        {
                            run.cancelled = true;
                        }
                    } else { cancel(); }
                },
                _ = monitor.tick() => {
                    if st.generation.load(Ordering::SeqCst)!=epoch { cancel(); }
                },
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn permits_only_the_registered_school_callback() {
            assert!(school_service_callback("http://hdjw.hnu.edu.cn/jsxsd/sso.jsp?ticket=ST-demo").is_some());
            for url in [
                "https://hdjw.hnu.edu.cn/jsxsd/sso.jsp?ticket=ST-demo",
                "http://hdjw.hnu.edu.cn.example.org/jsxsd/sso.jsp?ticket=ST-demo",
                "http://hdjw.hnu.edu.cn/jsxsd/sso.jsp?ticket=ST-demo&next=http://example.org",
                "http://hdjw.hnu.edu.cn/jsxsd/sso.jsp?ticket=ST-demo&ticket=ST-demo",
                "http://hdjw.hnu.edu.cn/gld/sso.jsp?ticket=ST-demo",
            ] {
                assert!(school_service_callback(url).is_none(),"{url}");
            }
        }
    }
}

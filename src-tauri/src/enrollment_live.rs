pub(crate) use windows::SchoolSession;
pub(crate) const MAX_POLICY_BYTES: usize = 1024 * 1024;

mod windows {
    use serde::Deserialize;
    use std::{
        io::{BufRead, BufReader, Write},
        os::windows::process::CommandExt,
        path::{Path, PathBuf},
        process::{ChildStdin, Command, Stdio},
        sync::Mutex,
        time::{Duration, SystemTime, UNIX_EPOCH},
    };
    use url::Url;
    use zeroize::Zeroizing;

    const SCHOOL_SERVICE: &str = "http://hdjw.hnu.edu.cn/jsxsd/sso.jsp";
    const SCHOOL_CAS: &str = "https://cas.hnu.edu.cn/cas/login";
    #[derive(Default)]
    struct Active;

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

    fn timestamp_ms() -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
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

    fn bundled_runtime(resource_dir: Option<&Path>) -> Result<PathBuf, StopReason> {
        let runtime = resource_dir.ok_or(StopReason::SessionUnavailable)?.join("enrollment-runtime");
        let files = ["node.exe", "live-school.cjs", "live-navigation.cjs",
            "node_modules/playwright/package.json", "node_modules/playwright-core/package.json"];
        if files.iter().all(|file| runtime.join(file).is_file()) {
            Ok(runtime)
        } else {
            Err(StopReason::SessionUnavailable)
        }
    }

    use crate::enrollment_plan::{AttemptOutcome, StopReason};

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct QueueEvent {
        phase: String,
        section: Option<String>,
        kind: Option<String>,
        code: Option<String>,
        credit_limit: Option<f64>,
        selected_count: Option<u16>,
        round_ends_at: Option<u64>,
    }

    pub(crate) struct SchoolSession {
        child: std::process::Child,
        input: ChildStdin,
        events: tokio::sync::mpsc::Receiver<QueueEvent>,
        end_ms: u64,
        pub(crate) selected_count: Option<u16>,
        pub(crate) round_ends_at: Option<u64>,
        _guard: ActiveGuard,
    }

    impl SchoolSession {
        pub(crate) async fn connect(
            token: &hnu_query::cas::login::CasToken,
            start_ms: u64,
            end_ms: u64,
            resource_dir: Option<&std::path::Path>,
            policy_module: Option<&[u8]>,
        ) -> Result<Self, StopReason> {
            let guard = ActiveGuard::reserve().map_err(|_| StopReason::SessionUnavailable)?;
            let runtime = bundled_runtime(resource_dir)?;
            let ticket = tokio::time::timeout(Duration::from_secs(22), school_callback(token)).await
                .map_err(|_| StopReason::SessionUnavailable)?
                .map_err(|error| if error.contains("已过期") { StopReason::LoginRequired } else { StopReason::SessionUnavailable })?;
            let mut child = Command::new(runtime.join("node.exe")).creation_flags(0x0800_0000)
                .arg(runtime.join("live-school.cjs")).arg("--queue").arg(start_ms.to_string()).arg(end_ms.to_string())
                .env("WEIHUDA_PLAYWRIGHT", runtime.join("node_modules/playwright"))
                .env_remove("NODE_OPTIONS").env_remove("NODE_PATH").env_remove("PWDEBUG")
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
                .spawn().map_err(|_| StopReason::SessionUnavailable)?;
            let (Some(input), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
                let _ = child.kill();
                let _ = child.wait();
                return Err(StopReason::SessionUnavailable);
            };
            let (sender, events) = tokio::sync::mpsc::channel(8);
            tokio::task::spawn_blocking(move || {
                let mut reader = BufReader::new(stdout);
                let mut line = String::new();
                loop {
                    line.clear();
                    let read = std::io::Read::take(&mut reader, 4096).read_line(&mut line);
                    if !matches!(read, Ok(1..=4096)) || !line.ends_with('\n') { break; }
                    let Ok(event) = serde_json::from_str(&line) else { break; };
                    if sender.blocking_send(event).is_err() { break; }
                }
            });
            let mut session = Self {
                child, input, events, end_ms, selected_count: None, round_ends_at: None, _guard: guard,
            };
            let payload = Zeroizing::new(serde_json::json!({
                "ticketUrl":ticket.as_str(), "account":token.stu_id(),
                "policy":policy_module.map(crate::encode_base64)
            }).to_string());
            writeln!(session.input, "{}", payload.as_str()).map_err(|_| StopReason::SessionUnavailable)?;
            let connect_until = if end_ms == 0 { timestamp_ms().saturating_add(45_000) } else { end_ms };
            loop {
                let event = session.next_event(connect_until).await?;
                match event.phase.as_str() {
                    "ready" if event.code.as_deref() == Some("school-account-verified") => {
                        session.selected_count = event.selected_count;
                        session.round_ends_at = event.round_ends_at;
                        return Ok(session);
                    }
                    "waiting" => {},
                    "blocked" => return Err(queue_stop(event.code.as_deref())),
                    _ => return Err(StopReason::TransportFailed),
                }
            }
        }

        pub(crate) async fn attempt(
            &mut self,
            section: &str,
            permit: impl FnOnce(&mut ChildStdin) -> bool,
        ) -> Result<AttemptOutcome, StopReason> {
            if !valid_section(section) || self.end_ms == 0 { return Err(StopReason::TransportFailed); }
            if timestamp_ms() >= self.end_ms { return Err(StopReason::Deadline); }
            writeln!(self.input, "section {section}").map_err(|_| StopReason::TransportFailed)?;
            let mut permit = Some(permit);
            let mut authorized = false;
            loop {
                let event = self.next_event(self.end_ms).await?;
                if event.phase == "blocked" { return Err(queue_stop(event.code.as_deref())); }
                if event.section.as_deref() != Some(section) { return Err(StopReason::TransportFailed); }
                match event.phase.as_str() {
                    "authorize" => {
                        let grant = permit.take().is_some_and(|authorize| authorize(&mut self.input));
                        if !grant { return Err(StopReason::TransportFailed); }
                        authorized = true;
                    }
                    "dispatching" if authorized && event.code.as_deref() == Some("sent-to-school") => {},
                    "done" => return match event.kind.as_deref() {
                        Some("success") if authorized => Ok(AttemptOutcome::Selected),
                        Some("credit-limit") if authorized => Ok(AttemptOutcome::CreditLimit(event.credit_limit.filter(|limit| (0.0..=999.999).contains(limit)))),
                        Some("round-closed") if authorized => Ok(AttemptOutcome::RoundClosed),
                        Some("unknown") if authorized => Ok(AttemptOutcome::Unconfirmed),
                        Some("full") => Ok(AttemptOutcome::Full),
                        Some("same-course") => Ok(AttemptOutcome::SameCourse),
                        Some("conflict") => Ok(AttemptOutcome::Conflict),
                        Some("schedule-unknown") => Ok(AttemptOutcome::ScheduleUnknown),
                        Some("rejected") if event.code.as_deref() == Some("school-full") => Ok(AttemptOutcome::Full),
                        Some("rejected") => Ok(AttemptOutcome::Rejected),
                        _ => Err(StopReason::TransportFailed),
                    },
                    _ => return Err(StopReason::TransportFailed),
                }
            }
        }

        async fn next_event(&mut self, end_ms: u64) -> Result<QueueEvent, StopReason> {
            let remaining = end_ms.checked_sub(timestamp_ms()).filter(|duration| *duration > 0).ok_or(StopReason::Deadline)?;
            tokio::time::timeout(Duration::from_millis(remaining), self.events.recv()).await
                .map_err(|_| StopReason::Deadline)?.ok_or(StopReason::TransportFailed)
        }
    }

    impl Drop for SchoolSession {
        fn drop(&mut self) {
            let _ = self.input.write_all(b"cancel\n");
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    fn queue_stop(code: Option<&str>) -> StopReason {
        match code {
            Some("school-round-not-open") => StopReason::RoundClosed,
            Some("plan-expired") => StopReason::Deadline,
            Some("school-account-unverified" | "school-login-incomplete") => StopReason::LoginRequired,
            Some("policy-unsupported") => StopReason::PluginPolicyUnavailable,
            Some("school-unreachable" | "school-session-prime-failed" | "school-callback-500" | "school-callback-error-page") => StopReason::SessionUnavailable,
            _ => StopReason::TransportFailed,
        }
    }

    #[cfg(test)]
    mod tests {
        use super::school_service_callback;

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

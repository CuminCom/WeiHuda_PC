//! Official school page isolated from the app webview and plugin capabilities.
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, Window, WindowEvent};
use tauri::webview::{DownloadEvent, NewWindowResponse, WebviewBuilder};
use url::Url;

const LABEL: &str = "official-evaluation";
const TOP: f64 = 64.0;
const ENTRY: &str = "https://hdjw.hnu.edu.cn/pjxt/";

fn allowed(url: &Url) -> bool {
    url.scheme() == "https" && url.port_or_known_default() == Some(443)
        && url.username().is_empty() && url.password().is_none()
        && matches!(url.host_str(), Some("hdjw.hnu.edu.cn" | "webvpn2.hnu.edu.cn" | "cas.hnu.edu.cn"))
}

fn size(window: &Window) -> tauri::Result<LogicalSize<f64>> {
    let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
    Ok(LogicalSize::new(size.width.max(1.0), (size.height - TOP).max(1.0)))
}

pub fn resize(window: &Window, event: &WindowEvent) {
    if window.label() != "main" || !matches!(event, WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }) { return; }
    if let (Some(view), Ok(bounds)) = (window.get_webview(LABEL), size(window)) {
        let _ = view.set_position(LogicalPosition::new(0.0, TOP));
        let _ = view.set_size(bounds);
    }
}

pub fn close(window: &Window, app: &AppHandle, profile: Option<[u8; 16]>) -> Result<(), String> {
    let close_result = window.get_webview(LABEL)
        .map_or(Ok(()), |view| view.close().map_err(|_| "无法关闭教学评价页面。".to_owned()));
    if let Some(profile) = profile { schedule_profile_removal(app.clone(), profile); }
    close_result
}

fn schedule_profile_removal(app: AppHandle, profile: [u8; 16]) {
    tauri::async_runtime::spawn(async move {
        for attempt in 0..8 {
            if app.remove_profile(profile).await.is_ok() { break; }
            tokio::time::sleep(std::time::Duration::from_millis(250 * (attempt + 1))).await;
        }
    });
}

#[tauri::command]
pub async fn evaluation_page(caller: tauri::Webview, open: bool, st: tauri::State<'_, crate::AppState>) -> Result<(), String> {
    if caller.label() != "main" { return Err("仅主界面可打开教学评价。".into()); }
    let window = caller.window();
    // Use the same lock as logout and account replacement.
    let mut session = st.session.lock().await;
    if !open {
        close(&window, &caller.app_handle(), session.evaluation_profile)?;
        session.evaluation_profile = None;
        return Ok(());
    }
    if session.active.is_none() { return Err("请先登录微湖大。".into()); }
    if window.get_webview(LABEL).is_some() { return Ok(()); }
    let data_directory = window.path().app_local_data_dir()
        .map_err(|_| "无法创建独立的评教会话。")?.join("official-evaluation-webview");
    let entry = Url::parse(ENTRY).expect("fixed evaluation entry");
    let (_, profile) = open_isolated(&window, entry, data_directory, allowed)?;
    session.evaluation_profile = Some(profile);
    Ok(())
}

fn open_isolated(
    window: &Window,
    entry: Url,
    data_directory: std::path::PathBuf,
    navigation: impl Fn(&Url) -> bool + Send + 'static,
) -> Result<(tauri::Webview, [u8; 16]), String> {
    let bounds = size(window).map_err(|_| "无法确定教学评价页面大小。")?;
    let mut profile = [0_u8; 16];
    use ring::rand::{SecureRandom, SystemRandom};
    SystemRandom::new().fill(&mut profile).map_err(|_| "无法创建独立的评教会话。")?;
    let app = window.app_handle();
    let view = window.add_child(WebviewBuilder::new(LABEL, WebviewUrl::External(entry))
        .data_directory(data_directory).profile_identifier(profile).incognito(true).devtools(false).disable_drag_drop_handler()
        .on_navigation(navigation)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, event| !matches!(event, DownloadEvent::Requested { .. })),
        LogicalPosition::new(0.0, TOP), bounds)
        .map_err(|err| {
            #[cfg(test)]
            eprintln!("Cannot create fixture child: {err}");
            let _ = err;
            schedule_profile_removal(app.clone(), profile);
            "无法在微湖大内打开教学评价页面。".to_owned()
        })?;
    Ok((view, profile))
}

#[cfg(all(test, windows))]
#[path = "evaluation_page/windows_isolation.rs"]
mod windows_isolation;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_fixed_school_origins_are_allowed() {
        for url in [ENTRY, "https://cas.hnu.edu.cn/cas/login", "https://webvpn2.hnu.edu.cn/"] {
            assert!(allowed(&Url::parse(url).unwrap()));
        }
        for url in ["http://hdjw.hnu.edu.cn/", "https://hdjw.hnu.edu.cn.evil.example/", "https://guest@hdjw.hnu.edu.cn/", "https://cas.hnu.edu.cn:444/", "http://tauri.localhost/"] {
            assert!(!allowed(&Url::parse(url).unwrap()));
        }
    }
}

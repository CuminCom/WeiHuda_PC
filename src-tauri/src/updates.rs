use semver::Version;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::{AppHandle, State, ipc::Channel};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;
use url::Url;

pub const RELEASE_PAGE: &str = "https://github.com/CuminCom/WeiHuda_PC/releases/latest";
const RELEASE_API: &str = "https://api.github.com/repos/CuminCom/WeiHuda_PC/releases/latest";
const DOWNLOAD_ROOT: &str = "https://github.com/CuminCom/WeiHuda_PC/releases/download";
const CHECK_TIMEOUT: Duration = Duration::from_secs(8);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
const CHECK_FAILED: &str = "暂时无法检查更新，请稍后重试或前往 GitHub 查看。";
const INSTALL_FAILED: &str = "下载、签名验证或安装启动失败。可以重试，或前往 GitHub 自行下载安装。";
const UPDATE_BUSY: &str = "已在处理更新，请稍后重试。";

#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    can_install: bool,
}

#[derive(Serialize, Clone)]
#[serde(tag = "stage", rename_all = "camelCase")]
pub enum DownloadProgress {
    Downloading { percent: u8 },
    Verifying,
    Installing,
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
}

impl GitHubRelease {
    fn newer_version(&self, current: &Version) -> Result<Option<Version>, semver::Error> {
        let tag = self.tag_name.strip_prefix('v').unwrap_or(&self.tag_name);
        let version = Version::parse(tag)?;
        Ok((!self.draft
            && !self.prerelease
            && version.pre.is_empty()
            && version.cmp_precedence(current).is_gt())
        .then_some(version))
    }
}

fn signed_updates_enabled(app: &AppHandle) -> bool {
    app.config().identifier == "org.weihuda.desktop"
        && app
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|config| config.get("pubkey"))
            .and_then(|key| key.as_str())
            .is_some_and(|key| !key.trim().is_empty())
}

fn is_release_installer(version: &str, url: &Url) -> bool {
    Version::parse(version).is_ok_and(|v| v.pre.is_empty() && v.build.is_empty())
        && url.as_str() == format!("{DOWNLOAD_ROOT}/v{version}/WeiHuda_PC_{version}_x64-setup.exe")
}

async fn check_github(current: &Version) -> Result<Option<UpdateInfo>, String> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .timeout(CHECK_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("WeiHuda-PC/update-check")
        .build()
        .map_err(|_| CHECK_FAILED)?;
    let response = client
        .get(RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| CHECK_FAILED)?;
    let body = response.bytes().await.map_err(|_| CHECK_FAILED)?;
    let release: GitHubRelease = serde_json::from_slice(&body).map_err(|_| CHECK_FAILED)?;
    let version = release.newer_version(current).map_err(|_| CHECK_FAILED)?;
    Ok(version.map(|version| UpdateInfo {
        version: version.to_string(),
        can_install: false,
    }))
}

#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<Option<UpdateInfo>, String> {
    let mut pending = pending.0.try_lock().map_err(|_| UPDATE_BUSY)?;
    *pending = None;
    if super::PLUGIN_OFFLINE_PREVIEW { return Ok(None); }
    if signed_updates_enabled(&app) {
        let updater = app
            .updater_builder()
            // Tauri's default hook hides the current window before launching NSIS.
            // Keep it visible so an installer launch failure can be shown and retried.
            .on_before_exit(|| {})
            .configure_client(|client| {
                client
                    .https_only(true)
                    .timeout(DOWNLOAD_TIMEOUT)
                    .read_timeout(Duration::from_secs(20))
            })
            .build();
        if let Ok(updater) = updater {
            match tokio::time::timeout(CHECK_TIMEOUT, updater.check()).await {
                Ok(Ok(Some(update))) if is_release_installer(&update.version, &update.download_url) => {
                    let info = UpdateInfo {
                        version: update.version.clone(),
                        can_install: true,
                    };
                    *pending = Some(update);
                    return Ok(Some(info));
                }
                Ok(Ok(None)) => return Ok(None),
                _ => {} // A missing or unusable manifest still allows the manual route.
            }
        }
    }
    check_github(&app.package_info().version).await
}

#[tauri::command]
pub async fn install_update(
    version: String,
    pending: State<'_, PendingUpdate>,
    progress: Channel<DownloadProgress>,
) -> Result<(), String> {
    let pending = pending.0.try_lock().map_err(|_| UPDATE_BUSY)?;
    let update = pending
        .as_ref()
        .filter(|update| update.version == version)
        .ok_or("暂时没有匹配的应用内更新，请重新检查。")?;
    let mut received = 0u64;
    let mut last_percent = 0;
    let bytes = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                if let Some(total) = total.filter(|total| *total > 0) {
                    let percent = (received.saturating_mul(100) / total).min(100) as u8;
                    if percent > last_percent {
                        last_percent = percent;
                        let _ = progress.send(DownloadProgress::Downloading { percent });
                    }
                }
            },
            || { let _ = progress.send(DownloadProgress::Verifying); },
        )
        .await
        .map_err(|_| INSTALL_FAILED)?;
    let _ = progress.send(DownloadProgress::Installing);
    update.install(bytes).map_err(|_| INSTALL_FAILED.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_check_only_offers_a_newer_stable_version() {
        let current = Version::parse("0.1.9").unwrap();
        let mut release = GitHubRelease {
            tag_name: "v0.1.10".into(),
            draft: false,
            prerelease: false,
        };
        assert_eq!(release.newer_version(&current).unwrap(), Some(Version::parse("0.1.10").unwrap()));
        release.draft = true;
        assert_eq!(release.newer_version(&current).unwrap(), None);
        release.draft = false;
        release.prerelease = true;
        assert_eq!(release.newer_version(&current).unwrap(), None);
        release.prerelease = false;
        for tag in ["v0.1.8", "v0.1.9", "v0.1.9+build", "v0.1.10-rc.1"] {
            release.tag_name = tag.into();
            assert_eq!(release.newer_version(&current).unwrap(), None);
        }
        release.tag_name = "update".into();
        assert!(release.newer_version(&current).is_err());
    }

    #[test]
    fn in_app_update_accepts_only_the_pinned_windows_release_asset() {
        let url = format!("{DOWNLOAD_ROOT}/v0.1.10/WeiHuda_PC_0.1.10_x64-setup.exe");
        assert!(is_release_installer("0.1.10", &Url::parse(&url).unwrap()));
        assert!(!is_release_installer("0.1.11", &Url::parse(&url).unwrap()));
        for invalid in [
            url.replace("https:", "http:"),
            url.replace("CuminCom", "another-owner"),
            format!("{url}?redirect=1"),
        ] {
            assert!(!is_release_installer("0.1.10", &Url::parse(&invalid).unwrap()));
        }
    }
}

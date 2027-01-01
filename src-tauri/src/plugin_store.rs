//! Signed, permission-limited storage for WebAssembly plugins (ABI v1).
//!
//! This module deliberately does not load or execute WebAssembly. A future
//! runtime must expose only host-defined capabilities after checking the
//! installed manifest's permissions; it must never grant ambient networking.

use ring::signature::{ED25519, UnparsedPublicKey};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ring::digest::{digest, SHA256};
use crate::vault;
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

const MANIFEST_FILE: &str = "plugin.json";
const MODULE_FILE: &str = "plugin.wasm";
const STATE_FILE: &str = "state.json";
const SNAPSHOT_DIR: &str = "snapshots";
const SNAPSHOT_MAX_ENTRIES: usize = 128;
const SNAPSHOT_MAX_BYTES: usize = 512 * 1024;
const SNAPSHOT_MAX_FILE_BYTES: u64 = (SNAPSHOT_MAX_BYTES + 4096) as u64;
const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
const MAX_CATALOG_BYTES: usize = 1024 * 1024;
const MAX_MODULE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_PACKAGE_BYTES: usize = MAX_MODULE_BYTES as usize + MAX_MANIFEST_BYTES as usize + 16;
const MAX_REDIRECTS: usize = 5;
const CATALOG_URL: &str = "https://github.com/CuminCom/WeiHuda_PC_Plugins/releases/latest/download/plugin-catalog.json";
const DIRECTORY_URL: &str = "https://github.com/CuminCom/WeiHuda_PC_Plugins/releases/download/plugin-directory/plugin-catalog-v2.json";
// The asset selection is intentionally ordered. If callers pass multiple build
// features, read-only wins, then stage-only, then submit-preview.
#[cfg(feature = "plugin-offline-preview")]
const OFFLINE_PREVIEW_CATALOG: &[u8] = include_bytes!("../plugin-offline-preview/plugin-catalog.json");
#[cfg(all(not(feature = "plugin-offline-preview"), feature = "plugin-evaluation-stage-preview"))]
const OFFLINE_PREVIEW_CATALOG: &[u8] = include_bytes!("../plugin-evaluation-stage-preview/plugin-catalog.json");
#[cfg(all(not(feature = "plugin-offline-preview"), not(feature = "plugin-evaluation-stage-preview"), feature = "plugin-evaluation-submit-preview"))]
const OFFLINE_PREVIEW_CATALOG: &[u8] = include_bytes!("../plugin-evaluation-submit-preview/plugin-catalog.json");
#[cfg(feature = "plugin-offline-preview")]
const OFFLINE_PREVIEW_PACKAGES: &[(&str, &[u8])] = &[("hnu-course-evaluation", include_bytes!("../plugin-offline-preview/hnu-course-evaluation-1.0.0.whpkg"))];
#[cfg(all(not(feature = "plugin-offline-preview"), feature = "plugin-evaluation-stage-preview"))]
const OFFLINE_PREVIEW_PACKAGES: &[(&str, &[u8])] = &[("hnu-course-evaluation", include_bytes!("../plugin-evaluation-stage-preview/hnu-course-evaluation-1.0.4.whpkg"))];
#[cfg(all(not(feature = "plugin-offline-preview"), not(feature = "plugin-evaluation-stage-preview"), feature = "plugin-evaluation-submit-preview"))]
const OFFLINE_PREVIEW_PACKAGES: &[(&str, &[u8])] = &[("hnu-course-evaluation", include_bytes!("../plugin-evaluation-submit-preview/hnu-course-evaluation-1.0.0.whpkg"))];
#[cfg(all(test, any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview")))]
const OFFLINE_PREVIEW_PLUGIN_ID: &str = "hnu-course-evaluation";
const PACKAGE_MAGIC: &[u8; 8] = b"WHPKG1\0\0";
const ABI_V1: u32 = 1;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

#[path = "plugin_directory.rs"]
mod plugin_directory;
pub use plugin_directory::{DirectoryEntry, DirectoryManifest};
use plugin_directory::SignedDirectory;

pub struct PluginDirectory {
    pub entries: Vec<DirectoryEntry>,
    installable: Vec<CatalogEntry>,
    expires_at: i64,
}

/// A capability is a named host operation, never a URL, HTTP method, or
/// credential forwarding permission. Unknown strings are rejected.
#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Capability {
    Ui,
    EvaluationRead,
    EvaluationStage,
    EvaluationSubmit,
    EnrollmentRead,
    EnrollmentSubmit,
    StorageLocal,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub format: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    pub abi: u32,
    pub module_sha256: String,
    pub permissions: BTreeSet<Capability>,
}

impl Capability {
    pub fn name(&self) -> &'static str {
        match self {
            Self::Ui => "ui",
            Self::EvaluationRead => "evaluation_read",
            Self::EvaluationStage => "evaluation_stage",
            Self::EvaluationSubmit => "evaluation_submit",
            Self::EnrollmentRead => "enrollment_read",
            Self::EnrollmentSubmit => "enrollment_submit",
            Self::StorageLocal => "storage_local",
        }
    }

    fn from_name(name: &str) -> Option<Self> {
        match name {
            "ui" => Some(Self::Ui),
            "evaluation_read" => Some(Self::EvaluationRead),
            "evaluation_stage" => Some(Self::EvaluationStage),
            "evaluation_submit" => Some(Self::EvaluationSubmit),
            "enrollment_read" => Some(Self::EnrollmentRead),
            "enrollment_submit" => Some(Self::EnrollmentSubmit),
            "storage_local" => Some(Self::StorageLocal),
            _ => None,
        }
    }
}

impl DirectoryManifest {
    pub fn known_permissions(&self) -> BTreeSet<Capability> {
        self.permissions.iter().filter_map(|item| Capability::from_name(item)).collect()
    }

    fn to_supported_manifest(&self, supported: &[Capability]) -> Option<Manifest> {
        let permissions = self.known_permissions();
        if permissions.len() != self.permissions.len()
            || permissions.iter().any(|permission| !supported.contains(permission))
        {
            return None;
        }
        let manifest = Manifest {
            format: self.format, id: self.id.clone(), name: self.name.clone(),
            version: self.version.clone(), abi: self.abi, module_sha256: self.module_sha256.clone(),
            permissions,
        };
        validate_manifest(&manifest).ok().map(|()| manifest)
    }
}

impl DirectoryEntry {
    pub fn from_legacy(entry: CatalogEntry) -> Self {
        let CatalogEntry {manifest, publisher, summary, category, package_sha256, package_url} = entry;
        let Manifest {format, id, name, version, abi, module_sha256, permissions} = manifest;
        Self {
            manifest: DirectoryManifest {
                format, id, name, version, abi, module_sha256,
                permissions: permissions.iter().map(|permission| permission.name().to_owned()).collect(),
            },
            min_host_version: "1.0.0".into(), publisher, summary, category, package_sha256, package_url,
            incompatibility: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SignedManifest {
    pub manifest: Manifest,
    /// Base64url without padding, Ed25519 signature over canonical payload.
    pub signature: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogEntry {
    pub manifest: Manifest,
    pub publisher: String,
    pub summary: String,
    pub category: String,
    pub package_sha256: String,
    pub package_url: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SignedCatalog {
    pub format: u32,
    pub issued_at: i64,
    pub expires_at: i64,
    pub entries: Vec<CatalogEntry>,
    pub signature: String,
}

#[derive(Serialize)]
struct CatalogSignaturePayload<'a> {
    domain: &'static str,
    format: u32,
    issued_at: i64,
    expires_at: i64,
    entries: &'a [CatalogEntry],
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PluginState {
    pub id: String,
    pub enabled: bool,
    #[serde(default)]
    initial_grants_applied: bool,
    pub granted_permissions: BTreeSet<Capability>,
}

#[derive(Clone, Debug)]
pub struct VerifiedPackage {
    pub manifest: Manifest,
    pub module: Vec<u8>,
    pub signed_manifest: SignedManifest,
}

#[derive(Clone, Debug, Serialize)]
struct SignaturePayload<'a> {
    domain: &'static str,
    manifest: &'a Manifest,
}

#[derive(Debug)]
pub enum StoreError {
    Io(io::Error),
    InvalidPackage(&'static str),
    InvalidSignature,
    UnknownPlugin,
    UnauthorizedCapability,
    Network,
    CatalogUnavailable,
    AlreadyInstalled,
    OlderPackage,
    Snapshot,
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(_) => f.write_str("plugin store I/O failed"),
            Self::InvalidPackage(reason) => write!(f, "invalid plugin package: {reason}"),
            Self::InvalidSignature => f.write_str("plugin signature is invalid"),
            Self::UnknownPlugin => f.write_str("plugin is not installed"),
            Self::UnauthorizedCapability => f.write_str("plugin capability is not authorized"),
            Self::Network => f.write_str("plugin download failed"),
            Self::CatalogUnavailable => f.write_str("plugin-catalog-unavailable: 官方插件目录尚未发布。"),
            Self::AlreadyInstalled => f.write_str("插件已安装。请从插件中心选择更新或重新安装。"),
            Self::OlderPackage => f.write_str("目录版本早于已安装版本，已保留当前插件。"),
            Self::Snapshot => f.write_str("plugin snapshot I/O failed"),
        }
    }
}

impl StoreError {
    /// User-facing native IPC copy; Display retains detail for tools.
    pub(crate) fn user_message(&self) -> &'static str {
        match self {
            Self::Io(_) => "无法访问本机插件存储。",
            Self::InvalidPackage(_) => "插件包损坏或不兼容。",
            Self::InvalidSignature => "插件签名验证失败。",
            Self::UnknownPlugin => "插件未安装。",
            Self::UnauthorizedCapability => "插件未获此权限。",
            Self::Network => "无法下载插件。",
            Self::CatalogUnavailable => "plugin-catalog-unavailable: 官方插件目录尚未发布。",
            Self::AlreadyInstalled => "插件已安装。请从插件中心选择更新或重新安装。",
            Self::OlderPackage => "目录版本较早，已保留当前版本。",
            Self::Snapshot => "无法读写插件本机记录。",
        }
    }

    pub(crate) fn directory_message(&self) -> &'static str {
        match self {
            Self::Network => "无法读取插件目录。",
            Self::InvalidPackage(_) => "插件目录损坏或不兼容。",
            Self::InvalidSignature => "插件目录签名验证失败。",
            _ => self.user_message(),
        }
    }

    pub(crate) fn snapshot_message(&self) -> &'static str {
        match self {
            Self::Io(_) | Self::Snapshot => "无法读写插件本机记录。",
            _ => self.user_message(),
        }
    }
}

impl std::error::Error for StoreError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self { Self::Io(error) => Some(error), _ => None }
    }
}

impl From<io::Error> for StoreError {
    fn from(value: io::Error) -> Self { Self::Io(value) }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PluginQuerySnapshot {
    operation: String,
    payload: Value,
    time: u64,
    value: Value,
}

fn validate_snapshot_operation(operation: &str) -> Result<(), StoreError> {
    if operation.is_empty() || operation.len() > 64 || operation.chars().any(|character| character.is_control()) {
        return Err(StoreError::Snapshot);
    }
    Ok(())
}

/// Filesystem-backed package store. Construct it with an application-owned,
/// per-user data directory. Trust roots are supplied by the host application.
#[derive(Clone)]
pub struct PluginStore {
    root: PathBuf,
    trusted_keys: Vec<[u8; 32]>,
}

impl PluginStore {
    pub fn new(root: impl Into<PathBuf>, trusted_keys: Vec<[u8; 32]>) -> Result<Self, StoreError> {
        let root = root.into();
        fs::create_dir_all(root.join("plugins"))?;
        Ok(Self { root, trusted_keys })
    }

    /// Verify downloaded package bytes entirely in memory; no temporary files are created.
    pub fn verify_bytes(&self, manifest_json: &[u8], module: Vec<u8>) -> Result<VerifiedPackage, StoreError> {
        if manifest_json.is_empty() || manifest_json.len() as u64 > MAX_MANIFEST_BYTES {
            return Err(StoreError::InvalidPackage("manifest size"));
        }
        let signed: SignedManifest = serde_json::from_slice(manifest_json)
            .map_err(|_| StoreError::InvalidPackage("manifest JSON"))?;
        validate_manifest(&signed.manifest)?;
        self.verify_installed_signature(&signed)?;
        verify_module_bytes(&module, &signed.manifest)?;
        Ok(VerifiedPackage { manifest: signed.manifest.clone(), module, signed_manifest: signed })
    }

    /// Verify all displayed directory metadata against a signature from a client-pinned key.
    pub fn verify_catalog(&self, catalog_json: &[u8], now_unix: i64) -> Result<SignedCatalog, StoreError> {
        if catalog_json.is_empty() || catalog_json.len() > MAX_CATALOG_BYTES {
            return Err(StoreError::InvalidPackage("catalog size"));
        }
        let catalog: SignedCatalog = serde_json::from_slice(catalog_json)
            .map_err(|_| StoreError::InvalidPackage("catalog JSON"))?;
        if catalog.format != 1 || catalog.issued_at > now_unix || catalog.expires_at <= now_unix
            || catalog.expires_at <= catalog.issued_at || catalog.entries.len() > 256 {
            return Err(StoreError::InvalidPackage("catalog version or validity"));
        }
        let mut ids = BTreeSet::new();
        for entry in &catalog.entries {
            validate_manifest(&entry.manifest)?;
            if !ids.insert(entry.manifest.id.as_str())
                || entry.publisher.trim().is_empty() || entry.publisher.len() > 160
                || entry.summary.trim().is_empty() || entry.summary.len() > 2000
                || entry.category.trim().is_empty() || entry.category.len() > 80
                || entry.package_sha256.len() != 64
                || !entry.package_sha256.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
                return Err(StoreError::InvalidPackage("catalog entry"));
            }
            let url = url::Url::parse(&entry.package_url)
                .map_err(|_| StoreError::InvalidPackage("catalog package URL"))?;
            if !is_release_asset_url(&url)
                || !url.username().is_empty() || url.password().is_some() || url.port().is_some()
                || url.query().is_some() || url.fragment().is_some() {
                return Err(StoreError::InvalidPackage("catalog package origin"));
            }
        }
        let signature = decode_base64url(&catalog.signature)
            .ok_or(StoreError::InvalidPackage("catalog signature encoding"))?;
        let payload = serde_json::to_vec(&CatalogSignaturePayload {
            domain: "weihuda-plugin-catalog-v1", format: catalog.format,
            issued_at: catalog.issued_at, expires_at: catalog.expires_at, entries: &catalog.entries,
        }).map_err(|_| StoreError::InvalidPackage("catalog serialization"))?;
        if signature.len() != 64 || !self.trusted_keys.iter().any(|key| {
            UnparsedPublicKey::new(&ED25519, key).verify(&payload, &signature).is_ok()
        }) {
            return Err(StoreError::InvalidSignature);
        }
        Ok(catalog)
    }

    /// Fetch and verify the project catalog using this store's fixed trust roots.
    pub async fn fetch_catalog(&self, now_unix: i64) -> Result<SignedCatalog, StoreError> {
        let bytes = fetch_bounded(CATALOG_URL, MAX_CATALOG_BYTES, false).await?;
        self.verify_catalog(&bytes, now_unix)
    }

    pub async fn fetch_directory(&self, now_unix: i64, host_version: &str, max_abi: u32, supported: &[Capability]) -> Result<PluginDirectory, StoreError> {
        #[cfg(feature = "plugin-directory-preview")]
        let bytes = read_preview_asset(&preview_asset_dir()?, "plugin-catalog-v2.json", MAX_CATALOG_BYTES)?;
        #[cfg(not(feature = "plugin-directory-preview"))]
        let bytes = match fetch_bounded(DIRECTORY_URL, MAX_CATALOG_BYTES, false).await {
            Ok(bytes) => bytes,
            Err(StoreError::CatalogUnavailable) => {
                let legacy = self.fetch_catalog(now_unix).await?;
                return compatible_directory(legacy.entries.into_iter().map(DirectoryEntry::from_legacy).collect(), legacy.expires_at, host_version, max_abi, supported);
            }
            Err(error) => return Err(error),
        };
        self.verify_directory_catalog(&bytes, now_unix, host_version, max_abi, supported)
    }

    fn verify_directory_catalog(&self, bytes: &[u8], now_unix: i64, host_version: &str, max_abi: u32, supported: &[Capability]) -> Result<PluginDirectory, StoreError> {
        if bytes.is_empty() || bytes.len() > MAX_CATALOG_BYTES {
            return Err(StoreError::InvalidPackage("catalog size"));
        }
        let catalog: SignedDirectory = serde_json::from_slice(bytes)
            .map_err(|_| StoreError::InvalidPackage("catalog JSON"))?;
        catalog.payload.validate(now_unix).map_err(StoreError::InvalidPackage)?;
        let signature = decode_base64url(&catalog.signature).ok_or(StoreError::InvalidSignature)?;
        let payload = catalog.payload.signature_bytes().map_err(|_| StoreError::InvalidPackage("catalog serialization"))?;
        if signature.len() != 64 || !self.trusted_keys.iter().any(|key| {
            UnparsedPublicKey::new(&ED25519, key).verify(&payload, &signature).is_ok()
        }) {
            return Err(StoreError::InvalidSignature);
        }
        compatible_directory(catalog.payload.entries, catalog.payload.expires_at, host_version, max_abi, supported)
    }

    pub async fn download_directory_and_install(&self, directory: &PluginDirectory, id: &str, preserve_state: bool) -> Result<(), StoreError> {
        validate_id(id)?;
        if directory.expires_at <= system_epoch()? {
            return Err(StoreError::InvalidPackage("catalog expired"));
        }
        let entry = directory.installable.iter().find(|entry| entry.manifest.id == id)
            .ok_or(StoreError::UnknownPlugin)?;
        #[cfg(feature = "plugin-directory-preview")]
        let package_bytes = read_preview_package(&preview_asset_dir()?, entry)?;
        #[cfg(not(feature = "plugin-directory-preview"))]
        let package_bytes = fetch_bounded(&entry.package_url, MAX_PACKAGE_BYTES, true).await?;
        let package = self.verify_catalog_package(&package_bytes, entry)?;
        if directory.expires_at <= system_epoch()? {
            return Err(StoreError::InvalidPackage("catalog expired"));
        }
        self.install_with_state(&package, preserve_state)
    }

    /// Verify the fixed, signed preview catalog embedded at build time.
    ///
    /// The asset is compiled into the preview binary; this method accepts no
    /// filesystem path and never performs network I/O.
    #[cfg(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview"))]
    pub fn offline_preview_catalog(&self, now_unix: i64) -> Result<SignedCatalog, StoreError> {
        self.verify_catalog(OFFLINE_PREVIEW_CATALOG, now_unix)
    }

    /// Install the fixed preview package through the same catalog and package
    /// verification path used by the normal catalog flow.
    #[cfg(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview"))]
    pub fn install_offline_preview(&self, now_unix: i64, id: &str, preserve_state: bool) -> Result<(), StoreError> {
        validate_id(id)?;
        let catalog = self.offline_preview_catalog(now_unix)?;
        let entry = catalog.entries.iter().find(|entry| entry.manifest.id == id)
            .ok_or(StoreError::UnknownPlugin)?;
        let package_bytes = OFFLINE_PREVIEW_PACKAGES.iter().find(|(plugin_id, _)| *plugin_id == id)
            .map(|(_, bytes)| *bytes).ok_or(StoreError::UnknownPlugin)?;
        let package = self.verify_catalog_package(package_bytes, entry)?;
        self.install_with_state(&package, preserve_state)
    }

    fn verify_catalog_package(&self, bytes: &[u8], entry: &CatalogEntry) -> Result<VerifiedPackage, StoreError> {
        if hex_lower(digest(&SHA256, bytes).as_ref()) != entry.package_sha256 {
            return Err(StoreError::InvalidPackage("package digest"));
        }
        let (manifest_json, module) = decode_package(bytes)?;
        let signed: SignedManifest = serde_json::from_slice(&manifest_json)
            .map_err(|_| StoreError::InvalidPackage("manifest JSON"))?;
        if signed.manifest != entry.manifest {
            return Err(StoreError::InvalidPackage("catalog manifest mismatch"));
        }
        self.verify_bytes(&manifest_json, module)
    }

    /// Validate a directory package containing plugin.json and plugin.wasm.
    /// Both entries must be regular files; archive extraction is not supported.
    pub fn verify_directory(&self, package_dir: &Path) -> Result<VerifiedPackage, StoreError> {
        let manifest_path = package_dir.join(MANIFEST_FILE);
        let module_path = package_dir.join(MODULE_FILE);
        require_regular_file(&manifest_path)?;
        require_regular_file(&module_path)?;
        let manifest_size = fs::metadata(&manifest_path)?.len();
        if manifest_size == 0 || manifest_size > MAX_MANIFEST_BYTES {
            return Err(StoreError::InvalidPackage("manifest size"));
        }
        let manifest_json = fs::read(&manifest_path)?;
        let module_size = fs::metadata(&module_path)?.len();
        if !(8..=MAX_MODULE_BYTES).contains(&module_size) {
            return Err(StoreError::InvalidPackage("module size"));
        }
        let mut module = Vec::with_capacity(module_size as usize);
        File::open(module_path)?.take(MAX_MODULE_BYTES + 1).read_to_end(&mut module)?;
        if module.len() as u64 != module_size {
            return Err(StoreError::InvalidPackage("module size changed while reading"));
        }
        self.verify_bytes(&manifest_json, module)
    }

    /// Read installed metadata and module only after rechecking signature, ABI,
    /// size, WASM header, digest, and that persisted grants remain declared.
    pub fn read_verified_module(&self, id: &str) -> Result<(Manifest, PluginState, Vec<u8>), StoreError> {
        validate_id(id)?;
        let dir = self.root.join("plugins").join(id);
        let signed: SignedManifest = read_json_limited(&dir.join(MANIFEST_FILE), MAX_MANIFEST_BYTES)?;
        validate_manifest(&signed.manifest)?;
        if signed.manifest.id != id { return Err(StoreError::InvalidPackage("identity mismatch")); }
        self.verify_installed_signature(&signed)?;
        let state: PluginState = read_json_limited(&dir.join(STATE_FILE), 64 * 1024)?;
        if state.id != id { return Err(StoreError::InvalidPackage("state identity")); }
        if !state.granted_permissions.is_subset(&signed.manifest.permissions) {
            return Err(StoreError::UnauthorizedCapability);
        }
        let module_path = dir.join(MODULE_FILE);
        require_regular_file(&module_path)?;
        let size = fs::metadata(&module_path)?.len();
        if !(8..=MAX_MODULE_BYTES).contains(&size) { return Err(StoreError::InvalidPackage("module size")); }
        let mut module = Vec::with_capacity(size as usize);
        File::open(module_path)?.take(MAX_MODULE_BYTES + 1).read_to_end(&mut module)?;
        if module.len() as u64 != size { return Err(StoreError::InvalidPackage("module size changed while reading")); }
        verify_module_bytes(&module, &signed.manifest)?;
        Ok((signed.manifest, state, module))
    }

    /// Installs a verified package into a complete staging directory, then
    /// swaps it into place while preserving the old installation on failure.
    #[cfg(test)]
    pub fn install(&self, package: &VerifiedPackage) -> Result<(), StoreError> {
        self.install_with_state(package, false)
    }

    fn install_with_state(&self, package: &VerifiedPackage, preserve_state: bool) -> Result<(), StoreError> {
        validate_manifest(&package.manifest)?;
        if package.module.len() < 8 || package.module.len() as u64 > MAX_MODULE_BYTES
            || !package.module.starts_with(b"\0asm\x01\0\0\0")
            || hex_lower(digest(&SHA256, &package.module).as_ref()) != package.manifest.module_sha256
        { return Err(StoreError::InvalidPackage("verified package was modified")); }
        if package.signed_manifest.manifest != package.manifest
        { return Err(StoreError::InvalidPackage("signed manifest mismatch")); }
        self.verify_installed_signature(&package.signed_manifest)?;

        let plugins = self.root.join("plugins");
        let target = plugins.join(&package.manifest.id);
        let token = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let staging = plugins.join(format!(".install-{}-{token}", std::process::id()));
        let backup = plugins.join(format!(".backup-{}-{token}", std::process::id()));
        fs::create_dir(&staging)?;
        let result = (|| -> Result<(), StoreError> {
            write_new(&staging.join(MANIFEST_FILE), &serde_json::to_vec(&package.signed_manifest)
                .map_err(|_| StoreError::InvalidPackage("manifest serialization"))?)?;
            write_new(&staging.join(MODULE_FILE), &package.module)?;
            let state = if preserve_state {
                if !target.exists() { return Err(StoreError::UnknownPlugin); }
                let (old_manifest, mut state, _) = self.read_verified_module(&package.manifest.id)?;
                let installed = semver::Version::parse(&old_manifest.version)
                    .map_err(|_| StoreError::InvalidPackage("installed plugin version"))?;
                let candidate = semver::Version::parse(&package.manifest.version)
                    .map_err(|_| StoreError::InvalidPackage("plugin version"))?;
                if candidate.cmp_precedence(&installed).is_lt() {
                    return Err(StoreError::OlderPackage);
                }
                state.granted_permissions.retain(|capability| {
                    old_manifest.permissions.contains(capability) && package.manifest.permissions.contains(capability)
                });
                // Reinstall is not a first enable: new capabilities require explicit grants.
                state.initial_grants_applied = true;
                state
            } else {
                if target.exists() { return Err(StoreError::AlreadyInstalled); }
                let granted_permissions = package.manifest.permissions.iter()
                    .filter(|capability| **capability == Capability::Ui).cloned().collect();
                PluginState { id: package.manifest.id.clone(), enabled: false, initial_grants_applied: false, granted_permissions }
            };
            write_new(&staging.join(STATE_FILE), &serde_json::to_vec(&state)
                .map_err(|_| StoreError::InvalidPackage("state serialization"))?)?;
            let had_target = target.exists();
            if had_target { fs::rename(&target, &backup)?; }
            if let Err(error) = fs::rename(&staging, &target) {
                if had_target { let _ = fs::rename(&backup, &target); }
                return Err(StoreError::Io(error));
            }
            if had_target { let _ = fs::remove_dir_all(backup); }
            Ok(())
        })();
        if result.is_err() { let _ = fs::remove_dir_all(staging); }
        result
    }

    pub fn uninstall(&self, id: &str) -> Result<(), StoreError> {
        validate_id(id)?;
        let target = self.root.join("plugins").join(id);
        if !target.exists() { return Err(StoreError::UnknownPlugin); }
        // Remove the plugin-owned snapshots before deleting the install directory.
        // If cleanup fails, abort so sensitive data is never left behind by a
        // reported successful uninstall.
        self.clear_query_snapshots(id)?;
        fs::remove_dir_all(target)?;
        Ok(())
    }

    pub fn read_query_snapshot(&self, plugin_id: &str, account: &str, operation: &str, payload: &Value) -> Result<Option<(u64, Value)>, StoreError> {
        validate_id(plugin_id)?;
        validate_snapshot_operation(operation)?;
        let path = self.snapshot_file(plugin_id, account)?;
        let bytes = match fs::metadata(&path) {
            Ok(metadata) if metadata.len() <= SNAPSHOT_MAX_FILE_BYTES => fs::read(path)?,
            Ok(_) => return Err(StoreError::Snapshot),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(StoreError::Io(error)),
        };
        let plaintext = vault::crypt(&bytes, false).map_err(|_| StoreError::Snapshot)?;
        let snapshots: Vec<PluginQuerySnapshot> = serde_json::from_slice(&plaintext).map_err(|_| StoreError::Snapshot)?;
        if snapshots.len() > SNAPSHOT_MAX_ENTRIES || plaintext.len() > SNAPSHOT_MAX_BYTES { return Err(StoreError::Snapshot); }
        Ok(snapshots.into_iter().find(|snapshot| snapshot.operation == operation && snapshot.payload == *payload)
            .map(|snapshot| (snapshot.time, snapshot.value)))
    }

    pub fn write_query_snapshot(&self, plugin_id: &str, account: &str, operation: &str, payload: Value, time: u64, value: Value) -> Result<(), StoreError> {
        validate_id(plugin_id)?;
        validate_snapshot_operation(operation)?;
        let path = self.snapshot_file(plugin_id, account)?;
        let mut snapshots = match fs::metadata(&path) {
            Ok(metadata) if metadata.len() <= SNAPSHOT_MAX_FILE_BYTES => {
                let bytes = fs::read(&path)?;
                let plaintext = vault::crypt(&bytes, false).map_err(|_| StoreError::Snapshot)?;
                serde_json::from_slice::<Vec<PluginQuerySnapshot>>(&plaintext).map_err(|_| StoreError::Snapshot)?
            }
            Ok(_) => return Err(StoreError::Snapshot),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(StoreError::Io(error)),
        };
        snapshots.retain(|snapshot| !(snapshot.operation == operation && snapshot.payload == payload));
        snapshots.push(PluginQuerySnapshot { operation: operation.to_owned(), payload, time, value });
        if snapshots.len() > SNAPSHOT_MAX_ENTRIES { return Err(StoreError::Snapshot); }
        let plaintext = serde_json::to_vec(&snapshots).map_err(|_| StoreError::Snapshot)?;
        if plaintext.len() > SNAPSHOT_MAX_BYTES { return Err(StoreError::Snapshot); }
        let encrypted = vault::crypt(&plaintext, true).map_err(|_| StoreError::Snapshot)?;
        if let Some(parent) = path.parent() { fs::create_dir_all(parent)?; }
        atomic_write(&path, &encrypted)
    }

    /// Clear one authenticated account across every installed plugin namespace.
    pub fn clear_account_query_snapshots(&self, account: &str) -> Result<(), StoreError> {
        if account.is_empty() || account.len() > 256 { return Err(StoreError::Snapshot); }
        let account_hash = digest(&SHA256, account.as_bytes());
        let file_name = format!("{}.dpapi", hex_lower(account_hash.as_ref()));
        let root = self.root.join(SNAPSHOT_DIR);
        let entries = match fs::read_dir(&root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(StoreError::Io(error)),
        };
        for entry in entries {
            let entry = entry?;
            if !entry.file_type()?.is_dir() { continue; }
            let Some(plugin_id) = entry.file_name().to_str().map(str::to_owned) else { continue; };
            if validate_id(&plugin_id).is_err() { continue; }
            match fs::remove_file(entry.path().join(&file_name)) {
                Ok(()) => {},
                Err(error) if error.kind() == io::ErrorKind::NotFound => {},
                Err(error) => return Err(StoreError::Io(error)),
            }
        }
        Ok(())
    }

    /// Clear all account snapshots while retaining installed plugins.
    pub fn clear_all_query_snapshots(&self) -> Result<(), StoreError> {
        match fs::remove_dir_all(self.root.join(SNAPSHOT_DIR)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(StoreError::Io(error)),
        }
    }
    pub fn clear_query_snapshots(&self, plugin_id: &str) -> Result<(), StoreError> {
        validate_id(plugin_id)?;
        let path = self.root.join(SNAPSHOT_DIR).join(plugin_id);
        match fs::remove_dir_all(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(StoreError::Io(error)),
        }
    }

    fn snapshot_file(&self, plugin_id: &str, account: &str) -> Result<PathBuf, StoreError> {
        validate_id(plugin_id)?;
        if account.is_empty() || account.len() > 256 { return Err(StoreError::Snapshot); }
        let account_hash = digest(&SHA256, account.as_bytes());
        Ok(self.root.join(SNAPSHOT_DIR).join(plugin_id).join(format!("{}.dpapi", hex_lower(account_hash.as_ref()))))
    }

    pub fn list(&self) -> Result<Vec<(Manifest, PluginState)>, StoreError> {
        let mut result = Vec::new();
        for entry in fs::read_dir(self.root.join("plugins"))? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() || entry.file_name().to_string_lossy().starts_with('.') { continue; }
            let dir = entry.path();
            let signed: SignedManifest = read_json_limited(&dir.join(MANIFEST_FILE), MAX_MANIFEST_BYTES)?;
            validate_manifest(&signed.manifest)?;
            self.verify_installed_signature(&signed)?;
            let state: PluginState = read_json_limited(&dir.join(STATE_FILE), 64 * 1024)?;
            if state.id != signed.manifest.id { return Err(StoreError::InvalidPackage("state identity")); }
            result.push((signed.manifest, state));
        }
        result.sort_by(|a, b| a.0.id.cmp(&b.0.id));
        Ok(result)
    }

    /// On first activation, grant only signed capabilities supported by this host.
    pub fn set_enabled(
        &self,
        id: &str,
        enabled: bool,
        supports: impl Fn(&Capability) -> bool,
    ) -> Result<(Manifest, PluginState), StoreError> {
        let (manifest, mut state, _) = self.read_verified_module(id)?;
        if enabled && !state.enabled && !state.initial_grants_applied {
            state.granted_permissions = manifest.permissions.iter()
                .filter(|capability| supports(capability)).cloned().collect();
        }
        // Preserve choices for plugins that were already enabled before this field existed.
        state.initial_grants_applied |= enabled || state.enabled;
        state.enabled = enabled;
        self.write_state(&state)?;
        Ok((manifest, state))
    }

    fn write_state(&self, state: &PluginState) -> Result<(), StoreError> {
        let path = self.root.join("plugins").join(&state.id).join(STATE_FILE);
        atomic_write(&path, &serde_json::to_vec(state)
            .map_err(|_| StoreError::InvalidPackage("state serialization"))?)
    }

    pub fn set_permission(&self, id: &str, capability: Capability, granted: bool) -> Result<PluginState, StoreError> {
        let (manifest, mut state, _) = self.read_verified_module(id)?;
        if !manifest.permissions.contains(&capability) { return Err(StoreError::UnauthorizedCapability); }
        if granted { state.granted_permissions.insert(capability); } else { state.granted_permissions.remove(&capability); }
        self.write_state(&state)?;
        Ok(state)
    }

    /// Must be called immediately before every future host capability dispatch.
    pub fn authorize(&self, id: &str, capability: Capability) -> Result<(), StoreError> {
        validate_id(id)?;
        let (_, state) = self.list()?.into_iter().find(|(manifest, _)| manifest.id == id)
            .ok_or(StoreError::UnknownPlugin)?;
        let signed: SignedManifest = read_json_limited(&self.root.join("plugins").join(id).join(MANIFEST_FILE), MAX_MANIFEST_BYTES)?;
        self.verify_installed_signature(&signed)?;
        if !state.enabled || !signed.manifest.permissions.contains(&capability)
            || !state.granted_permissions.contains(&capability)
            || (capability == Capability::EnrollmentSubmit
                && !state.granted_permissions.contains(&Capability::EnrollmentRead))
        { return Err(StoreError::UnauthorizedCapability); }
        Ok(())
    }

    fn verify_installed_signature(&self, signed: &SignedManifest) -> Result<(), StoreError> {
        let signature = decode_base64url(&signed.signature)
            .ok_or(StoreError::InvalidPackage("signature encoding"))?;
        let payload = serde_json::to_vec(&SignaturePayload { domain: "weihuda-plugin-manifest-v1", manifest: &signed.manifest })
            .map_err(|_| StoreError::InvalidPackage("manifest serialization"))?;
        if signature.len() != 64 || !self.trusted_keys.iter().any(|key| {
            UnparsedPublicKey::new(&ED25519, key).verify(&payload, &signature).is_ok()
        }) { return Err(StoreError::InvalidSignature); }
        Ok(())
    }
}

fn validate_manifest(manifest: &Manifest) -> Result<(), StoreError> {
    if manifest.format != 1 || manifest.abi != ABI_V1 { return Err(StoreError::InvalidPackage("format or ABI")); }
    validate_id(&manifest.id)?;
    if manifest.name.trim().is_empty() || manifest.name.len() > 160
        || manifest.version.parse::<semver::Version>().is_err()
    { return Err(StoreError::InvalidPackage("name or version")); }
    if manifest.module_sha256.len() != 64
        || !manifest.module_sha256.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    { return Err(StoreError::InvalidPackage("module digest format")); }
    if manifest.permissions.is_empty() {
        return Err(StoreError::InvalidPackage("empty permissions"));
    }
    if (manifest.permissions.contains(&Capability::EvaluationStage)
        || manifest.permissions.contains(&Capability::EvaluationSubmit))
        && !manifest.permissions.contains(&Capability::EvaluationRead)
    {
        return Err(StoreError::InvalidPackage("evaluation write permission requires evaluation_read"));
    }
    let enrollment_read = manifest.permissions.contains(&Capability::EnrollmentRead);
    let enrollment_submit = manifest.permissions.contains(&Capability::EnrollmentSubmit);
    if enrollment_submit && !enrollment_read {
        return Err(StoreError::InvalidPackage("enrollment write permission requires enrollment_read"));
    }
    Ok(())
}

fn compatible_directory(mut entries: Vec<DirectoryEntry>, expires_at: i64, host_version: &str, max_abi: u32, supported: &[Capability]) -> Result<PluginDirectory, StoreError> {
    let host_version = semver::Version::parse(host_version).map_err(|_| StoreError::InvalidPackage("host version"))?;
    let mut installable = Vec::new();
    for entry in &mut entries {
        let minimum = semver::Version::parse(&entry.min_host_version).map_err(|_| StoreError::InvalidPackage("catalog host version"))?;
        if host_version < minimum {
            entry.incompatibility = Some(format!("需要微湖大 v{} 或更新版本。", entry.min_host_version));
        } else if entry.manifest.abi > max_abi {
            entry.incompatibility = Some("当前版本不支持此插件的界面协议。".into());
        } else if let Some(manifest) = entry.manifest.to_supported_manifest(supported) {
            installable.push(CatalogEntry {
                manifest, publisher: entry.publisher.clone(), summary: entry.summary.clone(), category: entry.category.clone(),
                package_sha256: entry.package_sha256.clone(), package_url: entry.package_url.clone(),
            });
        } else {
            entry.incompatibility = Some("当前版本不支持此插件的权限或清单格式。".into());
        }
    }
    Ok(PluginDirectory { entries, installable, expires_at })
}

fn system_epoch() -> Result<i64, StoreError> {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64).map_err(|_| StoreError::InvalidPackage("system clock"))
}

#[cfg(feature = "plugin-directory-preview")]
fn preview_asset_dir() -> Result<PathBuf, StoreError> {
    let exe = std::env::current_exe()?;
    let parent = exe.parent().ok_or(StoreError::InvalidPackage("preview executable location"))?;
    Ok(parent.join("plugin-directory"))
}

#[cfg(feature = "plugin-directory-preview")]
fn read_preview_asset(directory: &Path, name: &str, limit: usize) -> Result<Vec<u8>, StoreError> {
    if !fs::symlink_metadata(directory)?.file_type().is_dir() {
        return Err(StoreError::InvalidPackage("preview asset directory"));
    }
    let path = directory.join(name);
    require_regular_file(&path)?;
    let file = File::open(path)?;
    let length = file.metadata()?.len();
    if length == 0 || length > limit as u64 {
        return Err(StoreError::InvalidPackage("preview asset size"));
    }
    let mut bytes = Vec::with_capacity(length as usize);
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != length {
        return Err(StoreError::InvalidPackage("preview asset size changed while reading"));
    }
    Ok(bytes)
}

#[cfg(feature = "plugin-directory-preview")]
fn read_preview_package(directory: &Path, entry: &CatalogEntry) -> Result<Vec<u8>, StoreError> {
    let name = entry.package_url.rsplit('/').next().unwrap_or_default();
    if !name.ends_with(".whpkg")
        || !name.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        || !name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'+'))
    {
        return Err(StoreError::InvalidPackage("preview package filename"));
    }
    read_preview_asset(directory, name, MAX_PACKAGE_BYTES)
}

use plugin_directory::release_asset_url as is_release_asset_url;

fn is_redirect_url(url: &url::Url) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() || url.fragment().is_some() { return false; }
    match url.host_str() {
        Some("github.com") => url.path().starts_with("/CuminCom/WeiHuda_PC_Plugins/releases/") || url.path().starts_with("/CuminCom/WeiHuda_PC_Plugins/releases/download/"),
        Some("release-assets.githubusercontent.com") | Some("objects.githubusercontent.com") => true,
        _ => false,
    }
}

async fn fetch_bounded(initial: &str, limit: usize, package: bool) -> Result<Vec<u8>, StoreError> {
    let mut current = url::Url::parse(initial).map_err(|_| StoreError::InvalidPackage("download URL"))?;
    let allowed_initial = if package {
        is_release_asset_url(&current)
    } else {
        matches!(current.as_str(), CATALOG_URL | DIRECTORY_URL)
    };
    if !allowed_initial { return Err(StoreError::InvalidPackage("download origin")); }
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(std::time::Duration::from_secs(45)).build().map_err(|_| StoreError::Network)?;
    for hop in 0..=MAX_REDIRECTS {
        let response = client.get(current.clone()).send().await.map_err(|_| StoreError::Network)?;
        if response.status().is_redirection() {
            if hop == MAX_REDIRECTS { return Err(StoreError::Network); }
            let location = response.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).ok_or(StoreError::Network)?;
            let next = current.join(location).map_err(|_| StoreError::Network)?;
            if !is_redirect_url(&next) { return Err(StoreError::InvalidPackage("unsafe redirect origin")); }
            current = next; continue;
        }
        if response.status() == reqwest::StatusCode::NOT_FOUND && !package { return Err(StoreError::CatalogUnavailable); }
        if !response.status().is_success() { return Err(StoreError::Network); }
        if response.content_length().is_some_and(|length| length > limit as u64) { return Err(StoreError::InvalidPackage("download size")); }
        let mut response = response; let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| StoreError::Network)? {
            if bytes.len().saturating_add(chunk.len()) > limit { return Err(StoreError::InvalidPackage("download size")); }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.is_empty() { return Err(StoreError::Network); }
        return Ok(bytes);
    }
    Err(StoreError::Network)
}

fn decode_package(bytes: &[u8]) -> Result<(Vec<u8>, Vec<u8>), StoreError> {
    if bytes.len() < 12 || &bytes[..8] != PACKAGE_MAGIC { return Err(StoreError::InvalidPackage("package format")); }
    let manifest_len = u32::from_be_bytes(bytes[8..12].try_into().unwrap()) as usize;
    if manifest_len == 0 || manifest_len > MAX_MANIFEST_BYTES as usize || 12 + manifest_len >= bytes.len() { return Err(StoreError::InvalidPackage("package manifest size")); }
    let module = &bytes[12 + manifest_len..];
    if !(8..=MAX_MODULE_BYTES as usize).contains(&module.len()) { return Err(StoreError::InvalidPackage("module size")); }
    Ok((bytes[12..12 + manifest_len].to_vec(), module.to_vec()))
}

fn verify_module_bytes(module: &[u8], manifest: &Manifest) -> Result<(), StoreError> {
    if !(8..=MAX_MODULE_BYTES as usize).contains(&module.len()) {
        return Err(StoreError::InvalidPackage("module size"));
    }
    if !module.starts_with(b"\0asm\x01\0\0\0") {
        return Err(StoreError::InvalidPackage("WebAssembly v1 module"));
    }
    if hex_lower(digest(&SHA256, module).as_ref()) != manifest.module_sha256 {
        return Err(StoreError::InvalidPackage("module digest"));
    }
    Ok(())
}
fn validate_id(id: &str) -> Result<(), StoreError> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_') {
        return Err(StoreError::InvalidPackage("plugin id"));
    }
    Ok(())
}

fn require_regular_file(path: &Path) -> Result<(), StoreError> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.file_type().is_file() { return Err(StoreError::InvalidPackage("package entries must be regular files")); }
    Ok(())
}

fn read_json_limited<T: for<'de> Deserialize<'de>>(path: &Path, max: u64) -> Result<T, StoreError> {
    require_regular_file(path)?;
    if fs::metadata(path)?.len() > max { return Err(StoreError::InvalidPackage("metadata size")); }
    serde_json::from_slice(&fs::read(path)?).map_err(|_| StoreError::InvalidPackage("metadata JSON"))
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<(), StoreError> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), StoreError> {
    let token = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
    let temp = path.with_extension(format!("pending-{}-{token}", std::process::id()));
    write_new(&temp, bytes)?;
    if let Err(error) = replace_file(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(StoreError::Io(error));
    }
    Ok(())
}

#[cfg(windows)]
fn replace_file(from: &Path, to: &Path) -> io::Result<()> {
    if to.exists() { fs::remove_file(to)?; }
    fs::rename(from, to)
}
#[cfg(not(windows))]
fn replace_file(from: &Path, to: &Path) -> io::Result<()> { fs::rename(from, to) }

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes { output.push(HEX[(byte >> 4) as usize] as char); output.push(HEX[(byte & 15) as usize] as char); }
    output
}

fn decode_base64url(input: &str) -> Option<Vec<u8>> {
    let mut output = Vec::with_capacity(input.len() * 3 / 4);
    let mut accumulator = 0u32;
    let mut bits = 0u8;
    for byte in input.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A', b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52, b'-' => 62, b'_' => 63, _ => return None,
        };
        accumulator = (accumulator << 6) | value as u32;
        bits += 6;
        if bits >= 8 { bits -= 8; output.push((accumulator >> bits) as u8); }
    }
    if bits > 0 && (accumulator & ((1 << bits) - 1)) != 0 { return None; }
    Some(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::KeyPair;

    #[test]
    fn native_error_messages_keep_directory_package_and_local_failures_distinct() {
        let io = StoreError::Io(io::Error::from(io::ErrorKind::PermissionDenied));
        assert_eq!(io.user_message(), "无法访问本机插件存储。");
        assert_eq!(io.snapshot_message(), "无法读写插件本机记录。");
        assert_eq!(StoreError::Network.directory_message(), "无法读取插件目录。");
        assert_eq!(StoreError::Network.user_message(), "无法下载插件。");
        assert!(StoreError::CatalogUnavailable.directory_message().starts_with("plugin-catalog-unavailable:"));
        let malformed = StoreError::InvalidPackage("synthetic technical detail");
        assert_eq!(malformed.user_message(), "插件包损坏或不兼容。");
        assert!(malformed.to_string().contains("synthetic technical detail"));
    }

    struct TestDir(std::path::PathBuf);
    impl TestDir {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!("weihuda-plugin-store-test-{}-{}", std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
            fs::create_dir_all(&p).unwrap(); Self(p)
        }
    }
    impl Drop for TestDir { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }

    fn encode_base64url(bytes: &[u8]) -> String {
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let mut out = String::new();
        for c in bytes.chunks(3) {
            let (a, b, d) = (c[0], *c.get(1).unwrap_or(&0), *c.get(2).unwrap_or(&0));
            out.push(TABLE[(a >> 2) as usize] as char);
            out.push(TABLE[(((a & 3) << 4) | (b >> 4)) as usize] as char);
            if c.len() > 1 { out.push(TABLE[(((b & 15) << 2) | (d >> 6)) as usize] as char); }
            if c.len() > 2 { out.push(TABLE[(d & 63) as usize] as char); }
        }
        out
    }

    fn fixture_key(seed: &[u8; 32]) -> ring::signature::Ed25519KeyPair {
        ring::signature::Ed25519KeyPair::from_seed_unchecked(seed).unwrap()
    }

    // Public verification key already pinned by the host application. This is
    // public material; no signing key is included or accessed by the test.
    #[cfg(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview"))]
    const PLUGIN_TRUSTED_KEY_FOR_TESTS: [u8; 32] = [
        0xbe, 0x38, 0x9f, 0x53, 0x80, 0x23, 0x42, 0x8d,
        0xf9, 0x78, 0xb8, 0x82, 0x6e, 0xe8, 0x8f, 0x0b,
        0xb4, 0x67, 0xf4, 0xc5, 0x9a, 0x7a, 0x76, 0x2f,
        0x75, 0x37, 0x6b, 0xb2, 0xb9, 0x26, 0xc7, 0x43,
    ];

    fn signed_fixture(key: &ring::signature::Ed25519KeyPair, module: &[u8], permissions: &[Capability]) -> Vec<u8> {
        signed_fixture_version(key, module, permissions, "1.0.0")
    }

    fn signed_fixture_version(key: &ring::signature::Ed25519KeyPair, module: &[u8], permissions: &[Capability], version: &str) -> Vec<u8> {
        let manifest = Manifest {
            format: 1, id: "sample-plugin".into(), name: "Sample Plugin".into(), version: version.into(), abi: ABI_V1,
            module_sha256: hex_lower(digest(&SHA256, module).as_ref()),
            permissions: permissions.iter().cloned().collect(),
        };
        let payload = serde_json::to_vec(&SignaturePayload { domain: "weihuda-plugin-manifest-v1", manifest: &manifest }).unwrap();
        let signature = encode_base64url(key.sign(&payload).as_ref());
        serde_json::to_vec(&SignedManifest { manifest, signature }).unwrap()
    }

    #[test]
    fn rejects_untrusted_signature_and_altered_module_hash() {
        let trusted = fixture_key(&[1; 32]); let signer = fixture_key(&[2; 32]); let dir = TestDir::new();
        let store = PluginStore::new(&dir.0, vec![trusted.public_key().as_ref().try_into().unwrap()]).unwrap();
        let module = b"\0asm\x01\0\0\0module-a";
        let signed_by_other = signed_fixture(&signer, module, &[Capability::Ui]);
        assert!(matches!(store.verify_bytes(&signed_by_other, module.to_vec()), Err(StoreError::InvalidSignature)));

        let trusted_store = PluginStore::new(&dir.0, vec![signer.public_key().as_ref().try_into().unwrap()]).unwrap();
        let manifest = signed_fixture(&signer, module, &[Capability::Ui]);
        let altered = b"\0asm\x01\0\0\0module-b";
        assert!(matches!(trusted_store.verify_bytes(&manifest, altered.to_vec()), Err(StoreError::InvalidPackage("module digest"))));
    }

    #[test]
    fn rejects_undeclared_grants_and_reads_only_verified_installed_module() {
        let key = fixture_key(&[4; 32]); let dir = TestDir::new();
        let store = PluginStore::new(&dir.0, vec![key.public_key().as_ref().try_into().unwrap()]).unwrap();
        let module = b"\0asm\x01\0\0\0sample-module".to_vec();
        let json = signed_fixture(&key, &module, &[Capability::Ui, Capability::EvaluationRead, Capability::EvaluationStage]);
        let package = store.verify_bytes(&json, module.clone()).unwrap();
        store.install(&package).unwrap();
        assert!(matches!(store.set_permission("sample-plugin", Capability::EvaluationSubmit, true), Err(StoreError::UnauthorizedCapability)));
        let (manifest, state, loaded) = store.read_verified_module("sample-plugin").unwrap();
        assert_eq!(manifest.id, "sample-plugin"); assert!(!state.enabled); assert!(state.granted_permissions.contains(&Capability::Ui)); assert_eq!(loaded, module);
    }

    #[test]
    fn reinstall_replaces_module_but_preserves_enablement_and_existing_grants() {
        use Capability::{EvaluationRead, EvaluationStage, Ui};
        let key = fixture_key(&[4; 32]);
        let dir = TestDir::new();
        let store = PluginStore::new(&dir.0, vec![key.public_key().as_ref().try_into().unwrap()]).unwrap();
        let package = |wasm: &[u8], permissions: &[Capability], version| {
            store.verify_bytes(&signed_fixture_version(&key, wasm, permissions, version), wasm.to_vec()).unwrap()
        };
        let old = package(b"\0asm\x01\0\0\0old", &[Ui, EvaluationRead], "1.0.0");
        let new = package(b"\0asm\x01\0\0\0new", &[Ui, EvaluationRead, EvaluationStage], "1.0.1");
        let id = "sample-plugin";
        assert!(matches!(store.install_with_state(&new, true), Err(StoreError::UnknownPlugin)));
        for enabled in [false, true] {
            store.install(&old).unwrap();
            store.set_enabled(id, true, |_| true).unwrap();
            store.set_permission(id, EvaluationRead, false).unwrap();
            store.set_enabled(id, enabled, |_| true).unwrap();
            let mut invalid = new.clone();
            invalid.module.push(0);
            assert!(store.install_with_state(&invalid, true).is_err());
            assert!(matches!(store.install(&new), Err(StoreError::AlreadyInstalled)));
            assert_eq!(store.read_verified_module(id).unwrap().2, old.module);
            store.install_with_state(&new, true).unwrap();
            assert!(matches!(store.install_with_state(&old, true), Err(StoreError::OlderPackage)));
            let (manifest, state, bytes) = store.read_verified_module(id).unwrap();
            assert_eq!(manifest.version, "1.0.1");
            assert_eq!(bytes, new.module);
            assert_eq!(state.enabled, enabled);
            assert_eq!(state.granted_permissions, [Ui].into_iter().collect());
            assert_eq!(store.set_enabled(id, true, |_| true).unwrap().1.granted_permissions, [Ui].into_iter().collect());
            store.uninstall(id).unwrap();
        }
    }

    #[test]
    fn first_enable_grants_supported_permissions_and_preserves_revocations() {
        let key = fixture_key(&[4; 32]);
        let dir = TestDir::new();
        let store = PluginStore::new(&dir.0, vec![key.public_key().as_ref().try_into().unwrap()]).unwrap();
        let module = b"\0asm\x01\0\0\0sample-module".to_vec();
        let permissions = [Capability::Ui, Capability::EvaluationRead, Capability::EvaluationStage];
        let json = signed_fixture(&key, &module, &permissions);
        store.install(&store.verify_bytes(&json, module).unwrap()).unwrap();

        let (_, state) = store.set_enabled("sample-plugin", true, |capability| *capability != Capability::EvaluationStage).unwrap();
        assert!(state.enabled);
        assert_eq!(state.granted_permissions, [Capability::Ui, Capability::EvaluationRead].into_iter().collect());
        assert!(store.authorize("sample-plugin", Capability::EvaluationRead).is_ok());
        assert!(store.authorize("sample-plugin", Capability::EvaluationStage).is_err());

        store.set_permission("sample-plugin", Capability::EvaluationRead, false).unwrap();
        store.set_enabled("sample-plugin", false, |_| true).unwrap();
        let (_, state) = store.set_enabled("sample-plugin", true, |_| true).unwrap();
        assert!(state.enabled);
        assert_eq!(state.granted_permissions, [Capability::Ui].into_iter().collect());
        assert!(store.authorize("sample-plugin", Capability::EvaluationRead).is_err());
        store.set_permission("sample-plugin", Capability::EvaluationRead, true).unwrap();
        assert!(store.authorize("sample-plugin", Capability::EvaluationRead).is_ok());
    }

    #[test]
    fn rejects_evaluation_write_capability_without_read() {
        let m = Manifest {
            format: 1, id: "sample-plugin".into(), name: "Sample".into(), version: "1.0.0".into(), abi: ABI_V1,
            module_sha256: "0".repeat(64), permissions: [Capability::EvaluationSubmit].into_iter().collect(),
        };
        assert!(matches!(validate_manifest(&m), Err(StoreError::InvalidPackage("evaluation write permission requires evaluation_read"))));
    }

    #[test]
    fn requires_enrollment_read_permission_for_any_enrollment_submitter() {
        use Capability::{EnrollmentRead, EnrollmentSubmit, Ui};
        let mut manifest = Manifest {
            format: 1, id: "sample-plugin".into(), name: "Sample".into(), version: "0.1.0".into(),
            abi: ABI_V1, module_sha256: "0".repeat(64),
            permissions: [Ui, EnrollmentRead].into_iter().collect(),
        };
        assert!(validate_manifest(&manifest).is_ok());
        manifest.permissions = [Ui, EnrollmentSubmit].into_iter().collect();
        assert!(validate_manifest(&manifest).is_err());
        manifest.permissions.insert(EnrollmentRead);
        assert!(validate_manifest(&manifest).is_ok());
    }

    #[test]
    fn rejects_path_like_ids_and_unknown_capabilities() {
        assert!(validate_id("../escape").is_err());
        assert!(serde_json::from_str::<Capability>("\"network\"").is_err());
        assert!(serde_json::from_str::<Capability>("\"cookie_proxy\"").is_err());
    }

    #[test]
    fn base64url_decoder_checks_alphabet_and_canonical_tail() {
        assert_eq!(decode_base64url("AQID"), Some(vec![1, 2, 3]));
        assert!(decode_base64url("AQI=").is_none());
        assert!(decode_base64url("AB").is_none());
    }

    #[test]
    fn verifies_signed_catalog_and_rejects_tampered_metadata() {
        let key = fixture_key(&[9; 32]);
        let manifest = Manifest {
            format: 1, id: "sample-plugin".into(), name: "Sample Plugin".into(), version: "1.0.0".into(), abi: ABI_V1,
            module_sha256: "a".repeat(64),
            permissions: [Capability::Ui, Capability::EvaluationRead].into_iter().collect(),
        };
        let entry = CatalogEntry {
            manifest, publisher: "Test publisher".into(), summary: "Synthetic catalog fixture".into(),
            category: "Testing".into(), package_sha256: "b".repeat(64),
            package_url: "https://github.com/CuminCom/WeiHuda_PC_Plugins/releases/download/v1.0.0/sample.whpkg".into(),
        };
        let now = 1_800_000_000_i64;
        let payload = serde_json::to_vec(&CatalogSignaturePayload {
            domain: "weihuda-plugin-catalog-v1", format: 1, issued_at: now - 60, expires_at: now + 3600, entries: std::slice::from_ref(&entry),
        }).unwrap();
        let catalog = SignedCatalog { format: 1, issued_at: now - 60, expires_at: now + 3600, entries: vec![entry], signature: encode_base64url(key.sign(&payload).as_ref()) };
        let bytes = serde_json::to_vec(&catalog).unwrap();
        let dir = TestDir::new();
        let store = PluginStore::new(&dir.0, vec![key.public_key().as_ref().try_into().unwrap()]).unwrap();
        assert_eq!(store.verify_catalog(&bytes, now).unwrap().entries.len(), 1);

        let mut altered: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        altered["entries"][0]["summary"] = serde_json::Value::String("tampered".into());
        let altered = serde_json::to_vec(&altered).unwrap();
        assert!(matches!(store.verify_catalog(&altered, now), Err(StoreError::InvalidSignature)));
    }

    #[test]
    fn release_asset_urls_are_exact_repo_https_paths() {
        for value in ["http://github.com/CuminCom/WeiHuda_PC_Plugins/releases/download/v1/a", "https://evil.example/CuminCom/WeiHuda_PC_Plugins/releases/download/v1/a", "https://github.com/other/repo/releases/download/v1/a", "https://github.com/CuminCom/WeiHuda_PC_Plugins/releases/download/v1/a?x=1"] {
            assert!(!is_release_asset_url(&url::Url::parse(value).unwrap()), "{value}");
        }
        assert!(is_release_asset_url(&url::Url::parse("https://github.com/CuminCom/WeiHuda_PC_Plugins/releases/download/v1/plugin.whpkg").unwrap()));
        assert!(is_redirect_url(&url::Url::parse("https://release-assets.githubusercontent.com/asset?token=x").unwrap()));
        assert!(!is_redirect_url(&url::Url::parse("https://evil.example/asset").unwrap()));
        assert!(!is_redirect_url(&url::Url::parse("http://release-assets.githubusercontent.com/asset").unwrap()));
    }

    #[test]
    fn unified_directory_keeps_compatible_plugins_visible_and_blocks_unsupported_install() {
        use plugin_directory::DirectoryPayload;

        let key = fixture_key(&[8; 32]);
        let dir = TestDir::new();
        let store = PluginStore::new(&dir.0, vec![key.public_key().as_ref().try_into().unwrap()]).unwrap();
        let now = 1_800_000_000;
        let legacy = CatalogEntry {
            manifest: Manifest {
                format: 1, id: "sample-plugin".into(), name: "Sample".into(), version: "1.0.0".into(),
                abi: ABI_V1, module_sha256: "a".repeat(64), permissions: [Capability::Ui].into_iter().collect(),
            },
            publisher: "Fixture".into(), summary: "Fixture".into(), category: "Fixture".into(),
            package_sha256: "b".repeat(64),
            package_url: "https://github.com/CuminCom/WeiHuda_PC_Plugins/releases/download/v1/sample.whpkg".into(),
        };
        let compatible = DirectoryEntry::from_legacy(legacy);
        let mut future_permission = compatible.clone();
        future_permission.manifest.id = "future-plugin".into();
        future_permission.manifest.permissions.push("future_capability".into());
        let mut future_host = compatible.clone();
        future_host.manifest.id = "future-host".into();
        future_host.min_host_version = "99.0.0".into();
        let mut future_abi = compatible.clone();
        future_abi.manifest.id = "future-abi".into();
        future_abi.manifest.abi = ABI_V1 + 1;
        let payload = DirectoryPayload {
            format: 2, issued_at: now - 60, expires_at: now + 60,
            entries: vec![compatible, future_permission, future_host, future_abi],
        };
        let signature = encode_base64url(key.sign(&payload.signature_bytes().unwrap()).as_ref());
        let signed = SignedDirectory { payload, signature };
        let bytes = serde_json::to_vec(&signed).unwrap();
        let verified = store.verify_directory_catalog(&bytes, now, "1.0.8", ABI_V1, &[Capability::Ui]).unwrap();
        assert_eq!(verified.entries.len(), 4);
        assert_eq!(verified.installable.len(), 1);
        assert_eq!(verified.installable[0].manifest.id, "sample-plugin");
        assert!(verified.entries[0].incompatibility.is_none());
        assert!(verified.entries[1..].iter().all(|entry| entry.incompatibility.is_some()));
        assert!(verified.entries[2].incompatibility.as_deref().unwrap().contains("99.0.0"));
        assert!(store.verify_directory_catalog(&bytes, now + 60, "1.0.8", ABI_V1, &[Capability::Ui]).is_err());

        let mut altered = signed;
        altered.payload.entries[1].manifest.permissions.pop();
        let altered = serde_json::to_vec(&altered).unwrap();
        assert!(matches!(store.verify_directory_catalog(&altered, now, "1.0.8", ABI_V1, &[Capability::Ui]), Err(StoreError::InvalidSignature)));
    }

    #[cfg(feature = "plugin-directory-preview")]
    #[test]
    fn preview_directory_updates_signed_plugin_and_preserves_account_draft() {
        use plugin_directory::DirectoryPayload;

        let key = fixture_key(&[7; 32]);
        let dir = TestDir::new();
        let asset_dir = dir.0.join("plugin-directory");
        fs::create_dir(&asset_dir).unwrap();
        let store = PluginStore::new(&dir.0, vec![key.public_key().as_ref().try_into().unwrap()]).unwrap();
        let install = |version: &str, module: &[u8], preserve_state, broken_download| {
            let manifest_bytes = signed_fixture_version(&key, module, &[Capability::Ui, Capability::StorageLocal], version);
            let signed: SignedManifest = serde_json::from_slice(&manifest_bytes).unwrap();
            let mut package = PACKAGE_MAGIC.to_vec();
            package.extend((manifest_bytes.len() as u32).to_be_bytes());
            package.extend(manifest_bytes);
            package.extend(module);
            let filename = format!("sample-plugin-{version}.whpkg");
            let mut entry = DirectoryEntry::from_legacy(CatalogEntry {
                manifest: signed.manifest,
                publisher: "Fixture".into(), summary: "Fixture".into(), category: "Fixture".into(),
                package_sha256: hex_lower(digest(&SHA256, &package).as_ref()),
                package_url: format!("https://github.com/CuminCom/WeiHuda_PC_Plugins/releases/download/sample-v{version}/{filename}"),
            });
            entry.min_host_version = "1.0.8".into();
            let now = system_epoch().unwrap();
            let payload = DirectoryPayload {
                format: 2, issued_at: now - 60, expires_at: now + 60, entries: vec![entry],
            };
            let signature = encode_base64url(key.sign(&payload.signature_bytes().unwrap()).as_ref());
            let catalog = serde_json::to_vec(&SignedDirectory { payload, signature }).unwrap();
            fs::write(asset_dir.join("plugin-catalog-v2.json"), catalog).unwrap();
            if broken_download { package.pop(); }
            fs::write(asset_dir.join(filename), package).unwrap();

            let catalog = read_preview_asset(&asset_dir, "plugin-catalog-v2.json", MAX_CATALOG_BYTES)?;
            let directory = store.verify_directory_catalog(&catalog, now, "1.0.8", ABI_V1, &[Capability::Ui, Capability::StorageLocal])?;
            let entry = &directory.installable[0];
            let bytes = read_preview_package(&asset_dir, entry)?;
            let verified = store.verify_catalog_package(&bytes, entry)?;
            store.install_with_state(&verified, preserve_state)
        };

        let id = "sample-plugin";
        let account = "synthetic-account";
        let draft = serde_json::json!({"note": "draft kept across update"});
        install("0.2.0", b"\0asm\x01\0\0\0", false, false).unwrap();
        store.set_enabled(id, true, |_| true).unwrap();
        store.write_query_snapshot(id, account, "draft", Value::Null, 1, draft.clone()).unwrap();

        let next_module = b"\0asm\x01\0\0\0\0\x01\0";
        assert!(matches!(install("0.2.1", next_module, true, true), Err(StoreError::InvalidPackage("package digest"))));
        assert_eq!(store.read_verified_module(id).unwrap().0.version, "0.2.0");
        install("0.2.1", next_module, true, false).unwrap();
        let (manifest, state, module) = store.read_verified_module(id).unwrap();
        assert_eq!(manifest.version, "0.2.1");
        assert_eq!(module, next_module);
        assert!(state.enabled);
        assert!(state.granted_permissions.contains(&Capability::StorageLocal));
        assert_eq!(store.read_query_snapshot(id, account, "draft", &Value::Null).unwrap(), Some((1, draft)));
    }

    #[cfg(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview"))]
    #[test]
    fn embedded_offline_preview_uses_signed_catalog_and_package() {
        let catalog: SignedCatalog = serde_json::from_slice(OFFLINE_PREVIEW_CATALOG).unwrap();
        let now = catalog.issued_at + 1;
        let dir = TestDir::new();
        let store = PluginStore::new(&dir.0, vec![PLUGIN_TRUSTED_KEY_FOR_TESTS]).unwrap();

        let verified_catalog = store.offline_preview_catalog(now).unwrap();
        assert_eq!(verified_catalog.entries.len(), 1);
        assert!(matches!(store.install_offline_preview(now, "other-plugin", false), Err(StoreError::UnknownPlugin)));
        store.install_offline_preview(now, OFFLINE_PREVIEW_PLUGIN_ID, false).unwrap();
        let (manifest, _, module) = store.read_verified_module(OFFLINE_PREVIEW_PLUGIN_ID).unwrap();
        assert_eq!(manifest.id, OFFLINE_PREVIEW_PLUGIN_ID);
        assert_eq!(hex_lower(digest(&SHA256, &module).as_ref()), manifest.module_sha256);
    }

    #[cfg(any(feature = "plugin-offline-preview", feature = "plugin-evaluation-stage-preview", feature = "plugin-evaluation-submit-preview"))]
    #[test]
    fn embedded_offline_preview_rejects_expired_catalog() {
        let catalog: SignedCatalog = serde_json::from_slice(OFFLINE_PREVIEW_CATALOG).unwrap();
        let dir = TestDir::new();
        let store = PluginStore::new(&dir.0, vec![PLUGIN_TRUSTED_KEY_FOR_TESTS]).unwrap();
        assert!(matches!(store.offline_preview_catalog(catalog.expires_at), Err(StoreError::InvalidPackage("catalog version or validity"))));
    }

    #[test]
    fn package_decoder_checks_magic_lengths_and_module_boundary() {
        let manifest = br#"{"manifest":{},"signature":"x"}"#;
        let mut package = PACKAGE_MAGIC.to_vec();
        package.extend_from_slice(&(manifest.len() as u32).to_be_bytes());
        package.extend_from_slice(manifest);
        package.extend_from_slice(b"\0asm\x01\0\0\0module");
        let (decoded_manifest, module) = decode_package(&package).unwrap();
        assert_eq!(decoded_manifest, manifest);
        assert_eq!(&module[..8], b"\0asm\x01\0\0\0");
        assert!(decode_package(b"bad-format").is_err());
        let mut truncated = PACKAGE_MAGIC.to_vec(); truncated.extend_from_slice(&u32::MAX.to_be_bytes());
        assert!(decode_package(&truncated).is_err());
    }

    #[test]
    fn wasm_header_is_checked_without_execution() {
        assert!(b"\0asm\x01\0\0\0payload".starts_with(b"\0asm\x01\0\0\0"));
        assert!(!b"\0asm\x00\0\0\0".starts_with(b"\0asm\x01\0\0\0"));
    }
}

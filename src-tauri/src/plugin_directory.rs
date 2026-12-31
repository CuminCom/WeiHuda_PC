use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryManifest {
    pub format: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    pub abi: u32,
    pub module_sha256: String,
    pub permissions: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryEntry {
    pub manifest: DirectoryManifest,
    pub min_host_version: String,
    pub publisher: String,
    pub summary: String,
    pub category: String,
    pub package_sha256: String,
    pub package_url: String,
    #[serde(skip)]
    pub incompatibility: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryPayload {
    pub format: u32,
    pub issued_at: i64,
    pub expires_at: i64,
    pub entries: Vec<DirectoryEntry>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SignedDirectory {
    #[serde(flatten)]
    pub payload: DirectoryPayload,
    pub signature: String,
}

impl<'de> Deserialize<'de> for SignedDirectory {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where D: serde::Deserializer<'de> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Envelope {
            format: u32,
            issued_at: i64,
            expires_at: i64,
            entries: Vec<DirectoryEntry>,
            signature: String,
        }

        let envelope = Envelope::deserialize(deserializer)?;
        Ok(Self {
            payload: DirectoryPayload {
                format: envelope.format,
                issued_at: envelope.issued_at,
                expires_at: envelope.expires_at,
                entries: envelope.entries,
            },
            signature: envelope.signature,
        })
    }
}

impl DirectoryPayload {
    pub fn signature_bytes(&self) -> Result<Vec<u8>, serde_json::Error> {
        serde_json::to_vec(&("weihuda-plugin-catalog-v2", self))
    }

    pub fn validate(&self, now: i64) -> Result<(), &'static str> {
        if self.format != 2 || self.issued_at < 0 || self.issued_at > now
            || self.expires_at <= now || self.expires_at <= self.issued_at
            || self.entries.len() > 256
        {
            return Err("catalog version or validity");
        }
        let mut ids = BTreeSet::new();
        for item in &self.entries {
            let manifest = &item.manifest;
            manifest.validate()?;
            if !ids.insert(manifest.id.as_str())
                || item.min_host_version.parse::<semver::Version>().is_err()
                || !bounded_text(&item.publisher, 160)
                || !bounded_text(&item.summary, 2000)
                || !bounded_text(&item.category, 80)
                || !digest_valid(&item.package_sha256)
            {
                return Err("catalog entry");
            }
            let url = url::Url::parse(&item.package_url).map_err(|_| "catalog package URL")?;
            if !release_asset_url(&url) {
                return Err("catalog package origin");
            }
        }
        Ok(())
    }
}

impl DirectoryManifest {
    fn validate(&self) -> Result<(), &'static str> {
        if self.format == 0 || self.abi == 0 || !identifier(&self.id)
            || !bounded_text(&self.name, 160) || self.version.parse::<semver::Version>().is_err()
            || !digest_valid(&self.module_sha256) || self.permissions.is_empty()
            || self.permissions.len() > 64
        {
            return Err("catalog manifest");
        }
        let mut seen = BTreeSet::new();
        if self.permissions.iter().any(|permission| !identifier(permission) || !seen.insert(permission)) {
            return Err("catalog manifest permissions");
        }
        Ok(())
    }
}

fn identifier(value: &str) -> bool {
    !value.is_empty() && value.len() <= 64 && value.bytes().all(|byte| {
        byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_')
    })
}

fn bounded_text(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.len() <= max
}

fn digest_valid(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn release_asset_url(url: &url::Url) -> bool {
    if url.scheme() != "https" || url.host_str() != Some("github.com") || !url.username().is_empty()
        || url.password().is_some() || url.port().is_some() || url.query().is_some() || url.fragment().is_some()
    {
        return false;
    }
    let Some(path) = url.path().strip_prefix("/CuminCom/WeiHuda_PC_Plugins/releases/download/") else {
        return false;
    };
    let Some((tag, asset)) = path.split_once('/') else { return false; };
    !tag.is_empty() && !asset.is_empty() && !asset.contains('/')
}

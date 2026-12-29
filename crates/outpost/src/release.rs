//! What the latest release is, what changed in it, and whether a download is
//! really from it.

use crate::update;
use anyhow::{Context, Result, ensure};
use ed25519_dalek::{Signature, VerifyingKey};
use outpost_protocol::base64;
use serde_json::Value;

/// The public half of the key that signs releases, in base64. While the file
/// is empty releases aren't signed, and only their SHA-256 is checked; see
/// "Signed releases" in docs/building.md.
const KEY: &str = include_str!("../update-key.pub");

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Release {
    pub version: String,
    /// Markdown, empty when GitHub had none to give.
    pub notes: String,
    pub page: String,
}

/// The latest release that `manifest` (a `/releases/latest` page) leads to.
pub fn latest(manifest: &str) -> Result<Release> {
    let repository = update::github_latest_page(manifest).context("not a GitHub release page")?;
    let landed = update::effective_url(manifest)?;
    let tag = update::tag_from_release_url(repository, &landed)?;
    describe(repository, &tag)
}

/// The release of one version.
pub fn of_version(manifest: &str, version: &str) -> Result<Release> {
    ensure!(update::safe_package_version(version), "not a version: {version}");
    let repository = update::github_latest_page(manifest).context("not a GitHub release page")?;
    describe(repository, &format!("v{version}"))
}

fn describe(repository: &str, tag: &str) -> Result<Release> {
    let path = repository.trim_start_matches("https://github.com/");
    // The notes come from the REST API, which may be out of calls for this
    // address: the release still counts then, without them.
    let notes = update::read_url(&format!("https://api.github.com/repos/{path}/releases/tags/{tag}"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| value["body"].as_str().map(|body| body.replace("\r\n", "\n")))
        .unwrap_or_default();
    Ok(Release {
        version: tag.trim_start_matches('v').to_owned(),
        notes,
        page: format!("{repository}/releases/tag/{tag}"),
    })
}

/// Whether version `a` comes after `b`. A pre-release (`1.0.0-rc.1`) comes before its release.
pub fn newer(a: &str, b: &str) -> bool {
    let parts = |version: &str| {
        let version = version.split('+').next().unwrap_or_default();
        let (numbers, pre) = version.split_once('-').map_or((version, None), |(n, p)| (n, Some(p.to_owned())));
        let numbers: Vec<u64> = numbers.split('.').map(|part| part.parse().unwrap_or(0)).collect();
        (numbers, pre.is_none(), pre)
    };
    parts(a) > parts(b)
}

/// Whether releases are signed, so that one without a signature is refused.
pub fn signed() -> bool {
    !KEY.trim().is_empty()
}

/// What a signature covers: the archive's name, which has its version, and its digest.
pub fn signed_text(archive: &str, digest: &str) -> String {
    format!("outpost release\n{archive}\n{digest}\n")
}

pub(crate) fn check_signature(archive: &str, digest: &str, signature: &str) -> Result<()> {
    verify(KEY, archive, digest, signature)
}

fn verify(key: &str, archive: &str, digest: &str, signature: &str) -> Result<()> {
    let bytes = |text: &str| base64::decode(text.trim()).map_err(anyhow::Error::msg);
    let key: [u8; 32] = bytes(key)?.try_into().ok().context("the update key is not 32 bytes")?;
    let key = VerifyingKey::from_bytes(&key).context("read the update key")?;
    let signature = Signature::from_slice(&bytes(signature)?).context("read the signature")?;
    key.verify_strict(signed_text(archive, digest).as_bytes(), &signature)
        .ok()
        .with_context(|| format!("{archive} is not signed by outpost's release key"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn versions_are_compared_by_number() {
        assert!(newer("0.12.0", "0.11.9"));
        assert!(newer("0.10.0", "0.9.3"));
        assert!(newer("1.0.0", "1.0.0-rc.1"));
        assert!(!newer("0.11.0", "0.11.0"));
        assert!(!newer("0.9.0", "0.11.0"));
    }

    #[test]
    fn a_signature_holds_for_one_archive_and_its_bytes_alone() {
        let pair = SigningKey::from_bytes(&[7; 32]);
        let key = base64::encode(pair.verifying_key().as_bytes());
        let signature = base64::encode(&pair.sign(signed_text("a-1.zip", "aa").as_bytes()).to_bytes());
        verify(&key, "a-1.zip", "aa", &signature).unwrap();
        assert!(verify(&key, "a-2.zip", "aa", &signature).is_err());
        assert!(verify(&key, "a-1.zip", "ab", &signature).is_err());
        let other = base64::encode(SigningKey::from_bytes(&[8; 32]).verifying_key().as_bytes());
        assert!(verify(&other, "a-1.zip", "aa", &signature).is_err());
        assert!(verify(&key, "a-1.zip", "aa", "nonsense").is_err());
    }
}

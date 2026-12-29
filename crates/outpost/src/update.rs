//! Download one release archive, check its SHA256 sum, and replace binaries.

use crate::release;
use anyhow::{Context, Result, bail, ensure};
use std::env;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

/// The latest release page. GitHub redirects it to `/releases/tag/<tag>`, which
/// names the latest tag without the rate-limited REST API. Any other manifest
/// URL, such as a `file://` path in `OUTPOST_UPDATE_MANIFEST`, is read as a
/// GitHub release JSON document.
pub const RELEASE_MANIFEST: &str = "https://github.com/amirhosseindavoody/outpost/releases/latest";

const MAX_ASSET: usize = 256 * 1024 * 1024;

/// Binaries replaced from one checked release.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppliedUpdate {
    pub version: String,
}

/// Result of a remote daemon install.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RemoteUpgrade {
    Ready,
    NeedsConfirmation(crate::remote::RunningDaemon),
}

struct ReleaseAsset {
    name: String,
    url: String,
}

struct Selected {
    version: String,
    archive_name: String,
    archive_url: String,
    checksum_url: String,
}

struct Downloaded {
    version: String,
    files: Vec<(String, Vec<u8>)>,
}

pub(crate) struct Cleanup(pub(crate) PathBuf);

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Rust target triple for this build.
pub fn host_triple() -> Result<&'static str> {
    platform_triple(env::consts::OS, env::consts::ARCH, target_abi())
}

/// Download `triple`'s archive from `manifest_url` and replace binaries in `bin_dir`.
pub fn apply_release(manifest_url: &str, bin_dir: &Path, triple: &str) -> Result<AppliedUpdate> {
    let downloaded = download_release(manifest_url, triple)?;
    install_files(bin_dir, &downloaded.files)?;
    Ok(AppliedUpdate {
        version: downloaded.version,
    })
}

/// Install `outpostd` on `host` from the release. Same-arch hosts use the binary just installed in `bin_dir`.
pub fn upgrade_remote(
    manifest_url: &str,
    host: &str,
    bin_dir: &Path,
    version: &str,
    approved: Option<&crate::remote::RunningDaemon>,
) -> Result<RemoteUpgrade> {
    let remote_triple = gnu_linux_triple(&crate::remote::remote_arch(host)?)?;
    let local_triple = host_triple()?;
    let hold;
    let daemon_path;
    let expected;
    if remote_triple == local_triple {
        daemon_path = bin_dir.join("outpostd");
        expected = resolve_daemon_version(&daemon_path, version)?;
        hold = None;
    } else {
        let downloaded = download_release(manifest_url, remote_triple)?;
        let cleanup = Cleanup(temp_dir("remote-daemon")?);
        let path = cleanup.0.join("outpostd");
        fs::write(&path, bytes_named(&downloaded.files, "outpostd")?)
            .context("write the remote daemon")?;
        set_executable(&path)?;
        expected = resolve_daemon_version(&path, &downloaded.version)?;
        daemon_path = path;
        hold = Some(cleanup);
    }
    let result = Ok(map_preparation(crate::remote::install_daemon(
        host,
        &daemon_path,
        &expected,
        approved,
    )?));
    drop(hold);
    result
}

fn map_preparation(preparation: crate::remote::Preparation) -> RemoteUpgrade {
    match preparation {
        crate::remote::Preparation::Ready => RemoteUpgrade::Ready,
        crate::remote::Preparation::ConfirmationRequired(daemon) => {
            RemoteUpgrade::NeedsConfirmation(daemon)
        }
    }
}

fn download_release(manifest_url: &str, triple: &str) -> Result<Downloaded> {
    let suffix = format!("-{triple}{}", archive_suffix(triple));
    let selected = select_release(&release_assets(manifest_url, "outpost-", &suffix)?, "outpost-", &suffix)?;
    let cleanup = Cleanup(temp_dir("asset")?);
    let archive_path = cleanup.0.join(&selected.archive_name);
    fetch(&selected, &archive_path)?;
    let files = unpack(
        &archive_path,
        &selected.archive_name,
        triple,
        &selected.version,
    )?;
    Ok(Downloaded {
        version: selected.version,
        files,
    })
}

/// Downloads the release file named `<prefix><version><suffix>` into `folder`,
/// checks it, and returns the version and where it is.
pub(crate) fn download_named(manifest_url: &str, prefix: &str, suffix: &str, folder: &Path) -> Result<(String, PathBuf)> {
    let selected = select_release(&release_assets(manifest_url, prefix, suffix)?, prefix, suffix)?;
    let path = folder.join(&selected.archive_name);
    fetch(&selected, &path)?;
    Ok((selected.version, path))
}

/// Downloads the Linux daemon of this version for `arch` into `folder`.
pub(crate) fn download_daemon(arch: &str, folder: &Path) -> Result<PathBuf> {
    let repository = github_latest_page(RELEASE_MANIFEST).context("no release page")?;
    let triple = format!("{arch}-unknown-linux-musl");
    let suffix = format!("-{triple}.tar.gz");
    let assets = github_release_assets(repository, &format!("v{}", crate::RELEASE), "outpost-", &suffix);
    let selected = select_release(&assets, "outpost-", &suffix)?;
    let archive = folder.join(&selected.archive_name);
    fetch(&selected, &archive)?;
    let files = unpack(&archive, &selected.archive_name, &triple, &selected.version)?;
    let daemon = folder.join("outpostd");
    fs::write(&daemon, bytes_named(&files, "outpostd")?)?;
    set_executable(&daemon)?;
    Ok(daemon)
}

/// Downloads an archive to `to` and checks it against its sum, and its signature.
fn fetch(selected: &Selected, to: &Path) -> Result<()> {
    let archive_bytes = read_url(&selected.archive_url)?;
    ensure!(
        archive_bytes.len() <= MAX_ASSET,
        "release asset is too large"
    );
    let checksum = String::from_utf8(read_url(&selected.checksum_url)?)
        .context("checksum file is not UTF-8")?;
    let digest = sha256(&archive_bytes);
    ensure!(
        checksum_accepts(&checksum, &selected.archive_name, &digest),
        "SHA256 mismatch for {}",
        selected.archive_name
    );
    if release::signed() {
        let signature = read_url(&format!("{}.sig", selected.archive_url))
            .with_context(|| format!("{} has no signature", selected.archive_name))?;
        release::check_signature(&selected.archive_name, &digest, &String::from_utf8_lossy(&signature))?;
    }
    fs::write(to, &archive_bytes).context("write the release archive")
}

pub(crate) fn read_url(url: &str) -> Result<Vec<u8>> {
    if let Some(path) = file_url_path(url)? {
        let bytes = fs::read(&path).with_context(|| format!("read {}", path.display()))?;
        ensure!(bytes.len() <= MAX_ASSET, "release asset is too large");
        return Ok(bytes);
    }
    ensure!(
        url.starts_with("https://") || url.starts_with("http://"),
        "unsupported release URL"
    );
    // curl reads the usual proxy variables (`https_proxy`, `no_proxy`), so an
    // update works behind the same proxy as other downloads.
    let output = Command::new("curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--proto",
            "=http,https",
            "--max-time",
            "120",
            "--user-agent",
            "outpost-update",
            "--",
            url,
        ])
        .output()
        .context("run curl to download the release")?;
    ensure!(
        output.status.success(),
        "download failed: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    ensure!(
        output.stdout.len() <= MAX_ASSET,
        "release asset is too large"
    );
    Ok(output.stdout)
}

/// Lists the assets of the release that `manifest_url` names. A GitHub
/// `/releases/latest` page is resolved by its redirect, and the asset URLs
/// are built from the tag, so no API call is made.
fn release_assets(manifest_url: &str, prefix: &str, suffix: &str) -> Result<Vec<ReleaseAsset>> {
    if let Some(repo_url) = github_latest_page(manifest_url) {
        let tag_url = effective_url(manifest_url)?;
        let tag = tag_from_release_url(repo_url, &tag_url)?;
        return Ok(github_release_assets(repo_url, &tag, prefix, suffix));
    }
    let manifest =
        String::from_utf8(read_url(manifest_url)?).context("release manifest is not UTF-8")?;
    parse_assets(&manifest)
}

/// `https://github.com/<owner>/<repo>` when `url` is that repo's latest release page.
pub(crate) fn github_latest_page(url: &str) -> Option<&str> {
    let repo = url.strip_suffix("/releases/latest")?;
    let path = repo.strip_prefix("https://github.com/")?;
    let mut parts = path.split('/');
    let (Some(owner), Some(name), None) = (parts.next(), parts.next(), parts.next()) else {
        return None;
    };
    (safe_asset_name(owner) && safe_asset_name(name)).then_some(repo)
}

/// Reads the tag out of `<repo_url>/releases/tag/<tag>`.
pub(crate) fn tag_from_release_url(repo_url: &str, url: &str) -> Result<String> {
    let tag = url
        .strip_prefix(repo_url)
        .and_then(|rest| rest.strip_prefix("/releases/tag/"))
        .with_context(|| format!("GitHub did not redirect to a release tag (got {url}); the repository may have no release yet"))?;
    let version = tag
        .strip_prefix('v')
        .context("the latest release tag does not start with v")?;
    ensure!(
        safe_package_version(version),
        "the latest release tag is not a safe version"
    );
    Ok(tag.to_owned())
}

fn github_release_assets(repo_url: &str, tag: &str, prefix: &str, suffix: &str) -> Vec<ReleaseAsset> {
    let version = tag.trim_start_matches('v');
    let archive = format!("{prefix}{version}{suffix}");
    let checksum = format!("{archive}.sha256");
    [archive, checksum]
        .into_iter()
        .map(|name| ReleaseAsset {
            url: format!("{repo_url}/releases/download/{tag}/{name}"),
            name,
        })
        .collect()
}

/// Follows redirects from `url` with a HEAD request and returns where they end.
pub(crate) fn effective_url(url: &str) -> Result<String> {
    let output = Command::new("curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--head",
            "--proto",
            "=https",
            "--max-time",
            "30",
            "--user-agent",
            "outpost-update",
            "--output",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
            "--write-out",
            "%{url_effective}",
            "--",
            url,
        ])
        .output()
        .context("run curl to find the latest release")?;
    ensure!(
        output.status.success(),
        "could not find the latest release: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    String::from_utf8(output.stdout)
        .map(|text| text.trim().to_owned())
        .context("curl printed a URL that is not UTF-8")
}

fn file_url_path(url: &str) -> Result<Option<PathBuf>> {
    let Some(rest) = url.strip_prefix("file://") else {
        return Ok(None);
    };
    let path = PathBuf::from(rest);
    ensure!(path.is_absolute(), "file URL must be an absolute path");
    Ok(Some(path))
}

fn parse_assets(manifest: &str) -> Result<Vec<ReleaseAsset>> {
    let value: serde_json::Value =
        serde_json::from_str(manifest).context("release manifest is not JSON")?;
    let Some(assets) = value.get("assets").and_then(serde_json::Value::as_array) else {
        bail!("release manifest has no asset list");
    };
    let mut parsed = Vec::new();
    for asset in assets {
        let Some(name) = asset.get("name").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let Some(url) = asset
            .get("browser_download_url")
            .and_then(serde_json::Value::as_str)
        else {
            continue;
        };
        if name.is_empty() || url.is_empty() {
            continue;
        }
        parsed.push(ReleaseAsset {
            name: name.to_owned(),
            url: url.to_owned(),
        });
    }
    Ok(parsed)
}

fn select_release(assets: &[ReleaseAsset], prefix: &str, suffix: &str) -> Result<Selected> {
    let mut found = None;
    for asset in assets {
        if asset.name.starts_with(prefix)
            && asset.name.ends_with(suffix)
            && safe_asset_name(&asset.name)
        {
            ensure!(
                found.is_none(),
                "The release lists more than one file named {prefix}*{suffix}."
            );
            found = Some(asset);
        }
    }
    let archive = found.with_context(|| format!("The release has no file named {prefix}*{suffix}."))?;
    let version = archive
        .name
        .strip_prefix(prefix)
        .and_then(|rest| rest.strip_suffix(suffix))
        .context("cannot read the version from the archive name")?;
    ensure!(safe_package_version(version), "archive version is not safe");
    let checksum_name = format!("{}.sha256", archive.name);
    let checksum = assets
        .iter()
        .find(|asset| asset.name == checksum_name)
        .with_context(|| format!("The release has no SHA256 file for {}.", archive.name))?;
    for url in [&archive.url, &checksum.url] {
        ensure!(
            url.starts_with("https://") || url.starts_with("http://") || url.starts_with("file://"),
            "release URL is not supported"
        );
    }
    Ok(Selected {
        version: version.to_owned(),
        archive_name: archive.name.clone(),
        archive_url: archive.url.clone(),
        checksum_url: checksum.url.clone(),
    })
}

fn archive_suffix(triple: &str) -> &'static str {
    if triple.contains("windows") {
        ".zip"
    } else {
        ".tar.gz"
    }
}

fn unpack(
    archive: &Path,
    asset_name: &str,
    triple: &str,
    version: &str,
) -> Result<Vec<(String, Vec<u8>)>> {
    let cleanup = Cleanup(temp_dir("unpack")?);
    if asset_name.ends_with(".zip") || asset_name.ends_with(".tar.gz") {
        extract(archive, &cleanup.0, 64)?;
    } else {
        bail!("unsupported archive {asset_name}");
    }
    if let Some(path) = find_one(&cleanup.0, "VERSION")? {
        let text = fs::read_to_string(&path)?.trim().to_owned();
        ensure!(text == version, "VERSION does not match the archive name");
    }
    let mut files = Vec::new();
    for name in payload_names(triple)? {
        let path = find_one(&cleanup.0, name)?.with_context(|| format!("archive has no {name}"))?;
        ensure!(
            path.starts_with(&cleanup.0),
            "archive file escapes the package"
        );
        let bytes = fs::read(&path).with_context(|| format!("read {name}"))?;
        ensure!(!bytes.is_empty(), "{name} is empty");
        ensure!(bytes.len() <= MAX_ASSET, "{name} is too large");
        files.push(((*name).to_owned(), bytes));
    }
    Ok(files)
}

fn payload_names(triple: &str) -> Result<&'static [&'static str]> {
    if triple.ends_with("-pc-windows-msvc") {
        // The daemon beside it goes to the SSH hosts, and has to match.
        Ok(&["outpost.exe", "outpostd"])
    } else if triple.contains("linux") {
        Ok(&["outpost", "outpostd"])
    } else {
        bail!("unsupported release target {triple}")
    }
}

/// Unpacks a release archive. Windows' own `tar` (bsdtar) reads both zip and
/// tar.gz, so no Python is needed there. GNU tar can't read zip, so other
/// hosts use `unzip` for a zip, which only happens when they install a
/// Windows build for testing.
pub(crate) fn extract(archive: &Path, dest: &Path, most: usize) -> Result<()> {
    let zip_elsewhere = !cfg!(windows)
        && archive
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));
    // Use Windows' own bsdtar by path: a GNU tar from Git or MSYS earlier on
    // PATH can't read zip.
    let windows_tar = env::var_os("SystemRoot")
        .map(|root| PathBuf::from(root).join("System32").join("tar.exe"))
        .filter(|path| cfg!(windows) && path.is_file());
    let tar = windows_tar
        .as_deref()
        .map_or(OsStr::new("tar"), Path::as_os_str);
    let (tool, list, unpack): (&OsStr, Vec<&OsStr>, Vec<&OsStr>) = if zip_elsewhere {
        (
            OsStr::new("unzip"),
            vec!["-Z1".as_ref(), archive.as_os_str()],
            vec![
                "-q".as_ref(),
                "-o".as_ref(),
                archive.as_os_str(),
                "-d".as_ref(),
                dest.as_os_str(),
            ],
        )
    } else {
        (
            tar,
            vec!["-tf".as_ref(), archive.as_os_str()],
            vec![
                "-xf".as_ref(),
                archive.as_os_str(),
                "-C".as_ref(),
                dest.as_os_str(),
            ],
        )
    };
    let listed = Command::new(tool)
        .args(&list)
        .output()
        .with_context(|| format!("run {}", tool.to_string_lossy()))?;
    ensure!(
        listed.status.success(),
        "cannot list the archive: {}",
        String::from_utf8_lossy(&listed.stderr).trim()
    );
    let text = String::from_utf8(listed.stdout).context("archive list is not UTF-8")?;
    let members: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
    ensure!(!members.is_empty(), "archive is empty");
    ensure!(members.len() <= most, "archive has too many files");
    for member in members {
        ensure!(member_is_safe(member), "archive path is not safe: {member}");
    }
    let extracted = Command::new(tool)
        .args(&unpack)
        .output()
        .with_context(|| format!("run {}", tool.to_string_lossy()))?;
    ensure!(
        extracted.status.success(),
        "cannot extract the archive: {}",
        String::from_utf8_lossy(&extracted.stderr).trim()
    );
    Ok(())
}

fn member_is_safe(name: &str) -> bool {
    if name.is_empty() || name.chars().any(|c| matches!(c, '\0' | '\\' | ':')) {
        return false;
    }
    let path = Path::new(name);
    if path.is_absolute() {
        return false;
    }
    let mut normal = false;
    for component in path.components() {
        match component {
            Component::Normal(_) => normal = true,
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
        }
    }
    normal
}

fn find_one(root: &Path, name: &str) -> Result<Option<PathBuf>> {
    let mut found = None;
    visit(root, name, &mut found)?;
    Ok(found)
}

fn visit(dir: &Path, name: &str, found: &mut Option<PathBuf>) -> Result<()> {
    for entry in fs::read_dir(dir).with_context(|| format!("read {}", dir.display()))? {
        let entry = entry?;
        let path = entry.path();
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            bail!("archive contains a symlink");
        } else if kind.is_dir() {
            visit(&path, name, found)?;
        } else if kind.is_file() && entry.file_name() == std::ffi::OsStr::new(name) {
            ensure!(found.is_none(), "archive contains more than one {name}");
            *found = Some(path);
        }
    }
    Ok(())
}

fn install_files(bin_dir: &Path, files: &[(String, Vec<u8>)]) -> Result<()> {
    fs::create_dir_all(bin_dir)?;
    let mut temps = Vec::new();
    let result = (|| -> Result<()> {
        for (name, bytes) in files {
            ensure!(
                safe_asset_name(name) || name == "outpost.exe",
                "binary name is not safe"
            );
            let dest = bin_dir.join(name);
            let tmp = temp_path(&dest)?;
            write_temp(&tmp, bytes)?;
            temps.push((tmp, dest));
        }
        for (tmp, dest) in &temps {
            step_aside(dest)?;
            fs::rename(tmp, dest).with_context(|| format!("replace {}", dest.display()))?;
        }
        if let Ok(dir) = File::open(bin_dir) {
            let _ = dir.sync_all();
        }
        Ok(())
    })();
    if result.is_err() {
        for (tmp, _) in &temps {
            let _ = fs::remove_file(tmp);
        }
    }
    result
}

/// Windows lets a running program be renamed but not replaced, so the old one
/// makes room; [`clear_replaced`] removes it once it has ended.
fn step_aside(dest: &Path) -> Result<()> {
    if cfg!(windows) && dest.exists() {
        let old = replaced_path(dest)?;
        let _ = fs::remove_file(&old);
        fs::rename(dest, &old).with_context(|| format!("move {} aside", dest.display()))?;
    }
    Ok(())
}

fn replaced_path(dest: &Path) -> Result<PathBuf> {
    let name = dest.file_name().and_then(|value| value.to_str()).context("binary name")?;
    Ok(dest.with_file_name(format!(".{name}.old")))
}

/// Removes the program that the last update replaced.
pub fn clear_replaced(program: &Path) {
    if let Ok(old) = replaced_path(program) {
        let _ = fs::remove_file(old);
    }
}

fn temp_path(dest: &Path) -> Result<PathBuf> {
    let name = dest
        .file_name()
        .and_then(|value| value.to_str())
        .context("binary name")?;
    Ok(dest.with_file_name(format!(".{name}.new")))
}

fn write_temp(path: &Path, bytes: &[u8]) -> Result<()> {
    let _ = fs::remove_file(path);
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .with_context(|| format!("create {}", path.display()))?;
    file.write_all(bytes)?;
    file.sync_all()?;
    set_executable(path)?;
    Ok(())
}

pub(crate) fn set_executable(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755))
            .with_context(|| format!("set permissions on {}", path.display()))?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

/// The SHA-256 of `bytes`, in lower-case hexadecimal.
pub fn sha256(bytes: &[u8]) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn checksum_accepts(file: &str, archive_name: &str, digest: &str) -> bool {
    if !is_hex64(digest) {
        return false;
    }
    file.lines().any(|line| {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            return false;
        }
        let mut parts = line.split_whitespace();
        let (Some(sum), Some(name)) = (parts.next(), parts.next()) else {
            return false;
        };
        if parts.next().is_some() {
            return false;
        }
        let name = name.trim_start_matches('*');
        let base = Path::new(name)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or(name);
        sum.eq_ignore_ascii_case(digest) && base == archive_name
    })
}

fn bytes_named<'a>(files: &'a [(String, Vec<u8>)], name: &str) -> Result<&'a [u8]> {
    files
        .iter()
        .find(|(item, _)| item == name)
        .map(|(_, bytes)| bytes.as_slice())
        .with_context(|| format!("archive has no {name}"))
}

fn resolve_daemon_version(binary: &Path, archive_version: &str) -> Result<String> {
    ensure!(binary.is_file(), "daemon binary is missing");
    if let Ok(output) = Command::new(binary).arg("--version").output()
        && output.status.success()
        && let Ok(text) = String::from_utf8(output.stdout)
    {
        let text = text.trim();
        if text.starts_with("outpostd ") && valid_version_text(text) {
            return Ok(text.to_owned());
        }
    }
    daemon_version_line(archive_version)
}

fn daemon_version_line(version: &str) -> Result<String> {
    ensure!(
        safe_package_version(version),
        "VERSION is not a safe version string"
    );
    Ok(format!(
        "outpostd {version} (protocol {})",
        outpost_protocol::VERSION
    ))
}

fn platform_triple(os: &str, arch: &str, abi: &str) -> Result<&'static str> {
    match (os, arch, abi) {
        ("linux", "x86_64", "gnu") => Ok("x86_64-unknown-linux-gnu"),
        ("linux", "x86_64", "musl") => Ok("x86_64-unknown-linux-musl"),
        ("linux", "aarch64", "gnu") => Ok("aarch64-unknown-linux-gnu"),
        ("linux", "aarch64", "musl") => Ok("aarch64-unknown-linux-musl"),
        ("windows", "x86_64", _) => Ok("x86_64-pc-windows-msvc"),
        ("windows", "aarch64", _) => Ok("aarch64-pc-windows-msvc"),
        _ => bail!("This platform has no release archive ({os}, {arch}, {abi})."),
    }
}

fn target_abi() -> &'static str {
    if cfg!(target_env = "musl") {
        "musl"
    } else if cfg!(target_env = "msvc") {
        "msvc"
    } else if cfg!(target_env = "gnu") {
        "gnu"
    } else {
        "other"
    }
}

fn gnu_linux_triple(arch: &str) -> Result<&'static str> {
    match arch {
        "x86_64" => Ok("x86_64-unknown-linux-gnu"),
        "aarch64" => Ok("aarch64-unknown-linux-gnu"),
        _ => bail!("unsupported Linux architecture {arch}"),
    }
}

fn safe_asset_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 160
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
}

pub(crate) fn safe_package_version(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 64
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
}

fn valid_version_text(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value.chars().all(|c| c.is_ascii() && !c.is_control())
}

fn is_hex64(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) fn temp_dir(label: &str) -> Result<PathBuf> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .context("read the clock")?
        .as_nanos();
    let path = env::temp_dir().join(format!("outpost-{label}-{}-{nanos}", std::process::id()));
    fs::create_dir(&path).with_context(|| format!("create {}", path.display()))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(name: &str) -> ReleaseAsset {
        ReleaseAsset {
            name: name.to_owned(),
            url: format!("file:///tmp/{name}"),
        }
    }

    #[test]
    fn selects_one_archive_per_platform() {
        let assets = vec![
            asset("outpost-1.2.3-x86_64-unknown-linux-gnu.tar.gz"),
            asset("outpost-1.2.3-x86_64-unknown-linux-gnu.tar.gz.sha256"),
            asset("outpost-1.2.3-aarch64-unknown-linux-gnu.tar.gz"),
            asset("outpost-1.2.3-aarch64-unknown-linux-gnu.tar.gz.sha256"),
            asset("outpost-1.2.3-x86_64-pc-windows-msvc.zip"),
            asset("outpost-1.2.3-x86_64-pc-windows-msvc.zip.sha256"),
            asset("outpost_1.2.3_amd64.deb"),
        ];
        let gnu = select_release(&assets, "outpost-", "-x86_64-unknown-linux-gnu.tar.gz").unwrap();
        assert_eq!(gnu.version, "1.2.3");
        assert_eq!(
            gnu.archive_name,
            "outpost-1.2.3-x86_64-unknown-linux-gnu.tar.gz"
        );
        let arm = select_release(&assets, "outpost-", "-aarch64-unknown-linux-gnu.tar.gz").unwrap();
        assert!(arm.archive_name.contains("aarch64"));
        let windows = select_release(&assets, "outpost-", "-x86_64-pc-windows-msvc.zip").unwrap();
        assert!(windows.archive_name.ends_with(".zip"));
        assert!(select_release(&assets, "outpost-", "-x86_64-unknown-linux-musl.tar.gz").is_err());
    }

    #[test]
    fn selects_aarch64_musl_archive() {
        let name = "outpost-0.5.0-aarch64-unknown-linux-musl.tar.gz";
        let assets = vec![
            asset(name),
            asset("outpost-0.5.0-aarch64-unknown-linux-musl.tar.gz.sha256"),
        ];
        let selected = select_release(&assets, "outpost-", "-aarch64-unknown-linux-musl.tar.gz").unwrap();
        assert_eq!(selected.version, "0.5.0");
        assert_eq!(selected.archive_name, name);
        assert_eq!(
            platform_triple("linux", "aarch64", "musl").unwrap(),
            "aarch64-unknown-linux-musl"
        );
    }

    #[test]
    fn resolves_the_latest_release_from_the_tag_page() {
        let repo = github_latest_page(RELEASE_MANIFEST).unwrap();
        assert_eq!(repo, "https://github.com/amirhosseindavoody/outpost");
        assert!(github_latest_page("https://api.github.com/repos/a/b/releases/latest").is_none());
        assert!(github_latest_page("https://github.com/a/b/c/releases/latest").is_none());
        assert!(github_latest_page("file:///tmp/latest.json").is_none());

        let tag = tag_from_release_url(repo, &format!("{repo}/releases/tag/v0.6.0")).unwrap();
        assert_eq!(tag, "v0.6.0");
        assert!(tag_from_release_url(repo, &format!("{repo}/releases")).is_err());
        assert!(tag_from_release_url(repo, &format!("{repo}/releases/tag/0.6.0")).is_err());
        assert!(tag_from_release_url(repo, &format!("{repo}/releases/tag/v0.6.0%2F..")).is_err());

        let assets = github_release_assets(repo, &tag, "outpost-", "-x86_64-pc-windows-msvc.zip");
        let selected = select_release(&assets, "outpost-", "-x86_64-pc-windows-msvc.zip").unwrap();
        assert_eq!(selected.version, "0.6.0");
        assert_eq!(
            selected.archive_url,
            format!("{repo}/releases/download/v0.6.0/outpost-0.6.0-x86_64-pc-windows-msvc.zip")
        );
        assert_eq!(
            selected.checksum_url,
            format!(
                "{repo}/releases/download/v0.6.0/outpost-0.6.0-x86_64-pc-windows-msvc.zip.sha256"
            )
        );
    }

    #[test]
    fn checksum_file_must_name_the_archive() {
        let digest = "ab".repeat(32);
        let name = "outpost-1.2.3-x86_64-unknown-linux-gnu.tar.gz";
        let file = format!("{digest}  {name}\n");
        assert!(checksum_accepts(&file, name, &digest));
        assert!(!checksum_accepts(&file, "other.tar.gz", &digest));
        assert!(!checksum_accepts(&file, name, &"cd".repeat(32)));
        assert!(!checksum_accepts(&format!("{digest}\n"), name, &digest));
    }

    #[test]
    fn archive_paths_must_stay_inside_the_package() {
        assert!(member_is_safe(
            "outpost-1.2.3-x86_64-unknown-linux-gnu/outpost"
        ));
        assert!(member_is_safe("./outpost"));
        assert!(!member_is_safe("../outpost"));
        assert!(!member_is_safe("/tmp/outpost"));
        assert!(!member_is_safe("dir/../../etc/passwd"));
        assert!(!member_is_safe(""));
    }

    #[cfg(unix)]
    #[test]
    fn extracts_a_release_archive_with_tar() {
        let work = Cleanup(temp_dir("extract-test").unwrap());
        let package = work.0.join("outpost-1.2.3-x86_64-unknown-linux-gnu");
        fs::create_dir_all(&package).unwrap();
        fs::write(package.join("outpost"), b"cli").unwrap();
        fs::write(package.join("VERSION"), b"1.2.3\n").unwrap();
        let archive = work.0.join("release.tar.gz");
        let packed = Command::new("tar")
            .arg("-czf")
            .arg(&archive)
            .arg("-C")
            .arg(&work.0)
            .arg("outpost-1.2.3-x86_64-unknown-linux-gnu")
            .status()
            .unwrap();
        assert!(packed.success());
        let dest = work.0.join("out");
        fs::create_dir_all(&dest).unwrap();
        extract(&archive, &dest, 64).unwrap();
        assert_eq!(
            fs::read(dest.join("outpost-1.2.3-x86_64-unknown-linux-gnu/outpost")).unwrap(),
            b"cli"
        );
    }

    #[test]
    fn daemon_version_line_matches_outpostd() {
        assert_eq!(
            daemon_version_line("0.5.0").unwrap(),
            format!("outpostd 0.5.0 (protocol {})", outpost_protocol::VERSION)
        );
        assert!(daemon_version_line("").is_err());
        assert!(gnu_linux_triple("x86_64").is_ok());
        assert!(gnu_linux_triple("riscv64").is_err());
        assert_eq!(
            platform_triple("windows", "x86_64", "msvc").unwrap(),
            "x86_64-pc-windows-msvc"
        );
    }
}

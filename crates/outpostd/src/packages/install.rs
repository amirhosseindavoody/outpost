//! Installing packages into `<config dir>/packages/`: one of the official
//! list, or what a Git URL, a folder or a ZIP on this host holds. A source
//! keeps one package at its root or several in `packages/<folder>/`. Every
//! installed package has a record of where it came from, which updates and
//! removing go by.

#![allow(clippy::disallowed_methods, reason = "writes packages")]

use super::check::{valid_package_id, validate};
use super::{
    COMMAND_TIMEOUT, MANIFEST, OUTPUT_LIMIT, Roots, lock, read_manifest, roots,
    run_argv_with_input, settings_path, write_enabled,
};
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{PackageManifest, PackageOffer, PackageUpdate};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

const INSTALL_RECORD: &str = ".outpost-install.json";
const INSTALL_TIMEOUT: Duration = Duration::from_secs(120);
/// The folder a source with several packages keeps them in.
const PACKAGES: &str = "packages";
/// The official list. `OUTPOST_PACKAGE_LIST` names another: an https URL or
/// a file on this host.
const OFFICIAL_LIST: &str =
    "https://raw.githubusercontent.com/amirhosseindavoody/outpost/main/packages/official.json";
const LIST_LIMIT: u64 = 1024 * 1024;
const MAX_FILES: usize = 20_000;
const MAX_BYTES: u64 = 256 * 1024 * 1024;
const MAX_FOUND: usize = 200;

/// Where an installed package came from.
#[derive(Debug, Default, Serialize, Deserialize)]
pub(super) struct InstallRecord {
    /// The Git URL, the folder or the ZIP.
    pub url: String,
    #[serde(default)]
    git_ref: Option<String>,
    #[serde(default)]
    commit: String,
    #[serde(default)]
    installed_ms: u64,
    /// The official list named it, so updates follow the list's versions.
    #[serde(default)]
    official: bool,
}

/// What an install did, or what the source has when it must be asked again
/// with the packages wanted.
#[derive(Debug)]
pub enum Outcome {
    Installed(Vec<String>),
    Offers(Vec<PackageOffer>),
}

pub(super) fn read_install_record(dir: &Path) -> Option<InstallRecord> {
    serde_json::from_str(&fs::read_to_string(dir.join(INSTALL_RECORD)).ok()?).ok()
}

/// A URL `git clone` may take here: https, ssh, or scp-style `user@host:path`.
fn valid_git_url(url: &str) -> bool {
    if url.is_empty() || url.len() > 2048 || url.starts_with('-') {
        return false;
    }
    if url.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return false;
    }
    if let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("ssh://"))
    {
        return !rest.is_empty() && !rest.starts_with('/');
    }
    match url.split_once(':') {
        Some((host, path)) => {
            !host.is_empty()
                && !host.contains('/')
                && host.contains('@')
                && !path.is_empty()
                && !path.starts_with("//")
        }
        None => false,
    }
}

fn valid_git_ref(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.starts_with('-')
        && !name.contains("..")
        && name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-' | '/'))
}

/// One package of the official list: where its files are, and their digest.
#[derive(Debug, Clone, Deserialize)]
struct Listed {
    #[serde(flatten)]
    offer: PackageOffer,
    /// The package's folder in the repository.
    path: String,
    commit: String,
    sha256: String,
}

#[derive(Deserialize)]
struct List {
    outpost: u32,
    packages: Vec<Listed>,
}

fn parse_list(text: &str) -> Result<Vec<Listed>> {
    let list: List = serde_json::from_str(text).context("the package list can't be read")?;
    ensure!(
        list.outpost == 1,
        "the package list is for a newer outpost; update outpost"
    );
    let hex = |text: &str, sizes: &[usize]| {
        sizes.contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_hexdigit())
    };
    Ok(list
        .packages
        .into_iter()
        .filter(|package| {
            valid_package_id(&package.offer.id)
                && valid_git_url(&package.offer.url)
                && hex(&package.commit, &[40, 64])
                && hex(&package.sha256, &[64])
                && inside(&package.path)
        })
        .collect())
}

/// Whether `path` names a folder below the one it is joined to.
fn inside(path: &str) -> bool {
    use std::path::Component;
    !path.is_empty()
        && !path.starts_with('-')
        && Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

fn official() -> Result<Vec<Listed>> {
    let place = std::env::var("OUTPOST_PACKAGE_LIST").unwrap_or_else(|_| OFFICIAL_LIST.to_owned());
    if Path::new(&place).is_absolute() {
        let text = fs::read_to_string(&place).with_context(|| format!("read {place}"))?;
        return parse_list(&text);
    }
    ensure!(
        place.starts_with("https://"),
        "OUTPOST_PACKAGE_LIST must be an https URL or an absolute path"
    );
    let argv = [
        "curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
        "--max-time", "20", "--user-agent", "outpost-packages", "--", &place,
    ]
    .map(str::to_owned);
    let output = run_argv_with_input(
        Path::new("/"), &argv, None, &[], COMMAND_TIMEOUT, LIST_LIMIT as usize,
    )
    .context("download the package list with curl")?;
    ensure!(
        output.exit_code == 0,
        "the package list can't be downloaded: {}",
        output.stderr.trim()
    );
    parse_list(&output.stdout)
}

/// The official packages, for the user to pick from.
pub fn catalog() -> Result<Vec<PackageOffer>> {
    Ok(official()?.into_iter().map(|package| package.offer).collect())
}

/// Runs Git with no prompts, no hooks and no transports but the network's.
fn git(dir: &Path, args: &[&str], timeout: Duration) -> Result<String> {
    let files = if cfg!(test) { "always" } else { "never" };
    let mut argv: Vec<String> = vec![
        "git".into(),
        "-c".into(),
        "core.hooksPath=/dev/null".into(),
        "-c".into(),
        format!("protocol.file.allow={files}"),
        "-c".into(),
        "protocol.ext.allow=never".into(),
        // Files as the package has them, which is what the list's digest is of.
        "-c".into(),
        "core.autocrlf=false".into(),
    ];
    argv.extend(args.iter().map(|arg| (*arg).to_owned()));
    let env = [("GIT_TERMINAL_PROMPT".to_owned(), "0".to_owned())];
    let output = run_argv_with_input(dir, &argv, None, &env, timeout, OUTPUT_LIMIT)?;
    ensure!(
        output.exit_code == 0,
        "git {} failed: {}",
        args[0],
        output.stderr.trim()
    );
    Ok(output.stdout.trim().to_owned())
}

/// Installs from `source` and turns what it installed on for this workspace.
/// The packages run in every workspace of this daemon, like any user
/// package, so clients ask before they call this. The source
/// `installed:<id>` is where an installed package came from, to update it.
pub fn install(
    root: &Path,
    source: &str,
    git_ref: Option<&str>,
    update: bool,
    only: &[String],
) -> Result<Outcome> {
    if let Some(name) = git_ref {
        ensure!(valid_git_ref(name), "{name} is not a branch or tag name");
    }
    let roots = roots()?;
    fs::create_dir_all(&roots.user_dir)?;
    if let Some(id) = source.strip_prefix("installed:") {
        ensure!(valid_package_id(id), "invalid package id");
        let record = read_install_record(&roots.user_dir.join(id))
            .with_context(|| format!("{id} was not installed by outpost"))?;
        let source = if record.official { format!("official:{id}") } else { record.url };
        return install(root, &source, record.git_ref.as_deref(), true, &[id.to_owned()]);
    }
    let staging = roots.user_dir.join(format!(
        ".install-{}-{}",
        std::process::id(),
        crate::agent::now_ms()
    ));
    fs::create_dir(&staging)?;
    let result = install_into(&roots, &staging, source.trim(), git_ref, update, only);
    let _ = fs::remove_dir_all(&staging);
    let outcome = result?;
    if let Outcome::Installed(ids) = &outcome {
        let _guard = lock();
        for id in ids {
            write_enabled(&roots.state_path, root, id, true)?;
        }
    }
    Ok(outcome)
}

fn install_into(
    roots: &Roots,
    staging: &Path,
    source: &str,
    git_ref: Option<&str>,
    update: bool,
    only: &[String],
) -> Result<Outcome> {
    let (found, record) = if let Some(id) = source.strip_prefix("official:") {
        let listed = official()?
            .into_iter()
            .find(|package| package.offer.id == id)
            .with_context(|| format!("the official list has no {id}"))?;
        fetch_listed(staging, &listed)?
    } else {
        let record = fetch(staging, source, git_ref)?;
        (find(staging, source)?, record)
    };
    let chosen: Vec<Found> = if only.is_empty() {
        if found.len() > 1 {
            return Ok(Outcome::Offers(found.iter().map(offer).collect()));
        }
        found
    } else {
        for id in only {
            ensure!(
                found.iter().any(|package| &package.manifest.id == id),
                "{source} has no package {id}"
            );
        }
        found
            .into_iter()
            .filter(|package| only.contains(&package.manifest.id))
            .collect()
    };
    for package in &chosen {
        let _ = fs::remove_dir_all(package.dir.join(".git"));
        // A package that ships a record would pass for one installed from there.
        let _ = fs::remove_file(package.dir.join(INSTALL_RECORD));
        fs::write(
            package.dir.join(INSTALL_RECORD),
            serde_json::to_vec_pretty(&record)?,
        )?;
    }
    let _guard = lock();
    for package in &chosen {
        let id = &package.manifest.id;
        let target = roots.user_dir.join(id);
        if fs::symlink_metadata(&target).is_ok() {
            ensure!(
                update,
                "a package named {id} is already installed; update it instead"
            );
            ensure!(
                read_install_record(&target).is_some(),
                "a package named {id} is already there and was put there by hand"
            );
        }
    }
    for package in &chosen {
        put_in_place(roots, &package.manifest.id, &package.dir)?;
    }
    Ok(Outcome::Installed(
        chosen.into_iter().map(|package| package.manifest.id).collect(),
    ))
}

/// Moves a checked package into its folder, keeping the one there until the
/// new one is in place.
fn put_in_place(roots: &Roots, id: &str, from: &Path) -> Result<()> {
    let target = roots.user_dir.join(id);
    if fs::symlink_metadata(&target).is_err() {
        return Ok(fs::rename(from, &target)?);
    }
    let old = roots.user_dir.join(format!(".old-{id}-{}", std::process::id()));
    fs::rename(&target, &old)?;
    if let Err(error) = fs::rename(from, &target) {
        let _ = fs::rename(&old, &target);
        return Err(error.into());
    }
    let _ = fs::remove_dir_all(&old);
    Ok(())
}

fn offer(package: &Found) -> PackageOffer {
    PackageOffer {
        id: package.manifest.id.clone(),
        name: package.manifest.name.clone(),
        version: package.manifest.version.clone(),
        description: package.manifest.description.clone(),
        url: String::new(),
    }
}

/// Copies what `source` has into `staging`.
fn fetch(staging: &Path, source: &str, git_ref: Option<&str>) -> Result<InstallRecord> {
    let mut record = InstallRecord {
        url: source.to_owned(),
        git_ref: git_ref.map(str::to_owned),
        installed_ms: crate::agent::now_ms(),
        ..InstallRecord::default()
    };
    if valid_git_url(source) {
        clone(staging, source, git_ref, &mut record)?;
        return Ok(record);
    }
    let path = local_path(source).with_context(|| {
        format!("{source} is not an https, ssh or user@host:path Git URL, or a folder or ZIP on this host")
    })?;
    ensure!(git_ref.is_none(), "only a Git URL has branches and tags");
    record.url = path.to_string_lossy().into_owned();
    let meta = fs::metadata(&path).with_context(|| format!("{source} is not on this host"))?;
    if meta.is_dir() {
        let mut left = Budget::default();
        copy_folder(&path, staging, &mut left)?;
    } else {
        unzip(&path, staging).with_context(|| format!("{source} can't be read as a ZIP"))?;
    }
    Ok(record)
}

/// An absolute path, or one in the home folder.
fn local_path(source: &str) -> Option<PathBuf> {
    if let Some(rest) = source.strip_prefix("~/") {
        return Some(crate::host::home()?.join(rest));
    }
    Path::new(source).is_absolute().then(|| PathBuf::from(source))
}

fn clone(staging: &Path, url: &str, git_ref: Option<&str>, record: &mut InstallRecord) -> Result<()> {
    let mut args = vec!["clone", "--quiet", "--depth", "1", "--no-recurse-submodules"];
    if let Some(name) = git_ref {
        args.extend(["--branch", name]);
    }
    args.extend(["--", url, "."]);
    git(staging, &args, INSTALL_TIMEOUT)?;
    record.commit = git(staging, &["rev-parse", "HEAD"], COMMAND_TIMEOUT).unwrap_or_default();
    Ok(())
}

/// Fetches one package's files at the commit the list names, and nothing
/// else of its repository, and checks them against the list's digest.
fn fetch_listed(staging: &Path, listed: &Listed) -> Result<(Vec<Found>, InstallRecord)> {
    let id = &listed.offer.id;
    git(staging, &["init", "--quiet"], COMMAND_TIMEOUT)?;
    git(staging, &["remote", "add", "origin", &listed.offer.url], COMMAND_TIMEOUT)?;
    git(
        staging,
        &["fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", &listed.commit],
        INSTALL_TIMEOUT,
    )?;
    // The files come with this checkout, all at once. Git for Windows fails to
    // read those that `checkout <commit> -- <path>` gets one by one.
    git(staging, &["sparse-checkout", "set", "--no-cone", &format!("/{}/", listed.path)], COMMAND_TIMEOUT)?;
    git(staging, &["checkout", "--quiet", "--detach", "FETCH_HEAD"], INSTALL_TIMEOUT)?;
    let dir = staging.join(&listed.path);
    ensure!(
        digest(&dir)?.eq_ignore_ascii_case(&listed.sha256),
        "{id}'s files are not the ones the official list names, so nothing was installed"
    );
    let found = read(&dir)?;
    ensure!(
        found.manifest.id == *id,
        "the official list's {id} is a package named {}",
        found.manifest.id
    );
    let record = InstallRecord {
        url: listed.offer.url.clone(),
        commit: listed.commit.clone(),
        installed_ms: crate::agent::now_ms(),
        official: true,
        ..InstallRecord::default()
    };
    Ok((vec![found], record))
}

/// The SHA-256 of a package's files: their paths, whether they run, and
/// what they hold. `cargo xtask packages` writes the same one in the list.
fn digest(dir: &Path) -> Result<String> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    outpost_protocol::digest::package_bytes(dir, &mut |bytes| hash.update(bytes))
        .with_context(|| format!("read {}", dir.display()))?;
    Ok(hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

struct Found {
    dir: PathBuf,
    manifest: PackageManifest,
}

fn read(dir: &Path) -> Result<Found> {
    let manifest = read_manifest(&dir.join(MANIFEST))?;
    validate(&manifest, &manifest.id.clone())
        .map_err(|error| anyhow::anyhow!("{} is not a valid package: {error:#}", manifest.id))?;
    Ok(Found { dir: dir.to_owned(), manifest })
}

fn folders(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            entry.file_type().is_ok_and(|kind| kind.is_dir())
                && !entry.file_name().to_string_lossy().starts_with('.')
        })
        .map(|entry| entry.path())
        .collect();
    found.sort();
    found
}

/// The packages in what was fetched: the folder itself, the ones in its
/// `packages/`, or the ones right below it when it is such a folder. The one
/// folder GitHub puts around a repository's ZIP is stepped into.
fn find(staging: &Path, source: &str) -> Result<Vec<Found>> {
    let mut dir = staging.to_owned();
    loop {
        if dir.join(MANIFEST).is_file() {
            return Ok(vec![
                read(&dir).map_err(|error| anyhow::anyhow!("{source} has no outpost package: {error:#}"))?,
            ]);
        }
        for place in [dir.join(PACKAGES), dir.clone()] {
            let with_manifest: Vec<PathBuf> = folders(&place)
                .into_iter()
                .filter(|folder| folder.join(MANIFEST).is_file())
                .take(MAX_FOUND)
                .collect();
            if with_manifest.is_empty() {
                continue;
            }
            // One broken package shouldn't hide the rest of a repository.
            let (good, bad): (Vec<_>, Vec<_>) =
                with_manifest.iter().map(|folder| read(folder)).partition(Result::is_ok);
            let good: Vec<Found> = good.into_iter().flatten().collect();
            if good.is_empty() {
                let error = bad.into_iter().find_map(Result::err).expect("one was found");
                bail!("{source}'s packages can't be used: {error:#}");
            }
            for (at, package) in good.iter().enumerate() {
                ensure!(
                    good[..at].iter().all(|other| other.manifest.id != package.manifest.id),
                    "{source} has two packages named {}",
                    package.manifest.id
                );
            }
            return Ok(good);
        }
        let inner = folders(&dir);
        let only_folder = inner.len() == 1
            && fs::read_dir(&dir)?.flatten().filter(|entry| entry.file_name() != ".git").count() == 1;
        match inner.into_iter().next() {
            Some(folder) if only_folder => dir = folder,
            _ => bail!(
                "{source} has no outpost package: no {MANIFEST} at its root or in {PACKAGES}/<folder>/"
            ),
        }
    }
}

/// What one install may still copy, against a source that never ends.
struct Budget {
    files: usize,
    bytes: u64,
}

impl Default for Budget {
    fn default() -> Self {
        Self { files: MAX_FILES, bytes: MAX_BYTES }
    }
}

impl Budget {
    fn take(&mut self, bytes: u64) -> Result<()> {
        ensure!(
            self.files > 0 && self.bytes >= bytes,
            "it is larger than {MAX_FILES} files or {} MB",
            MAX_BYTES / 1024 / 1024
        );
        self.files -= 1;
        self.bytes -= bytes;
        Ok(())
    }
}

fn copy_folder(from: &Path, to: &Path, left: &mut Budget) -> Result<()> {
    for entry in fs::read_dir(from).with_context(|| format!("read {}", from.display()))? {
        let entry = entry?;
        if entry.file_name() == ".git" {
            continue;
        }
        let target = to.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            left.take(0)?;
            fs::create_dir(&target)?;
            copy_folder(&entry.path(), &target, left)?;
        } else if kind.is_symlink() {
            left.take(0)?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(fs::read_link(entry.path())?, &target)?;
            #[cfg(windows)]
            anyhow::bail!("{} is a link", entry.path().display());
        } else if kind.is_file() {
            left.take(entry.metadata()?.len())?;
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

fn unzip(path: &Path, to: &Path) -> Result<()> {
    let mut archive = zip::ZipArchive::new(io::BufReader::new(fs::File::open(path)?))?;
    let mut left = Budget::default();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        let name = entry
            .enclosed_name()
            .with_context(|| format!("{} is outside the archive", entry.name()))?;
        ensure!(!entry.is_symlink(), "{} is a link", entry.name());
        let target = to.join(name);
        if entry.is_dir() {
            left.take(0)?;
            fs::create_dir_all(&target)?;
            continue;
        }
        // The archive's word for its size isn't taken: at most that much is read.
        left.take(entry.size())?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let size = entry.size();
        let mut file = fs::File::create_new(&target)?;
        let copied = io::copy(&mut io::Read::take(&mut entry, size + 1), &mut file)?;
        ensure!(copied == size, "{} is not the size the archive says", entry.name());
        if entry.unix_mode().is_some_and(|mode| mode & 0o111 != 0) {
            crate::host::make_program(&target)?;
        }
    }
    Ok(())
}

/// The commit `git_ref` (or the default branch) of `url` is at now.
fn remote_commit(url: &str, git_ref: Option<&str>) -> Result<String> {
    let names = match git_ref {
        None => vec!["HEAD".to_owned()],
        // A tag with a message is an object of its own; `^{}` is its commit.
        Some(name) => vec![
            format!("refs/heads/{name}"),
            format!("refs/tags/{name}^{{}}"),
            format!("refs/tags/{name}"),
        ],
    };
    let mut args = vec!["ls-remote", "--", url];
    args.extend(names.iter().map(String::as_str));
    let output = git(Path::new("/"), &args, COMMAND_TIMEOUT)?;
    let refs: BTreeMap<&str, &str> = output
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .map(|(commit, name)| (name, commit))
        .collect();
    names
        .iter()
        .find_map(|name| refs.get(name.as_str()))
        .map(|commit| (*commit).to_owned())
        .with_context(|| format!("{url} has no such branch or tag"))
}

/// Installed packages with something newer at their source: another version
/// in the official list, or another commit at the Git URL. A source that
/// can't be reached is left out. Folders and ZIPs are updated by installing
/// a new copy.
pub fn updates() -> Result<Vec<PackageUpdate>> {
    updates_in(&roots()?, &official)
}

fn updates_in(
    roots: &Roots,
    official: &(dyn Fn() -> Result<Vec<Listed>> + Sync),
) -> Result<Vec<PackageUpdate>> {
    let mut listed: Vec<(String, String)> = Vec::new();
    // Packages of one repository share one question to it.
    type Repository = (String, Option<String>);
    let mut remote: BTreeMap<Repository, Vec<(String, String)>> = BTreeMap::new();
    for dir in folders(&roots.user_dir) {
        let (Some(record), Ok(manifest)) =
            (read_install_record(&dir), read_manifest(&dir.join(MANIFEST)))
        else {
            continue;
        };
        if record.official {
            listed.push((manifest.id, manifest.version));
        } else if !record.commit.is_empty() {
            remote
                .entry((record.url, record.git_ref))
                .or_default()
                .push((manifest.id, record.commit));
        }
    }
    let mut found = thread::scope(|scope| {
        let list = (!listed.is_empty()).then(|| scope.spawn(official));
        let asked: Vec<_> = remote
            .into_iter()
            .map(|((url, git_ref), packages)| {
                scope.spawn(move || match remote_commit(&url, git_ref.as_deref()) {
                    Ok(now) => packages
                        .into_iter()
                        .filter(|(_, commit)| *commit != now)
                        .map(|(id, _)| PackageUpdate { id, version: None })
                        .collect(),
                    Err(_) => Vec::new(),
                })
            })
            .collect();
        let mut found: Vec<PackageUpdate> =
            asked.into_iter().flat_map(|task| task.join().unwrap_or_default()).collect();
        if let Some(Ok(Ok(list))) = list.map(|task| task.join()) {
            found.extend(listed.iter().filter_map(|(id, version)| {
                let newest = &list.iter().find(|package| package.offer.id == *id)?.offer.version;
                (newest != version)
                    .then(|| PackageUpdate { id: id.clone(), version: Some(newest.clone()) })
            }));
        }
        found
    });
    found.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(found)
}

/// Removes a package that was installed here, and its settings.
pub fn uninstall(id: &str) -> Result<()> {
    ensure!(valid_package_id(id), "invalid package id");
    let _guard = lock();
    let roots = roots()?;
    let dir = roots.user_dir.join(id);
    let meta = fs::symlink_metadata(&dir).with_context(|| format!("{id} is not installed"))?;
    ensure!(
        meta.is_dir() && !meta.file_type().is_symlink(),
        "{id} is not an installed package"
    );
    ensure!(
        read_install_record(&dir).is_some(),
        "{id} was not installed by outpost; remove its folder by hand"
    );
    fs::remove_dir_all(&dir)?;
    let _ = fs::remove_file(settings_path(&roots.settings_dir, id));
    Ok(())
}

#[cfg(test)]
mod tests;

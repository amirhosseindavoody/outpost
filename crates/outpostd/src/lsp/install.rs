#![allow(clippy::disallowed_methods, reason = "writes language servers, in the cache")]

use super::manifest::{self, Archive, Asset, Release, Target};
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{LspInstallStage as Stage, LspInstallStatus, local::background};
use crate::host::{Careful, Private};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::time::Duration;
use std::{env, thread};

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Source {
    Disabled,
    Command(PathBuf),
    Managed,
}

pub(super) fn source(
    enabled: bool,
    path: Option<&Path>,
    command: &str,
    built_in: Option<&str>,
    prefer_path: bool,
    find: impl FnOnce(&str) -> Option<PathBuf>,
) -> Source {
    if !enabled {
        return Source::Disabled;
    }
    if let Some(path) = path {
        return Source::Command(path.to_owned());
    }
    // Preserve explicit legacy commands and custom servers.
    if built_in != Some(command) {
        return Source::Command(command.into());
    }
    if prefer_path && let Some(found) = find(command) {
        return Source::Command(found);
    }
    Source::Managed
}

pub(super) fn find_on_path(command: &str) -> Option<PathBuf> {
    let paths = env::var_os("PATH")?;
    env::split_paths(&paths)
        .filter_map(|dir| std::path::absolute(dir).ok())
        .find_map(|dir| crate::host::program(&dir.join(command)))
}

#[derive(Debug)]
pub(super) struct Launch {
    pub program: PathBuf,
    pub args: Vec<OsString>,
}

impl Launch {
    pub fn direct(program: PathBuf) -> Self {
        Self {
            program,
            args: Vec::new(),
        }
    }
}

#[derive(Clone, Default)]
pub struct WorkspaceInstalls(Arc<Mutex<BTreeMap<String, Arc<Job>>>>);

impl WorkspaceInstalls {
    pub fn snapshot(&self) -> BTreeMap<String, LspInstallStatus> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .map(|(name, job)| (name.clone(), job.status()))
            .collect()
    }

    pub(super) fn status(&self, name: &str) -> Option<LspInstallStatus> {
        self.0.lock().unwrap().get(name).map(|job| job.status())
    }

    pub(super) fn retain(&self, mut keep: impl FnMut(&str) -> bool) {
        self.0.lock().unwrap().retain(|name, _| keep(name));
    }

    pub(super) fn prepare(&self, name: &str, retry: bool) -> Result<Option<Launch>, InstallError> {
        let release = Target::current()
            .and_then(|target| manifest::lookup(name, target))
            .ok_or_else(|| {
                InstallError::Failed(format!(
                    "no managed {name} release for {} {}",
                    env::consts::OS,
                    env::consts::ARCH
                ))
            })?;
        let dir = cache_root().map(|root| install_dir(&root, name, release.version));
        if let Some(launch) = dir.as_ref().ok().and_then(|dir| installed(dir, release)) {
            if let Some(job) = self.0.lock().unwrap().get(name)
                && job.status().stage == Stage::Failed
            {
                job.update(Stage::Ready, None);
            }
            return Ok(Some(launch));
        }

        let job = request_install(name, release, dir, retry);
        let status = job.status();
        let mut installs = self.0.lock().unwrap();
        if !installs
            .get(name)
            .is_some_and(|current| Arc::ptr_eq(current, &job))
        {
            installs.insert(name.to_owned(), job);
            crate::events::pulse();
        }
        drop(installs);
        match status.stage {
            Stage::Failed => Err(InstallError::Failed(status.error.unwrap_or_default())),
            Stage::Ready => {
                // A worker may have finished since the cache check above.
                let dir = install_dir(
                    &cache_root().map_err(InstallError::from_error)?,
                    name,
                    release.version,
                );
                installed(&dir, release).map(Some).ok_or_else(|| {
                    InstallError::Failed(format!(
                        "managed {name} executable is missing after installation"
                    ))
                })
            }
            _ => Ok(None),
        }
    }

    pub(super) fn wait_for_install(
        &self,
        name: &str,
        closing: &AtomicBool,
    ) -> Result<(), InstallError> {
        if self.prepare(name, true)?.is_some() {
            return Ok(());
        }
        let job = self
            .0
            .lock()
            .unwrap()
            .get(name)
            .cloned()
            .ok_or(InstallError::Pending)?;
        let mut status = job.status.lock().unwrap();
        while !matches!(status.stage, Stage::Ready | Stage::Failed) {
            if closing.load(Ordering::Acquire) {
                return Err(InstallError::Failed("workspace is closing".into()));
            }
            (status, _) = job
                .changed
                .wait_timeout(status, Duration::from_millis(50))
                .unwrap();
        }
        match &status.error {
            Some(error) => Err(InstallError::Failed(error.clone())),
            None => Ok(()),
        }
    }
}

#[derive(Debug)]
pub(super) enum InstallError {
    Pending,
    Failed(String),
}

impl InstallError {
    fn from_error(error: anyhow::Error) -> Self {
        Self::Failed(format!("{error:#}"))
    }
}

impl std::fmt::Display for InstallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Pending => f.write_str("language server installation in progress"),
            Self::Failed(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for InstallError {}

struct Job {
    status: Mutex<LspInstallStatus>,
    changed: Condvar,
}

impl Job {
    fn status(&self) -> LspInstallStatus {
        self.status.lock().unwrap().clone()
    }

    fn update(&self, stage: Stage, error: Option<String>) {
        let mut status = self.status.lock().unwrap();
        status.stage = stage;
        status.error = error;
        drop(status);
        self.changed.notify_all();
        crate::events::pulse();
    }
}

// Keep one worker per server across workspaces. The cache lock also covers
// daemons with separate runtime directories sharing the same cache.
static JOBS: LazyLock<Mutex<HashMap<String, Arc<Job>>>> = LazyLock::new(Mutex::default);

fn request_install(name: &str, release: Release, dir: Result<PathBuf>, retry: bool) -> Arc<Job> {
    let mut jobs = JOBS.lock().unwrap();
    if let Some(job) = jobs.get(name) {
        match job.status().stage {
            Stage::Ready => {}
            Stage::Failed if retry => {}
            _ => return Arc::clone(job),
        }
    }
    let name = name.to_owned();
    let job = Arc::new(Job {
        status: Mutex::new(LspInstallStatus {
            server: name.clone(),
            version: release.version.into(),
            stage: Stage::Downloading,
            error: None,
        }),
        changed: Condvar::new(),
    });
    jobs.insert(name.clone(), Arc::clone(&job));
    let worker = Arc::clone(&job);
    if let Err(error) = thread::Builder::new()
        .name(format!("install-{name}"))
        .spawn(move || {
            let result = dir.and_then(|dir| {
                install(&dir, release, download, |stage| worker.update(stage, None))
            });
            match result {
                Ok(()) => worker.update(Stage::Ready, None),
                Err(error) => {
                    worker.update(Stage::Failed, Some(format!("install {name}: {error:#}")))
                }
            }
        })
    {
        job.update(Stage::Failed, Some(format!("start installer: {error}")));
    }
    job
}

fn cache_root() -> Result<PathBuf> {
    cache_base(
        cfg!(windows),
        env::var_os("LOCALAPPDATA").map(PathBuf::from),
        env::var_os("XDG_CACHE_HOME").map(PathBuf::from),
        env::var_os("HOME").map(PathBuf::from),
    )
    .context("cannot locate the daemon cache directory")
}

fn cache_base(
    windows: bool,
    local: Option<PathBuf>,
    xdg: Option<PathBuf>,
    home: Option<PathBuf>,
) -> Option<PathBuf> {
    if windows {
        return local.filter(|path| !path.as_os_str().is_empty());
    }
    xdg.filter(|path| path.is_absolute()).or_else(|| {
        home.filter(|path| path.is_absolute())
            .map(|home| home.join(".cache"))
    })
}

fn install_dir(root: &Path, name: &str, version: &str) -> PathBuf {
    let kind = if manifest::AGENTS.contains(&name) {
        "agents"
    } else {
        "lsp"
    };
    root.join("outpost").join(kind).join(name).join(version)
}

pub(super) fn is_executable(path: &Path) -> bool {
    crate::host::is_program(path)
}

pub(super) fn cached(name: &str) -> bool {
    let Some(release) = Target::current().and_then(|target| manifest::lookup(name, target)) else {
        return false;
    };
    cache_root()
        .is_ok_and(|root| installed(&install_dir(&root, name, release.version), release).is_some())
}

fn installed(dir: &Path, release: Release) -> Option<Launch> {
    let mut launch = Launch::direct(dir.join(release.executable));
    if !is_executable(&launch.program) {
        return None;
    }
    if let Some((_, script)) = release.script {
        let script = dir.join(script);
        if !script.is_file() {
            return None;
        }
        launch
            .args
            .extend([script.into_os_string(), "--stdio".into()]);
    }
    Some(launch)
}

fn install(
    dir: &Path,
    release: Release,
    download: impl Fn(&str, &Path) -> Result<()>,
    report: impl Fn(Stage),
) -> Result<()> {
    let parent = dir.parent().context("invalid installation directory")?;
    fs::create_dir_all(parent).with_context(|| format!("create {}", parent.display()))?;
    let lock = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .private()
        .no_follow()
        .open(parent.join(".install.lock"))
        .context("open installation lock")?;
    lock.lock().context("lock installation")?;
    if installed(dir, release).is_some() {
        return Ok(());
    }
    ensure!(
        !dir.exists(),
        "incomplete installation at {}",
        dir.display()
    );

    // Both staging and the final directory are on the same filesystem.
    let staging = tempfile::Builder::new()
        .prefix(".install-")
        .tempdir_in(parent)?;
    let payload = staging.path().join("payload");
    fs::create_dir(&payload)?;
    let archive_path = staging.path().join("download");
    let fetch = |asset: Asset| -> Result<()> {
        report(Stage::Downloading);
        download(asset.url, &archive_path).with_context(|| format!("download {}", asset.url))?;
        report(Stage::Verifying);
        verify_checksum(&archive_path, asset.sha256)?;
        report(Stage::Extracting);
        extract(asset.archive, &archive_path, &payload, release.executable)?;
        fs::remove_file(&archive_path)?;
        Ok(())
    };
    fetch(release.asset)?;
    if let Some((asset, _)) = release.script {
        fetch(asset)?;
    }
    let executable = payload.join(release.executable);
    let metadata = fs::symlink_metadata(&executable)
        .with_context(|| format!("locate {} in release", release.executable))?;
    ensure!(
        metadata.is_file() && metadata.len() > 0,
        "release executable is not a regular nonempty file"
    );
    crate::host::make_program(&executable)?;
    ensure!(
        installed(&payload, release).is_some(),
        "release is missing required files"
    );
    fs::rename(payload, dir).with_context(|| format!("publish {}", dir.display()))
}

fn download(url: &str, path: &Path) -> Result<()> {
    run(background("curl")
        .args([
            "--disable",
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--connect-timeout",
            "15",
            "--max-time",
            "900",
            "--max-filesize",
            "2147483648",
            "--output",
        ])
        .arg(path)
        .arg(url))
}

fn verify_checksum(archive: &Path, expected: &str) -> Result<()> {
    let mut archive = File::open(archive)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let len = archive.read(&mut buffer)?;
        if len == 0 {
            break;
        }
        hasher.update(&buffer[..len]);
    }
    let mut actual = String::with_capacity(64);
    for byte in hasher.finalize() {
        write!(actual, "{byte:02x}").expect("write to String");
    }
    ensure!(
        actual == expected,
        "SHA-256 mismatch (expected {expected}, got {actual})"
    );
    Ok(())
}

fn extract(archive: Archive, file: &Path, dest: &Path, executable: &str) -> Result<()> {
    match archive {
        Archive::TarGz => run(background("tar")
            .env_remove("TAR_OPTIONS")
            .arg("-xzf")
            .arg(file)
            .arg("-C")
            .arg(dest)),
        Archive::TarXz(members) => run(background("tar")
            .env_remove("TAR_OPTIONS")
            .arg("-xJf")
            .arg(file)
            .arg("-C")
            .arg(dest)
            .arg("--")
            .args(members)),
        // Not with a program: Windows has no `unzip`, and neither do many Linux hosts.
        Archive::Zip => File::open(file)
            .map_err(anyhow::Error::from)
            .and_then(|file| Ok(zip::ZipArchive::new(BufReader::new(file))?.extract(dest)?)),
        Archive::Gzip => {
            let output = File::create(dest.join(executable))?;
            run(background("gzip")
                .arg("-dc")
                .arg(file)
                .stdout(Stdio::from(output)))
        }
        Archive::Binary => {
            fs::copy(file, dest.join(executable))?;
            Ok(())
        }
    }
    .context("extract the release")
}

fn run(command: &mut Command) -> Result<()> {
    let tool = command.get_program().to_string_lossy().into_owned();
    let output = command
        .stdin(Stdio::null())
        .output()
        .with_context(|| format!("run {tool}"))?;
    if !output.status.success() {
        bail!(
            "{tool} failed ({}): {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    Ok(())
}

/// Agents that outpost can install, by the name of their program.
pub(crate) mod agent_programs {
    use super::*;

    static INSTALLS: LazyLock<WorkspaceInstalls> = LazyLock::new(Default::default);

    fn release(name: &str) -> Option<Release> {
        manifest::AGENTS
            .contains(&name)
            .then(|| manifest::lookup(name, Target::current()?))?
    }

    /// The version that [`install`] gets on this host.
    pub(crate) fn version(name: &str) -> Option<&'static str> {
        release(name).map(|release| release.version)
    }

    pub(crate) fn installed(name: &str) -> Option<PathBuf> {
        let release = release(name)?;
        let dir = install_dir(&cache_root().ok()?, name, release.version);
        super::installed(&dir, release).map(|launch| launch.program)
    }

    pub(crate) fn status(name: &str) -> Option<LspInstallStatus> {
        INSTALLS.status(name)
    }

    /// Starts to download the agent. [`status`] says how far that is.
    pub(crate) fn install(name: &str) -> Result<()> {
        INSTALLS.prepare(name, true)?;
        Ok(())
    }

    /// Takes every version of outpost's own copy away.
    pub(crate) fn remove(name: &str) -> Result<()> {
        ensure!(release(name).is_some(), "outpost did not install {name}");
        let dir = install_dir(&cache_root()?, name, "");
        match fs::remove_dir_all(&dir) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                Err(error).with_context(|| format!("remove {}", dir.display()))
            }
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::io::Write as _;

    #[cfg(unix)]
    #[test]
    fn cache_paths_on_linux_and_windows() {
        let home = Some(PathBuf::from("/home/builder"));
        let xdg = Some(PathBuf::from("/var/cache/builder"));
        let local = PathBuf::from(r"C:\Users\builder\AppData\Local");
        let linux = cache_base(false, Some(local.clone()), xdg, home.clone()).unwrap();
        assert_eq!(
            install_dir(&linux, "ty", "1.4.0"),
            Path::new("/var/cache/builder/outpost/lsp/ty/1.4.0")
        );
        assert_eq!(
            cache_base(false, None, Some("relative".into()), home).unwrap(),
            Path::new("/home/builder/.cache")
        );
        let windows = cache_base(true, Some(local.clone()), Some(linux), None).unwrap();
        assert_eq!(windows, local);
        assert_eq!(
            install_dir(&windows, "ruff", "0.17.7"),
            windows.join("outpost/lsp/ruff/0.17.7")
        );
    }

    #[test]
    fn manifest_selects_pinned_assets_for_every_target() {
        for target in [
            Target::LinuxX64,
            Target::LinuxArm64,
            Target::MacX64,
            Target::MacArm64,
            Target::WindowsX64,
        ] {
            for name in ["ty", "ruff", "tombi", "clangd", "rust-analyzer", "json", "copilot"] {
                let release = manifest::lookup(name, target).unwrap();
                assert!(!release.version.is_empty());
                assert_eq!(release.asset.sha256.len(), 64);
                assert!(
                    release
                        .asset
                        .sha256
                        .bytes()
                        .all(|byte| byte.is_ascii_hexdigit())
                );
                assert_eq!(
                    release.executable.ends_with(".exe"),
                    matches!(target, Target::WindowsX64)
                );
            }
        }
        assert!(manifest::lookup("unknown", Target::LinuxX64).is_none());
        assert!(
            manifest::lookup("ty", Target::LinuxArm64)
                .unwrap()
                .asset
                .url
                .contains("aarch64-unknown-linux-musl")
        );
        assert!(
            manifest::lookup("clangd", Target::LinuxArm64)
                .unwrap()
                .asset
                .url
                .contains("llvm-project/releases")
        );
        assert_eq!(
            manifest::lookup("tombi", Target::MacX64)
                .unwrap()
                .executable,
            "tombi-cli-1.12.0-x86_64-apple-darwin/tombi"
        );
        assert!(
            manifest::lookup("json", Target::WindowsX64)
                .unwrap()
                .script
                .is_some()
        );
    }

    #[test]
    fn checksum_accepts_the_pinned_bytes_and_rejects_changes() {
        let temp = tempfile::NamedTempFile::new().unwrap();
        let expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        fs::write(temp.path(), "abc").unwrap();
        verify_checksum(temp.path(), expected).unwrap();
        fs::write(temp.path(), "abd").unwrap();
        assert!(
            verify_checksum(temp.path(), expected)
                .unwrap_err()
                .to_string()
                .contains("SHA-256 mismatch")
        );
    }

    #[test]
    fn resolution_honors_enabled_custom_path_path_preference_and_managed_default() {
        let custom = Path::new("/tools/custom-ty");
        let search = |name: &str| {
            assert_eq!(name, "ty");
            Some(PathBuf::from("/usr/bin/ty"))
        };
        assert_eq!(
            source(false, Some(custom), "ty", Some("ty"), true, |_| panic!(
                "disabled"
            )),
            Source::Disabled
        );
        assert_eq!(
            source(true, Some(custom), "ty", Some("ty"), true, |_| panic!(
                "custom path"
            )),
            Source::Command(custom.into())
        );
        assert_eq!(
            source(true, None, "ty", Some("ty"), true, search),
            Source::Command("/usr/bin/ty".into())
        );
        assert_eq!(
            source(true, None, "ty", Some("ty"), true, |_| None),
            Source::Managed
        );
        assert_eq!(
            source(true, None, "ty", Some("ty"), false, |_| panic!(
                "managed default"
            )),
            Source::Managed
        );
        assert_eq!(
            source(true, None, "/old/ty", Some("ty"), true, |_| panic!(
                "legacy command"
            )),
            Source::Command("/old/ty".into())
        );
        assert_eq!(
            source(true, None, "custom", None, false, |_| panic!(
                "custom command"
            )),
            Source::Command("custom".into())
        );
    }

    #[test]
    fn local_download_is_verified_extracted_and_published_once() {
        let temp = tempfile::tempdir().unwrap();
        let fixture = temp.path().join("fixture");
        fs::create_dir(&fixture).unwrap();
        let (server, script) = if cfg!(windows) {
            ("server.cmd", "@echo fake server")
        } else {
            ("server", "#!/bin/sh\necho 'fake server'\n")
        };
        fs::write(fixture.join(server), script).unwrap();
        let archive = temp.path().join("server.tar.gz");
        assert!(
            Command::new("tar")
                .arg("-czf")
                .arg(&archive)
                .arg("-C")
                .arg(&fixture)
                .arg(server)
                .status()
                .unwrap()
                .success()
        );
        let bytes = fs::read(&archive).unwrap();
        let digest: String = Sha256::digest(&bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let asset = Asset {
            url: "fake://fixture",
            archive: Archive::TarGz,
            sha256: "bad",
        };
        let mut release = Release {
            version: "test",
            asset,
            executable: server,
            script: None,
        };
        let dir = install_dir(temp.path(), "fake", release.version);
        let stages = RefCell::new(Vec::new());
        let downloads = Cell::new(0);
        let fetch = |url: &str, destination: &Path| -> Result<()> {
            assert_eq!(url, "fake://fixture");
            assert!(!dir.exists());
            downloads.set(downloads.get() + 1);
            fs::copy(&archive, destination)?;
            Ok(())
        };
        assert!(
            install(&dir, release, fetch, |stage| stages
                .borrow_mut()
                .push(stage))
            .is_err()
        );
        assert!(!dir.exists());
        assert_eq!(*stages.borrow(), [Stage::Downloading, Stage::Verifying]);

        release.asset.sha256 = Box::leak(digest.into_boxed_str());
        stages.borrow_mut().clear();
        install(&dir, release, fetch, |stage| {
            assert!(!dir.exists());
            stages.borrow_mut().push(stage);
        })
        .unwrap();
        assert_eq!(
            *stages.borrow(),
            [Stage::Downloading, Stage::Verifying, Stage::Extracting]
        );
        let executable = installed(&dir, release).unwrap().program;
        let output = Command::new(executable).output().unwrap().stdout;
        assert_eq!(output.trim_ascii(), b"fake server");
        install(&dir, release, fetch, |_| {
            panic!("cache hit has no install stages")
        })
        .unwrap();
        assert_eq!(downloads.get(), 2);
        assert!(dir.parent().unwrap().read_dir().unwrap().all(|entry| {
            !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".install-")
        }));
    }

    /// Runs one of these tests again in a process that finds no program on PATH,
    /// as on a plain Windows computer. True in that process.
    fn without_programs(test: &str) -> bool {
        const INNER: &str = "OUTPOST_TEST_WITHOUT_PROGRAMS";
        if env::var_os(INNER).is_some() {
            return true;
        }
        let output = Command::new(env::current_exe().unwrap())
            .args(["--exact", &format!("lsp::install::tests::{test}")])
            .args(["--include-ignored", "--nocapture"])
            .env(INNER, "1")
            .env("PATH", "")
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&output.stdout) + String::from_utf8_lossy(&output.stderr);
        println!("{text}");
        assert!(output.status.success());
        assert!(text.contains("1 passed"), "{test} did not run");
        false
    }

    #[test]
    fn a_zip_release_installs_without_an_unzip_program() {
        if !without_programs("a_zip_release_installs_without_an_unzip_program") {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let archive = temp.path().join("server.zip");
        let mut zip = zip::ZipWriter::new(File::create(&archive).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        let server = if cfg!(windows) { "fake_1/bin/server.exe" } else { "fake_1/bin/server" };
        zip.add_directory("fake_1/lib/", options).unwrap();
        for (name, text) in [(server, "program"), ("fake_1/lib/stddef.h", "header")] {
            zip.start_file(name, options).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        let digest = Sha256::digest(fs::read(&archive).unwrap());
        let digest: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        let release = Release {
            version: "test",
            asset: Asset {
                url: "fake://fixture",
                archive: Archive::Zip,
                sha256: Box::leak(digest.into_boxed_str()),
            },
            executable: server,
            script: None,
        };
        let dir = install_dir(temp.path(), "fake", release.version);
        let fetch = |_: &str, to: &Path| Ok(fs::copy(&archive, to).map(drop)?);
        install(&dir, release, fetch, |_| {}).unwrap();
        let program = installed(&dir, release).unwrap().program;
        assert_eq!(fs::read(program).unwrap(), b"program");
        assert_eq!(fs::read(dir.join("fake_1/lib/stddef.h")).unwrap(), b"header");
    }

    /// Downloads the ZIP releases for this platform and starts each server:
    /// cargo test --locked -p outpostd every_zip_release -- --ignored --nocapture
    #[test]
    #[ignore = "downloads the upstream releases"]
    fn every_zip_release_for_this_platform_installs_and_starts() {
        let temp = tempfile::tempdir().unwrap();
        let target = Target::current().unwrap();
        for name in ["ty", "ruff", "tombi", "clangd", "rust-analyzer", "json", "copilot"] {
            let release = manifest::lookup(name, target).unwrap();
            if !matches!(release.asset.archive, Archive::Zip) {
                continue;
            }
            let dir = install_dir(temp.path(), name, release.version);
            install(&dir, release, download, |_| {}).unwrap();
            let program = installed(&dir, release).unwrap().program;
            let output = Command::new(program).arg("--version").output().unwrap();
            assert!(output.status.success(), "{name}: {output:?}");
            println!("{name}: {}", String::from_utf8_lossy(&output.stdout).trim());
        }
    }
}

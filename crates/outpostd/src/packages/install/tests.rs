use super::*;
#[cfg(unix)]
use crate::packages::write_private;
use std::process::Command;

const HELLO: &str = r#"{
    "outpost": 2, "id": "me.hello", "name": "Hello", "version": "1.0.0",
    "highlighters": [{ "id": "todo", "pattern": "TODO", "color": "keyword" }]
}"#;

struct Place {
    dir: PathBuf,
    roots: Roots,
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

impl Place {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("outpost-install-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let roots = Roots {
            user_dir: dir.join("installed"),
            state_path: dir.join("package-state.json"),
            settings_dir: dir.join("package-settings"),
        };
        fs::create_dir_all(&roots.user_dir).unwrap();
        fs::create_dir_all(dir.join("source")).unwrap();
        Self { dir, roots }
    }

    fn source(&self) -> PathBuf {
        self.dir.join("source")
    }

    fn package(&self, folder: &str, id: &str, version: &str) {
        let dir = self.source().join(folder);
        fs::create_dir_all(&dir).unwrap();
        let text = HELLO.replace("me.hello", id).replace("1.0.0", version);
        fs::write(dir.join(MANIFEST), text).unwrap();
    }

    fn commit(&self) -> String {
        let source = self.source();
        if !source.join(".git").exists() {
            run(&source, &["init", "-q", "-b", "main"]);
            run(&source, &["config", "uploadpack.allowFilter", "true"]);
        }
        run(&source, &["add", "-A"]);
        run(&source, &["commit", "-qm", "change"]);
        git(&source, &["rev-parse", "HEAD"], COMMAND_TIMEOUT).unwrap()
    }

    /// Installs as `install` does, with this place's folders.
    fn install(&self, source: &str, update: bool, only: &[&str]) -> Result<Outcome> {
        let staging = self.roots.user_dir.join(".install-test");
        fs::create_dir(&staging).unwrap();
        let only: Vec<String> = only.iter().map(|id| (*id).to_owned()).collect();
        let result = install_into(&self.roots, &staging, source, None, update, &only);
        let _ = fs::remove_dir_all(&staging);
        result
    }

    fn installed(&self, id: &str) -> PathBuf {
        self.roots.user_dir.join(id)
    }
}

fn run(dir: &Path, args: &[&str]) {
    let status = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
        .args(args)
        .current_dir(dir)
        .status()
        .unwrap();
    assert!(status.success());
}

fn ids(outcome: Result<Outcome>) -> Vec<String> {
    match outcome.unwrap() {
        Outcome::Installed(ids) => ids,
        Outcome::Offers(offers) => panic!("offered {offers:?}"),
    }
}

/// The file URL form tests clone from; users can't.
fn url(path: &Path) -> String {
    format!("ssh://unused{}", path.display())
}

/// Lets Git reach the source by the ssh URL the installer accepts.
fn rewrite(place: &Place) {
    let config = place.dir.join("gitconfig");
    fs::write(&config, "[url \"file://\"]\n\tinsteadOf = ssh://unused\n").unwrap();
    // SAFETY: every test that reads it sets the same line, and the file a
    // finished test leaves behind is only missed by Git, not by the others.
    unsafe { std::env::set_var("GIT_CONFIG_GLOBAL", config) };
}

#[cfg(unix)]
#[test]
fn a_folder_is_copied_and_a_second_install_needs_update() {
    let place = Place::new("folder");
    place.package("", "me.hello", "1.0.0");
    fs::create_dir_all(place.source().join(".git")).unwrap();
    let source = place.source().to_string_lossy().into_owned();
    assert_eq!(ids(place.install(&source, false, &[])), ["me.hello"]);
    let installed = place.installed("me.hello");
    assert!(installed.join(MANIFEST).is_file() && !installed.join(".git").exists());
    assert_eq!(read_install_record(&installed).unwrap().url, source);
    let error = place.install(&source, false, &[]).unwrap_err().to_string();
    assert!(error.contains("update it instead"), "{error}");
    place.package("", "me.hello", "1.1.0");
    ids(place.install(&source, true, &[]));
    assert_eq!(read_manifest(&installed.join(MANIFEST)).unwrap().version, "1.1.0");
    // One that was put there by hand is never replaced.
    fs::remove_file(installed.join(INSTALL_RECORD)).unwrap();
    assert!(place.install(&source, true, &[]).unwrap_err().to_string().contains("by hand"));
    assert!(place.install("relative/folder", false, &[]).is_err());
    assert!(place.install("/nowhere/at/all", false, &[]).is_err());
    // Settings are written for the daemon's user only.
    let settings = settings_path(&place.roots.settings_dir, "me.hello");
    write_private(&settings, b"{}").unwrap();
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(fs::metadata(settings).unwrap().permissions().mode() & 0o777, 0o600);
    assert!(!valid_git_url("file:///tmp/x") && valid_git_url("https://example.com/a.git"));
}

#[test]
fn a_source_with_several_packages_is_asked_again_with_the_ones_wanted() {
    let place = Place::new("several");
    place.package("packages/one", "me.one", "1.0.0");
    place.package("packages/two", "me.two", "2.0.0");
    fs::create_dir_all(place.source().join("packages/broken")).unwrap();
    fs::write(place.source().join("packages/broken").join(MANIFEST), "{").unwrap();
    let source = place.source().to_string_lossy().into_owned();
    let Outcome::Offers(offers) = place.install(&source, false, &[]).unwrap() else {
        panic!("installed without a choice");
    };
    let offered: Vec<_> = offers.iter().map(|offer| (offer.id.as_str(), offer.version.as_str())).collect();
    assert_eq!(offered, [("me.one", "1.0.0"), ("me.two", "2.0.0")]);
    assert_eq!(ids(place.install(&source, false, &["me.two"])), ["me.two"]);
    assert!(!place.installed("me.one").exists());
    assert!(place.install(&source, false, &["me.three"]).is_err());
    // The packages folder itself is a source too.
    let inner = place.source().join("packages").to_string_lossy().into_owned();
    assert_eq!(ids(place.install(&inner, false, &["me.one"])), ["me.one"]);
}

#[cfg(unix)]
#[test]
fn a_zip_is_unpacked_with_github_s_folder_around_it() {
    use std::io::Write;
    let place = Place::new("zip");
    let path = place.dir.join("tool.zip");
    let write = |entries: &[(&str, &str, u32)]| {
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        for (name, text, mode) in entries {
            let options = zip::write::SimpleFileOptions::default().unix_permissions(*mode);
            zip.start_file(*name, options).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    };
    write(&[("tool-main/outpost.json", HELLO, 0o644), ("tool-main/run.sh", "echo", 0o755)]);
    let source = path.to_string_lossy().into_owned();
    assert_eq!(ids(place.install(&source, false, &[])), ["me.hello"]);
    use std::os::unix::fs::PermissionsExt;
    let mode = fs::metadata(place.installed("me.hello").join("run.sh")).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o755);
    write(&[("outpost.json", HELLO, 0o644), ("../escaped", "x", 0o644)]);
    assert!(place.install(&source, true, &[]).is_err());
    assert!(!place.roots.user_dir.join("escaped").exists());
    fs::write(&path, "not a zip").unwrap();
    assert!(place.install(&source, true, &[]).unwrap_err().to_string().contains("ZIP"));
}

#[test]
fn git_installs_hear_of_new_commits_and_the_list_of_new_versions() {
    let place = Place::new("git");
    rewrite(&place);
    place.package("packages/one", "me.one", "1.0.0");
    place.package("packages/two", "me.two", "1.0.0");
    fs::write(place.source().join("README.md"), "large").unwrap();
    let first = place.commit();
    let source = url(&place.source());
    assert_eq!(ids(place.install(&source, false, &["me.one"])), ["me.one"]);
    assert_eq!(read_install_record(&place.installed("me.one")).unwrap().commit, first);

    let mut listed = Listed {
        offer: PackageOffer {
            id: "me.two".into(),
            name: "Two".into(),
            version: "1.0.0".into(),
            description: String::new(),
            url: source.clone(),
        },
        path: "packages/two".into(),
        commit: first,
        sha256: digest(&place.source().join("packages/two")).unwrap(),
    };
    let staging = place.dir.join("listed");
    fs::create_dir(&staging).unwrap();
    let (found, record) = fetch_listed(&staging, &listed).unwrap();
    assert!(record.official && !staging.join("README.md").exists());
    fs::write(found[0].dir.join(INSTALL_RECORD), serde_json::to_vec(&record).unwrap()).unwrap();
    put_in_place(&place.roots, "me.two", &found[0].dir).unwrap();

    // Files that aren't the listed ones are refused.
    let wrong = Listed { sha256: "0".repeat(64), ..listed.clone() };
    let staging = place.dir.join("wrong");
    fs::create_dir(&staging).unwrap();
    assert!(fetch_listed(&staging, &wrong).err().unwrap().to_string().contains("nothing was installed"));

    let list = vec![listed.clone()];
    assert_eq!(updates_in(&place.roots, &|| Ok(list.clone())).unwrap(), []);
    place.package("packages/one", "me.one", "1.1.0");
    place.commit();
    listed.offer.version = "2.0.0".into();
    let list = vec![listed];
    assert_eq!(
        updates_in(&place.roots, &|| Ok(list.clone())).unwrap(),
        [
            PackageUpdate { id: "me.one".into(), version: None },
            PackageUpdate { id: "me.two".into(), version: Some("2.0.0".into()) },
        ]
    );
    // A list that can't be reached hides only its own packages.
    assert_eq!(updates_in(&place.roots, &|| bail!("offline")).unwrap().len(), 1);
}

#[test]
fn a_list_keeps_only_packages_that_name_real_places() {
    let entry = |id: &str, path: &str, commit: &str| {
        format!(
            r#"{{"id":"{id}","name":"N","version":"1","url":"https://example.com/a.git","path":"{path}","commit":"{commit}","sha256":"{}"}}"#,
            "a".repeat(64)
        )
    };
    let commit = "b".repeat(40);
    let text = format!(
        r#"{{"outpost":1,"packages":[{},{},{}]}}"#,
        entry("me.good", "packages/good", &commit),
        entry("me.up", "../up", &commit),
        entry("me.branch", "packages/branch", "main")
    );
    let list = parse_list(&text).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].offer.id, "me.good");
    assert!(parse_list(r#"{"outpost":2,"packages":[]}"#).is_err());
}

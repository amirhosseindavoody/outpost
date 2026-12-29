//! Dev Container config discovery and Docker lifecycle.

use anyhow::{Context, Result, anyhow, bail, ensure};
use serde_json::Value;
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::mpsc;
use std::thread;

const LABEL_ROOT: &str = "outpost.devcontainer.root";
const LABEL_CONFIG: &str = "outpost.devcontainer.config";
const MARKER_PATH: &str = "/tmp/.outpost-postcreate-done";
const INSPECT_FORMAT: &str = concat!(
    r#"{{.State.Status}}{{"\t"}}"#,
    r#"{{.Config.Image}}{{"\t"}}"#,
    r#"{{index .Config.Labels "outpost.devcontainer.config"}}{{"\t"}}"#,
    r#"{{json .NetworkSettings.Ports}}"#
);
const MAX_CONFIG_BYTES: usize = 1024 * 1024;

/// Container identity reported after a lifecycle command.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Status {
    pub id: String,
    pub state: String,
    pub image: String,
    pub ports: String,
}

#[derive(Debug, PartialEq, Eq)]
enum PostCreate {
    Shell(String),
    Args(Vec<String>),
}

#[derive(Debug)]
struct Build {
    dockerfile: String,
    context: String,
    args: BTreeMap<String, String>,
}

#[derive(Debug)]
struct Config {
    image: Option<String>,
    build: Option<Build>,
    workspace_folder: String,
    forward_ports: Vec<u16>,
    remote_user: Option<String>,
    container_env: BTreeMap<String, String>,
    post_create: Option<PostCreate>,
    run_args: Vec<String>,
}

struct Loaded {
    dir: PathBuf,
    hash: String,
    config: Config,
}

struct Container {
    id: String,
    state: String,
    image: String,
    config_hash: String,
    ports: String,
}

impl Container {
    fn to_status(&self) -> Status {
        Status {
            id: self.id.clone(),
            state: self.state.clone(),
            image: self.image.clone(),
            ports: self.ports.clone(),
        }
    }
}

struct RunRequest<'a> {
    root: &'a str,
    config_hash: &'a str,
    workspace_folder: &'a str,
    ports: &'a [u16],
    env: &'a BTreeMap<String, String>,
    run_args: &'a [String],
    image: &'a str,
}

enum Pipe {
    Line { stdout: bool, text: String },
    Error(String),
}

/// Start or reuse the dev container for `root`.
pub fn up(root: &Path, mut log: impl FnMut(&str)) -> Result<Status> {
    let root = canonical_root(root)?;
    let loaded = load(&root)?;
    let existing = find(&root, &mut log)?;
    let (keep, stale): (Vec<_>, Vec<_>) = existing
        .into_iter()
        .partition(|container| container.config_hash == loaded.hash);
    for container in &stale {
        docker_ok(&rm_invocation(&container.id), &mut log)?;
    }
    if let Some((id, status)) = keep
        .iter()
        .find(|container| container.state == "running")
        .map(|container| (container.id.clone(), container.to_status()))
    {
        run_post_create(&id, &loaded, &mut log)?;
        return Ok(status);
    }
    if let Some(id) = keep.first().map(|container| container.id.clone()) {
        docker_ok(&start_invocation(&id), &mut log)?;
        run_post_create(&id, &loaded, &mut log)?;
        return inspect_one(&id, &mut log).map(|container| container.to_status());
    }
    launch(&root, &loaded, &mut log)
}

/// Remove the dev container, rebuild its image, and start it again.
pub fn rebuild(root: &Path, mut log: impl FnMut(&str)) -> Result<Status> {
    let root = canonical_root(root)?;
    load(&root)?;
    let existing = find(&root, &mut log)?;
    for container in &existing {
        docker_ok(&rm_invocation(&container.id), &mut log)?;
    }
    up(&root, log)
}

/// Stop the dev container for `root`.
pub fn down(root: &Path, mut log: impl FnMut(&str)) -> Result<Status> {
    let root = canonical_root(root)?;
    let existing = find(&root, &mut log)?;
    let id = choose(&root, &existing)?.id.clone();
    for container in &existing {
        docker_ok(&stop_invocation(&container.id), &mut log)?;
    }
    inspect_one(&id, &mut log).map(|container| container.to_status())
}

/// Workspace folder and remote user from the dev container config.
pub fn container_workspace(root: &Path) -> Result<(String, Option<String>)> {
    let loaded = load(&canonical_root(root)?)?;
    Ok((loaded.config.workspace_folder, loaded.config.remote_user))
}

/// Report the dev container id, state, image, and ports.
pub fn status(root: &Path, mut log: impl FnMut(&str)) -> Result<Status> {
    let root = canonical_root(root)?;
    let existing = find(&root, &mut log)?;
    choose(&root, &existing).map(|container| container.to_status())
}

/// Dev container config discovered for a workspace root.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Detection {
    pub found: bool,
    pub name: String,
    pub config_path: PathBuf,
}

/// Locate `devcontainer.json` and its display name.
///
/// A missing file is `found: false`. An unreadable or invalid file is an error.
pub fn detect(root: &Path) -> Result<Detection> {
    let root = canonical_root(root)?;
    let Some(path) = find_config_path(&root) else {
        return Ok(Detection {
            found: false,
            name: String::new(),
            config_path: PathBuf::new(),
        });
    };
    let name = config_display_name(&root, &path)?;
    Ok(Detection {
        found: true,
        name,
        config_path: path,
    })
}

fn canonical_root(root: &Path) -> Result<PathBuf> {
    fs::canonicalize(root).with_context(|| format!("resolve {}", root.display()))
}

fn choose<'a>(root: &Path, existing: &'a [Container]) -> Result<&'a Container> {
    if let Some(container) = existing
        .iter()
        .find(|container| container.state == "running")
    {
        return Ok(container);
    }
    existing
        .first()
        .with_context(|| format!("no dev container for {}", root.display()))
}

fn find_config_path(root: &Path) -> Option<PathBuf> {
    let nested = root.join(".devcontainer").join("devcontainer.json");
    if nested.is_file() {
        return Some(nested);
    }
    let flat = root.join(".devcontainer.json");
    if flat.is_file() {
        return Some(flat);
    }
    None
}

fn config_path(root: &Path) -> Result<PathBuf> {
    find_config_path(root).with_context(|| {
        format!(
            "no devcontainer.json in {} (.devcontainer/devcontainer.json or .devcontainer.json)",
            root.display()
        )
    })
}

fn config_display_name(root: &Path, path: &Path) -> Result<String> {
    let bytes = fs::read(path).with_context(|| format!("read {}", path.display()))?;
    ensure!(
        bytes.len() <= MAX_CONFIG_BYTES,
        "devcontainer.json is larger than 1 MiB"
    );
    let text =
        String::from_utf8(bytes).with_context(|| format!("{} is not UTF-8", path.display()))?;
    let source = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let json = strip_jsonc(source)?;
    let value: Value =
        serde_json::from_str(&json).context("devcontainer.json is not valid JSON")?;
    let object = value
        .as_object()
        .context("devcontainer.json must be an object")?;
    let fallback = workspace_name(root);
    match field(object, "name") {
        Some(value) => {
            let name = value.as_str().context("name must be a string")?;
            let trimmed = name.trim();
            if trimmed.is_empty() {
                Ok(fallback)
            } else {
                Ok(trimmed.to_owned())
            }
        }
        None => Ok(fallback),
    }
}

fn workspace_name(root: &Path) -> String {
    root.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("workspace")
        .to_owned()
}

fn load(root: &Path) -> Result<Loaded> {
    let path = config_path(root)?;
    let bytes = fs::read(&path).with_context(|| format!("read {}", path.display()))?;
    ensure!(
        bytes.len() <= MAX_CONFIG_BYTES,
        "devcontainer.json is larger than 1 MiB"
    );
    let text =
        String::from_utf8(bytes).with_context(|| format!("{} is not UTF-8", path.display()))?;
    let hash = sha256_hex(text.as_bytes());
    let source = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let config = parse_config(source, &workspace_name(root))
        .with_context(|| format!("parse {}", path.display()))?;
    let dir = path
        .parent()
        .context("devcontainer.json has no parent directory")?
        .to_path_buf();
    Ok(Loaded { dir, hash, config })
}

fn launch(root: &Path, loaded: &Loaded, log: &mut dyn FnMut(&str)) -> Result<Status> {
    let root_text = utf8_path(root)?;
    ensure_mount_token(&root_text, "workspace path")?;
    ensure_mount_token(&loaded.config.workspace_folder, "workspaceFolder")?;
    let image = prepared_image(loaded, log)?;
    let stdout = docker_ok(
        &run_invocation(&RunRequest {
            root: &root_text,
            config_hash: &loaded.hash,
            workspace_folder: &loaded.config.workspace_folder,
            ports: &loaded.config.forward_ports,
            env: &loaded.config.container_env,
            run_args: &loaded.config.run_args,
            image: &image,
        }),
        log,
    )?;
    let id = container_id(&stdout)?;
    run_post_create(&id, loaded, log)?;
    inspect_one(&id, log).map(|container| container.to_status())
}

fn prepared_image(loaded: &Loaded, log: &mut dyn FnMut(&str)) -> Result<String> {
    let Some(build) = &loaded.config.build else {
        return loaded
            .config
            .image
            .clone()
            .context("dev container config needs an image or a build");
    };
    let tag = image_tag(&loaded.hash);
    let dockerfile = resolve_path(&loaded.dir, &build.dockerfile);
    let context = resolve_path(&loaded.dir, &build.context);
    docker_ok(
        &build_invocation(
            &utf8_path(&dockerfile)?,
            &tag,
            &utf8_path(&context)?,
            &build.args,
        ),
        log,
    )?;
    Ok(tag)
}

fn run_post_create(id: &str, loaded: &Loaded, log: &mut dyn FnMut(&str)) -> Result<()> {
    let Some(command) = &loaded.config.post_create else {
        return Ok(());
    };
    if let PostCreate::Shell(script) = command
        && script.is_empty()
    {
        return Ok(());
    }
    let user = loaded.config.remote_user.as_deref();
    let (status, _) = docker(&marker_probe_invocation(id, user), log)?;
    if status.success() {
        return Ok(());
    }
    ensure!(
        status.code() == Some(1),
        "failed to check the postCreate marker in {id}"
    );
    docker_ok(&post_create_invocation(id, user, command), log)?;
    docker_ok(&marker_write_invocation(id, user), log)?;
    Ok(())
}

fn find(root: &Path, log: &mut dyn FnMut(&str)) -> Result<Vec<Container>> {
    let stdout = docker_ok(&ps_invocation(&utf8_path(root)?), log)?;
    let mut containers = Vec::new();
    for id in stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        containers.push(inspect_one(id, log)?);
    }
    Ok(containers)
}

fn inspect_one(id: &str, log: &mut dyn FnMut(&str)) -> Result<Container> {
    let stdout = docker_ok(&inspect_invocation(id), log)?;
    parse_inspect(id, &stdout)
}

fn parse_inspect(id: &str, stdout: &str) -> Result<Container> {
    let line = stdout
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .context("docker inspect returned no data")?;
    let mut parts = line.splitn(4, '\t');
    let state = parts
        .next()
        .context("docker inspect did not include a state")?
        .trim()
        .to_owned();
    let image = parts
        .next()
        .context("docker inspect did not include an image")?
        .trim()
        .to_owned();
    let config_hash = parts
        .next()
        .context("docker inspect did not include a config label")?
        .trim()
        .to_owned();
    let ports = format_ports(parts.next().unwrap_or("{}"))?;
    Ok(Container {
        id: id.to_owned(),
        state,
        image,
        config_hash,
        ports,
    })
}

fn container_id(stdout: &str) -> Result<String> {
    stdout
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .context("docker run returned no container id")
        .map(str::to_owned)
}

fn resolve_path(base: &Path, value: &str) -> PathBuf {
    let path = Path::new(value);
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        base.join(path)
    };
    fs::canonicalize(&joined).unwrap_or(joined)
}

fn utf8_path(path: &Path) -> Result<String> {
    path.to_str()
        .map(ToOwned::to_owned)
        .with_context(|| format!("{} must be UTF-8", path.display()))
}

fn ensure_mount_token(value: &str, what: &str) -> Result<()> {
    ensure!(
        !value.is_empty() && !value.contains([',', '\n', '\r']),
        "{what} must not contain a comma or a newline"
    );
    Ok(())
}

fn image_tag(hash: &str) -> String {
    let prefix = hash.get(..12).unwrap_or(hash);
    format!("outpost-dc-{prefix}")
}

pub(crate) fn docker_program() -> PathBuf {
    env::var_os("OUTPOST_DOCKER")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("docker"))
}

#[cfg(test)]
pub(crate) fn lock_process_env() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(|error| error.into_inner())
}

#[cfg(all(unix, test))]
pub(crate) fn with_docker_program<T>(script: &Path, body: impl FnOnce() -> T) -> T {
    use std::panic::{AssertUnwindSafe, resume_unwind};

    let _guard = lock_process_env();
    let previous = env::var_os("OUTPOST_DOCKER");
    // SAFETY: tests hold LOCK until OUTPOST_DOCKER is restored.
    unsafe {
        env::set_var("OUTPOST_DOCKER", script);
    }
    let result = std::panic::catch_unwind(AssertUnwindSafe(body));
    // SAFETY: restores the previous value before the lock is released.
    unsafe {
        match &previous {
            Some(value) => env::set_var("OUTPOST_DOCKER", value),
            None => env::remove_var("OUTPOST_DOCKER"),
        }
    }
    match result {
        Ok(value) => value,
        Err(payload) => resume_unwind(payload),
    }
}

fn docker(args: &[String], log: &mut dyn FnMut(&str)) -> Result<(ExitStatus, String)> {
    stream_docker(&docker_program(), args, log)
}

fn docker_ok(args: &[String], log: &mut dyn FnMut(&str)) -> Result<String> {
    let (status, stdout) = docker(args, log)?;
    if status.success() {
        return Ok(stdout);
    }
    let name = args.first().map(String::as_str).unwrap_or("docker");
    bail!("docker {name} failed with {status}")
}

fn stream_docker(
    program: &Path,
    args: &[String],
    log: &mut dyn FnMut(&str),
) -> Result<(ExitStatus, String)> {
    let mut child = outpost_protocol::local::command(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("run {}", program.display()))?;
    let stdout = child.stdout.take().context("open docker stdout")?;
    let stderr = child.stderr.take().context("open docker stderr")?;
    let (tx, rx) = mpsc::channel();
    let tx_out = tx.clone();
    let tx_err = tx.clone();
    drop(tx);
    let stdout_thread = thread::spawn(move || send_lines(stdout, true, tx_out));
    let stderr_thread = thread::spawn(move || send_lines(stderr, false, tx_err));
    let mut collected = String::new();
    let mut read_error = None;
    for message in rx {
        match message {
            Pipe::Line { stdout, text } => {
                log(&text);
                if stdout {
                    collected.push_str(&text);
                    collected.push('\n');
                }
            }
            Pipe::Error(error) => read_error = Some(error),
        }
    }
    stdout_thread
        .join()
        .map_err(|_| anyhow!("docker stdout reader stopped"))?;
    stderr_thread
        .join()
        .map_err(|_| anyhow!("docker stderr reader stopped"))?;
    let status = child.wait().context("wait for docker")?;
    if let Some(error) = read_error {
        bail!("read docker output: {error}");
    }
    Ok((status, collected))
}

fn send_lines<R: Read>(reader: R, stdout: bool, tx: mpsc::Sender<Pipe>) {
    for line in BufReader::new(reader).lines() {
        let message = match line {
            Ok(text) => Pipe::Line { stdout, text },
            Err(error) => Pipe::Error(error.to_string()),
        };
        let failed = matches!(message, Pipe::Error(_));
        if tx.send(message).is_err() || failed {
            break;
        }
    }
}

fn ps_invocation(root: &str) -> Vec<String> {
    vec![
        "ps".to_owned(),
        "-a".to_owned(),
        "--filter".to_owned(),
        format!("label={LABEL_ROOT}={root}"),
        "--format".to_owned(),
        "{{.ID}}".to_owned(),
    ]
}

fn inspect_invocation(id: &str) -> Vec<String> {
    vec![
        "inspect".to_owned(),
        "--format".to_owned(),
        INSPECT_FORMAT.to_owned(),
        id.to_owned(),
    ]
}

fn start_invocation(id: &str) -> Vec<String> {
    vec!["start".to_owned(), id.to_owned()]
}

fn stop_invocation(id: &str) -> Vec<String> {
    vec!["stop".to_owned(), id.to_owned()]
}

fn rm_invocation(id: &str) -> Vec<String> {
    vec!["rm".to_owned(), "-f".to_owned(), id.to_owned()]
}

fn build_invocation(
    dockerfile: &str,
    tag: &str,
    context: &str,
    args: &BTreeMap<String, String>,
) -> Vec<String> {
    let mut command = vec![
        "build".to_owned(),
        "-f".to_owned(),
        dockerfile.to_owned(),
        "-t".to_owned(),
        tag.to_owned(),
    ];
    for (key, value) in args {
        command.push("--build-arg".to_owned());
        command.push(format!("{key}={value}"));
    }
    command.push(context.to_owned());
    command
}

fn run_invocation(request: &RunRequest<'_>) -> Vec<String> {
    let mut command = vec![
        "run".to_owned(),
        "-d".to_owned(),
        "--label".to_owned(),
        format!("{LABEL_ROOT}={}", request.root),
        "--label".to_owned(),
        format!("{LABEL_CONFIG}={}", request.config_hash),
        "--mount".to_owned(),
        format!(
            "type=bind,source={},target={}",
            request.root, request.workspace_folder
        ),
        "-w".to_owned(),
        request.workspace_folder.to_owned(),
    ];
    for port in request.ports {
        command.push("-p".to_owned());
        command.push(format!("127.0.0.1:{port}:{port}"));
    }
    for (key, value) in request.env {
        command.push("-e".to_owned());
        command.push(format!("{key}={value}"));
    }
    command.extend(request.run_args.iter().cloned());
    command.push(request.image.to_owned());
    command.push("sleep".to_owned());
    command.push("infinity".to_owned());
    command
}

fn exec_invocation(id: &str, user: Option<&str>, command: &[String]) -> Vec<String> {
    let mut args = Vec::with_capacity(4 + command.len());
    args.push("exec".to_owned());
    if let Some(user) = user {
        args.push("-u".to_owned());
        args.push(user.to_owned());
    }
    args.push(id.to_owned());
    args.extend(command.iter().cloned());
    args
}

fn post_create_invocation(id: &str, user: Option<&str>, command: &PostCreate) -> Vec<String> {
    match command {
        PostCreate::Shell(script) => exec_invocation(
            id,
            user,
            &["sh".to_owned(), "-c".to_owned(), script.clone()],
        ),
        PostCreate::Args(argv) => exec_invocation(id, user, argv),
    }
}

fn marker_probe_invocation(id: &str, user: Option<&str>) -> Vec<String> {
    exec_invocation(
        id,
        user,
        &[
            "sh".to_owned(),
            "-c".to_owned(),
            format!("test -f {MARKER_PATH}"),
        ],
    )
}

fn marker_write_invocation(id: &str, user: Option<&str>) -> Vec<String> {
    exec_invocation(id, user, &["touch".to_owned(), MARKER_PATH.to_owned()])
}

fn parse_config(text: &str, workspace_name: &str) -> Result<Config> {
    let json = strip_jsonc(text)?;
    let value: Value =
        serde_json::from_str(&json).context("devcontainer.json is not valid JSON")?;
    let object = value
        .as_object()
        .context("devcontainer.json must be an object")?;
    if object.contains_key("dockerComposeFile") {
        bail!("Docker Compose dev containers are not supported yet");
    }
    if let Some(name) = field(object, "name") {
        ensure!(name.is_string(), "name must be a string");
    }
    let image = match field(object, "image") {
        Some(value) => {
            let image = value.as_str().context("image must be a string")?;
            ensure!(!image.is_empty(), "image must not be empty");
            Some(image.to_owned())
        }
        None => None,
    };
    let build = match field(object, "build") {
        Some(value) => Some(parse_build(value)?),
        None => None,
    };
    ensure!(
        image.is_some() || build.is_some(),
        "dev container config needs an image or a build"
    );
    let workspace_folder = match field(object, "workspaceFolder") {
        Some(value) => {
            let folder = value.as_str().context("workspaceFolder must be a string")?;
            ensure!(!folder.is_empty(), "workspaceFolder must not be empty");
            folder.to_owned()
        }
        None => format!("/workspaces/{workspace_name}"),
    };
    let forward_ports = match field(object, "forwardPorts") {
        Some(value) => parse_ports(value)?,
        None => Vec::new(),
    };
    let remote_user = match field(object, "remoteUser") {
        Some(value) => {
            let user = value.as_str().context("remoteUser must be a string")?;
            ensure!(!user.is_empty(), "remoteUser must not be empty");
            Some(user.to_owned())
        }
        None => None,
    };
    let container_env = match field(object, "containerEnv") {
        Some(value) => parse_string_map(value, "containerEnv")?,
        None => BTreeMap::new(),
    };
    let post_create = match field(object, "postCreateCommand") {
        Some(value) => Some(parse_post_create(value)?),
        None => None,
    };
    let run_args = match field(object, "runArgs") {
        Some(value) => parse_run_args(value)?,
        None => Vec::new(),
    };
    Ok(Config {
        image,
        build,
        workspace_folder,
        forward_ports,
        remote_user,
        container_env,
        post_create,
        run_args,
    })
}

fn field<'a>(object: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a Value> {
    object.get(key).filter(|value| !value.is_null())
}

fn parse_build(value: &Value) -> Result<Build> {
    let object = value.as_object().context("build must be an object")?;
    let dockerfile = object
        .get("dockerfile")
        .and_then(Value::as_str)
        .context("build.dockerfile must be a string")?;
    ensure!(!dockerfile.is_empty(), "build.dockerfile must not be empty");
    let context = match object.get("context").filter(|value| !value.is_null()) {
        Some(value) => {
            let context = value.as_str().context("build.context must be a string")?;
            ensure!(!context.is_empty(), "build.context must not be empty");
            context.to_owned()
        }
        None => ".".to_owned(),
    };
    let args = match object.get("args").filter(|value| !value.is_null()) {
        Some(value) => parse_string_map(value, "build.args")?,
        None => BTreeMap::new(),
    };
    Ok(Build {
        dockerfile: dockerfile.to_owned(),
        context,
        args,
    })
}

fn parse_ports(value: &Value) -> Result<Vec<u16>> {
    let items = value
        .as_array()
        .context("forwardPorts must be an array of port numbers")?;
    let mut ports = Vec::with_capacity(items.len());
    for item in items {
        let Some(port) = item.as_u64() else {
            bail!("forwardPorts values must be port numbers");
        };
        let port = u16::try_from(port)
            .ok()
            .filter(|port| *port != 0)
            .with_context(|| format!("forwardPorts value {port} is not a valid port"))?;
        ports.push(port);
    }
    Ok(ports)
}

fn parse_string_map(value: &Value, what: &str) -> Result<BTreeMap<String, String>> {
    let object = value
        .as_object()
        .with_context(|| format!("{what} must be an object"))?;
    let mut map = BTreeMap::new();
    for (key, item) in object {
        ensure!(
            !key.is_empty() && !key.contains(['=', '\n', '\r']),
            "{what} key {key} must not contain '=' or a newline"
        );
        let text = item
            .as_str()
            .with_context(|| format!("{what} {key} must be a string"))?;
        ensure!(
            !text.contains(['\n', '\r']),
            "{what} {key} must not contain a newline"
        );
        map.insert(key.clone(), text.to_owned());
    }
    Ok(map)
}

fn parse_post_create(value: &Value) -> Result<PostCreate> {
    match value {
        Value::String(command) => Ok(PostCreate::Shell(command.clone())),
        Value::Array(items) => {
            ensure!(
                !items.is_empty(),
                "postCreateCommand array must not be empty"
            );
            let mut args = Vec::with_capacity(items.len());
            for item in items {
                let arg = item
                    .as_str()
                    .context("postCreateCommand array items must be strings")?;
                args.push(arg.to_owned());
            }
            Ok(PostCreate::Args(args))
        }
        _ => bail!("postCreateCommand must be a string or an array of strings"),
    }
}

fn parse_run_args(value: &Value) -> Result<Vec<String>> {
    let items = value
        .as_array()
        .context("runArgs must be an array of strings")?;
    let mut args = Vec::with_capacity(items.len());
    for item in items {
        let arg = item.as_str().context("runArgs items must be strings")?;
        args.push(arg.to_owned());
    }
    Ok(args)
}

fn strip_jsonc(input: &str) -> Result<String> {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut index = 0;
    let mut in_string = false;
    while index < chars.len() {
        let current = chars[index];
        if in_string {
            out.push(current);
            if current == '\\' {
                if let Some(next) = chars.get(index + 1) {
                    out.push(*next);
                    index += 2;
                    continue;
                }
            } else if current == '"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if current == '"' {
            in_string = true;
            out.push(current);
            index += 1;
            continue;
        }
        if current == '/' && chars.get(index + 1) == Some(&'/') {
            index += 2;
            while index < chars.len() && chars[index] != '\n' {
                index += 1;
            }
            out.push(' ');
            continue;
        }
        if current == '/' && chars.get(index + 1) == Some(&'*') {
            index += 2;
            let mut closed = false;
            while index < chars.len() {
                if chars[index] == '*' && chars.get(index + 1) == Some(&'/') {
                    index += 2;
                    closed = true;
                    break;
                }
                index += 1;
            }
            ensure!(closed, "unterminated block comment in devcontainer.json");
            out.push(' ');
            continue;
        }
        out.push(current);
        index += 1;
    }
    ensure!(!in_string, "unterminated string in devcontainer.json");
    Ok(strip_trailing_commas(&out))
}

fn strip_trailing_commas(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(chars.len());
    let mut index = 0;
    let mut in_string = false;
    while index < chars.len() {
        let current = chars[index];
        if in_string {
            out.push(current);
            if current == '\\' {
                if let Some(next) = chars.get(index + 1) {
                    out.push(*next);
                    index += 2;
                    continue;
                }
            } else if current == '"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if current == '"' {
            in_string = true;
            out.push(current);
            index += 1;
            continue;
        }
        if current == ',' {
            let mut look = index + 1;
            while look < chars.len() && chars[look].is_whitespace() {
                look += 1;
            }
            if chars.get(look).is_some_and(|ch| *ch == '}' || *ch == ']') {
                index += 1;
                continue;
            }
        }
        out.push(current);
        index += 1;
    }
    out
}

fn format_ports(raw: &str) -> Result<String> {
    let raw = raw.trim();
    if raw.is_empty() || raw == "null" || raw == "{}" || raw == "map[]" {
        return Ok(String::new());
    }
    let value: Value =
        serde_json::from_str(raw).with_context(|| format!("parse published ports {raw}"))?;
    let Some(map) = value.as_object() else {
        return Ok(String::new());
    };
    let mut parts = Vec::new();
    for (container_port, bindings) in map {
        let Some(bindings) = bindings.as_array() else {
            continue;
        };
        for binding in bindings {
            let host_ip = binding.get("HostIp").and_then(Value::as_str).unwrap_or("");
            let host_port = binding
                .get("HostPort")
                .and_then(Value::as_str)
                .unwrap_or("");
            if host_port.is_empty() {
                continue;
            }
            if host_ip.is_empty() {
                parts.push(format!("{host_port}->{container_port}"));
            } else {
                parts.push(format!("{host_ip}:{host_port}->{container_port}"));
            }
        }
    }
    Ok(parts.join(","))
}

fn sha256_hex(message: &[u8]) -> String {
    let digest = sha256(message);
    let mut hex = String::with_capacity(64);
    for byte in digest {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        hex.push(char::from(HEX[usize::from(byte >> 4)]));
        hex.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    hex
}

fn sha256(message: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut hash = [
        0x6a09e667_u32,
        0xbb67ae85,
        0x3c6ef372,
        0xa54ff53a,
        0x510e527f,
        0x9b05688c,
        0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (message.len() as u64)
        .checked_mul(8)
        .expect("input is too large to hash");
    let mut data = Vec::with_capacity(message.len() + 72);
    data.extend_from_slice(message);
    data.push(0x80);
    while data.len() % 64 != 56 {
        data.push(0);
    }
    data.extend_from_slice(&bit_len.to_be_bytes());
    let (blocks, _) = data.as_chunks::<64>();
    for chunk in blocks {
        let mut words = [0_u32; 64];
        let (quads, _) = chunk.as_chunks::<4>();
        for (index, bytes) in quads.iter().enumerate() {
            words[index] = u32::from_be_bytes(*bytes);
        }
        for index in 16..64 {
            let earlier = words[index - 15];
            let recent = words[index - 2];
            let small = earlier.rotate_right(7) ^ earlier.rotate_right(18) ^ (earlier >> 3);
            let large = recent.rotate_right(17) ^ recent.rotate_right(19) ^ (recent >> 10);
            words[index] = words[index - 16]
                .wrapping_add(small)
                .wrapping_add(words[index - 7])
                .wrapping_add(large);
        }
        let mut a = hash[0];
        let mut b = hash[1];
        let mut c = hash[2];
        let mut d = hash[3];
        let mut e = hash[4];
        let mut f = hash[5];
        let mut g = hash[6];
        let mut h = hash[7];
        for index in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let choose = (e & f) ^ ((!e) & g);
            let t1 = h
                .wrapping_add(s1)
                .wrapping_add(choose)
                .wrapping_add(K[index])
                .wrapping_add(words[index]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let majority = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(majority);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        hash[0] = hash[0].wrapping_add(a);
        hash[1] = hash[1].wrapping_add(b);
        hash[2] = hash[2].wrapping_add(c);
        hash[3] = hash[3].wrapping_add(d);
        hash[4] = hash[4].wrapping_add(e);
        hash[5] = hash[5].wrapping_add(f);
        hash[6] = hash[6].wrapping_add(g);
        hash[7] = hash[7].wrapping_add(h);
    }
    let mut out = [0_u8; 32];
    for (index, value) in hash.iter().enumerate() {
        out[index * 4..index * 4 + 4].copy_from_slice(&value.to_be_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn sha256_matches_known_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn parses_jsonc_comments_trailing_commas_and_string_post_create() {
        let config = parse_config(
            r#"{
              /* header */
              "name": "Demo",
              // dockerComposeFile: "not-real"
              "image": "repo//image",
              "build": {
                "dockerfile": "Dockerfile",
                "context": "ctx",
                "args": {
                  "B": "2",
                  "A": "1",
                },
              },
              "workspaceFolder": "/work/demo",
              "forwardPorts": [80, 443,],
              "remoteUser": "dev",
              "containerEnv": {
                "ZZZ": "1",
                "AAA": "2",
              },
              "postCreateCommand": "echo /* stays */",
              "runArgs": ["--cap-add", "SYS_PTRACE",],
              "features": {"git": "latest"}
            }"#,
            "ignored",
        )
        .unwrap();
        assert_eq!(config.image.as_deref(), Some("repo//image"));
        let build = config.build.as_ref().unwrap();
        assert_eq!(build.dockerfile, "Dockerfile");
        assert_eq!(build.context, "ctx");
        assert_eq!(build.args.get("A").map(String::as_str), Some("1"));
        assert_eq!(build.args.get("B").map(String::as_str), Some("2"));
        assert_eq!(config.workspace_folder, "/work/demo");
        assert_eq!(config.forward_ports, vec![80, 443]);
        assert_eq!(config.remote_user.as_deref(), Some("dev"));
        assert_eq!(
            config.container_env.get("AAA").map(String::as_str),
            Some("2")
        );
        assert_eq!(
            config.container_env.get("ZZZ").map(String::as_str),
            Some("1")
        );
        assert_eq!(
            config.post_create,
            Some(PostCreate::Shell("echo /* stays */".to_owned()))
        );
        assert_eq!(
            config.run_args,
            vec!["--cap-add".to_owned(), "SYS_PTRACE".to_owned()]
        );
    }

    #[test]
    fn parses_array_post_create_and_default_workspace_folder() {
        let config = parse_config(
            r#"{
              "image": "debian:13",
              "postCreateCommand": ["npm", "ci",]
            }"#,
            "demo",
        )
        .unwrap();
        assert_eq!(config.workspace_folder, "/workspaces/demo");
        assert_eq!(
            config.post_create,
            Some(PostCreate::Args(vec!["npm".to_owned(), "ci".to_owned()]))
        );
    }

    #[test]
    fn rejects_docker_compose() {
        let error = parse_config(r#"{"dockerComposeFile": ["compose.yaml"]}"#, "app").unwrap_err();
        assert_eq!(
            error.to_string(),
            "Docker Compose dev containers are not supported yet"
        );
    }

    #[test]
    fn build_invocation_sets_file_tag_context_and_build_args() {
        let mut args = BTreeMap::new();
        args.insert("B".to_owned(), "2".to_owned());
        args.insert("A".to_owned(), "1".to_owned());
        assert_eq!(
            build_invocation(
                "/repo/.devcontainer/Dockerfile",
                "outpost-dc-0123456789ab",
                "/repo/.devcontainer",
                &args,
            ),
            vec![
                "build".to_owned(),
                "-f".to_owned(),
                "/repo/.devcontainer/Dockerfile".to_owned(),
                "-t".to_owned(),
                "outpost-dc-0123456789ab".to_owned(),
                "--build-arg".to_owned(),
                "A=1".to_owned(),
                "--build-arg".to_owned(),
                "B=2".to_owned(),
                "/repo/.devcontainer".to_owned(),
            ]
        );
    }

    #[test]
    fn run_invocation_sets_labels_mount_ports_env_and_run_args() {
        let mut env = BTreeMap::new();
        env.insert("ZZZ".to_owned(), "1".to_owned());
        env.insert("AAA".to_owned(), "2".to_owned());
        let run_args = vec!["--cap-add".to_owned(), "SYS_PTRACE".to_owned()];
        assert_eq!(
            run_invocation(&RunRequest {
                root: "/work/app",
                config_hash: "abc123",
                workspace_folder: "/workspaces/app",
                ports: &[80, 443],
                env: &env,
                run_args: &run_args,
                image: "ubuntu:24.04",
            }),
            vec![
                "run".to_owned(),
                "-d".to_owned(),
                "--label".to_owned(),
                "outpost.devcontainer.root=/work/app".to_owned(),
                "--label".to_owned(),
                "outpost.devcontainer.config=abc123".to_owned(),
                "--mount".to_owned(),
                "type=bind,source=/work/app,target=/workspaces/app".to_owned(),
                "-w".to_owned(),
                "/workspaces/app".to_owned(),
                "-p".to_owned(),
                "127.0.0.1:80:80".to_owned(),
                "-p".to_owned(),
                "127.0.0.1:443:443".to_owned(),
                "-e".to_owned(),
                "AAA=2".to_owned(),
                "-e".to_owned(),
                "ZZZ=1".to_owned(),
                "--cap-add".to_owned(),
                "SYS_PTRACE".to_owned(),
                "ubuntu:24.04".to_owned(),
                "sleep".to_owned(),
                "infinity".to_owned(),
            ]
        );
    }

    #[test]
    fn post_create_invocation_uses_shell_or_argv() {
        assert_eq!(
            post_create_invocation("cid", Some("dev"), &PostCreate::Shell("npm install".into())),
            vec![
                "exec".to_owned(),
                "-u".to_owned(),
                "dev".to_owned(),
                "cid".to_owned(),
                "sh".to_owned(),
                "-c".to_owned(),
                "npm install".to_owned(),
            ]
        );
        assert_eq!(
            post_create_invocation(
                "cid",
                None,
                &PostCreate::Args(vec!["npm".into(), "install".into()])
            ),
            vec![
                "exec".to_owned(),
                "cid".to_owned(),
                "npm".to_owned(),
                "install".to_owned(),
            ]
        );
    }

    #[test]
    fn formats_published_ports() {
        let raw = r#"{"3000/tcp":[{"HostIp":"127.0.0.1","HostPort":"3000"}],"80/tcp":null}"#;
        assert_eq!(format_ports(raw).unwrap(), "127.0.0.1:3000->3000/tcp");
        assert_eq!(format_ports("{}").unwrap(), "");
        assert_eq!(format_ports("null").unwrap(), "");
    }

    #[test]
    fn detects_named_config_and_reports_a_missing_file() {
        let scratch = Scratch::new("detect");
        let root = scratch.path();
        let missing = detect(root).unwrap();
        assert!(!missing.found);
        assert!(missing.name.is_empty());
        assert!(missing.config_path.as_os_str().is_empty());

        fs::create_dir_all(root.join(".devcontainer")).unwrap();
        fs::write(
            root.join(".devcontainer/devcontainer.json"),
            b"{ /* label */ \"name\": \" Demo \", }\n",
        )
        .unwrap();
        let found = detect(root).unwrap();
        assert!(found.found);
        assert_eq!(found.name, "Demo");
        // detect() resolves the root, which on Windows turns a short 8.3
        // temp path into the long \\?\ form.
        let resolved = fs::canonicalize(root).unwrap();
        assert_eq!(
            found.config_path,
            resolved.join(".devcontainer").join("devcontainer.json")
        );

        fs::write(root.join(".devcontainer/devcontainer.json"), b"{}\n").unwrap();
        let fallback = detect(root).unwrap();
        assert_eq!(fallback.name, root.file_name().unwrap().to_str().unwrap());

        fs::write(root.join(".devcontainer.json"), b"{\"name\":\"Flat\"}\n").unwrap();
        fs::remove_file(root.join(".devcontainer/devcontainer.json")).unwrap();
        assert_eq!(detect(root).unwrap().name, "Flat");
        assert_eq!(
            detect(root).unwrap().config_path,
            resolved.join(".devcontainer.json")
        );

        fs::write(root.join(".devcontainer.json"), b"[]").unwrap();
        assert!(detect(root).is_err());
        fs::write(root.join(".devcontainer.json"), b"{\"name\":1}").unwrap();
        assert!(detect(root).is_err());
    }

    #[test]
    fn finds_nested_config_before_root_file() {
        let scratch = Scratch::new("config");
        let root = scratch.path();
        fs::create_dir_all(root.join(".devcontainer")).unwrap();
        fs::write(root.join(".devcontainer.json"), b"{}").unwrap();
        fs::write(root.join(".devcontainer/devcontainer.json"), b"{}").unwrap();
        assert_eq!(
            config_path(root).unwrap(),
            root.join(".devcontainer/devcontainer.json")
        );
        fs::remove_file(root.join(".devcontainer/devcontainer.json")).unwrap();
        assert_eq!(config_path(root).unwrap(), root.join(".devcontainer.json"));
    }

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(label: &str) -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let n = NEXT.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let path = env::temp_dir().join(format!(
                "outpost-dc-{label}-{}-{n}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    mod lifecycle {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        const LIFECYCLE_JSON: &str = r#"{
  "name": "demo",
  "build": {
    "dockerfile": "Dockerfile",
    "context": ".",
    "args": {"FOO": "bar"}
  },
  "forwardPorts": [3000],
  "remoteUser": "dev",
  "containerEnv": {"MODE": "test"},
  "postCreateCommand": "echo hello",
  "runArgs": ["--init"]
}
"#;

        const IMAGE_JSON: &str =
            "{\n  \"image\": \"ubuntu:24.04\",\n  \"postCreateCommand\": \"echo hello\"\n}\n";

        #[test]
        fn up_reuses_running_container_when_config_hash_matches() {
            let harness = Harness::new("reuse", LIFECYCLE_JSON);
            let (status, commands, _lines) = harness.run("reuse", |root, log| up(root, log));
            let names = names(&commands);
            assert_eq!(status.id, "cid123");
            assert_eq!(status.state, "running");
            assert!(names.contains(&"ps"));
            assert!(names.contains(&"inspect"));
            assert!(
                !names
                    .iter()
                    .any(|name| { matches!(*name, "start" | "run" | "rm" | "build") })
            );
            let execs: Vec<_> = commands.iter().filter(|cmd| cmd[0] == "exec").collect();
            assert_eq!(execs.len(), 1);
            assert!(
                execs[0]
                    .iter()
                    .any(|arg| arg.contains("test -f /tmp/.outpost-postcreate-done"))
            );
            assert!(
                commands
                    .iter()
                    .any(|cmd| { cmd.iter().any(|arg| arg.contains(harness.root.as_str())) })
            );
        }

        #[test]
        fn up_starts_stopped_container_when_config_hash_matches() {
            let harness = Harness::new("start", LIFECYCLE_JSON);
            let (status, commands, _) = harness.run("start", |root, log| up(root, log));
            let names = names(&commands);
            assert_eq!(status.state, "running");
            assert!(names.contains(&"start"));
            assert!(!names.contains(&"run"));
            assert!(!names.contains(&"build"));
            assert!(!names.contains(&"rm"));
            let start_at = names.iter().position(|name| *name == "start").unwrap();
            let command_at = commands
                .iter()
                .position(|cmd| cmd.iter().any(|arg| arg == "echo hello"))
                .unwrap();
            assert!(start_at < command_at);
            assert!(commands.iter().any(|cmd| {
                cmd.windows(2)
                    .any(|pair| pair[0] == "touch" && pair[1] == "/tmp/.outpost-postcreate-done")
            }));
            assert!(commands.iter().any(|cmd| {
                cmd.windows(2)
                    .any(|pair| pair[0] == "-u" && pair[1] == "dev")
            }));
        }

        #[test]
        fn up_creates_container_when_none_exists() {
            let harness = Harness::new("create", LIFECYCLE_JSON);
            let (status, commands, lines) = harness.run("create", |root, log| up(root, log));
            let names = names(&commands);
            assert_eq!(status.id, "newcid");
            assert_eq!(status.state, "running");
            assert_eq!(status.image, harness.tag);
            assert!(!names.contains(&"start"));
            assert!(!names.contains(&"rm"));
            let build = commands.iter().find(|cmd| cmd[0] == "build").unwrap();
            let mut args = BTreeMap::new();
            args.insert("FOO".to_owned(), "bar".to_owned());
            assert_eq!(
                build,
                &build_invocation(
                    harness.dockerfile.to_str().unwrap(),
                    &harness.tag,
                    harness.context.to_str().unwrap(),
                    &args,
                )
            );
            let run = commands.iter().find(|cmd| cmd[0] == "run").unwrap();
            assert_run_shape(
                run,
                &harness.root,
                &harness.hash,
                &harness.folder,
                &harness.tag,
            );
            assert!(lines.iter().any(|line| line == "building image"));
            assert!(lines.iter().any(|line| line == "newcid"));
            assert!(
                commands
                    .iter()
                    .any(|cmd| cmd.iter().any(|arg| arg == "echo hello"))
            );
        }

        #[test]
        fn up_runs_image_without_a_build() {
            let harness = Harness::new("image", IMAGE_JSON);
            let (_status, commands, _) = harness.run("create", |root, log| up(root, log));
            let names = names(&commands);
            assert!(!names.contains(&"build"));
            let run = commands.iter().find(|cmd| cmd[0] == "run").unwrap();
            assert!(run.iter().any(|arg| arg == "ubuntu:24.04"));
            assert!(!run.iter().any(|arg| arg == "-p"));
            let len = run.len();
            assert_eq!(run[len - 3], "ubuntu:24.04");
            assert_eq!(run[len - 2], "sleep");
            assert_eq!(run[len - 1], "infinity");
        }

        #[test]
        fn up_replaces_container_when_config_hash_differs() {
            let harness = Harness::new("mismatch", LIFECYCLE_JSON);
            let (_status, commands, _) = harness.run("mismatch", |root, log| up(root, log));
            let names = names(&commands);
            let rm_at = names.iter().position(|name| *name == "rm").unwrap();
            let run_at = names.iter().position(|name| *name == "run").unwrap();
            assert!(rm_at < run_at);
            assert!(commands[rm_at].iter().any(|arg| arg == "-f"));
            assert!(!names.contains(&"start"));
        }

        #[test]
        fn rebuild_removes_container_before_create() {
            let harness = Harness::new("rebuild", LIFECYCLE_JSON);
            let (status, commands, _) = harness.run("rebuild", |root, log| rebuild(root, log));
            let names = names(&commands);
            let rm_at = names.iter().position(|name| *name == "rm").unwrap();
            let run_at = names.iter().position(|name| *name == "run").unwrap();
            assert!(rm_at < run_at);
            assert!(commands[rm_at].iter().any(|arg| arg == "-f"));
            assert!(commands[rm_at].iter().any(|arg| arg == "cid123"));
            assert_eq!(status.id, "newcid");
            assert_eq!(status.image, harness.tag);
        }

        #[test]
        fn down_stops_and_status_reports_the_container() {
            let harness = Harness::new("down", LIFECYCLE_JSON);
            let (status, commands, _) = harness.run("reuse", |root, log| status_cmd(root, log));
            assert_eq!(status.id, "cid123");
            assert_eq!(status.state, "running");
            assert_eq!(status.image, "ubuntu:24.04");
            assert_eq!(names(&commands), vec!["ps", "inspect"]);

            let (status, commands, _) = harness.run("reuse", |root, log| down(root, log));
            assert_eq!(status.id, "cid123");
            assert_eq!(status.state, "exited");
            assert!(names(&commands).contains(&"stop"));
        }

        fn status_cmd(root: &Path, log: &mut dyn FnMut(&str)) -> Result<Status> {
            status(root, log)
        }

        struct Harness {
            scratch: Scratch,
            root: String,
            hash: String,
            tag: String,
            folder: String,
            dockerfile: PathBuf,
            context: PathBuf,
            log_path: PathBuf,
            script: PathBuf,
        }

        impl Harness {
            fn new(label: &str, config: &str) -> Self {
                let scratch = Scratch::new(label);
                let root = scratch.path().to_path_buf();
                fs::create_dir_all(root.join(".devcontainer")).unwrap();
                let config_path = root.join(".devcontainer/devcontainer.json");
                fs::write(&config_path, config).unwrap();
                let dockerfile = root.join(".devcontainer/Dockerfile");
                fs::write(&dockerfile, "FROM scratch\n").unwrap();
                let canonical = fs::canonicalize(&root).unwrap();
                let hash = sha256_hex(&fs::read(&config_path).unwrap());
                let tag = image_tag(&hash);
                let folder = format!("/workspaces/{}", workspace_name(&canonical));
                let log_path = root.join("argv.log");
                let state = root.join("state");
                fs::create_dir_all(&state).unwrap();
                let script = root.join("fake-docker");
                let body = FAKE_DOCKER
                    .replace("__LOG__", log_path.to_str().unwrap())
                    .replace("__STATE__", state.to_str().unwrap())
                    .replace("__HASH__", &hash)
                    .replace("__TAG__", &tag)
                    .replace("__MARKER__", MARKER_PATH);
                fs::write(&script, body).unwrap();
                let mut permissions = fs::metadata(&script).unwrap().permissions();
                permissions.set_mode(0o755);
                fs::set_permissions(&script, permissions).unwrap();
                Self {
                    scratch,
                    root: canonical.to_str().unwrap().to_owned(),
                    hash,
                    tag,
                    folder,
                    dockerfile: fs::canonicalize(&dockerfile).unwrap(),
                    context: fs::canonicalize(root.join(".devcontainer")).unwrap(),
                    log_path,
                    script,
                }
            }

            fn run(
                &self,
                mode: &str,
                body: impl FnOnce(&Path, &mut dyn FnMut(&str)) -> Result<Status>,
            ) -> (Status, Vec<Vec<String>>, Vec<String>) {
                let _ = fs::remove_dir_all(self.scratch.path().join("state"));
                fs::create_dir_all(self.scratch.path().join("state")).unwrap();
                let _ = fs::write(&self.log_path, "");
                let mode_path = self.scratch.path().join("mode");
                fs::write(&mode_path, mode).unwrap();
                let root = fs::canonicalize(self.scratch.path()).unwrap();
                let mut lines = Vec::new();
                let status = with_docker(&self.script, || {
                    let mut log = |line: &str| lines.push(line.to_owned());
                    body(&root, &mut log).unwrap()
                });
                let recorded = fs::read_to_string(&self.log_path).unwrap();
                (status, recorded_commands(&recorded), lines)
            }
        }

        fn with_docker(script: &Path, body: impl FnOnce() -> Status) -> Status {
            super::super::with_docker_program(script, body)
        }

        fn names(commands: &[Vec<String>]) -> Vec<&str> {
            commands.iter().map(|command| command[0].as_str()).collect()
        }

        fn recorded_commands(log: &str) -> Vec<Vec<String>> {
            let mut commands = Vec::new();
            let mut current = Vec::new();
            for line in log.lines() {
                if line == "---" {
                    if !current.is_empty() {
                        commands.push(std::mem::take(&mut current));
                    }
                } else {
                    current.push(line.to_owned());
                }
            }
            if !current.is_empty() {
                commands.push(current);
            }
            commands
        }

        fn assert_run_shape(run: &[String], root: &str, hash: &str, folder: &str, image: &str) {
            assert!(run.iter().any(|arg| arg == "-d"));
            assert!(run.iter().any(|arg| arg == &format!("{LABEL_ROOT}={root}")));
            assert!(
                run.iter()
                    .any(|arg| arg == &format!("{LABEL_CONFIG}={hash}"))
            );
            assert!(
                run.iter()
                    .any(|arg| { arg == &format!("type=bind,source={root},target={folder}") })
            );
            assert!(
                run.windows(2)
                    .any(|pair| pair[0] == "-w" && pair[1] == folder)
            );
            assert!(run.iter().any(|arg| arg == "127.0.0.1:3000:3000"));
            assert!(run.iter().any(|arg| arg == "MODE=test"));
            let image_at = run.iter().position(|arg| arg == image).unwrap();
            let init_at = run.iter().position(|arg| arg == "--init").unwrap();
            assert!(init_at < image_at);
            let len = run.len();
            assert_eq!(run[len - 3], image);
            assert_eq!(run[len - 2], "sleep");
            assert_eq!(run[len - 1], "infinity");
        }

        const FAKE_DOCKER: &str = r#"#!/bin/sh
LOG='__LOG__'
STATE='__STATE__'
HASH='__HASH__'
TAG='__TAG__'
MARKER='__MARKER__'
MODE=$(cat "$(dirname "$LOG")/mode")
mkdir -p "$STATE"
{
  printf '%s\n' '---'
  for arg in "$@"
  do
    printf '%s\n' "$arg"
  done
} >> "$LOG"
cmd=${1:-}
case "$cmd" in
  ps)
    if [ -f "$STATE/removed" ]; then
      exit 0
    fi
    if [ "$MODE" = "create" ]; then
      exit 0
    fi
    printf '%s\n' cid123
    ;;
  inspect)
    state=running
    image=ubuntu:24.04
    cfg_hash=$HASH
    if [ "$MODE" = "start" ] && [ ! -f "$STATE/started" ]; then
      state=exited
    fi
    if [ "$MODE" = "mismatch" ] && [ ! -f "$STATE/removed" ]; then
      cfg_hash=different
    fi
    if [ -f "$STATE/removed" ] || [ "$MODE" = "create" ]; then
      image=$TAG
    fi
    if [ -f "$STATE/stopped" ]; then
      state=exited
    fi
    printf '%s\t%s\t%s\t{}\n' "$state" "$image" "$cfg_hash"
    ;;
  start)
    : > "$STATE/started"
    ;;
  stop)
    : > "$STATE/stopped"
    ;;
  rm)
    : > "$STATE/removed"
    ;;
  run)
    printf '%s\n' newcid
    ;;
  build)
    printf '%s\n' 'building image' >&2
    ;;
  exec)
    cmd_text=
    prev=
    for arg in "$@"
    do
      if [ "$prev" = "-c" ]; then
        cmd_text=$arg
      fi
      prev=$arg
    done
    case "$cmd_text" in
      *"test -f"*)
        if [ "$MODE" = "reuse" ] || [ -f "$STATE/marker" ]; then
          exit 0
        fi
        exit 1
        ;;
    esac
    for arg in "$@"
    do
      if [ "$arg" = "$MARKER" ]; then
        : > "$STATE/marker"
      fi
    done
    ;;
esac
exit 0
"#;
    }
}

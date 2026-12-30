//! Embeds the app bundle's assets (icons, file icons, fonts) in the portable
//! client. `nsh build` writes them next to the bytecode, and nsh loads
//! `asset:/` files from a directory, so `main.rs` unpacks these into one at
//! startup.

use std::{
    env,
    fmt::Write as _,
    fs,
    path::{Path, PathBuf},
};

const BUNDLE: &str = "../.nsh/out/windows-portable-bundle";

fn main() {
    let root = PathBuf::from(BUNDLE).join("assets");
    println!("cargo:rerun-if-changed={BUNDLE}/bundle.nshc");
    println!("cargo:rerun-if-changed={}", root.display());

    let mut files = Vec::new();
    if root.is_dir() {
        collect(&root, &root, &mut files);
    }
    files.sort();
    let mut files = files.into_iter().map(|file| (root.join(&file), file)).collect::<Vec<_>>();
    files.push((notification_icon(), "outpost.png".into()));

    // FNV-1a over every path and byte: the folder the files unpack into is
    // named after it, so a new build never reuses an old build's files.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut table = String::from("pub const ASSETS: &[(&str, &[u8])] = &[\n");
    for (path, relative) in &files {
        println!("cargo:rerun-if-changed={}", path.display());
        let bytes = fs::read(path).expect("read asset");
        for byte in relative.as_bytes().iter().chain([0u8].iter()).chain(bytes.iter()) {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        let absolute = fs::canonicalize(path).expect("asset path");
        writeln!(
            table,
            "    ({relative:?}, include_bytes!({:?})),",
            absolute.display().to_string()
        )
        .unwrap();
    }
    table.push_str("];\n");
    writeln!(table, "pub const ASSETS_HASH: &str = \"{hash:016x}\";").unwrap();

    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("assets.rs");
    fs::write(out, table).expect("write assets.rs");

    // The program's own picture, name and version, as Explorer shows them.
    if env::var_os("CARGO_CFG_WINDOWS").is_some() {
        println!("cargo:rerun-if-changed=../assets/app/outpost.ico");
        println!("cargo:rerun-if-changed=../nsh.json");
        let manifest = fs::read_to_string("../nsh.json").expect("read nsh.json");
        let version = manifest.split("\"version\": \"").nth(1).and_then(|rest| rest.split('"').next()).expect("version");
        winresource::WindowsResource::new()
            .set_icon("../assets/app/outpost.ico")
            .set("ProductName", "outpost")
            .set("FileDescription", "outpost")
            .set("FileVersion", version)
            .set("ProductVersion", version)
            .compile()
            .expect("compile the program's resources");
    }
}

/// The picture that the app's notifications show: the largest one of
/// outpost.ico, a PNG. Notifications swap the colors of an .ico file.
fn notification_icon() -> PathBuf {
    let ico = fs::read("../assets/app/outpost.ico").expect("read outpost.ico");
    let number = |at: usize| u32::from_le_bytes(ico[at..at + 4].try_into().unwrap()) as usize;
    let png = &ico[number(18)..][..number(14)];
    assert!(png.starts_with(b"\x89PNG"), "the first picture of outpost.ico is no PNG");
    let path = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("outpost.png");
    fs::write(&path, png).expect("write outpost.png");
    path
}

/// Every file under `dir`, as a `/`-separated path relative to `root`.
fn collect(root: &Path, dir: &Path, files: &mut Vec<String>) {
    for entry in fs::read_dir(dir).expect("read asset dir") {
        let path = entry.expect("asset entry").path();
        if path.is_dir() {
            collect(root, &path, files);
        } else {
            let relative = path.strip_prefix(root).unwrap();
            let parts: Vec<_> = relative
                .components()
                .map(|part| part.as_os_str().to_string_lossy().into_owned())
                .collect();
            files.push(parts.join("/"));
        }
    }
}

//! The key that signs releases, and the signatures beside their archives.

use anyhow::{Context, Result, ensure};
use ed25519_dalek::{Signer, SigningKey};
use outpost_protocol::base64;
use std::path::Path;

/// Where the client reads the public half from.
const PUBLIC: &str = "crates/outpost/update-key.pub";

pub fn make_key(root: &Path, secret: &Path) -> Result<bool> {
    ensure!(!secret.exists(), "{} is there already", secret.display());
    let public = root.join(PUBLIC);
    ensure!(
        std::fs::read_to_string(&public)?.trim().is_empty(),
        "{PUBLIC} has a key already: clients out there trust only that one"
    );
    let mut seed = [0; 32];
    getrandom::fill(&mut seed).map_err(|error| anyhow::anyhow!("no random bytes: {error}"))?;
    let key = SigningKey::from_bytes(&seed);
    write_secret(secret, &format!("{}\n", base64::encode(&seed)))?;
    std::fs::write(public, format!("{}\n", base64::encode(key.verifying_key().as_bytes())))?;
    println!(
        "Keep {} somewhere safe and out of the repository, add its text as the repository secret OUTPOST_UPDATE_KEY, and commit {PUBLIC}.",
        secret.display()
    );
    Ok(true)
}

fn write_secret(path: &Path, text: &str) -> Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(text.as_bytes())?;
    Ok(())
}

pub fn sign(archives: &[&str]) -> Result<bool> {
    let seed = std::env::var("OUTPOST_UPDATE_KEY").context("OUTPOST_UPDATE_KEY has no key")?;
    let seed: [u8; 32] = base64::decode(seed.trim())
        .map_err(anyhow::Error::msg)?
        .try_into()
        .ok()
        .context("OUTPOST_UPDATE_KEY is not a key of 32 bytes")?;
    let key = SigningKey::from_bytes(&seed);
    for archive in archives {
        let name = Path::new(archive).file_name().and_then(|name| name.to_str()).context("archive name")?;
        let digest = outpost::update::sha256(&std::fs::read(archive)?);
        let signature = key.sign(outpost::release::signed_text(name, &digest).as_bytes());
        std::fs::write(format!("{archive}.sig"), format!("{}\n", base64::encode(&signature.to_bytes())))?;
        println!("{archive}.sig");
    }
    Ok(true)
}

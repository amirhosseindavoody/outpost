//! Archives as folders: list a zip or tar file's members and read one, page
//! by page, without extracting anything to disk. The explorer and viewers use
//! this to browse an archive on a remote host as if it were a folder.

use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{ArchiveEntry, EntryKind, FS_RANGE_LIMIT};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, Read};

/// The most members a listing returns.
pub const ENTRY_LIMIT: usize = 10_000;
/// The most bytes a tar stream is decompressed and read through to find a member.
const SCAN_LIMIT: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Zip,
    Tar,
    TarGz,
}

/// The archive format a file name says, if outpost can browse it.
pub fn format_of(path: &str) -> Option<Format> {
    let lower = path.to_ascii_lowercase();
    if [".zip", ".jar", ".whl", ".apk", ".vsix", ".nupkg", ".epub"]
        .iter()
        .any(|ext| lower.ends_with(ext))
    {
        Some(Format::Zip)
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        Some(Format::TarGz)
    } else if lower.ends_with(".tar") {
        Some(Format::Tar)
    } else {
        None
    }
}

/// A member's name as a clean relative path: no leading `/` or `./`, no `..`,
/// no empty parts. `None` for a name that is nothing after that.
pub fn clean_member(name: &str) -> Option<String> {
    let parts: Vec<&str> = name
        .split(['/', '\\'])
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Every member of the archive, folders included (a folder that only shows up
/// as the parent of a file is added), sorted by path. `true` when the listing
/// stopped at `ENTRY_LIMIT`.
pub fn list(file: File, format: Format) -> Result<(Vec<ArchiveEntry>, bool)> {
    let mut entries: BTreeMap<String, ArchiveEntry> = BTreeMap::new();
    let mut truncated = false;
    let mut add = |name: &str, directory: bool, size: u64| -> bool {
        let Some(path) = clean_member(name) else {
            return true;
        };
        let mut parent = String::new();
        for part in path
            .split('/')
            .collect::<Vec<_>>()
            .split_last()
            .map(|(_, rest)| rest)
            .unwrap_or(&[])
        {
            if !parent.is_empty() {
                parent.push('/');
            }
            parent.push_str(part);
            entries
                .entry(parent.clone())
                .or_insert_with(|| ArchiveEntry {
                    path: parent.clone(),
                    kind: EntryKind::Directory,
                    size: 0,
                });
        }
        entries.insert(
            path.clone(),
            ArchiveEntry {
                path,
                kind: if directory {
                    EntryKind::Directory
                } else {
                    EntryKind::File
                },
                size,
            },
        );
        entries.len() < ENTRY_LIMIT
    };
    match format {
        Format::Zip => {
            let mut archive =
                zip::ZipArchive::new(BufReader::new(file)).context("read zip archive")?;
            let total = archive.len();
            for index in 0..total {
                let member = archive.by_index_raw(index).context("read zip member")?;
                if !add(member.name(), member.is_dir(), member.size()) {
                    truncated = index + 1 < total;
                    break;
                }
            }
        }
        Format::Tar | Format::TarGz => {
            let reader: Box<dyn Read> = if format == Format::TarGz {
                Box::new(flate2::read::GzDecoder::new(BufReader::new(file)))
            } else {
                Box::new(BufReader::new(file))
            };
            let mut archive = tar::Archive::new(reader);
            for member in archive.entries().context("read tar archive")? {
                let member = member.context("read tar member")?;
                let header = member.header();
                let directory = header.entry_type().is_dir();
                if !directory && !header.entry_type().is_file() {
                    continue;
                }
                let name = member
                    .path()
                    .context("tar member name")?
                    .to_string_lossy()
                    .into_owned();
                if !add(&name, directory, header.size().unwrap_or(0)) {
                    truncated = true;
                    break;
                }
            }
        }
    }
    Ok((entries.into_values().collect(), truncated))
}

/// Up to `len` bytes (at most `FS_RANGE_LIMIT`) of member `member` from
/// `offset`: the bytes, the member's size, and whether this reached its end.
pub fn read(
    file: File,
    format: Format,
    member: &str,
    offset: u64,
    len: u64,
) -> Result<(Vec<u8>, u64, bool)> {
    let wanted = clean_member(member).context("bad member name")?;
    let len = len.min(FS_RANGE_LIMIT);
    match format {
        Format::Zip => {
            let mut archive =
                zip::ZipArchive::new(BufReader::new(file)).context("read zip archive")?;
            let index = (0..archive.len())
                .find(|&index| {
                    archive
                        .name_for_index(index)
                        .and_then(clean_member)
                        .is_some_and(|name| name == wanted)
                })
                .with_context(|| format!("{member} is not in the archive"))?;
            let entry = archive.by_index(index).context("read zip member")?;
            ensure!(!entry.is_dir(), "{member} is a folder");
            let size = entry.size();
            page(entry, size, offset, len)
        }
        Format::Tar | Format::TarGz => {
            let reader: Box<dyn Read> = if format == Format::TarGz {
                Box::new(flate2::read::GzDecoder::new(BufReader::new(file)))
            } else {
                Box::new(BufReader::new(file))
            };
            let mut archive = tar::Archive::new(reader.take(SCAN_LIMIT));
            for entry in archive.entries().context("read tar archive")? {
                let entry = entry.context("read tar member")?;
                let name = entry
                    .path()
                    .context("tar member name")?
                    .to_string_lossy()
                    .into_owned();
                if clean_member(&name).as_deref() != Some(wanted.as_str()) {
                    continue;
                }
                ensure!(
                    entry.header().entry_type().is_file(),
                    "{member} is not a file"
                );
                let size = entry.header().size().unwrap_or(0);
                return page(entry, size, offset, len);
            }
            bail!("{member} is not in the archive")
        }
    }
}

fn page(mut reader: impl Read, size: u64, offset: u64, len: u64) -> Result<(Vec<u8>, u64, bool)> {
    if offset >= size || len == 0 {
        return Ok((Vec::new(), size, offset >= size));
    }
    std::io::copy(&mut (&mut reader).take(offset), &mut std::io::sink())?;
    let mut bytes = Vec::with_capacity(len.min(size - offset) as usize);
    reader.take(len).read_to_end(&mut bytes)?;
    let eof = offset + bytes.len() as u64 >= size;
    Ok((bytes, size, eof))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zip_file(dir: &std::path::Path) -> File {
        let path = dir.join("a.zip");
        let mut writer = zip::ZipWriter::new(File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        writer.add_directory("docs/", options).unwrap();
        writer.start_file("docs/readme.txt", options).unwrap();
        writer.write_all(b"hello from the zip").unwrap();
        writer.start_file("../evil.txt", options).unwrap();
        writer.write_all(b"x").unwrap();
        writer.start_file("src/deep/main.rs", options).unwrap();
        writer.write_all(b"fn main() {}\n").unwrap();
        writer.finish().unwrap();
        File::open(path).unwrap()
    }

    fn tar_gz_file(dir: &std::path::Path) -> File {
        let path = dir.join("a.tar.gz");
        let encoder = flate2::write::GzEncoder::new(
            File::create(&path).unwrap(),
            flate2::Compression::fast(),
        );
        let mut builder = tar::Builder::new(encoder);
        let data = vec![b'z'; 3000];
        let mut header = tar::Header::new_gnu();
        header.set_size(data.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, "logs/big.log", data.as_slice())
            .unwrap();
        builder.into_inner().unwrap().finish().unwrap();
        File::open(path).unwrap()
    }

    #[test]
    fn formats_come_from_the_name() {
        assert_eq!(format_of("x/a.ZIP"), Some(Format::Zip));
        assert_eq!(format_of("lib.jar"), Some(Format::Zip));
        assert_eq!(format_of("a.tar.gz"), Some(Format::TarGz));
        assert_eq!(format_of("a.tgz"), Some(Format::TarGz));
        assert_eq!(format_of("a.tar"), Some(Format::Tar));
        assert_eq!(format_of("a.gz"), None);
        assert_eq!(clean_member("/../a/./b//c"), Some("a/b/c".into()));
        assert_eq!(clean_member("../.."), None);
    }

    #[test]
    fn a_zip_lists_folders_and_cleans_names_and_reads_a_member_in_pages() {
        let dir = tempfile::tempdir().unwrap();
        let (entries, truncated) = list(zip_file(dir.path()), Format::Zip).unwrap();
        assert!(!truncated);
        let paths: Vec<_> = entries
            .iter()
            .map(|entry| (entry.path.as_str(), entry.kind.clone()))
            .collect();
        assert_eq!(
            paths,
            vec![
                ("docs", EntryKind::Directory),
                ("docs/readme.txt", EntryKind::File),
                ("evil.txt", EntryKind::File),
                ("src", EntryKind::Directory),
                ("src/deep", EntryKind::Directory),
                ("src/deep/main.rs", EntryKind::File),
            ]
        );
        let (bytes, size, eof) =
            read(zip_file(dir.path()), Format::Zip, "docs/readme.txt", 6, 4).unwrap();
        assert_eq!((bytes.as_slice(), size, eof), (&b"from"[..], 18, false));
        assert!(read(zip_file(dir.path()), Format::Zip, "docs", 0, 10).is_err());
        assert!(read(zip_file(dir.path()), Format::Zip, "missing.txt", 0, 10).is_err());
    }

    #[test]
    fn a_tar_gz_reads_a_member_past_its_start() {
        let dir = tempfile::tempdir().unwrap();
        let (entries, _) = list(tar_gz_file(dir.path()), Format::TarGz).unwrap();
        assert_eq!(
            entries
                .iter()
                .map(|entry| entry.path.as_str())
                .collect::<Vec<_>>(),
            vec!["logs", "logs/big.log"]
        );
        assert_eq!(entries[1].size, 3000);
        let (bytes, size, eof) = read(
            tar_gz_file(dir.path()),
            Format::TarGz,
            "logs/big.log",
            2990,
            100,
        )
        .unwrap();
        assert_eq!((bytes.len(), size, eof), (10, 3000, true));
    }
}

//! Getting an extension onto this computer: downloaded, held against its pin before it is opened, unpacked beside its
//! place and moved there when whole. What a stop halfway leaves, the next install removes.

use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::catalog::Entry;
use super::{ExtensionError, MAX_UNPACKED};
use crate::adapters::install::{replace_dir, sweep, Fetch, FetchError, STAGING_PREFIX};
use crate::downloads::Progress;

/// In an extension's folder once it is whole.
const MARKER: &str = ".zwiim-extension.json";
/// The one folder of a `.vsix` that is the extension; the rest is the store's.
const TOP: &str = "extension";

#[derive(Serialize, Deserialize)]
struct Marker {
    version: String,
    sha256: String,
}

impl From<io::Error> for ExtensionError {
    fn from(e: io::Error) -> Self {
        ExtensionError::Disk(e.to_string())
    }
}

/// The version in `dir`; none when nothing whole is there.
pub(super) fn installed(dir: &Path) -> Option<String> {
    let marker: Marker = serde_json::from_slice(&std::fs::read(dir.join(MARKER)).ok()?).ok()?;
    Some(marker.version)
}

pub(super) async fn install(
    root: &Path,
    entry: &Entry,
    fetch: &dyn Fetch,
) -> Result<(), ExtensionError> {
    std::fs::create_dir_all(root)?;
    sweep(root);
    let staging = tempfile::Builder::new()
        .prefix(STAGING_PREFIX)
        .tempdir_in(root)?;
    let archive = staging.path().join("extension.vsix");
    fetch
        .fetch(&entry.url, &archive, &Progress::none())
        .await
        .map_err(|e| match e {
            FetchError::Offline(_) => ExtensionError::Offline,
            FetchError::Failed(m) => ExtensionError::Download(m),
        })?;
    let (entry, dest) = (entry.clone(), root.join(&entry.id));
    tokio::task::spawn_blocking(move || {
        let right = std::fs::metadata(&archive)?.len() == entry.size
            && crate::adapters::verify::sha256(&archive, &entry.sha256, &entry.id).is_ok();
        if !right {
            return Err(ExtensionError::Changed);
        }
        let tree = staging.path().join("tree");
        unpack(&archive, &tree)?;
        let marker = Marker {
            version: entry.version,
            sha256: entry.sha256,
        };
        std::fs::write(
            tree.join(MARKER),
            serde_json::to_vec(&marker).map_err(io::Error::from)?,
        )?;
        replace_dir(&tree, &dest)?;
        Ok(())
    })
    .await
    .map_err(|e| ExtensionError::Disk(e.to_string()))?
}

/// The extension in `archive` into `dest`. Files and folders only: a link, a path that leaves `dest`, and more than
/// [`MAX_UNPACKED`] in all are refused.
fn unpack(archive: &Path, dest: &Path) -> Result<(), ExtensionError> {
    let unreadable = |why: String| ExtensionError::Unreadable(why);
    let mut zip = zip::ZipArchive::new(std::fs::File::open(archive)?)
        .map_err(|e| unreadable(e.to_string()))?;
    std::fs::create_dir_all(dest)?;
    let mut left = MAX_UNPACKED;
    for i in 0..zip.len() {
        let mut file = zip.by_index(i).map_err(|e| unreadable(e.to_string()))?;
        let name = String::from_utf8_lossy(file.name_raw()).into_owned();
        let Some(path) = file.enclosed_name().filter(|_| !file.is_symlink()) else {
            return Err(unreadable(format!("{name} is not a plain file inside it")));
        };
        let Ok(path) = path.strip_prefix(TOP).map(PathBuf::from) else {
            continue;
        };
        let out = dest.join(path);
        if file.is_dir() {
            std::fs::create_dir_all(&out)?;
            continue;
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)?;
        }
        // What the archive says of its size is not taken for true.
        let written = io::copy(
            &mut file.by_ref().take(left + 1),
            &mut std::fs::File::create(&out)?,
        )?;
        left = left
            .checked_sub(written)
            .ok_or_else(|| unreadable("it is too big".into()))?;
    }
    Ok(())
}

/// Removes an extension, its folder first put aside: what is left when that stops halfway is not taken for one.
pub(super) fn uninstall(root: &Path, id: &str) -> io::Result<()> {
    let dir = root.join(id);
    if dir.exists() {
        let aside = tempfile::Builder::new()
            .prefix(STAGING_PREFIX)
            .tempdir_in(root)?;
        std::fs::rename(dir, aside.path().join(id))?;
    }
    Ok(())
}

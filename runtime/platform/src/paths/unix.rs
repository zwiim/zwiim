use std::borrow::Cow;
use std::path::{Path, PathBuf};

pub fn plain(path: PathBuf) -> PathBuf {
    path
}

pub fn contains(dir: &Path, path: &Path) -> bool {
    path.starts_with(dir)
}

pub fn with_slashes(path: &str) -> Cow<'_, str> {
    Cow::Borrowed(path)
}

pub fn storable_name(name: &str) -> Cow<'_, str> {
    Cow::Borrowed(name)
}

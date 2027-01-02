use std::borrow::Cow;
use std::path::{Component, Path, PathBuf, Prefix};

/// The longest path every program accepts in the plain form.
const MAX_PLAIN: usize = 259;

pub fn plain(path: PathBuf) -> PathBuf {
    match without_verbatim(&path) {
        Some(short) if short.as_os_str().len() <= MAX_PLAIN => short,
        _ => path,
    }
}

/// `path` without its `\\?\`, if it has one that can go.
fn without_verbatim(path: &Path) -> Option<PathBuf> {
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return None;
    };
    let root = match prefix.kind() {
        Prefix::VerbatimDisk(letter) => format!(r"{}:\", letter as char),
        Prefix::VerbatimUNC(server, share) => {
            format!(r"\\{}\{}\", server.to_str()?, share.to_str()?)
        }
        _ => return None,
    };
    let mut short = PathBuf::from(root);
    for part in parts {
        match part {
            Component::Normal(name) => {
                // Only the full form can name these.
                if name.to_str().is_some_and(|n| storable_name(n) != n) {
                    return None;
                }
                short.push(name);
            }
            Component::RootDir => {}
            _ => return None,
        }
    }
    Some(short)
}

pub fn contains(dir: &Path, path: &Path) -> bool {
    let folded = |path: &Path| {
        let path = without_verbatim(path).unwrap_or_else(|| path.to_path_buf());
        PathBuf::from(path.to_string_lossy().to_lowercase())
    };
    folded(path).starts_with(folded(dir))
}

pub fn with_slashes(path: &str) -> Cow<'_, str> {
    match path.contains('\\') {
        true => Cow::Owned(path.replace('\\', "/")),
        false => Cow::Borrowed(path),
    }
}

pub fn storable_name(name: &str) -> Cow<'_, str> {
    let refused = |c: char| c.is_control() || r#"<>:"/\|?*"#.contains(c);
    let ends = |c: char| c == '.' || c == ' ';
    if !name.contains(refused) && !name.ends_with(ends) && !is_device(name) {
        return Cow::Borrowed(name);
    }
    let kept = name.replace(refused, "_");
    let kept = kept.trim_end_matches(ends);
    Cow::Owned(match kept {
        "" => "_".to_string(),
        kept if is_device(kept) => format!("_{kept}"),
        kept => kept.to_string(),
    })
}

/// `CON`, `con.txt`: a device in every folder, whatever its extension.
fn is_device(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    let stem = stem.to_ascii_uppercase();
    match stem.as_str() {
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" => true,
        _ => stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|n| matches!(n, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9")),
    }
}

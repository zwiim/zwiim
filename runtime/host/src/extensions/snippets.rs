//! The snippets of an extension on disk: the files its `package.json` names, in VS Code's format.

use std::path::{Component, Path};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Snippet {
    /// What is typed to get it; one at least.
    pub prefixes: Vec<String>,
    /// In VS Code's snippet syntax, its lines joined by "\n".
    pub body: String,
    pub description: String,
    /// The languages it is for, by VS Code's ids; null for all.
    pub languages: Option<Vec<String>>,
}

#[derive(Default, Deserialize)]
struct Manifest {
    #[serde(default)]
    contributes: Contributes,
}

#[derive(Default, Deserialize)]
struct Contributes {
    #[serde(default)]
    snippets: Vec<Contribution>,
}

#[derive(Deserialize)]
struct Contribution {
    #[serde(default)]
    language: Option<String>,
    path: String,
}

#[derive(Deserialize)]
struct Raw {
    prefix: Lines,
    body: Lines,
    #[serde(default)]
    description: Option<Lines>,
    #[serde(default)]
    scope: Option<String>,
}

/// One string, or several.
#[derive(Deserialize)]
#[serde(untagged)]
enum Lines {
    One(String),
    Many(Vec<String>),
}

impl Lines {
    fn all(self) -> Vec<String> {
        match self {
            Lines::One(s) => vec![s],
            Lines::Many(all) => all,
        }
    }
}

/// Every snippet of the extension in `dir`. What cannot be read is left out, and logged.
pub(super) fn read(dir: &Path) -> Vec<Snippet> {
    let manifest: Manifest = match json(&dir.join("package.json")) {
        Ok(m) => m,
        Err(e) => {
            tracing::warn!("[extensions] {}: {e}", dir.display());
            return Vec::new();
        }
    };
    // One file is often named once for each of its languages.
    let mut files: Vec<(String, Option<Vec<String>>)> = Vec::new();
    for c in manifest.contributes.snippets {
        match (
            files.iter_mut().find(|(path, _)| *path == c.path),
            c.language,
        ) {
            (Some((_, Some(languages))), Some(language)) => languages.push(language),
            (Some((_, languages)), None) => *languages = None,
            (Some((_, None)), Some(_)) => {}
            (None, language) => files.push((c.path, language.map(|l| vec![l]))),
        }
    }
    files
        .into_iter()
        .flat_map(|(path, languages)| match file(dir, &path, languages) {
            Ok(snippets) => snippets,
            Err(e) => {
                tracing::warn!("[extensions] {} {path}: {e}", dir.display());
                Vec::new()
            }
        })
        .collect()
}

fn file(dir: &Path, path: &str, languages: Option<Vec<String>>) -> Result<Vec<Snippet>, String> {
    let inside = |c: Component| matches!(c, Component::Normal(_) | Component::CurDir);
    if !Path::new(path).components().all(inside) {
        return Err("outside the extension".into());
    }
    let mut snippets = Vec::new();
    collect(
        json(&dir.join(path))?,
        &mut |name, value| match serde_json::from_value::<Raw>(value) {
            Ok(raw) => snippets.push(Snippet {
                prefixes: raw.prefix.all(),
                body: raw.body.all().join("\n"),
                description: raw.description.map_or(name, |d| d.all().join("\n")),
                languages: languages.clone().or_else(|| scope(raw.scope.as_deref())),
            }),
            Err(e) => tracing::warn!("[extensions] {} {path}, {name}: {e}", dir.display()),
        },
    );
    for s in &mut snippets {
        s.prefixes.retain(|p| !p.is_empty());
    }
    snippets.retain(|s| !s.prefixes.is_empty());
    Ok(snippets)
}

/// Gives `each` every snippet of a file, by name. Some files keep them in groups, for Atom's scopes; what has a body is a
/// snippet, as in VS Code.
fn collect(entries: serde_json::Map<String, Value>, each: &mut impl FnMut(String, Value)) {
    for (name, value) in entries {
        match value {
            Value::Object(group) if !group.contains_key("body") => collect(group, each),
            Value::Object(_) => each(name, value),
            _ => {}
        }
    }
}

/// `typescript,typescriptreact` as its languages; null when it names none.
fn scope(scope: Option<&str>) -> Option<Vec<String>> {
    let all: Vec<String> = scope?
        .split(',')
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    (!all.is_empty()).then_some(all)
}

/// The file at `path`, which may have comments and trailing commas.
fn json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, String> {
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    jsonc_parser::parse_to_serde_value(text.trim_start_matches('\u{feff}'), &Default::default())
        .map_err(|e| e.to_string())
}

//! A server an agent starts with `npx` or `uvx`, as a local connector: which
//! package at which version, which of its arguments are folders the person
//! will approve, and which environment settings are keys. Nothing here
//! prints a value from the agent's file; a value goes into a [`LocalPlan`],
//! which goes straight to the keychain.

use std::path::Path;

use serde_json::Value;

use super::{has_env_ref, looks_secret, Secret};
use crate::connectors::definition::{
    check_env_name, exact_pep440, exact_semver, npm_name, pypi_name, EnvVar,
};
use crate::connectors::local::PackageKind;

/// The longest a folder's name is, as a slot's name may be.
const MAX_SLOT: usize = 40;

/// What importing a local server creates.
#[derive(Clone, Debug)]
pub struct LocalPlan {
    pub kind: PackageKind,
    pub name: String,
    /// `None` when the file doesn't pin one: the latest is looked up and shown.
    pub version: Option<String>,
    pub bin: Option<String>,
    /// Literal strings and `{folder:<name>}`.
    pub args: Vec<String>,
    /// Plain settings: only a folder's path, as `{folder:<name>}`.
    pub env: Vec<EnvVar>,
    pub folders: Vec<PlannedFolder>,
    pub keys: Vec<PlannedKey>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlannedFolder {
    pub name: String,
    /// As the agent's file has it, for the person to approve or change.
    pub path: String,
    pub write: bool,
}

#[derive(Clone, Debug)]
pub struct PlannedKey {
    pub name: String,
    /// The file's own value; `None` when it is read from the environment (or
    /// empty), so the person types it in.
    pub value: Option<Secret>,
}

/// What a client sees of a [`LocalPlan`]: no value.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalCandidate {
    /// `npm` or `pypi`.
    pub kind: &'static str,
    pub name: String,
    pub version: Option<String>,
    pub args: Vec<String>,
    pub folders: Vec<PlannedFolder>,
    /// `(variable, the file has a value for it)`.
    pub keys: Vec<(String, bool)>,
}

impl LocalPlan {
    pub fn candidate(&self) -> LocalCandidate {
        LocalCandidate {
            kind: kind_name(self.kind),
            name: self.name.clone(),
            version: self.version.clone(),
            args: self.args.clone(),
            folders: self.folders.clone(),
            keys: self
                .keys
                .iter()
                .map(|k| (k.name.clone(), k.value.is_some()))
                .collect(),
        }
    }
}

pub fn kind_name(kind: PackageKind) -> &'static str {
    match kind {
        PackageKind::Npm => "npm",
        PackageKind::Pypi => "pypi",
    }
}

/// Reads an entry that isn't a remote address. `Err` is why Zwiim can't run it.
pub fn plan(spec: &Value) -> Result<LocalPlan, String> {
    let (command, args) = command_line(spec)?;
    let program = Path::new(&command)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    let (kind, package, bin, args) = match program {
        "npx" => {
            let (package, args) = npx(&args)?;
            (PackageKind::Npm, package, None, args)
        }
        "uvx" => {
            let (package, bin, args) = uvx(&args)?;
            (PackageKind::Pypi, package, bin, args)
        }
        _ => {
            return Err("Zwiim runs npm packages (npx) and PyPI packages (uvx). \
                        This runs something else"
                .into())
        }
    };
    let (name, version) = split_version(kind, &package)?;

    if key_in_arguments(&args) {
        return Err(
            "A key is written in its arguments. Zwiim keeps keys in the keychain, \
                    so pass it as an environment variable instead"
                .into(),
        );
    }
    let mut folders = Vec::new();
    let mut mapped = Vec::new();
    for arg in args {
        if has_env_ref(&arg) {
            return Err("One of its arguments comes from an environment variable".into());
        }
        mapped.push(map_paths(&arg, &mut folders));
    }

    let mut env = Vec::new();
    let mut keys = Vec::new();
    if let Some(settings) = spec.get("env").and_then(Value::as_object) {
        for (name, value) in settings {
            if check_env_name(name, &[]).is_err() {
                return Err(
                    "It sets an environment variable Zwiim sets itself or can't pass on".into(),
                );
            }
            let Some(value) = value.as_str() else {
                return Err("One of its environment settings isn't text".into());
            };
            if value.starts_with(['/', '~']) && !has_env_ref(value) {
                env.push(EnvVar {
                    name: name.clone(),
                    value: map_paths(value, &mut folders),
                });
            } else {
                // Whatever the file holds may be a key: kept in the keychain.
                let value = (!value.trim().is_empty() && !has_env_ref(value))
                    .then(|| Secret(value.to_string()));
                keys.push(PlannedKey {
                    name: name.clone(),
                    value,
                });
            }
        }
    }
    Ok(LocalPlan {
        kind,
        name,
        version,
        bin,
        args: mapped,
        env,
        folders,
        keys,
    })
}

/// An argument that is a key: the value of a flag named like one
/// (`--api-key=…`, `--token …`).
fn key_in_arguments(args: &[String]) -> bool {
    args.iter()
        .enumerate()
        .any(|(i, arg)| match arg.split_once('=') {
            Some((flag, value)) if flag.starts_with('-') => !value.is_empty() && looks_secret(flag),
            _ => {
                i > 0
                    && !arg.starts_with('-')
                    && args[i - 1].starts_with('-')
                    && !args[i - 1].contains('=')
                    && looks_secret(&args[i - 1])
            }
        })
}

/// What distinguishes this server from another in the agents' files, for
/// grouping and the scan's key. It is only ever hashed.
pub fn identity(spec: &Value) -> String {
    let text = |key: &str| spec.get(key).and_then(Value::as_str).unwrap_or_default();
    match plan(spec) {
        Ok(plan) => {
            let env: Vec<String> = spec
                .get("env")
                .and_then(Value::as_object)
                .map(|o| {
                    o.iter()
                        .map(|(k, v)| format!("{k}={}", v.as_str().unwrap_or_default()))
                        .collect()
                })
                .unwrap_or_default();
            format!(
                "stdio:{}:{}:{}:{}",
                kind_name(plan.kind),
                plan.name,
                plan.args.join(" "),
                env.join(",")
            )
        }
        Err(_) => format!("stdio:{}", text("command")),
    }
}

/// The command and its arguments, whether the file wrote them as a string and
/// a list or as one list.
fn command_line(spec: &Value) -> Result<(String, Vec<String>), String> {
    let text = |v: &Value| v.as_str().map(str::to_string);
    let mut args: Vec<String> = Vec::new();
    let command = match spec.get("command") {
        Some(Value::String(command)) => command.trim().to_string(),
        Some(Value::Array(list)) => {
            let mut words = list.iter().map(text);
            let first = words.next().flatten().unwrap_or_default();
            for word in words {
                args.push(word.ok_or("Its command has a part that isn't text")?);
            }
            first
        }
        _ => String::new(),
    };
    if command.is_empty() {
        return Err("It names no program".into());
    }
    if let Some(list) = spec.get("args") {
        let list = list.as_array().ok_or("Its arguments aren't a list")?;
        for arg in list {
            args.push(text(arg).ok_or("One of its arguments isn't text")?);
        }
    }
    Ok((command, args))
}

fn npx(args: &[String]) -> Result<(String, Vec<String>), String> {
    let mut at = 0;
    while let Some(flag) = args.get(at).filter(|a| a.starts_with('-')) {
        if !matches!(flag.as_str(), "-y" | "--yes" | "-q" | "--quiet") {
            return Err("It uses an npx option Zwiim doesn't support".into());
        }
        at += 1;
    }
    let package = args.get(at).ok_or("It names no package")?;
    Ok((package.clone(), args[at + 1..].to_vec()))
}

/// `(package spec, the command to run when it isn't the package's own, the
/// arguments for it)`.
fn uvx(args: &[String]) -> Result<(String, Option<String>, Vec<String>), String> {
    let mut at = 0;
    let mut from = None;
    while let Some(flag) = args.get(at).filter(|a| a.starts_with('-')) {
        if flag == "--from" {
            from = Some(args.get(at + 1).ok_or("It names no package")?.clone());
            at += 2;
        } else if let Some(spec) = flag.strip_prefix("--from=") {
            from = Some(spec.to_string());
            at += 1;
        } else {
            return Err("It uses a uvx option Zwiim doesn't support".into());
        }
    }
    let first = args.get(at).ok_or("It names no program")?.clone();
    let rest = args[at + 1..].to_vec();
    Ok(match from {
        Some(package) => (package, Some(first), rest),
        None => (first, None, rest),
    })
}

/// A package spec as its name and the exact version it pins, if any.
fn split_version(kind: PackageKind, spec: &str) -> Result<(String, Option<String>), String> {
    let unsupported = || {
        "It names a package by an address, a path or a version range, not by name and \
         one exact version"
            .to_string()
    };
    let (name, version) = match kind {
        PackageKind::Npm => {
            // A scope's own `@` isn't a version's.
            let from = usize::from(spec.starts_with('@'));
            match spec[from..].find('@') {
                Some(i) => (&spec[..from + i], Some(&spec[from + i + 1..])),
                None => (spec, None),
            }
        }
        PackageKind::Pypi => match spec.split_once("==").or_else(|| spec.split_once('@')) {
            Some((name, version)) => (name, Some(version)),
            None => (spec, None),
        },
    };
    let name_ok = match kind {
        PackageKind::Npm => npm_name(name),
        PackageKind::Pypi => pypi_name(name),
    };
    if !name_ok {
        return Err(unsupported());
    }
    let version = match version {
        None | Some("latest" | "") => None,
        Some(version) => {
            let exact = match kind {
                PackageKind::Npm => exact_semver(version),
                PackageKind::Pypi => exact_pep440(version),
            };
            if !exact {
                return Err(unsupported());
            }
            Some(version.to_string())
        }
    };
    Ok((name.to_string(), version))
}

/// `value` with a path (the whole value, or after `--flag=`) as a folder's
/// placeholder. A path to a file is its folder and the file's name.
fn map_paths(value: &str, folders: &mut Vec<PlannedFolder>) -> String {
    let (flag, path) = match value.split_once('=') {
        Some((flag, rest)) if flag.starts_with('-') => (format!("{flag}="), rest),
        _ => (String::new(), value),
    };
    if !path.starts_with(['/', '~']) {
        return value.to_string();
    }
    let (folder, file) = match as_file(path) {
        Some((parent, file)) => (parent, Some(file)),
        None => (path.trim_end_matches('/').to_string(), None),
    };
    let name = match folders.iter().find(|f| f.path == folder) {
        Some(known) => known.name.clone(),
        None => {
            let name = unique_name(&folder, folders);
            folders.push(PlannedFolder {
                name: name.clone(),
                path: folder,
                // What the server may do isn't in the file. It starts as
                // read-only; the person turns writing on when approving.
                write: false,
            });
            name
        }
    };
    match file {
        Some(file) => format!("{flag}{{folder:{name}}}/{file}"),
        None => format!("{flag}{{folder:{name}}}"),
    }
}

/// `(folder, file name)` when `path` is a file that exists.
fn as_file(path: &str) -> Option<(String, String)> {
    let expanded = match path.strip_prefix('~') {
        Some(rest) => dirs::home_dir()?.join(rest.trim_start_matches('/')),
        None => path.into(),
    };
    if !expanded.is_file() {
        return None;
    }
    let file = path.rsplit('/').next()?.to_string();
    let parent = path[..path.len() - file.len()].trim_end_matches('/');
    Some((
        if parent.is_empty() {
            "/".into()
        } else {
            parent.to_string()
        },
        file,
    ))
}

/// A slot's name from the last part of `path`, not one `folders` has.
fn unique_name(path: &str, folders: &[PlannedFolder]) -> String {
    let last = path.rsplit('/').find(|p| !p.is_empty()).unwrap_or("folder");
    let mut base: String = last
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(MAX_SLOT - 3)
        .collect();
    if base.is_empty() || base.chars().all(|c| c == '_') {
        base = "folder".into();
    }
    let mut name = base.clone();
    let mut n = 2;
    while folders.iter().any(|f| f.name == name) {
        name = format!("{base}_{n}");
        n += 1;
    }
    name
}

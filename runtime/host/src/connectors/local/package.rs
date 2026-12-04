//! The package a local connector runs (stdio design §6.3): what a name and
//! version resolve to, and the pinned install of it.
//!
//! Resolving asks the npm registry or PyPI for the exact version's hashes,
//! which become the connector's pin. Installing runs npm or uv inside the
//! sandbox, through the egress proxy with rules for the registries only, with
//! scripts and source builds off, so no package code runs. Afterwards the
//! installed files are checked against the pin, and the package manager's lock
//! of the whole tree is handed back to be saved: a reinstall from that lock
//! gives the same tree or fails.

use std::sync::Arc;

use http::header::HeaderMap;
use serde_json::Value;
use url::Url;

use crate::connectors::definition::{exact_pep440, exact_semver, npm_name, pypi_name, Package};
use crate::connectors::egress::{
    EgressError, EgressGuard, EgressHttpClient, EndpointRule, NetworkClass, Resolver,
};

const NPM_REGISTRY: &str = "https://registry.npmjs.org";
const PYPI: &str = "https://pypi.org";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PackageKind {
    Npm,
    Pypi,
}

/// What a name and version resolve to.
#[derive(Clone, Debug, PartialEq)]
pub struct Resolved {
    /// The pin: exact version and hashes.
    pub package: Package,
    /// The commands the package offers, to pick from.
    pub bins: Vec<String>,
    pub description: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum PackageError {
    #[error("{0:?} isn't a package name")]
    BadName(String),
    #[error("{0:?} isn't an exact version")]
    BadVersion(String),
    #[error("the registry has no such package or version")]
    NotFound,
    #[error("the registry answered {0}")]
    Status(u16),
    #[error("the registry's answer isn't what was asked for: {0}")]
    Unexpected(String),
    #[error("this version has no published integrity hash")]
    NoIntegrity,
    #[error("this package needs building from source, which Zwiim doesn't allow")]
    NoWheel,
    /// The package has several commands and no name picks one.
    #[error("the package has several commands: {}", .0.join(", "))]
    PickBin(Vec<String>),
    #[error("the package has no command to run")]
    NoBin,
    #[error("the package has no command {0:?}")]
    UnknownBin(String),
    #[error(transparent)]
    Egress(#[from] EgressError),
}

/// Where the registries are asked. Only these two origins.
pub fn registry_rules() -> Vec<EndpointRule> {
    [NPM_REGISTRY, PYPI]
        .iter()
        .map(|origin| {
            EndpointRule::new(origin, false, NetworkClass::Public).expect("a fixed, valid origin")
        })
        .collect()
}

/// The client `resolve` is called with.
pub fn registry_client(resolver: Arc<dyn Resolver>) -> Result<EgressHttpClient, EgressError> {
    EgressHttpClient::new(Arc::new(EgressGuard::new(registry_rules(), resolver)))
}

fn check_name(kind: PackageKind, name: &str) -> Result<(), PackageError> {
    let ok = match kind {
        PackageKind::Npm => npm_name(name),
        PackageKind::Pypi => pypi_name(name),
    };
    ok.then_some(())
        .ok_or_else(|| PackageError::BadName(name.to_string()))
}

fn check_version(kind: PackageKind, version: &str) -> Result<(), PackageError> {
    let ok = match kind {
        PackageKind::Npm => exact_semver(version),
        PackageKind::Pypi => exact_pep440(version),
    };
    ok.then_some(())
        .ok_or_else(|| PackageError::BadVersion(version.to_string()))
}

/// Looks the package up. `version` is the exact version, or the latest when
/// `None`. The answer is only as trustworthy as the registry on its first
/// look: the pin it gives is what every install is checked against.
pub async fn resolve(
    http: &EgressHttpClient,
    kind: PackageKind,
    name: &str,
    version: Option<&str>,
) -> Result<Resolved, PackageError> {
    check_name(kind, name)?;
    if let Some(version) = version {
        check_version(kind, version)?;
    }
    let url = match kind {
        PackageKind::Npm => npm_url(name, version),
        PackageKind::Pypi => pypi_url(name, version),
    };
    let response = http.get(url, HeaderMap::new()).await?;
    match response.status().as_u16() {
        200 => {}
        404 => return Err(PackageError::NotFound),
        other => return Err(PackageError::Status(other)),
    }
    let body = response.bytes().await?;
    let doc: Value = serde_json::from_slice(&body)
        .map_err(|_| PackageError::Unexpected("not JSON".to_string()))?;
    match kind {
        PackageKind::Npm => parse_npm(&doc, name, version),
        PackageKind::Pypi => parse_pypi(&doc, name, version),
    }
}

/// One version's manifest, which holds its `dist.integrity` and `bin` without
/// the registry's whole history of the package.
fn npm_url(name: &str, version: Option<&str>) -> Url {
    // A scoped name's slash is encoded, as the registry expects.
    let name = name.replace('/', "%2f");
    Url::parse(&format!(
        "{NPM_REGISTRY}/{name}/{}",
        version.unwrap_or("latest")
    ))
    .expect("a checked name makes a URL")
}

fn pypi_url(name: &str, version: Option<&str>) -> Url {
    let url = match version {
        Some(version) => format!("{PYPI}/pypi/{name}/{version}/json"),
        None => format!("{PYPI}/pypi/{name}/json"),
    };
    Url::parse(&url).expect("a checked name makes a URL")
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

/// `@scope/name` is run as `name`.
pub(crate) fn unscoped(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name)
}

fn parse_npm(doc: &Value, name: &str, want: Option<&str>) -> Result<Resolved, PackageError> {
    if text(doc, "name") != Some(name) {
        return Err(PackageError::Unexpected("another package".to_string()));
    }
    let version = text(doc, "version")
        .filter(|got| want.is_none_or(|want| want == *got))
        .ok_or_else(|| PackageError::Unexpected("another version".to_string()))?;
    check_version(PackageKind::Npm, version)?;
    let integrity = doc
        .pointer("/dist/integrity")
        .and_then(Value::as_str)
        .filter(|integrity| integrity.starts_with("sha512-"))
        .ok_or(PackageError::NoIntegrity)?;
    let mut bins = npm_bins(doc, name);
    bins.sort();
    Ok(Resolved {
        package: Package::Npm {
            name: name.to_string(),
            version: version.to_string(),
            integrity: integrity.to_string(),
        },
        bins,
        description: text(doc, "description")
            .filter(|d| !d.is_empty())
            .map(str::to_string),
    })
}

/// A `bin` that is a string is the one command, named like the package.
pub(crate) fn npm_bins(manifest: &Value, name: &str) -> Vec<String> {
    match manifest.get("bin") {
        Some(Value::String(_)) => vec![unscoped(name).to_string()],
        Some(Value::Object(map)) => map.keys().cloned().collect(),
        _ => Vec::new(),
    }
}

fn parse_pypi(doc: &Value, name: &str, want: Option<&str>) -> Result<Resolved, PackageError> {
    let info = doc
        .get("info")
        .ok_or_else(|| PackageError::Unexpected("no info".to_string()))?;
    let got_name = text(info, "name").filter(|got| same_distribution(got, name));
    let got_name =
        got_name.ok_or_else(|| PackageError::Unexpected("another package".to_string()))?;
    let version = text(info, "version")
        .filter(|got| want.is_none_or(|want| want == *got))
        .ok_or_else(|| PackageError::Unexpected("another version".to_string()))?;
    check_version(PackageKind::Pypi, version)?;
    let mut sha256: Vec<String> = doc
        .get("urls")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|file| text(file, "packagetype") == Some("bdist_wheel"))
        .filter_map(|file| file.pointer("/digests/sha256")?.as_str())
        .map(str::to_ascii_lowercase)
        .collect();
    sha256.sort();
    sha256.dedup();
    if sha256.is_empty() {
        return Err(PackageError::NoWheel);
    }
    Ok(Resolved {
        package: Package::Pypi {
            name: got_name.to_string(),
            version: version.to_string(),
            sha256,
        },
        // The registry doesn't list a release's commands; the installed
        // package does. By default a package's command is named like it.
        bins: vec![got_name.to_string()],
        description: text(info, "summary")
            .filter(|d| !d.is_empty())
            .map(str::to_string),
    })
}

/// PEP 503: names are equal when they are equal in lower case with every run
/// of `-`, `_` and `.` taken as one `-`.
pub(crate) fn same_distribution(a: &str, b: &str) -> bool {
    normalized(a) == normalized(b)
}

pub(crate) fn normalized(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for c in name.chars() {
        if matches!(c, '-' | '_' | '.') {
            if !out.ends_with('-') {
                out.push('-');
            }
        } else {
            out.push(c.to_ascii_lowercase());
        }
    }
    out
}

/// The command to run: `given` if the package has it, else its only one, else
/// the one named like the package.
pub(crate) fn choose_bin(
    name: &str,
    bins: &[String],
    given: Option<&str>,
) -> Result<String, PackageError> {
    if let Some(given) = given {
        return bins
            .iter()
            .find(|bin| *bin == given)
            .cloned()
            .ok_or_else(|| PackageError::UnknownBin(given.to_string()));
    }
    match bins {
        [] => Err(PackageError::NoBin),
        [only] => Ok(only.clone()),
        many => many
            .iter()
            .find(|bin| *bin == unscoped(name) || same_distribution(bin, name))
            .cloned()
            .ok_or_else(|| PackageError::PickBin(many.to_vec())),
    }
}

#[cfg(test)]
mod tests;

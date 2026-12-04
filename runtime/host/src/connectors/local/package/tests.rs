//! Resolving against fixture JSON in the shape the registries answer with.
//! Nothing here touches the internet.

use serde_json::json;

use super::*;

fn npm_doc() -> Value {
    json!({
        "name": "@acme/files-mcp",
        "version": "1.4.2",
        "description": "Files for agents",
        "bin": { "files-mcp": "dist/cli.js", "files-mcp-admin": "dist/admin.js" },
        "dist": {
            "integrity": "sha512-AAAA",
            "shasum": "da39a3ee5e6b4b0d3255bfef95601890afd80709",
            "tarball": "https://registry.npmjs.org/@acme/files-mcp/-/files-mcp-1.4.2.tgz"
        }
    })
}

fn pypi_doc() -> Value {
    json!({
        "info": { "name": "mcp-server-fetch", "version": "2025.1.0", "summary": "Fetches pages" },
        "urls": [
            { "packagetype": "sdist", "digests": { "sha256": "aa" } },
            { "packagetype": "bdist_wheel", "digests": { "sha256": "BB11" } },
            { "packagetype": "bdist_wheel", "digests": { "sha256": "cc22" } },
            { "packagetype": "bdist_wheel", "digests": { "sha256": "cc22" } }
        ]
    })
}

#[test]
fn npm_resolve_latest() {
    let url = npm_url("@acme/files-mcp", None);
    assert_eq!(
        url.as_str(),
        "https://registry.npmjs.org/@acme%2ffiles-mcp/latest"
    );
    let resolved = parse_npm(&npm_doc(), "@acme/files-mcp", None).unwrap();
    assert_eq!(
        resolved.package,
        Package::Npm {
            name: "@acme/files-mcp".into(),
            version: "1.4.2".into(),
            integrity: "sha512-AAAA".into(),
        }
    );
    assert_eq!(resolved.description.as_deref(), Some("Files for agents"));
    assert_eq!(
        npm_url("plain", Some("1.0.0")).as_str(),
        "https://registry.npmjs.org/plain/1.0.0"
    );
}

#[test]
fn npm_resolve_picks_integrity_and_bins() {
    let resolved = parse_npm(&npm_doc(), "@acme/files-mcp", Some("1.4.2")).unwrap();
    assert_eq!(resolved.bins, ["files-mcp", "files-mcp-admin"]);

    // A string `bin` is one command named like the package, unscoped.
    let mut doc = npm_doc();
    doc["bin"] = json!("dist/cli.js");
    let resolved = parse_npm(&doc, "@acme/files-mcp", None).unwrap();
    assert_eq!(resolved.bins, ["files-mcp"]);

    // An old version with only a sha1 can't be pinned.
    let mut doc = npm_doc();
    doc["dist"] = json!({ "shasum": "da39a3ee5e6b4b0d3255bfef95601890afd80709" });
    assert!(matches!(
        parse_npm(&doc, "@acme/files-mcp", None),
        Err(PackageError::NoIntegrity)
    ));
}

#[test]
fn npm_resolve_refuses_another_package_or_version() {
    assert!(matches!(
        parse_npm(&npm_doc(), "other", None),
        Err(PackageError::Unexpected(_))
    ));
    assert!(matches!(
        parse_npm(&npm_doc(), "@acme/files-mcp", Some("1.4.1")),
        Err(PackageError::Unexpected(_))
    ));
}

#[test]
fn pypi_resolve_wheels_only() {
    assert_eq!(
        pypi_url("mcp-server-fetch", None).as_str(),
        "https://pypi.org/pypi/mcp-server-fetch/json"
    );
    assert_eq!(
        pypi_url("mcp-server-fetch", Some("2025.1.0")).as_str(),
        "https://pypi.org/pypi/mcp-server-fetch/2025.1.0/json"
    );
    // Typed with underscores, answered with the name PyPI uses.
    let resolved = parse_pypi(&pypi_doc(), "MCP_Server_Fetch", Some("2025.1.0")).unwrap();
    assert_eq!(
        resolved.package,
        Package::Pypi {
            name: "mcp-server-fetch".into(),
            version: "2025.1.0".into(),
            sha256: vec!["bb11".into(), "cc22".into()],
        }
    );
    assert_eq!(resolved.bins, ["mcp-server-fetch"]);
    assert_eq!(resolved.description.as_deref(), Some("Fetches pages"));
}

#[test]
fn pypi_without_wheel_is_no_wheel() {
    let mut doc = pypi_doc();
    doc["urls"] = json!([{ "packagetype": "sdist", "digests": { "sha256": "aa" } }]);
    assert!(matches!(
        parse_pypi(&doc, "mcp-server-fetch", None),
        Err(PackageError::NoWheel)
    ));
}

#[test]
fn names_and_versions_are_checked_before_a_request() {
    assert!(matches!(
        check_name(PackageKind::Npm, "../etc"),
        Err(PackageError::BadName(_))
    ));
    assert!(matches!(
        check_name(PackageKind::Pypi, "--index-url"),
        Err(PackageError::BadName(_))
    ));
    assert!(matches!(
        check_version(PackageKind::Npm, "^1.0.0"),
        Err(PackageError::BadVersion(_))
    ));
    assert!(matches!(
        check_version(PackageKind::Pypi, "latest"),
        Err(PackageError::BadVersion(_))
    ));
    assert!(check_version(PackageKind::Npm, "1.2.3-beta.1").is_ok());
    assert!(check_version(PackageKind::Pypi, "2025.1.0").is_ok());
}

#[test]
fn bin_choice_ambiguous() {
    let bins = |names: &[&str]| names.iter().map(|n| n.to_string()).collect::<Vec<_>>();
    // One command: that one.
    assert_eq!(choose_bin("x", &bins(&["serve"]), None).unwrap(), "serve");
    // Several: the one named like the package, scope dropped.
    assert_eq!(
        choose_bin(
            "@acme/files-mcp",
            &bins(&["files-mcp-admin", "files-mcp"]),
            None
        )
        .unwrap(),
        "files-mcp"
    );
    // Several, none named like it: the caller picks.
    match choose_bin("x", &bins(&["a", "b"]), None) {
        Err(PackageError::PickBin(names)) => assert_eq!(names, ["a", "b"]),
        other => panic!("{other:?}"),
    }
    // A given command must exist.
    assert_eq!(choose_bin("x", &bins(&["a", "b"]), Some("b")).unwrap(), "b");
    assert!(matches!(
        choose_bin("x", &bins(&["a"]), Some("z")),
        Err(PackageError::UnknownBin(_))
    ));
    assert!(matches!(
        choose_bin("x", &[], None),
        Err(PackageError::NoBin)
    ));
}

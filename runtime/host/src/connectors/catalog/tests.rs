use std::collections::HashSet;

use chrono::Utc;

use super::{entries, entry, CatalogAuth, CatalogEntry};
use crate::connectors::definition::{Auth, Package, Runtime, SourceKind, StateScope, Trust};

#[test]
fn every_entry_makes_a_definition_that_passes_validation() {
    assert_eq!(entries().len(), 22);
    for entry in entries() {
        let definition = entry
            .definition(Utc::now())
            .unwrap_or_else(|e| panic!("{}: {}", entry.id, e.code()));
        definition
            .validate()
            .unwrap_or_else(|e| panic!("{}: {}", entry.id, e.code()));
    }
}

#[test]
fn entries_have_their_own_lowercase_ids_and_plain_text() {
    let mut seen = HashSet::new();
    for entry in entries() {
        assert!(seen.insert(&entry.id), "{} is listed twice", entry.id);
        assert!(
            entry
                .id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_'),
            "{}",
            entry.id
        );
        assert!(!entry.name.trim().is_empty(), "{}", entry.id);
        assert!(
            entry.description.ends_with('.') && !entry.description.contains('\n'),
            "{}",
            entry.id
        );
        assert!(
            entry.url.starts_with("https://") || (entry.local.is_some() && entry.url.is_empty()),
            "{}",
            entry.id
        );
    }
}

#[test]
fn a_definition_is_built_wholly_from_the_entry() {
    let linear = entry("linear").unwrap().definition(Utc::now()).unwrap();
    assert_eq!(linear.trust, Trust::CatalogVerified);
    assert_eq!(linear.source.kind, SourceKind::Catalog);
    assert_eq!(linear.source.reference.as_deref(), Some("linear"));
    assert!(linear.id.starts_with("linear_"));
    assert!(
        matches!(&linear.runtime, Runtime::McpHttp { url, .. } if url == "https://mcp.linear.app/mcp")
    );
    assert!(matches!(linear.auth, Auth::Oauth { .. }));
    assert_eq!(
        linear.security.endpoints[0].origin,
        "https://mcp.linear.app"
    );
    assert!(linear.security.endpoints[0].credentials);
}

#[test]
fn each_definition_gets_an_id_of_its_own() {
    let entry = entry("notion").unwrap();
    let (a, b) = (
        entry.definition(Utc::now()).unwrap(),
        entry.definition(Utc::now()).unwrap(),
    );
    assert_ne!(a.id, b.id);
}

#[test]
fn github_takes_a_bearer_token_and_open_services_take_none() {
    let github = entry("github").unwrap();
    let CatalogAuth::Key { hint_url, .. } = &github.auth else {
        panic!("GitHub is a key entry");
    };
    assert_eq!(
        hint_url.as_deref(),
        Some("https://github.com/settings/personal-access-tokens")
    );
    let Auth::Static { fields } = github.definition(Utc::now()).unwrap().auth else {
        panic!("static auth");
    };
    assert_eq!(
        (
            fields[0].header.as_deref().unwrap(),
            fields[0].format.as_deref().unwrap()
        ),
        ("Authorization", "Bearer {}")
    );

    let exa = entry("exa").unwrap().definition(Utc::now()).unwrap();
    assert_eq!(exa.auth, Auth::None);
    assert!(!exa.security.endpoints[0].credentials);
}

#[test]
fn an_unknown_id_is_no_entry() {
    assert!(entry("nope").is_none());
}

#[test]
fn an_entry_with_a_bad_url_is_refused() {
    let broken = CatalogEntry {
        url: "http://mcp.example.com/mcp".into(),
        ..entry("exa").unwrap().clone()
    };
    assert!(broken.definition(Utc::now()).is_err());
}

#[test]
fn catalog_stdio_entries_validate() {
    let local: Vec<_> = entries().iter().filter(|e| e.local.is_some()).collect();
    let ids: Vec<_> = local.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(ids, ["filesystem", "fetch", "memory"]);
    for entry in local {
        let definition = entry.definition(Utc::now()).unwrap();
        assert_eq!(definition.trust, Trust::CatalogVerified, "{}", entry.id);
        assert_eq!(definition.source.kind, SourceKind::Catalog);
        assert_eq!(definition.auth, Auth::None);
        // No network until the person allows a host.
        assert!(definition.security.endpoints.is_empty(), "{}", entry.id);
        let Runtime::McpStdio(stdio) = &definition.runtime else {
            panic!("{} runs a package", entry.id);
        };
        assert_eq!(stdio.state_scope, StateScope::Session);
        // Every pin is exact and hashed: the definition's own validation says so.
        definition.validate().unwrap();
    }
}

#[test]
fn filesystem_asks_for_one_writable_folder_and_fetch_is_pypi() {
    let filesystem = entry("filesystem").unwrap().definition(Utc::now()).unwrap();
    let Runtime::McpStdio(stdio) = &filesystem.runtime else {
        panic!("a package");
    };
    assert!(
        matches!(&stdio.package, Package::Npm { name, .. } if name == "@modelcontextprotocol/server-filesystem")
    );
    assert_eq!(stdio.args, ["{folder:files}"]);
    assert_eq!(filesystem.security.filesystem.len(), 1);
    assert!(filesystem.security.filesystem[0].write);

    let fetch = entry("fetch").unwrap().definition(Utc::now()).unwrap();
    let Runtime::McpStdio(stdio) = &fetch.runtime else {
        panic!("a package");
    };
    assert!(matches!(&stdio.package, Package::Pypi { name, .. } if name == "mcp-server-fetch"));
    assert!(fetch.security.filesystem.is_empty());

    let memory = entry("memory").unwrap().definition(Utc::now()).unwrap();
    let Runtime::McpStdio(stdio) = &memory.runtime else {
        panic!("a package");
    };
    assert_eq!(stdio.env[0].name, "MEMORY_FILE_PATH");
    assert_eq!(stdio.env[0].value, "{folder:memory}/memory.json");
}

#[test]
fn a_local_entry_with_an_address_or_a_key_is_refused() {
    let with_url = CatalogEntry {
        url: "https://example.com/mcp".into(),
        ..entry("fetch").unwrap().clone()
    };
    assert!(with_url.definition(Utc::now()).is_err());
    let with_key = CatalogEntry {
        auth: CatalogAuth::Oauth,
        ..entry("fetch").unwrap().clone()
    };
    assert!(with_key.definition(Utc::now()).is_err());
}

/// Asks the real registries what each local entry's pin resolves to, as the
/// Host's own resolver reads them. Run by hand after changing a pin:
/// `cargo test -p zwiim-host --lib catalog_local_pins -- --ignored`
/// (`scripts/connectors/catalog-check.mjs` checks the same in CI).
#[tokio::test]
#[ignore = "asks npm and PyPI"]
async fn catalog_local_pins_are_what_the_registries_resolve_to() {
    use crate::connectors::egress::SystemResolver;
    use crate::connectors::local::package::{registry_client, resolve, PackageKind};
    let http = registry_client(std::sync::Arc::new(SystemResolver)).unwrap();
    for entry in entries().iter().filter(|e| e.local.is_some()) {
        let pin = &entry.local.as_ref().unwrap().package;
        let (kind, name, version) = match pin {
            Package::Npm { name, version, .. } => (PackageKind::Npm, name, version),
            Package::Pypi { name, version, .. } => (PackageKind::Pypi, name, version),
        };
        let resolved = resolve(&http, kind, name, Some(version)).await.unwrap();
        assert_eq!(&resolved.package, pin, "{}", entry.id);
    }
}

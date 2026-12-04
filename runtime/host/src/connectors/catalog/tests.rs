use std::collections::HashSet;

use chrono::Utc;

use super::{entries, entry, CatalogAuth, CatalogEntry};
use crate::connectors::definition::{Auth, Runtime, SourceKind, Trust};

#[test]
fn every_entry_makes_a_definition_that_passes_validation() {
    assert_eq!(entries().len(), 19);
    for entry in entries() {
        let definition = entry
            .definition(Utc::now())
            .unwrap_or_else(|e| panic!("{}: {e}", entry.id));
        definition
            .validate()
            .unwrap_or_else(|e| panic!("{}: {e}", entry.id));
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
        assert!(entry.url.starts_with("https://"), "{}", entry.id);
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

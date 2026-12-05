use std::collections::HashMap;

use super::{
    credential, delete_secrets, env_secrets, redact, save_secrets, CredentialError, MemorySecrets,
};
use crate::connectors::definition::{Auth, Placement, StaticField};

fn bearer() -> Auth {
    Auth::Static {
        fields: vec![StaticField {
            name: "api_key".into(),
            placement: Placement::Header,
            header: Some("Authorization".into()),
            format: Some("Bearer {}".into()),
            env: None,
        }],
    }
}

fn values(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

#[test]
fn a_saved_key_comes_back_as_its_header() {
    let store = MemorySecrets::default();
    save_secrets(
        &store,
        "c1",
        &bearer(),
        &values(&[("api_key", " lin_123 ")]),
    )
    .unwrap();
    assert_eq!(store.names(), ["connector:c1:api_key"]);

    let sent = credential(&store, "c1", &bearer()).unwrap().unwrap();
    let (name, value) = sent.parts();
    assert_eq!(name, "authorization");
    assert_eq!(value, "Bearer lin_123");
    assert!(value.is_sensitive());
    // The secret never shows in a debug print.
    assert!(!format!("{sent:?}").contains("lin_123"));
}

#[test]
fn an_environment_key_is_stored_but_never_a_header() {
    let auth = Auth::Static {
        fields: ["token", "org"]
            .map(|name| StaticField {
                name: name.into(),
                placement: Placement::Env,
                header: None,
                format: None,
                env: Some(name.to_uppercase()),
            })
            .to_vec(),
    };
    let store = MemorySecrets::default();
    let input = values(&[("token", "tok_1"), ("org", "acme")]);
    save_secrets(&store, "c1", &auth, &input).unwrap();
    assert_eq!(store.names(), ["connector:c1:org", "connector:c1:token"]);
    assert!(credential(&store, "c1", &auth).unwrap().is_none());
    assert_eq!(redact(&store, "c1", &auth, "got tok_1"), "got [redacted]");
    assert!(save_secrets(
        &store,
        "c2",
        &auth,
        &values(&[("token", "a\0b"), ("org", "x")])
    )
    .is_err());
    delete_secrets(&store, "c1", &auth).unwrap();
    assert!(store.names().is_empty());
}

#[test]
fn environment_keys_come_back_under_their_variable_names() {
    let field = |name: &str, placement, env: Option<&str>| StaticField {
        name: name.into(),
        placement,
        header: (placement == Placement::Header).then(|| "X-Key".to_string()),
        format: (placement == Placement::Header).then(|| "{}".to_string()),
        env: env.map(str::to_string),
    };
    let auth = Auth::Static {
        fields: vec![
            field("token", Placement::Env, Some("GITHUB_TOKEN")),
            field("org", Placement::Env, Some("GITHUB_ORG")),
        ],
    };
    let store = MemorySecrets::default();
    save_secrets(
        &store,
        "c1",
        &auth,
        &values(&[("token", "tok_1"), ("org", "acme")]),
    )
    .unwrap();
    assert_eq!(
        env_secrets(&store, "c1", &auth).unwrap(),
        [
            ("GITHUB_TOKEN".to_string(), "tok_1".to_string()),
            ("GITHUB_ORG".to_string(), "acme".to_string()),
        ]
    );
    // Another connector's values, a value gone and a locked store.
    assert_eq!(
        env_secrets(&store, "c2", &auth).unwrap_err(),
        CredentialError::Missing("token".into())
    );
    store
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(matches!(
        env_secrets(&store, "c1", &auth),
        Err(CredentialError::StoreUnavailable(_))
    ));
    // Nothing to read for no auth, or for a header key.
    assert!(env_secrets(&store, "c1", &Auth::None).unwrap().is_empty());
    assert!(env_secrets(&store, "c1", &bearer()).unwrap().is_empty());
}

#[test]
fn a_connector_without_auth_needs_and_stores_nothing() {
    let store = MemorySecrets::default();
    save_secrets(&store, "c1", &Auth::None, &HashMap::new()).unwrap();
    assert!(credential(&store, "c1", &Auth::None).unwrap().is_none());
    assert!(store.names().is_empty());
}

#[test]
fn bad_values_store_nothing() {
    let store = MemorySecrets::default();
    let cases = [
        (values(&[]), "credential_missing"),
        (values(&[("api_key", "   ")]), "credential_missing"),
        (values(&[("api_key", "a\nb")]), "invalid_credential"),
        (
            values(&[("api_key", "k"), ("org", "x")]),
            "invalid_credential",
        ),
    ];
    for (input, code) in cases {
        let err = save_secrets(&store, "c1", &bearer(), &input).unwrap_err();
        assert_eq!(err.code(), code, "{input:?}");
        assert!(!err.to_string().contains("a\nb"));
    }
    assert!(store.names().is_empty());
}

/// A store that won't open is never read as "no secret", and saving fails
/// rather than going anywhere else.
#[test]
fn an_unavailable_store_is_an_error_of_its_own() {
    let store = MemorySecrets {
        broken: true.into(),
        ..Default::default()
    };
    let err = credential(&store, "c1", &bearer()).unwrap_err();
    assert_eq!(err.code(), "credential_store_unavailable");
    let err = save_secrets(&store, "c1", &bearer(), &values(&[("api_key", "k")])).unwrap_err();
    assert_eq!(err.code(), "credential_store_unavailable");

    let empty = MemorySecrets::default();
    let err = credential(&empty, "c1", &bearer()).unwrap_err();
    assert_eq!(err, CredentialError::Missing("api_key".into()));
}

#[test]
fn deleting_secrets_can_run_again() {
    let store = MemorySecrets::default();
    save_secrets(&store, "c1", &bearer(), &values(&[("api_key", "k1")])).unwrap();
    save_secrets(&store, "c2", &bearer(), &values(&[("api_key", "k2")])).unwrap();
    delete_secrets(&store, "c1", &bearer()).unwrap();
    delete_secrets(&store, "c1", &bearer()).unwrap();
    assert_eq!(store.names(), ["connector:c2:api_key"]);
    assert!(credential(&store, "c2", &bearer()).unwrap().is_some());
}

#[test]
fn a_connectors_own_secret_is_scrubbed_from_text() {
    let store = MemorySecrets::default();
    save_secrets(&store, "c1", &bearer(), &values(&[("api_key", "lin_123")])).unwrap();
    assert_eq!(
        redact(&store, "c1", &bearer(), "401: bad token lin_123 (lin_123)"),
        "401: bad token [redacted] ([redacted])"
    );
    assert_eq!(redact(&store, "c1", &Auth::None, "lin_123"), "lin_123");
}

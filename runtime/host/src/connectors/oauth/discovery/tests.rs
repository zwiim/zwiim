//! Discovery against the fake authorization server, across origins.

use super::super::support::rig;
use super::*;
use crate::connectors::definition::Purpose;

#[tokio::test]
async fn the_challenge_leads_to_the_authorization_server_and_its_origins() {
    let rig = rig().await;
    let found = rig.discovered().await;
    assert_eq!(found.issuer, rig.auth.issuer());
    assert_eq!(
        found.resource,
        format!("{}/mcp", rig.auth.resource_origin())
    );
    assert_eq!(found.scopes, ["read"]);
    found.metadata.check(&found.issuer).unwrap();

    let has = |origin: &str, purpose: Purpose, credentials: bool| {
        found
            .origins
            .iter()
            .any(|e| e.origin == origin && e.purpose == purpose && e.credentials == credentials)
    };
    // Only the token endpoint may be sent credentials.
    assert!(has(&rig.auth.issuer(), Purpose::OauthMetadata, false));
    assert!(has(&rig.auth.issuer(), Purpose::Authorize, false));
    assert!(has(&rig.auth.issuer(), Purpose::OauthToken, true));
    assert!(found
        .origins
        .iter()
        .all(|e| e.credentials == (e.purpose == Purpose::OauthToken)));
}

#[tokio::test]
async fn without_a_challenge_the_well_known_address_is_tried() {
    let rig = rig().await;
    let found = discover(&rig.guard, NetworkClass::Local, &rig.mcp_url(), None)
        .await
        .unwrap();
    assert_eq!(found.issuer, rig.auth.issuer());
}

#[tokio::test]
async fn a_server_without_s256_is_refused_by_discovery() {
    let rig = rig().await;
    rig.auth.configure(|s| s.s256 = false);
    let challenge = rig.challenge().await;
    let error = discover(
        &rig.guard,
        NetworkClass::Local,
        &rig.mcp_url(),
        Some(&challenge),
    )
    .await
    .unwrap_err();
    assert_eq!(error, OauthError::NoS256);
}

#[tokio::test]
async fn metadata_that_moved_with_the_same_issuer_is_followed() {
    let rig = rig().await;
    let issuer = rig.auth.issuer();
    rig.auth.configure(|s| s.redirect_metadata = Some(issuer));
    let found = rig.discovered().await;
    assert_eq!(found.issuer, rig.auth.issuer());
}

#[tokio::test]
async fn an_issuer_that_differs_after_a_redirect_is_refused() {
    let rig = rig().await;
    // The metadata at the issuer's address redirects to a copy that says the
    // server is somewhere else.
    rig.auth
        .configure(|s| s.redirect_metadata = Some("https://elsewhere.example.com".into()));
    let challenge = rig.challenge().await;
    let error = discover(
        &rig.guard,
        NetworkClass::Local,
        &rig.mcp_url(),
        Some(&challenge),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code(), "oauth_issuer");
}

#[tokio::test]
async fn a_service_whose_metadata_is_about_another_server_is_refused() {
    let rig = rig().await;
    // Asked for as the MCP server at another origin than the one it names.
    let other = Url::parse("http://127.0.0.1:1/mcp").unwrap();
    let guard = rig.guard.with_discovery(vec![EndpointRule::new(
        "http://127.0.0.1:1",
        true,
        NetworkClass::Local,
    )
    .unwrap()]);
    let challenge = rig.challenge().await;
    let error = discover(&guard, NetworkClass::Local, &other, Some(&challenge))
        .await
        .unwrap_err();
    assert_eq!(error.code(), "oauth_discovery");
}

#[tokio::test]
async fn an_issuer_is_known_by_the_spelling_its_own_metadata_uses() {
    let rig = rig().await;
    rig.auth.configure(|s| s.issuer_slash = true);
    let db = crate::db::test_helpers::fresh_in_memory_db().await;
    let secrets = crate::connectors::credentials::MemorySecrets::default();
    let first = rig.sign_in(&db.conn, &secrets).await;
    assert_eq!(first.found.issuer, format!("{}/", rig.auth.issuer()));
    // So its registered client is found again, port and all.
    rig.sign_in(&db.conn, &secrets).await;
    assert_eq!(rig.auth.registrations().len(), 1);
}

//! Exchanging and refreshing tokens against the fake authorization server,
//! and keeping them in the credential store.

use axum::routing::post;
use axum::Router;

use super::super::support::rig;
use super::*;
use crate::connectors::credentials::MemorySecrets;
use crate::connectors::egress::{EgressGuard, EndpointRule, NetworkClass, SystemResolver};
use crate::connectors::fake_mcp::Switches;
use crate::db::test_helpers::fresh_in_memory_db;

#[tokio::test]
async fn the_code_is_exchanged_with_the_verifier_redirect_and_resource() {
    let rig = rig().await;
    let db = fresh_in_memory_db().await;
    let secrets = MemorySecrets::default();
    let signed = rig.sign_in(&db.conn, &secrets).await;

    // The fake only issues tokens for a code whose verifier, client and
    // redirect match what the authorization request said.
    let sent = &rig.auth.token_requests()[0];
    assert_eq!(sent.form["grant_type"], "authorization_code");
    assert_eq!(sent.form["client_id"], signed.client.client_id);
    assert_eq!(sent.form["resource"], signed.found.resource);
    assert!(sent.form["redirect_uri"].starts_with("http://127.0.0.1:"));
    assert_eq!(sent.form["code_verifier"].len(), 43);
    assert!(
        sent.authorization.is_none(),
        "a public client sends no secret"
    );

    let tokens = &signed.stored.tokens;
    assert!(tokens.refresh_token.is_some());
    assert!(tokens.expires_at.unwrap() > Utc::now() + Duration::minutes(50));
    assert_eq!(tokens.scope.as_deref(), Some("read"));
    let shown = format!("{tokens:?} {:?}", signed.stored);
    assert!(!shown.contains(&tokens.access_token), "{shown}");
}

#[tokio::test]
async fn a_code_with_the_wrong_verifier_is_refused() {
    let rig = rig().await;
    let db = fresh_in_memory_db().await;
    let secrets = MemorySecrets::default();
    let signed = rig.sign_in(&db.conn, &secrets).await;
    let egress = rig.egress(&signed.found);
    let error = exchange(
        &egress,
        &signed.client,
        &signed.found.metadata.token_endpoint,
        "code-that-was-never-issued",
        "v",
        &signed.client.redirect_uri,
        &signed.found.resource,
    )
    .await
    .unwrap_err();
    assert_eq!(error.code(), "oauth_token");
}

#[tokio::test]
async fn a_client_secret_is_sent_as_basic_credentials() {
    let rig = rig().await;
    let db = fresh_in_memory_db().await;
    let secrets = MemorySecrets::default();
    let mut signed = rig.sign_in(&db.conn, &secrets).await;
    signed.client.secret = Some("s3:cret".into());
    signed.client.auth = ClientAuth::Basic;
    let egress = rig.egress(&signed.found);
    let _ = refresh(
        &egress,
        &signed.client,
        &signed.stored.token_endpoint,
        &signed.stored.tokens,
        &signed.stored.resource,
    )
    .await
    .unwrap();
    let sent = rig.auth.token_requests().pop().unwrap();
    let expected = STANDARD.encode(format!("{}:s3%3Acret", signed.client.client_id));
    assert_eq!(sent.authorization, Some(format!("Basic {expected}")));
}

#[tokio::test]
async fn a_server_that_takes_the_secret_only_in_the_body_gets_it_there() {
    let rig = rig().await;
    rig.auth.configure(|s| {
        s.dcr_secret = true;
        s.token_auth = vec!["client_secret_post"];
    });
    let db = fresh_in_memory_db().await;
    let secrets = MemorySecrets::default();
    // The fake refuses a secret sent any other way.
    let signed = rig.sign_in(&db.conn, &secrets).await;
    assert_eq!(signed.client.auth, ClientAuth::Post);
    let sent = rig.auth.token_requests().pop().unwrap();
    assert_eq!(sent.authorization, None);
    assert_eq!(
        sent.form.get("client_secret"),
        signed.client.secret.as_ref()
    );

    // Refreshing proves it the same way, from what the sign-in kept.
    assert_eq!(signed.stored.client_auth, Some(ClientAuth::Post));
    let client = crate::connectors::oauth::signed_in_client(&db.conn, &secrets, &signed.stored)
        .await
        .unwrap();
    assert_eq!(client.auth, ClientAuth::Post);
    refresh(
        &rig.egress(&signed.found),
        &client,
        &signed.stored.token_endpoint,
        &signed.stored.tokens,
        &signed.stored.resource,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn the_method_a_registration_names_is_used() {
    let rig = rig().await;
    rig.auth.configure(|s| {
        s.dcr_secret = true;
        s.token_auth = vec!["client_secret_basic", "client_secret_post"];
        s.dcr_auth = Some("client_secret_post");
    });
    let db = fresh_in_memory_db().await;
    let signed = rig.sign_in(&db.conn, &MemorySecrets::default()).await;
    assert_eq!(signed.client.auth, ClientAuth::Post);
    assert_eq!(rig.auth.token_requests().pop().unwrap().authorization, None);
}

#[tokio::test]
async fn a_rotated_refresh_token_replaces_the_old_one() {
    let rig = rig().await;
    let db = fresh_in_memory_db().await;
    let secrets = MemorySecrets::default();
    let signed = rig.sign_in(&db.conn, &secrets).await;
    let egress = rig.egress(&signed.found);
    let old = signed.stored.tokens.clone();
    let refreshed = |tokens: Tokens| {
        let (egress, client, stored) = (&egress, &signed.client, &signed.stored);
        async move {
            refresh(
                egress,
                client,
                &stored.token_endpoint,
                &tokens,
                &stored.resource,
            )
            .await
            .unwrap()
        }
    };

    let rotated = refreshed(old.clone()).await;
    assert_ne!(rotated.refresh_token, old.refresh_token);
    assert!(rotated.refresh_token.is_some());
    assert_ne!(rotated.access_token, old.access_token);
    // The old one is spent.
    assert_eq!(
        refresh(
            &egress,
            &signed.client,
            &signed.stored.token_endpoint,
            &old,
            &signed.stored.resource
        )
        .await,
        Err(RefreshError::Refused)
    );

    // A server that doesn't rotate sends none, and the old one is kept.
    rig.auth
        .configure(|s: &mut Switches| s.rotate_refresh = false);
    let kept = refreshed(rotated.clone()).await;
    assert_eq!(kept.refresh_token, rotated.refresh_token);
}

#[tokio::test]
async fn a_refresh_the_server_refuses_is_refused_and_a_down_server_is_not() {
    let rig = rig().await;
    let db = fresh_in_memory_db().await;
    let secrets = MemorySecrets::default();
    let signed = rig.sign_in(&db.conn, &secrets).await;
    let egress = rig.egress(&signed.found);
    rig.auth.configure(|s| s.fail_next_refresh = true);
    let result = refresh(
        &egress,
        &signed.client,
        &signed.stored.token_endpoint,
        &signed.stored.tokens,
        &signed.stored.resource,
    )
    .await;
    assert_eq!(result, Err(RefreshError::Refused));

    // An address nothing listens on says nothing about the sign-in.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let origin = format!("http://127.0.0.1:{port}");
    let rule = EndpointRule::new(&origin, true, NetworkClass::Local).unwrap();
    let down = EgressHttpClient::new(std::sync::Arc::new(EgressGuard::new(
        vec![rule],
        std::sync::Arc::new(SystemResolver),
    )))
    .unwrap();
    let result = refresh(
        &down,
        &signed.client,
        &format!("{origin}/token"),
        &signed.stored.tokens,
        &signed.stored.resource,
    )
    .await;
    assert!(matches!(result, Err(RefreshError::Failed(_))), "{result:?}");
}

#[tokio::test(start_paused = true)]
async fn a_token_endpoint_that_never_answers_is_one_that_couldnt_be_asked() {
    let router = Router::new().route("/token", post(|| std::future::pending::<()>()));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await });
    let rule = EndpointRule::new(&origin, true, NetworkClass::Local).unwrap();
    let guard = EgressGuard::new(vec![rule], std::sync::Arc::new(SystemResolver));
    let egress = EgressHttpClient::new(std::sync::Arc::new(guard)).unwrap();

    let refreshed = refresh(
        &egress,
        &client(),
        &format!("{origin}/token"),
        &old_tokens(),
        "https://r.example/mcp",
    )
    .await;
    assert_eq!(
        refreshed,
        Err(RefreshError::Failed("it didn't answer in time".into()))
    );
    let exchanged = exchange(
        &egress,
        &client(),
        &format!("{origin}/token"),
        "code",
        "verifier",
        "http://127.0.0.1:1/oauth/callback",
        "https://r.example/mcp",
    )
    .await;
    assert!(
        matches!(exchanged, Err(OauthError::Token(_))),
        "{exchanged:?}"
    );
}

/// A token endpoint that answers `/token` with `status` and `body`.
async fn token_endpoint(status: u16, body: String) -> (EgressHttpClient, String) {
    let router = Router::new().route(
        "/token",
        post(move || {
            let body = body.clone();
            async move { (axum::http::StatusCode::from_u16(status).unwrap(), body) }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await });
    let rule = EndpointRule::new(&origin, true, NetworkClass::Local).unwrap();
    let guard = EgressGuard::new(vec![rule], std::sync::Arc::new(SystemResolver));
    (
        EgressHttpClient::new(std::sync::Arc::new(guard)).unwrap(),
        format!("{origin}/token"),
    )
}

fn client() -> Client {
    Client {
        client_id: "c".into(),
        secret: None,
        secret_ref: None,
        kind: crate::connectors::oauth::RegistrationKind::Dcr,
        redirect_uri: "http://127.0.0.1:1/oauth/callback".into(),
        auth: ClientAuth::None,
    }
}

fn old_tokens() -> Tokens {
    Tokens {
        access_token: "old".into(),
        refresh_token: Some("rt".into()),
        expires_at: None,
        scope: None,
    }
}

#[tokio::test]
async fn a_token_endpoint_that_moves_within_its_origin_is_followed() {
    // As the MCP SDK's fetchWithinOrigin: 307 and 308 keep the POST.
    let router = Router::new()
        .route(
            "/token",
            post(|| async {
                (
                    axum::http::StatusCode::PERMANENT_REDIRECT,
                    [(axum::http::header::LOCATION, "/token/")],
                )
            }),
        )
        .route(
            "/token/",
            post(|| async { r#"{"access_token":"moved","token_type":"Bearer"}"# }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await });
    let rule = EndpointRule::new(&origin, true, NetworkClass::Local).unwrap();
    let guard = EgressGuard::new(vec![rule], std::sync::Arc::new(SystemResolver));
    let egress = EgressHttpClient::new(std::sync::Arc::new(guard)).unwrap();
    let tokens = refresh(
        &egress,
        &client(),
        &format!("{origin}/token"),
        &old_tokens(),
        "r",
    )
    .await
    .unwrap();
    assert_eq!(tokens.access_token, "moved");
}

#[tokio::test]
async fn a_refused_code_says_what_the_server_said() {
    let exchanged = |status: u16, body: &str| {
        let body = body.to_string();
        async move {
            let (egress, endpoint) = token_endpoint(status, body).await;
            exchange(
                &egress,
                &client(),
                &endpoint,
                "c0de-that-failed",
                "v3rifier",
                "http://127.0.0.1:1/oauth/callback",
                "r",
            )
            .await
            .unwrap_err()
            .to_string()
        }
    };
    // Supabase's shape.
    assert_eq!(
        exchanged(422, r#"{"message":"Required parameter: client_secret"}"#).await,
        "the sign-in server didn't accept the sign-in: Required parameter: client_secret"
    );
    // RFC 6749 §5.2's, with what was sent kept out and the lines made one.
    assert_eq!(
        exchanged(
            400,
            r#"{"error":"invalid_grant","error_description":"code c0de-that-failed\nexpired"}"#
        )
        .await,
        "the sign-in server didn't accept the sign-in: code … expired (invalid_grant)"
    );
    assert_eq!(
        exchanged(400, "<html>nope</html>").await,
        "the sign-in server didn't accept the sign-in"
    );
    assert_eq!(
        exchanged(503, r#"{"error":"temporarily_unavailable"}"#).await,
        "the sign-in server couldn't be asked: it answered 503 Service Unavailable \
         (temporarily_unavailable)"
    );
    // Only a refusal says something about the client.
    let (egress, endpoint) = token_endpoint(400, "{}".into()).await;
    let refused = exchange(&egress, &client(), &endpoint, "c", "v", "r", "r").await;
    assert!(matches!(refused, Err(OauthError::TokenRefused(_))));
    let (egress, endpoint) = token_endpoint(503, "{}".into()).await;
    let down = exchange(&egress, &client(), &endpoint, "c", "v", "r", "r").await;
    assert!(matches!(down, Err(OauthError::Token(_))));
    assert_eq!(down.unwrap_err().code(), refused.unwrap_err().code());
    // Encoded as the request carried it, too.
    let mut secret_client = client();
    secret_client.secret = Some("s3 cr+t/".into());
    secret_client.auth = ClientAuth::Post;
    let (egress, endpoint) = token_endpoint(
        401,
        r#"{"error":"invalid_client","error_description":"bad s3+cr%2Bt%2F and s3%20cr%2Bt%2F"}"#
            .into(),
    )
    .await;
    let said = exchange(
        &egress,
        &secret_client,
        &endpoint,
        "c0de-that-failed",
        "v3rifier-of-43-characters-or-so-0123456789",
        "r",
        "r",
    )
    .await
    .unwrap_err()
    .to_string();
    assert_eq!(
        said,
        "the sign-in server didn't accept the sign-in: bad … and … (invalid_client)"
    );
    let long = format!(r#"{{"error":"{}"}}"#, "x".repeat(1000));
    assert!(exchanged(400, &long).await.chars().count() < 300);
}

#[tokio::test]
async fn a_token_response_over_64_kib_is_refused() {
    let huge = format!(r#"{{"access_token":"{}"}}"#, "a".repeat(70 * 1024));
    let (egress, endpoint) = token_endpoint(200, huge).await;
    let result = refresh(&egress, &client(), &endpoint, &old_tokens(), "r").await;
    assert!(matches!(result, Err(RefreshError::Failed(_))), "{result:?}");

    let ok = r#"{"access_token":"new","token_type":"Bearer","expires_in":"120"}"#;
    let (egress, endpoint) = token_endpoint(200, ok.into()).await;
    let tokens = refresh(&egress, &client(), &endpoint, &old_tokens(), "r")
        .await
        .unwrap();
    assert_eq!(tokens.access_token, "new");
    assert_eq!(tokens.refresh_token.as_deref(), Some("rt"), "kept");
    assert!(tokens.expires_at.is_some());
}

#[tokio::test]
async fn an_answer_that_isnt_a_bearer_token_is_not_used() {
    for body in [
        r#"{"access_token":"x","token_type":"mac"}"#,
        r#"{"token_type":"Bearer"}"#,
        r#"{"access_token":""}"#,
        "not json",
    ] {
        let (egress, endpoint) = token_endpoint(200, body.into()).await;
        let result = refresh(&egress, &client(), &endpoint, &old_tokens(), "r").await;
        assert!(matches!(result, Err(RefreshError::Failed(_))), "{body}");
    }
    // 4xx is a no from the server; 5xx and "slow down" are not.
    for (status, refused) in [(400, true), (401, true), (429, false), (503, false)] {
        let (egress, endpoint) = token_endpoint(status, "{}".into()).await;
        let result = refresh(&egress, &client(), &endpoint, &old_tokens(), "r").await;
        assert_eq!(
            matches!(result, Err(RefreshError::Refused)),
            refused,
            "{status}"
        );
    }
}

#[test]
fn tokens_are_kept_per_connector_and_only_for_their_issuer() {
    let secrets = MemorySecrets::default();
    let stored = |issuer: &str, access: &str| Stored {
        issuer: issuer.into(),
        token_endpoint: "https://a.example/token".into(),
        revocation_endpoint: None,
        resource: "https://r.example/mcp".into(),
        client_id: None,
        client_secret_ref: None,
        client_auth: None,
        tokens: Tokens {
            access_token: access.into(),
            ..old_tokens()
        },
    };
    save_tokens(&secrets, "c1", &stored("https://a.example", "one")).unwrap();
    save_tokens(&secrets, "c2", &stored("https://a.example", "two")).unwrap();
    assert_eq!(
        secrets.names(),
        ["connector:c1:oauth", "connector:c2:oauth"]
    );
    assert_eq!(
        load_tokens(&secrets, "c1", "https://a.example")
            .unwrap()
            .tokens
            .access_token,
        "one"
    );
    // Another issuer's tokens are never handed over, nor are missing ones.
    assert_eq!(
        load_tokens(&secrets, "c1", "https://b.example").unwrap_err(),
        CredentialError::NeedsReauth
    );
    assert_eq!(
        load_tokens(&secrets, "c3", "https://a.example").unwrap_err(),
        CredentialError::NeedsReauth
    );
    secrets.set("connector:c4:oauth", "not json").unwrap();
    assert_eq!(
        load_tokens(&secrets, "c4", "https://a.example").unwrap_err(),
        CredentialError::NeedsReauth
    );
    // The values show up for redaction, and go when the sign-in does.
    assert_eq!(token_values(&secrets, "c1"), ["one", "rt"]);
    delete_tokens(&secrets, "c1").unwrap();
    delete_tokens(&secrets, "c1").unwrap();
    assert_eq!(
        secrets.names(),
        ["connector:c2:oauth", "connector:c4:oauth"]
    );

    secrets
        .broken
        .store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(
        load_tokens(&secrets, "c2", "https://a.example")
            .unwrap_err()
            .code(),
        "credential_store_unavailable"
    );
}

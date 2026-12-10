//! Which OAuth client Zwiim signs in as, for one authorization server (design
//! r3 §5.7). First match wins, and the result is remembered per issuer:
//! pre-registered, a client ID metadata document, a client already
//! registered, dynamic registration (RFC 7591), then one the user enters.
//! Never a client secret in the binary.

use std::fmt;

use axum::body::Bytes;
use http::header::{ACCEPT, CONTENT_TYPE};
use http::{HeaderMap, HeaderValue, Method};
use sea_orm::DatabaseConnection;
use serde::{Deserialize, Serialize};
use serde_json::json;
use url::Url;

use super::registration::{registration, save_registration, Registration, RegistrationKind};
use super::{issuers_match, OauthError, ServerMetadata, Stored};
use crate::connectors::credentials::SecretStore;
use crate::connectors::egress::{EgressHttpClient, EgressRequest};
use crate::connectors::store::StoreError;

/// Zwiim's client ID metadata document (r3 §5.7), served from zwiim.com.
/// `client-metadata.json` next to this file is the copy it must match. The
/// Host never fetches it; only authorization servers do. `None` skips CIMD.
pub const CIMD_CLIENT_ID: Option<&str> = Some("https://zwiim.com/oauth/client-metadata.json");

/// Public client IDs shipped for known issuers: `(issuer, client_id)`. The
/// catalog fills this in.
const PRE_REGISTERED: &[(&str, &str)] = &[];

/// The most a registration response may be.
const MAX_REGISTRATION_BYTES: usize = 64 * 1024;

/// A client the user entered: a client ID, and a secret if the server
/// issued one.
#[derive(Clone)]
pub struct ManualClient {
    pub client_id: String,
    pub client_secret: Option<String>,
}

impl fmt::Debug for ManualClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ManualClient")
            .field("client_id", &self.client_id)
            .finish_non_exhaustive()
    }
}

/// How a client proves itself at the token endpoint (RFC 6749 §2.3.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ClientAuth {
    /// The secret as HTTP Basic credentials.
    #[serde(rename = "client_secret_basic")]
    Basic,
    /// The secret as the `client_secret` form field.
    #[serde(rename = "client_secret_post")]
    Post,
    /// No secret: the `client_id` form field alone.
    #[serde(rename = "none")]
    None,
}

impl ClientAuth {
    /// What the MCP SDK's `selectClientAuthMethod` picks, for a client with
    /// or without a secret, at a server that lists `supported` methods: the
    /// method its registration answered with, if the server lists it or lists
    /// none; else, with nothing listed, Basic for a secret (RFC 8414 §2);
    /// else Basic, the body, then none, as listed.
    pub fn pick(has_secret: bool, supported: &[String], registered: Option<&str>) -> Self {
        let listed = |method: Self| supported.iter().any(|m| m == method.name());
        if let Some(method) = registered
            .and_then(Self::named)
            .filter(|method| *method == Self::None || has_secret)
            .filter(|method| supported.is_empty() || listed(*method))
        {
            return method;
        }
        if supported.is_empty() {
            return if has_secret { Self::Basic } else { Self::None };
        }
        if has_secret && listed(Self::Basic) {
            return Self::Basic;
        }
        if has_secret && listed(Self::Post) {
            return Self::Post;
        }
        if listed(Self::None) || !has_secret {
            return Self::None;
        }
        Self::Post
    }

    fn name(self) -> &'static str {
        match self {
            Self::Basic => "client_secret_basic",
            Self::Post => "client_secret_post",
            Self::None => "none",
        }
    }

    fn named(name: &str) -> Option<Self> {
        [Self::Basic, Self::Post, Self::None]
            .into_iter()
            .find(|method| method.name() == name)
    }
}

/// The client to sign in as.
#[derive(Clone)]
pub struct Client {
    pub client_id: String,
    /// A manual client's, or one the server issued at registration.
    pub secret: Option<String>,
    /// The keychain name `secret` is kept under.
    pub secret_ref: Option<String>,
    pub kind: RegistrationKind,
    /// The redirect it is registered for, which the sign-in must use.
    pub redirect_uri: String,
    /// How it proves itself at the token endpoint.
    pub auth: ClientAuth,
}

impl fmt::Debug for Client {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Client")
            .field("client_id", &self.client_id)
            .field("kind", &self.kind)
            .finish_non_exhaustive()
    }
}

/// The keychain name of the secret of the manual client `client_id` for
/// `issuer`. One name per client, so entering another client for the issuer
/// doesn't take the secret from a connector still signed in with this one.
pub fn secret_name(issuer: &str, client_id: &str) -> String {
    format!("oauth-client:{issuer}:{client_id}")
}

/// Chooses the client for `metadata`'s issuer, for a sign-in whose callback
/// listens at `redirect_uri`. `egress` must allow the registration endpoint's
/// origin. A registered DCR client is used again only for the redirect it was
/// registered with: the callback's port is part of it, so a port that
/// couldn't be bound again registers anew and replaces the old one.
pub async fn choose_client(
    db: &DatabaseConnection,
    secrets: &dyn SecretStore,
    egress: &EgressHttpClient,
    metadata: &ServerMetadata,
    redirect_uri: &str,
    manual: Option<ManualClient>,
) -> Result<Client, OauthError> {
    choose(
        db,
        secrets,
        egress,
        metadata,
        redirect_uri,
        manual,
        PRE_REGISTERED,
        CIMD_CLIENT_ID,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn choose(
    db: &DatabaseConnection,
    secrets: &dyn SecretStore,
    egress: &EgressHttpClient,
    metadata: &ServerMetadata,
    redirect_uri: &str,
    manual: Option<ManualClient>,
    pre_registered: &[(&str, &str)],
    cimd: Option<&str>,
) -> Result<Client, OauthError> {
    let issuer = metadata.issuer.as_str();
    let supported = &metadata.token_endpoint_auth_methods_supported;
    let remember = |client_id: String,
                    kind: RegistrationKind,
                    secret_ref: Option<String>,
                    secret: Option<String>,
                    registered_auth: Option<String>| {
        let registration = Registration {
            issuer: issuer.to_string(),
            client_id,
            kind,
            redirect_uri: redirect_uri.to_string(),
            secret_ref,
            auth_method: registered_auth,
        };
        async move {
            save_registration(db, &registration)
                .await
                .map_err(internal)?;
            Ok::<_, OauthError>(Client {
                client_id: registration.client_id,
                auth: ClientAuth::pick(
                    secret.is_some(),
                    supported,
                    registration.auth_method.as_deref(),
                ),
                secret,
                secret_ref: registration.secret_ref,
                kind,
                redirect_uri: registration.redirect_uri,
            })
        }
    };

    if let Some((_, client_id)) = pre_registered
        .iter()
        .find(|(i, _)| issuers_match(i, issuer))
    {
        return remember(
            client_id.to_string(),
            RegistrationKind::PreRegistered,
            None,
            None,
            None,
        )
        .await;
    }
    if let Some(client_id) =
        cimd.filter(|_| metadata.client_id_metadata_document_supported == Some(true))
    {
        return remember(
            client_id.to_string(),
            RegistrationKind::Cimd,
            None,
            None,
            None,
        )
        .await;
    }
    if let Some(stored) = registration(db, issuer).await.map_err(internal)? {
        // A manual client the user is entering again replaces the one before.
        let replaced = stored.kind == RegistrationKind::Manual && manual.is_some();
        let moved = stored.kind == RegistrationKind::Dcr && stored.redirect_uri != redirect_uri;
        if !replaced && !moved {
            return client_of(secrets, stored, supported);
        }
    }
    if let Some(endpoint) = &metadata.registration_endpoint {
        match register(egress, endpoint, redirect_uri).await {
            Ok(registered) => {
                let secret_ref = match &registered.secret {
                    Some(secret) => {
                        let name = secret_name(issuer, &registered.client_id);
                        secrets
                            .set(&name, secret)
                            .map_err(OauthError::StoreUnavailable)?;
                        Some(name)
                    }
                    None => None,
                };
                return remember(
                    registered.client_id,
                    RegistrationKind::Dcr,
                    secret_ref,
                    registered.secret,
                    registered.auth,
                )
                .await;
            }
            // The person can still enter a client.
            Err(reason) => tracing::warn!("[connectors] couldn't register with {issuer}: {reason}"),
        }
    }
    let Some(manual) = manual else {
        return Err(OauthError::ClientNeeded);
    };
    let name = secret_name(issuer, &manual.client_id);
    match &manual.client_secret {
        Some(secret) => secrets.set(&name, secret),
        None => secrets.delete(&name),
    }
    .map_err(OauthError::StoreUnavailable)?;
    let secret_ref = manual.client_secret.is_some().then_some(name);
    remember(
        manual.client_id,
        RegistrationKind::Manual,
        secret_ref,
        manual.client_secret,
        None,
    )
    .await
}

/// The registered client `stored`, at a server that lists `supported`
/// ways for a client to prove itself.
fn client_of(
    secrets: &dyn SecretStore,
    stored: Registration,
    supported: &[String],
) -> Result<Client, OauthError> {
    let secret = match &stored.secret_ref {
        Some(name) => secrets.get(name).map_err(OauthError::StoreUnavailable)?,
        None => None,
    };
    Ok(Client {
        client_id: stored.client_id,
        auth: ClientAuth::pick(secret.is_some(), supported, stored.auth_method.as_deref()),
        secret,
        secret_ref: stored.secret_ref,
        kind: stored.kind,
        redirect_uri: stored.redirect_uri,
    })
}

/// The client already registered for `issuer`, to refresh tokens with.
/// `oauth_client_needed` when there is none.
async fn registered_client(
    db: &DatabaseConnection,
    secrets: &dyn SecretStore,
    issuer: &str,
) -> Result<Client, OauthError> {
    match registration(db, issuer).await.map_err(internal)? {
        // What the server lists isn't known here: as it was signed in with.
        Some(stored) => client_of(secrets, stored, &[]),
        None => Err(OauthError::ClientNeeded),
    }
}

/// The client a saved sign-in was made as, to refresh or revoke its tokens
/// with. One saved without its client (before they were kept) gets the
/// issuer's current one.
pub async fn signed_in_client(
    db: &DatabaseConnection,
    secrets: &dyn SecretStore,
    stored: &Stored,
) -> Result<Client, OauthError> {
    let Some(client_id) = &stored.client_id else {
        return registered_client(db, secrets, &stored.issuer).await;
    };
    // The issuer's client may have been replaced since, so what was kept is
    // used: refreshing and revoking need only the id and the secret. The
    // kind and redirect are the registration's, which aren't known here.
    let secret = match &stored.client_secret_ref {
        Some(name) => secrets.get(name).map_err(OauthError::StoreUnavailable)?,
        None => None,
    };
    Ok(Client {
        client_id: client_id.clone(),
        // Kept since the method was; before, a secret always went as Basic.
        auth: stored
            .client_auth
            .unwrap_or(ClientAuth::pick(secret.is_some(), &[], None)),
        secret,
        secret_ref: stored.client_secret_ref.clone(),
        kind: if stored.client_secret_ref.is_some() {
            RegistrationKind::Manual
        } else {
            RegistrationKind::Dcr
        },
        redirect_uri: String::new(),
    })
}

/// What a registration answered (RFC 7591 §3.2.1).
struct Registered {
    client_id: String,
    /// Issued even to a client that asked to be public, by some servers,
    /// whose token endpoint then wants it.
    secret: Option<String>,
    /// The `token_endpoint_auth_method` the server registered it with.
    auth: Option<String>,
}

/// Dynamic client registration as a public native client with the exact
/// redirect. The reason for a failure is for the log; it never holds what
/// the server sent.
async fn register(
    egress: &EgressHttpClient,
    endpoint: &str,
    redirect_uri: &str,
) -> Result<Registered, String> {
    let url = Url::parse(endpoint).map_err(|_| "the registration address isn't a URL")?;
    let body = json!({
        "client_name": "Zwiim",
        "redirect_uris": [redirect_uri],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    });
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
    let response = egress
        .send_no_redirects(EgressRequest {
            method: Method::POST,
            url,
            headers,
            body: Some(Bytes::from(body.to_string())),
            credential: None,
        })
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("it answered {status}"));
    }
    let bytes = response
        .bytes_up_to(MAX_REGISTRATION_BYTES)
        .await
        .map_err(|e| e.to_string())?;
    let answer = serde_json::from_slice::<serde_json::Value>(&bytes).unwrap_or_default();
    let text = |key: &str| {
        answer[key]
            .as_str()
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    Ok(Registered {
        client_id: text("client_id").ok_or("its answer had no client_id")?,
        secret: text("client_secret"),
        auth: text("token_endpoint_auth_method"),
    })
}

fn internal(e: StoreError) -> OauthError {
    OauthError::Internal(e.to_string())
}

#[cfg(test)]
mod tests;

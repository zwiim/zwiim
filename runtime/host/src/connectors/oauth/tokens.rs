//! Tokens (RFC 6749 §4.1.3, §6, with `resource` from RFC 8707): getting them
//! from the authorization server, and keeping them in the credential store
//! under `connector:<id>:oauth`, bound to the issuer they came from. Never in
//! the database, never in a log or an error message.

use std::fmt;

use axum::body::Bytes;
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use chrono::{DateTime, Duration, Utc};
use http::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use http::{HeaderMap, HeaderValue, Method};
use serde::{Deserialize, Serialize};
use url::Url;

use super::{Client, ClientAuth, OauthError};
use crate::connectors::credentials::{secret_name, CredentialError, SecretStore};
use crate::connectors::egress::{Credential, EgressHttpClient, EgressRequest};
use crate::connectors::runtime::SERVICE_TIMEOUT;

/// The most a token response may be.
const MAX_TOKEN_BYTES: usize = 64 * 1024;

/// The most of a server's reason for a refusal that is kept.
const MAX_REASON_CHARS: usize = 200;

/// The part of the credential store entry's name after the connector's id.
const FIELD: &str = "oauth";

/// What the authorization server issued.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tokens {
    pub access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
}

impl fmt::Debug for Tokens {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Tokens")
            .field("expires_at", &self.expires_at)
            .finish_non_exhaustive()
    }
}

/// What is kept for a connector: its tokens, the issuer they belong to, and
/// where to refresh them.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stored {
    pub issuer: String,
    pub token_endpoint: String,
    /// Where the tokens are revoked (RFC 7009), if the server has a place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revocation_endpoint: Option<String>,
    /// The `resource` the tokens were asked for.
    pub resource: String,
    /// The client the sign-in was made as. The issuer's client may be
    /// replaced by another connector's sign-in, so refreshing and revoking
    /// use this one. Entries from before it was kept have none and use the
    /// issuer's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    /// The keychain name of that client's secret, if it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_secret_ref: Option<String>,
    /// How that client proves itself. Entries from before it was kept have
    /// none: a secret goes as Basic.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_auth: Option<ClientAuth>,
    #[serde(flatten)]
    pub tokens: Tokens,
}

impl fmt::Debug for Stored {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Stored")
            .field("issuer", &self.issuer)
            .finish_non_exhaustive()
    }
}

/// Why a refresh gave nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RefreshError {
    /// The server said no: the sign-in is over.
    Refused,
    /// It couldn't be asked, or didn't answer properly. The tokens stay.
    Failed(String),
}

/// Trades the authorization `code` for tokens. `redirect_uri` is the one the
/// authorization request used, exactly.
#[allow(clippy::too_many_arguments)]
pub async fn exchange(
    egress: &EgressHttpClient,
    client: &Client,
    token_endpoint: &str,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
    resource: &str,
) -> Result<Tokens, OauthError> {
    let form = [
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("code_verifier", verifier),
        ("resource", resource),
    ];
    request(egress, client, token_endpoint, &form)
        .await
        .map_err(|(e, reason)| {
            let asked = "the sign-in server couldn't be asked";
            match (e, reason) {
                (RefreshError::Refused, Some(reason)) => OauthError::TokenRefused(format!(
                    "the sign-in server didn't accept the sign-in: {reason}"
                )),
                (RefreshError::Refused, None) => {
                    OauthError::TokenRefused("the sign-in server didn't accept the sign-in".into())
                }
                (RefreshError::Failed(why), Some(reason)) => {
                    OauthError::Token(format!("{asked}: {why} ({reason})"))
                }
                (RefreshError::Failed(why), None) => OauthError::Token(format!("{asked}: {why}")),
            }
        })
}

/// Asks for new tokens with `tokens`' refresh token. It keeps the old
/// refresh token when the server sends none, and takes the new one when it
/// rotates.
pub async fn refresh(
    egress: &EgressHttpClient,
    client: &Client,
    token_endpoint: &str,
    tokens: &Tokens,
    resource: &str,
) -> Result<Tokens, RefreshError> {
    let Some(refresh_token) = tokens.refresh_token.as_deref() else {
        return Err(RefreshError::Refused);
    };
    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("resource", resource),
    ];
    let mut fresh = request(egress, client, token_endpoint, &form)
        .await
        .map_err(|(e, _)| e)?;
    if fresh.refresh_token.is_none() {
        fresh.refresh_token = tokens.refresh_token.clone();
    }
    Ok(fresh)
}

/// A token request's tokens, or why there are none and what the server said
/// about it, if it said anything readable.
type Answer = Result<Tokens, (RefreshError, Option<String>)>;

/// One request to the token endpoint, with the client's own credentials. It
/// follows a 307 or 308 within the endpoint's origin, as the MCP SDK does,
/// and no other redirect.
async fn request(
    egress: &EgressHttpClient,
    client: &Client,
    token_endpoint: &str,
    form: &[(&str, &str)],
) -> Answer {
    // A server that never answers is one that couldn't be asked: nothing is
    // learned about the tokens.
    tokio::time::timeout(SERVICE_TIMEOUT, send(egress, client, token_endpoint, form))
        .await
        .map_err(|_| {
            (
                RefreshError::Failed("it didn't answer in time".into()),
                None,
            )
        })?
}

async fn send(
    egress: &EgressHttpClient,
    client: &Client,
    token_endpoint: &str,
    form: &[(&str, &str)],
) -> Answer {
    let failed = |why: &str| (RefreshError::Failed(why.to_string()), None);
    let url = Url::parse(token_endpoint).map_err(|_| failed("the token address isn't a URL"))?;
    let body = form_body(client, form);
    let mut headers = HeaderMap::new();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/x-www-form-urlencoded"),
    );
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
    let credential = client_credential(client).map_err(|e| (e, None))?;
    let response = egress
        .send(EgressRequest {
            method: Method::POST,
            url,
            headers,
            body: Some(body),
            credential,
        })
        .await
        .map_err(|e| failed(&e.to_string()))?;
    let status = response.status();
    // The server understood the request and said no, unless it is only busy.
    let refused = status.is_client_error() && !matches!(status.as_u16(), 408 | 429);
    let bytes = response.bytes_up_to(MAX_TOKEN_BYTES).await;
    if !status.is_success() {
        // What was sent stays out of it, should the server repeat it.
        let sent: Vec<&str> = form
            .iter()
            .filter(|(name, _)| matches!(*name, "code" | "code_verifier" | "refresh_token"))
            .map(|(_, value)| *value)
            .chain(client.secret.as_deref())
            .collect();
        let reason = bytes.ok().and_then(|bytes| server_reason(&bytes, &sent));
        let error = if refused {
            RefreshError::Refused
        } else {
            RefreshError::Failed(format!("it answered {status}"))
        };
        return Err((error, reason));
    }
    let bytes = bytes.map_err(|e| failed(&e.to_string()))?;
    parse(&bytes, Utc::now()).ok_or_else(|| failed("its answer wasn't a token"))
}

/// What an error answer says, in one line: RFC 6749 §5.2's `error` and
/// `error_description`, or a `message` as some servers send instead. Every
/// value in `hide` is left out, encoded or not, and it is cut short.
fn server_reason(body: &[u8], hide: &[&str]) -> Option<String> {
    let value: serde_json::Value = serde_json::from_slice(body).ok()?;
    let text = |key: &str| {
        value
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
    };
    let said = text("error_description").or_else(|| text("message"));
    let reason = match (said, text("error")) {
        (Some(said), Some(error)) => format!("{said} ({error})"),
        (Some(one), None) | (None, Some(one)) => one.to_string(),
        (None, None) => return None,
    };
    let mut reason = reason
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>();
    // As sent, and as a form or a URL would carry it.
    for value in hide.iter().filter(|value| !value.is_empty()) {
        let form: String = url::form_urlencoded::byte_serialize(value.as_bytes()).collect();
        for spelling in [
            value.to_string(),
            form,
            urlencoding::encode(value).into_owned(),
        ] {
            reason = reason.replace(&spelling, "…");
        }
    }
    Some(reason.chars().take(MAX_REASON_CHARS).collect())
}

/// The Basic credentials of a client that proves itself with them (RFC 6749
/// §2.3.1).
fn client_credential(client: &Client) -> Result<Option<Credential>, RefreshError> {
    client
        .secret
        .as_deref()
        .filter(|_| client.auth == ClientAuth::Basic)
        .map(|secret| {
            let encode = |s: &str| urlencoding::encode(s).into_owned();
            let pair = format!("{}:{}", encode(&client.client_id), encode(secret));
            Credential::new(AUTHORIZATION, &format!("Basic {}", STANDARD.encode(pair)))
        })
        .transpose()
        .map_err(|_| RefreshError::Failed("the client secret can't be sent".into()))
}

/// Asks the server to revoke `tokens` (RFC 7009): the refresh token, which
/// ends the access tokens with it, else the access token. It follows no
/// redirects. Best effort for the caller, which decides what a failure means;
/// the reason never holds what the server sent.
pub async fn revoke(
    egress: &EgressHttpClient,
    client: &Client,
    revocation_endpoint: &str,
    tokens: &Tokens,
) -> Result<(), String> {
    let url = Url::parse(revocation_endpoint).map_err(|_| "the revocation address isn't a URL")?;
    let (token, hint) = match &tokens.refresh_token {
        Some(refresh) => (refresh.as_str(), "refresh_token"),
        None => (tokens.access_token.as_str(), "access_token"),
    };
    let mut headers = HeaderMap::new();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/x-www-form-urlencoded"),
    );
    let credential = client_credential(client).map_err(|e| match e {
        RefreshError::Refused => "the client is refused".to_string(),
        RefreshError::Failed(why) => why,
    })?;
    let response = egress
        .send_no_redirects(EgressRequest {
            method: Method::POST,
            url,
            headers,
            body: Some(form_body(
                client,
                &[("token", token), ("token_type_hint", hint)],
            )),
            credential,
        })
        .await
        .map_err(|e| e.to_string())?;
    match response.status() {
        status if status.is_success() => Ok(()),
        status => Err(format!("it answered {status}")),
    }
}

/// `form` with the client's ID, and its secret if it proves itself in the
/// body.
fn form_body(client: &Client, form: &[(&str, &str)]) -> Bytes {
    let mut body = url::form_urlencoded::Serializer::new(String::new());
    body.append_pair("client_id", &client.client_id);
    if let Some(secret) = client.secret.as_deref() {
        if client.auth == ClientAuth::Post {
            body.append_pair("client_secret", secret);
        }
    }
    for (name, value) in form {
        body.append_pair(name, value);
    }
    Bytes::from(body.finish())
}

fn parse(body: &[u8], now: DateTime<Utc>) -> Option<Tokens> {
    let value: serde_json::Value = serde_json::from_slice(body).ok()?;
    let text = |key: &str| {
        value
            .get(key)
            .and_then(|v| v.as_str())
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    if let Some(kind) = text("token_type") {
        if !kind.eq_ignore_ascii_case("bearer") {
            return None;
        }
    }
    let expires_in = value.get("expires_in").and_then(|v| {
        v.as_u64()
            .or_else(|| v.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64))
            .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
    });
    Some(Tokens {
        access_token: text("access_token")?,
        refresh_token: text("refresh_token"),
        expires_at: expires_in
            .and_then(|secs| i64::try_from(secs).ok())
            .and_then(Duration::try_seconds)
            .map(|secs| now + secs),
        scope: text("scope"),
    })
}

/// Keeps `stored` as connector `connector_id`'s sign-in.
pub fn save_tokens(
    store: &dyn SecretStore,
    connector_id: &str,
    stored: &Stored,
) -> Result<(), CredentialError> {
    let json =
        serde_json::to_string(stored).map_err(|_| CredentialError::Invalid(FIELD.to_string()))?;
    store
        .set(&secret_name(connector_id, FIELD), &json)
        .map_err(CredentialError::StoreUnavailable)
}

/// Connector `connector_id`'s sign-in, if it is one with `issuer`. A store
/// that won't open is its own error; nothing kept, kept for another issuer
/// or unreadable all mean signing in again.
pub fn load_tokens(
    store: &dyn SecretStore,
    connector_id: &str,
    issuer: &str,
) -> Result<Stored, CredentialError> {
    let json = store
        .get(&secret_name(connector_id, FIELD))
        .map_err(CredentialError::StoreUnavailable)?
        .ok_or(CredentialError::NeedsReauth)?;
    let stored: Stored = serde_json::from_str(&json).map_err(|_| CredentialError::NeedsReauth)?;
    if stored.issuer != issuer {
        return Err(CredentialError::NeedsReauth);
    }
    Ok(stored)
}

/// Forgets connector `connector_id`'s sign-in; none kept is fine.
pub fn delete_tokens(store: &dyn SecretStore, connector_id: &str) -> Result<(), CredentialError> {
    store
        .delete(&secret_name(connector_id, FIELD))
        .map_err(CredentialError::StoreUnavailable)
}

/// The token values kept for `connector_id`, for redacting. Best effort.
pub(crate) fn token_values(store: &dyn SecretStore, connector_id: &str) -> Vec<String> {
    let Ok(Some(json)) = store.get(&secret_name(connector_id, FIELD)) else {
        return Vec::new();
    };
    let Ok(stored) = serde_json::from_str::<Stored>(&json) else {
        return Vec::new();
    };
    [
        Some(stored.tokens.access_token),
        stored.tokens.refresh_token,
    ]
    .into_iter()
    .flatten()
    .filter(|token| !token.is_empty())
    .collect()
}

#[cfg(test)]
mod tests;

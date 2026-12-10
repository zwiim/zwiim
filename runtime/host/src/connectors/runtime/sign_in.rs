//! Signing in to a connector with OAuth (design r3 §5.7). [`Connectors::sign_in_start`]
//! finds the authorization server, picks the client, opens the one-shot
//! callback and returns the address the person opens in a browser; a task
//! then waits for the browser's answer, trades the code for tokens and
//! validates the connector. Nothing is written until the browser has
//! answered, so a sign-in that is abandoned leaves nothing behind.

use std::sync::Arc;

use axum::body::Bytes;
use chrono::{DateTime, Utc};
use http::header::{ACCEPT, CONTENT_TYPE, WWW_AUTHENTICATE};
use http::{HeaderMap, HeaderValue, Method, StatusCode};
use tokio::task::JoinHandle;
use url::Url;

use super::{Connectors, SERVICE_TIMEOUT};
use crate::connectors::credentials::CredentialError;
use crate::connectors::definition::{Auth, Runtime};
use crate::connectors::egress::{EgressGuard, EgressHttpClient, EgressRequest};
use crate::connectors::oauth::{
    self, challenge_param, new_state, CallbackListener, Client, Discovered, ManualClient,
    OauthError, Pkce, RegistrationKind, Stored, CALLBACK_DEADLINE,
};
use crate::connectors::store::{self, ConnectorStatus, StoreError};
use crate::connectors::upstream::ShutdownReason;

/// What a started sign-in tells the person: where to go, and where Zwiim
/// will talk to on the way.
#[derive(Clone, Debug)]
pub struct SignIn {
    /// The address to open in a browser on this computer.
    pub authorize_url: String,
    pub issuer: String,
    /// Every origin the sign-in contacts, each once.
    pub origins: Vec<String>,
    /// When Zwiim stops waiting for the browser.
    pub expires_at: DateTime<Utc>,
}

/// Why a sign-in couldn't start. `code()` is the stable name clients see.
#[derive(Debug, thiserror::Error)]
pub enum SignInError {
    #[error("no connector {0}")]
    NotFound(String),
    #[error("the connector is {0}")]
    Unavailable(ConnectorStatus),
    /// It takes a key.
    #[error("this connector doesn't sign in")]
    NotOauth,
    #[error(transparent)]
    Oauth(#[from] OauthError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl SignInError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "connector_not_found",
            Self::Unavailable(_) => "connector_unavailable",
            Self::NotOauth => "invalid_input",
            Self::Oauth(e) => e.code(),
            Self::Store(_) => "internal",
        }
    }
}

/// A sign-in that is waiting for the browser.
pub(super) struct Running {
    serial: u64,
    task: JoinHandle<()>,
}

/// What the waiting task needs, none of it ever written down.
struct Pending {
    listener: CallbackListener,
    redirect: String,
    state: String,
    pkce: Pkce,
    client: Client,
    found: Discovered,
    egress: EgressHttpClient,
}

impl Connectors {
    /// Starts connector `id`'s sign-in: discovers its authorization server,
    /// picks the client (`manual` when the server registers none by itself)
    /// and returns the address to open. One sign-in runs per connector, so
    /// starting again ends the earlier one. The result of the sign-in is the
    /// connector going `active`, or its `error` saying why not.
    pub async fn sign_in_start(
        self: &Arc<Self>,
        id: &str,
        manual: Option<ManualClient>,
    ) -> Result<SignIn, SignInError> {
        let connector = store::connector(&self.db, id)
            .await?
            .ok_or_else(|| SignInError::NotFound(id.into()))?;
        if matches!(
            connector.status,
            ConnectorStatus::Revoking | ConnectorStatus::Revoked
        ) || self.runtime(id).is_blocked()
        {
            return Err(SignInError::Unavailable(connector.status));
        }
        let definition = store::definition(&self.db, &connector.definition_id)
            .await?
            .ok_or_else(|| StoreError::DefinitionNotFound(connector.definition_id.clone()))?;
        // One that sends no key may sign in too, if its service asks for it:
        // it becomes an OAuth connector once the browser has answered.
        let (Auth::Oauth { .. } | Auth::None, Runtime::McpHttp { url, .. }) =
            (&definition.auth, &definition.runtime)
        else {
            return Err(SignInError::NotOauth);
        };
        let resource = Url::parse(url).map_err(|e| OauthError::Discovery(e.to_string()))?;
        // The earlier sign-in's listener is closed before this one binds.
        self.sign_in_cancel(id).await;

        let network = definition.security.network_class;
        let mut rules = store::endpoint_rules(&self.db, id).await?;
        let guard = self.factory.guard(rules.clone());
        let challenge = challenge(&guard, &resource).await?;
        let found = answered(oauth::discover(
            &guard,
            network,
            &resource,
            challenge.as_deref(),
        ))
        .await?;
        // What discovery found is allowed for the rest of this sign-in only.
        rules.extend(found.rules(network)?);
        let egress = EgressHttpClient::new(Arc::new(guard.with_discovery(found.rules(network)?)))
            .map_err(|e| OauthError::Discovery(e.to_string()))?;

        // The port a client was registered for, if it is free.
        let preferred = oauth::registration(&self.db, &found.issuer)
            .await
            .map_err(|e| OauthError::Internal(e.to_string()))?
            .and_then(|registered| Url::parse(&registered.redirect_uri).ok()?.port());
        let listener = CallbackListener::bind_preferring(preferred).await?;
        let redirect = listener.redirect_uri().to_string();
        let client = answered(oauth::choose_client(
            &self.db,
            &*self.secrets,
            &egress,
            &found.metadata,
            &redirect,
            manual,
        ))
        .await?;

        let (pkce, state) = (Pkce::new(), new_state());
        let scope = challenge
            .as_deref()
            .and_then(|c| challenge_param(c, "scope"))
            .filter(|scope| !scope.trim().is_empty())
            .or_else(|| (!found.scopes.is_empty()).then(|| found.scopes.join(" ")));
        let mut authorize = Url::parse(&found.metadata.authorization_endpoint)
            .map_err(|_| OauthError::Discovery("the sign-in address isn't a URL".into()))?;
        {
            let mut query = authorize.query_pairs_mut();
            query
                .append_pair("response_type", "code")
                .append_pair("client_id", &client.client_id)
                .append_pair("redirect_uri", &redirect)
                .append_pair("code_challenge", &pkce.challenge)
                .append_pair("code_challenge_method", "S256")
                .append_pair("state", &state)
                .append_pair("resource", &found.resource);
            if let Some(scope) = &scope {
                query.append_pair("scope", scope);
            }
        }
        let mut origins = Vec::new();
        for endpoint in &found.origins {
            if !origins.contains(&endpoint.origin) {
                origins.push(endpoint.origin.clone());
            }
        }
        let started = SignIn {
            authorize_url: authorize.to_string(),
            issuer: found.issuer.clone(),
            origins,
            expires_at: Utc::now()
                + chrono::Duration::from_std(CALLBACK_DEADLINE).unwrap_or_default(),
        };

        let pending = Pending {
            listener,
            redirect,
            state,
            pkce,
            client,
            found,
            egress,
        };
        let serial = self
            .next_sign_in
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let me = self.clone();
        let connector_id = id.to_string();
        let earlier = {
            // Held until the task is recorded, so it can't finish before then.
            let mut running = self.sign_ins.lock().unwrap();
            let task = tokio::spawn(async move {
                let result = me.finish_sign_in(&connector_id, pending).await;
                if let Err(e) = result {
                    me.sign_in_failed(&connector_id, &e).await;
                }
                let mut running = me.sign_ins.lock().unwrap();
                if running
                    .get(&connector_id)
                    .is_some_and(|r| r.serial == serial)
                {
                    running.remove(&connector_id);
                }
            });
            running.insert(id.to_string(), Running { serial, task })
        };
        // A sign-in that started meanwhile, from another request, is ended:
        // only the one whose address is returned last can finish.
        if let Some(earlier) = earlier {
            earlier.task.abort();
            // Its listener is closed once the task is gone.
            let _ = earlier.task.await;
        }
        Ok(started)
    }

    /// Ends connector `id`'s sign-in, if one is waiting, and closes its
    /// listener. The connector stays as it was.
    pub async fn sign_in_cancel(&self, id: &str) {
        let running = self.sign_ins.lock().unwrap().remove(id);
        if let Some(running) = running {
            running.task.abort();
            // The listener is closed once the task is gone.
            let _ = running.task.await;
        }
    }

    /// The browser's answer, then tokens, then a connector that works. The
    /// browser's page waits until the tokens are kept, so it says how the
    /// sign-in really ended.
    async fn finish_sign_in(&self, id: &str, pending: Pending) -> Result<(), OauthError> {
        let Pending {
            listener,
            redirect,
            state,
            pkce,
            client,
            found,
            egress,
        } = pending;
        let (code, browser) = listener
            .wait(
                &state,
                &found.issuer,
                found.metadata.iss_required(),
                CALLBACK_DEADLINE,
            )
            .await?;
        let kept = self
            .keep_sign_in(id, &code, &redirect, &pkce, &client, &found, &egress)
            .await;
        browser.answer(kept.as_ref().err()).await;
        if kept? {
            // Validating records its own failure on the connector.
            if let Err(e) = self.validate(id).await {
                tracing::warn!("[connectors] {id} signed in but didn't validate: {e}");
            }
        }
        Ok(())
    }

    /// Trades `code` for tokens and keeps them for connector `id`. False when
    /// the connector was revoked or blocked meanwhile, and took nothing.
    #[allow(clippy::too_many_arguments)]
    async fn keep_sign_in(
        &self,
        id: &str,
        code: &str,
        redirect: &str,
        pkce: &Pkce,
        client: &Client,
        found: &Discovered,
        egress: &EgressHttpClient,
    ) -> Result<bool, OauthError> {
        let exchanged = oauth::exchange(
            egress,
            client,
            &found.metadata.token_endpoint,
            code,
            &pkce.verifier,
            redirect,
            &found.resource,
        )
        .await;
        let tokens = match exchanged {
            Ok(tokens) => tokens,
            Err(e) => {
                // A registered client the server won't take a code from, like
                // one kept without the secret it was issued or one the server
                // dropped, is registered anew by the next sign-in.
                if client.kind == RegistrationKind::Dcr {
                    self.forget_client(&found.issuer, &client.client_id).await;
                }
                return Err(e);
            }
        };
        let internal = |e: StoreError| OauthError::Internal(e.to_string());
        // A connector revoked while the browser was open takes nothing.
        let wanted = store::connector(&self.db, id).await.map_err(internal)?;
        let Some(wanted) = wanted.filter(|c| {
            !matches!(
                c.status,
                ConnectorStatus::Revoking | ConnectorStatus::Revoked
            )
        }) else {
            return Ok(false);
        };
        if self.runtime(id).is_blocked() {
            return Ok(false);
        }
        let keyless = matches!(
            store::definition_auth(&self.db, &wanted.definition_id)
                .await
                .map_err(internal)?,
            Some(Auth::None)
        );
        let stored = Stored {
            issuer: found.issuer.clone(),
            token_endpoint: found.metadata.token_endpoint.clone(),
            revocation_endpoint: found.metadata.revocation_endpoint.clone(),
            resource: found.resource.clone(),
            client_id: Some(client.client_id.clone()),
            client_secret_ref: client.secret_ref.clone(),
            client_auth: Some(client.auth),
            tokens,
        };
        oauth::save_tokens(&*self.secrets, id, &stored).map_err(|e| match e {
            CredentialError::StoreUnavailable(cause) => OauthError::StoreUnavailable(cause),
            other => OauthError::Internal(other.to_string()),
        })?;
        if keyless {
            // The person asked for this by signing in, and saw where it goes.
            // Same connector, grants and tool policies; its definition is the
            // one that signs in, confirmed as of now.
            if let Err(e) = store::switch_to_oauth(&self.db, id).await {
                let _ = oauth::delete_tokens(&*self.secrets, id);
                return Err(internal(e));
            }
            // What was open sends no token.
            self.runtime(id).replace(None, ShutdownReason::Idle).await;
        }
        store::set_oauth_issuer(&self.db, id, Some(&found.issuer))
            .await
            .map_err(internal)?;
        store::save_discovered_endpoints(&self.db, id, &found.origins)
            .await
            .map_err(internal)?;
        Ok(true)
    }

    /// Forgets `issuer`'s registered client if it is still `client_id`.
    async fn forget_client(&self, issuer: &str, client_id: &str) {
        let forgotten = match oauth::registration(&self.db, issuer).await {
            Ok(Some(stored)) if stored.client_id == client_id => {
                oauth::forget_registration(&self.db, issuer).await
            }
            Ok(_) => Ok(()),
            Err(e) => Err(e),
        };
        if let Err(e) = forgotten {
            tracing::warn!("[connectors] couldn't forget {issuer}'s client: {e}");
        }
    }

    /// Says on connector `id` why its sign-in didn't finish, keeping its
    /// status: one that works stays usable.
    async fn sign_in_failed(&self, id: &str, why: &OauthError) {
        // The message never holds a token, code or verifier.
        tracing::warn!("[connectors] {id}'s sign-in failed: {}: {why}", why.code());
        let connector = match store::connector(&self.db, id).await {
            Ok(Some(connector)) => connector,
            _ => return,
        };
        if matches!(
            connector.status,
            ConnectorStatus::Revoking | ConnectorStatus::Revoked
        ) {
            return;
        }
        let message = sentence(&why.to_string());
        if let Err(e) = self
            .set_status(&connector, connector.status, Some(&message))
            .await
        {
            tracing::warn!("[connectors] couldn't record {id}'s sign-in failure: {e}");
        }
    }
}

/// `work`, which has [`SERVICE_TIMEOUT`] to finish: a server that never
/// answers ends the sign-in, since nothing else would.
async fn answered<T>(
    work: impl std::future::Future<Output = Result<T, OauthError>>,
) -> Result<T, OauthError> {
    tokio::time::timeout(SERVICE_TIMEOUT, work)
        .await
        .map_err(|_| OauthError::Discovery("the sign-in server didn't answer in time".into()))?
}

/// `text` starting with a capital letter.
fn sentence(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// What the service says to a request with no token: the `WWW-Authenticate`
/// of its 401, which points to its sign-in information.
async fn challenge(guard: &Arc<EgressGuard>, resource: &Url) -> Result<Option<String>, OauthError> {
    let discovery =
        |why: String| OauthError::Discovery(format!("couldn't reach the service: {why}"));
    let egress = EgressHttpClient::new(guard.clone()).map_err(|e| discovery(e.to_string()))?;
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("application/json, text/event-stream"),
    );
    let body = serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
    let response = tokio::time::timeout(
        SERVICE_TIMEOUT,
        egress.send_no_redirects(EgressRequest {
            method: Method::POST,
            url: resource.clone(),
            headers,
            body: Some(Bytes::from(body.to_string())),
            credential: None,
        }),
    )
    .await
    .map_err(|_| discovery("it didn't answer in time".into()))?
    .map_err(|e| discovery(e.to_string()))?;
    if response.status() != StatusCode::UNAUTHORIZED {
        return Ok(None);
    }
    Ok(response
        .headers()
        .get(WWW_AUTHENTICATE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string))
}

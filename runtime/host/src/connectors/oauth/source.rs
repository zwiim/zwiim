//! The credential an OAuth connector sends: its access token, refreshed
//! before it expires and once more when the service refuses it. All of a
//! connector's upstreams share one [`TokenCell`], so a refresh that rotates
//! the refresh token is done once and seen by every request.

use std::sync::Arc;

use async_trait::async_trait;
use chrono::{DateTime, Duration, Utc};
use http::header::AUTHORIZATION;
use tokio::sync::Mutex;

use super::tokens::{load_tokens, refresh, save_tokens, RefreshError, Stored};
use super::Client;
use crate::connectors::credentials::{CredentialError, CredentialSource, SecretStore};
use crate::connectors::egress::{Credential, EgressHttpClient};

/// A token that expires sooner than this is refreshed before it is sent.
const REFRESH_AHEAD: Duration = Duration::seconds(60);

/// A connector's tokens, held where one refresh serves everything using them.
#[derive(Default)]
pub struct TokenCell(Mutex<Cell>);

#[derive(Default)]
struct Cell {
    stored: Option<Stored>,
    /// Refreshed tokens the credential store hasn't taken yet. They are the
    /// only valid ones when the server rotates, so they are kept in memory
    /// and saved again before anything else is sent.
    unsaved: bool,
}

pub struct OauthSource {
    cell: Arc<TokenCell>,
    secrets: Arc<dyn SecretStore>,
    connector_id: String,
    egress: Arc<EgressHttpClient>,
    client: Client,
}

impl OauthSource {
    /// A source for connector `connector_id`'s sign-in with `issuer`, from
    /// what the credential store holds. `egress` must allow the token
    /// endpoint with credentials, and `client` is the one signed in with.
    /// Fails with `NeedsReauth` when nothing was signed in with `issuer`,
    /// and with `StoreUnavailable` when the store won't open.
    pub async fn open(
        cell: Arc<TokenCell>,
        secrets: Arc<dyn SecretStore>,
        connector_id: &str,
        issuer: &str,
        egress: Arc<EgressHttpClient>,
        client: Client,
    ) -> Result<Arc<Self>, CredentialError> {
        {
            let mut state = cell.0.lock().await;
            match &state.stored {
                // Refreshed here and not saved: newer than what is kept.
                Some(stored) if state.unsaved && stored.issuer == issuer => {}
                _ => {
                    state.stored = Some(load_tokens(&*secrets, connector_id, issuer)?);
                    state.unsaved = false;
                }
            }
        }
        Ok(Arc::new(Self {
            cell,
            secrets,
            connector_id: connector_id.to_string(),
            egress,
            client,
        }))
    }

    fn save(&self, state: &mut Cell) -> Result<(), CredentialError> {
        let Some(stored) = &state.stored else {
            return Ok(());
        };
        save_tokens(&*self.secrets, &self.connector_id, stored)?;
        state.unsaved = false;
        Ok(())
    }

    /// Asks the server for new tokens and keeps them. The state is locked,
    /// so a second caller waits for this one and then finds them fresh.
    async fn refresh(&self, state: &mut Cell) -> Result<(), CredentialError> {
        let Some(stored) = state.stored.clone() else {
            return Err(CredentialError::NeedsReauth);
        };
        match refresh(
            &self.egress,
            &self.client,
            &stored.token_endpoint,
            &stored.tokens,
            &stored.resource,
        )
        .await
        {
            Ok(tokens) => {
                state.stored = Some(Stored { tokens, ..stored });
                state.unsaved = true;
                self.save(state)
            }
            Err(RefreshError::Refused) => {
                // Over: nothing here can sign in again.
                state.stored = None;
                Err(CredentialError::NeedsReauth)
            }
            Err(RefreshError::Failed(why)) => Err(CredentialError::Refresh(why)),
        }
    }
}

fn expires_within(at: Option<DateTime<Utc>>, span: Duration) -> bool {
    at.is_some_and(|at| at <= Utc::now() + span)
}

fn header(stored: &Stored) -> Result<Credential, CredentialError> {
    Credential::new(
        AUTHORIZATION,
        &format!("Bearer {}", stored.tokens.access_token),
    )
    .map_err(|_| CredentialError::Invalid("oauth".into()))
}

#[async_trait]
impl CredentialSource for OauthSource {
    async fn current(&self) -> Result<Option<Credential>, CredentialError> {
        let mut state = self.cell.0.lock().await;
        if state.unsaved {
            self.save(&mut state)?;
        }
        let stored = state.stored.as_ref().ok_or(CredentialError::NeedsReauth)?;
        if expires_within(stored.tokens.expires_at, REFRESH_AHEAD) {
            if stored.tokens.refresh_token.is_some() {
                self.refresh(&mut state).await?;
            } else if expires_within(stored.tokens.expires_at, Duration::zero()) {
                return Err(CredentialError::NeedsReauth);
            }
        }
        let stored = state.stored.as_ref().ok_or(CredentialError::NeedsReauth)?;
        header(stored).map(Some)
    }

    async fn refused(&self, sent: &Credential) -> Result<bool, CredentialError> {
        let mut state = self.cell.0.lock().await;
        let Some(stored) = state.stored.as_ref() else {
            return Err(CredentialError::NeedsReauth);
        };
        // Another request already got new tokens.
        if header(stored)? != *sent {
            return Ok(true);
        }
        if stored.tokens.refresh_token.is_none() {
            return Ok(false);
        }
        self.refresh(&mut state).await?;
        Ok(true)
    }

    fn is_keyed(&self) -> bool {
        true
    }
}

#[cfg(test)]
mod tests;

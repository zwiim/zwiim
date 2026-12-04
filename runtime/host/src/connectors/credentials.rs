//! A connector's credentials (design r3 §5.5). Secret values live only in
//! the OS keychain (or a headless Host's opted-in file store), under
//! `connector:<connector id>:<field>`; the database and the definition hold
//! only which header carries them. A store that won't open is an error of
//! its own, never read as "no secret", and nothing falls back to another
//! store.

use std::collections::HashMap;
use std::sync::Arc;
#[cfg(test)]
use std::sync::Mutex;

use async_trait::async_trait;
use http::HeaderName;

use super::definition::{Auth, Placement, StaticField};
use super::egress::Credential;
use super::oauth;
use super::store::CredentialStore;

/// Where secret values are kept. [`Keychain`] in the Host; tests use their own.
pub trait SecretStore: Send + Sync {
    /// `Ok(None)` is "nothing stored"; `Err` is "the store would not open".
    fn get(&self, name: &str) -> Result<Option<String>, String>;
    fn set(&self, name: &str, value: &str) -> Result<(), String>;
    /// Deleting what isn't there is fine.
    fn delete(&self, name: &str) -> Result<(), String>;
    /// Where the values end up, recorded with each connector.
    fn kind(&self) -> CredentialStore;
}

/// The Host's credential store: the OS keychain, or `tokens.json` under
/// `ZWIIM_HOST_KEY_STORE=file`.
pub struct Keychain;

impl SecretStore for Keychain {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        crate::keyring_store::get_secret(name)
    }

    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        crate::keyring_store::set_secret(name, value)
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        crate::keyring_store::delete_secret(name)
    }

    fn kind(&self) -> CredentialStore {
        if crate::keyring_store::uses_file_store() {
            CredentialStore::File
        } else {
            CredentialStore::Keychain
        }
    }
}

/// Secrets in memory, for tests. While `broken` is set every call fails,
/// like a locked keychain.
#[cfg(test)]
#[derive(Default)]
pub(crate) struct MemorySecrets {
    pub(crate) values: Mutex<HashMap<String, String>>,
    pub(crate) broken: std::sync::atomic::AtomicBool,
    /// Report the plaintext file store, as a headless Host would.
    pub(crate) file: std::sync::atomic::AtomicBool,
}

#[cfg(test)]
impl MemorySecrets {
    pub(crate) fn names(&self) -> Vec<String> {
        let mut names: Vec<_> = self.values.lock().unwrap().keys().cloned().collect();
        names.sort();
        names
    }

    fn fail(&self) -> Result<(), String> {
        if self.broken.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("keychain locked".into());
        }
        Ok(())
    }
}

#[cfg(test)]
impl SecretStore for MemorySecrets {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        self.fail()?;
        Ok(self.values.lock().unwrap().get(name).cloned())
    }

    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.fail()?;
        self.values
            .lock()
            .unwrap()
            .insert(name.into(), value.into());
        Ok(())
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        self.fail()?;
        self.values.lock().unwrap().remove(name);
        Ok(())
    }

    fn kind(&self) -> CredentialStore {
        if self.file.load(std::sync::atomic::Ordering::SeqCst) {
            CredentialStore::File
        } else {
            CredentialStore::Keychain
        }
    }
}

/// Never carries a secret value.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum CredentialError {
    #[error("no value for credential {0:?}")]
    Missing(String),
    #[error("{0:?} isn't a credential this connector takes")]
    Unknown(String),
    #[error("the value for credential {0:?} can't be sent in a header")]
    Invalid(String),
    #[error("the credential store is unavailable: {0}")]
    StoreUnavailable(String),
    /// A sign-in that can't go on: no tokens, an issuer other than the one
    /// signed in with, or a refresh the server refused.
    #[error("Sign in again")]
    NeedsReauth,
    /// A refresh that couldn't be tried or finished, with the tokens kept.
    #[error("couldn't refresh the sign-in: {0}")]
    Refresh(String),
}

impl CredentialError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Missing(_) => "credential_missing",
            Self::Unknown(_) | Self::Invalid(_) => "invalid_credential",
            Self::StoreUnavailable(_) => "credential_store_unavailable",
            Self::NeedsReauth => "needs_reauth",
            Self::Refresh(_) => "credential_refresh_failed",
        }
    }
}

pub(super) fn secret_name(connector_id: &str, field: &str) -> String {
    format!("connector:{connector_id}:{field}")
}

/// The credential for each request a connector sends. A static key is the
/// same every time; an OAuth token may need refreshing first.
#[async_trait]
pub trait CredentialSource: Send + Sync {
    /// The header for the next request, refreshed first when it expires
    /// within 60 s. `None` when the connector sends none.
    async fn current(&self) -> Result<Option<Credential>, CredentialError>;

    /// The service refused `sent` (a 401). Refreshes once: `Ok(true)` means
    /// [`Self::current`] now has something better to send, `Ok(false)` that
    /// nothing is better.
    async fn refused(&self, sent: &Credential) -> Result<bool, CredentialError>;

    /// Whether requests carry a credential at all.
    fn is_keyed(&self) -> bool;
}

/// A key the user entered, or none.
pub struct StaticSource(Option<Credential>);

impl StaticSource {
    pub fn shared(credential: Option<Credential>) -> Arc<dyn CredentialSource> {
        Arc::new(Self(credential))
    }
}

#[async_trait]
impl CredentialSource for StaticSource {
    async fn current(&self) -> Result<Option<Credential>, CredentialError> {
        Ok(self.0.clone())
    }

    async fn refused(&self, _sent: &Credential) -> Result<bool, CredentialError> {
        Ok(false)
    }

    fn is_keyed(&self) -> bool {
        self.0.is_some()
    }
}

fn fields(auth: &Auth) -> &[StaticField] {
    match auth {
        Auth::Static { fields } => fields,
        Auth::None | Auth::Oauth { .. } => &[],
    }
}

fn header(field: &StaticField, value: &str) -> Result<Credential, CredentialError> {
    let invalid = || CredentialError::Invalid(field.name.clone());
    let (Some(name), Some(format)) = (&field.header, &field.format) else {
        return Err(invalid());
    };
    let name = HeaderName::try_from(name.as_str()).map_err(|_| invalid())?;
    Credential::new(name, &format.replacen("{}", value, 1)).map_err(|_| invalid())
}

/// Whether `value` can be what `field` carries: a header value, or an
/// environment variable of a local server's child.
fn fits(field: &StaticField, value: &str) -> Result<(), CredentialError> {
    match field.placement {
        Placement::Header => header(field, value).map(drop),
        Placement::Env if !value.contains('\0') => Ok(()),
        Placement::Env => Err(CredentialError::Invalid(field.name.clone())),
    }
}

/// Stores the values the user entered for `auth`'s fields. Every value is
/// checked before anything is written; a field left out, an extra one or a
/// value that can't go in a header stores nothing.
pub fn save_secrets(
    store: &dyn SecretStore,
    connector_id: &str,
    auth: &Auth,
    values: &HashMap<String, String>,
) -> Result<(), CredentialError> {
    for (field, value) in checked(auth, values)? {
        store
            .set(&secret_name(connector_id, &field.name), value)
            .map_err(CredentialError::StoreUnavailable)?;
    }
    Ok(())
}

/// Replaces the one value of `auth`'s field `field`, and leaves the others as
/// they are. A field `auth` hasn't or a value that doesn't fit stores nothing.
pub fn save_secret(
    store: &dyn SecretStore,
    connector_id: &str,
    auth: &Auth,
    field: &str,
    value: &str,
) -> Result<(), CredentialError> {
    let field = fields(auth)
        .iter()
        .find(|f| f.name == field)
        .ok_or_else(|| CredentialError::Unknown(field.into()))?;
    let value = value.trim();
    if value.is_empty() {
        return Err(CredentialError::Missing(field.name.clone()));
    }
    fits(field, value)?;
    store
        .set(&secret_name(connector_id, &field.name), value)
        .map_err(CredentialError::StoreUnavailable)
}

/// Whether [`save_secrets`] would take `values` for `auth`, without storing
/// anything.
pub fn check_secrets(auth: &Auth, values: &HashMap<String, String>) -> Result<(), CredentialError> {
    checked(auth, values).map(drop)
}

fn checked<'a>(
    auth: &'a Auth,
    values: &'a HashMap<String, String>,
) -> Result<Vec<(&'a StaticField, &'a str)>, CredentialError> {
    let fields = fields(auth);
    if let Some(extra) = values
        .keys()
        .find(|k| !fields.iter().any(|f| &f.name == *k))
    {
        return Err(CredentialError::Unknown(extra.clone()));
    }
    let mut checked = Vec::new();
    for field in fields {
        let value = values
            .get(&field.name)
            .map(|v| v.trim())
            .filter(|v| !v.is_empty())
            .ok_or_else(|| CredentialError::Missing(field.name.clone()))?;
        fits(field, value)?;
        checked.push((field, value));
    }
    Ok(checked)
}

/// The credential to send to the connector's credentialed endpoints, or
/// `None` when it needs none. Egress sends it only to those endpoints.
pub fn credential(
    store: &dyn SecretStore,
    connector_id: &str,
    auth: &Auth,
) -> Result<Option<Credential>, CredentialError> {
    // Environment fields go to a local server's child, not onto a request.
    let Some(field) = fields(auth)
        .iter()
        .find(|f| f.placement == Placement::Header)
    else {
        return Ok(None);
    };
    let value = store
        .get(&secret_name(connector_id, &field.name))
        .map_err(CredentialError::StoreUnavailable)?
        .ok_or_else(|| CredentialError::Missing(field.name.clone()))?;
    header(field, &value).map(Some)
}

/// A local server's secrets as its child's environment: each `env` field's
/// variable name and the value stored for it. A header field is left out, as
/// [`credential`] leaves out an `env` one.
pub fn env_secrets(
    store: &dyn SecretStore,
    connector_id: &str,
    auth: &Auth,
) -> Result<Vec<(String, String)>, CredentialError> {
    let mut env = Vec::new();
    for field in fields(auth) {
        let (Placement::Env, Some(name)) = (field.placement, &field.env) else {
            continue;
        };
        let value = store
            .get(&secret_name(connector_id, &field.name))
            .map_err(CredentialError::StoreUnavailable)?
            .ok_or_else(|| CredentialError::Missing(field.name.clone()))?;
        env.push((name.clone(), value));
    }
    Ok(env)
}

/// Deletes every stored value of `auth`'s fields; a value already gone is
/// fine, so revocation can run this step again.
pub fn delete_secrets(
    store: &dyn SecretStore,
    connector_id: &str,
    auth: &Auth,
) -> Result<(), CredentialError> {
    for field in fields(auth) {
        store
            .delete(&secret_name(connector_id, &field.name))
            .map_err(CredentialError::StoreUnavailable)?;
    }
    if let Auth::Oauth { .. } = auth {
        oauth::delete_tokens(store, connector_id)?;
    }
    Ok(())
}

/// `text` with this connector's own secret values replaced, for errors and
/// logs that may echo what a service was sent. Best effort: a store that
/// won't open leaves the text as it is.
pub fn redact(store: &dyn SecretStore, connector_id: &str, auth: &Auth, text: &str) -> String {
    let mut text = text.to_string();
    for field in fields(auth) {
        if let Ok(Some(value)) = store.get(&secret_name(connector_id, &field.name)) {
            if !value.is_empty() {
                text = text.replace(&value, "[redacted]");
            }
        }
    }
    if let Auth::Oauth { .. } = auth {
        for token in oauth::token_values(store, connector_id) {
            text = text.replace(&token, "[redacted]");
        }
    }
    text
}

#[cfg(test)]
mod tests;

//! OAuth for remote connectors (design r3 §5.7): Authorization Code with
//! PKCE `S256`, against whatever authorization server the service points to.
//! Every HTTP request goes through the egress client; the one thing here that
//! listens is the one-shot callback on loopback.

mod callback;
mod client;
mod discovery;
mod metadata;
mod pkce;
mod registration;
mod source;
mod tokens;

pub use callback::{Browser, CallbackListener, CALLBACK_DEADLINE, CALLBACK_PATH};
pub use client::{
    choose_client, secret_name, signed_in_client, Client, ClientAuth, ManualClient, CIMD_CLIENT_ID,
};
pub use discovery::{discover, Discovered};
pub use metadata::{
    challenge_param, issuers_match, resource_metadata_candidates, resource_metadata_url,
    server_metadata_candidates, ResourceMetadata, ServerMetadata,
};
pub use pkce::{new_state, Pkce};
pub use registration::{
    forget_client_registration, forget_registration, registration, save_registration, Registration,
    RegistrationKind,
};
pub use source::{OauthSource, TokenCell};
pub(crate) use tokens::token_values;
pub use tokens::{
    delete_tokens, exchange, load_tokens, refresh, revoke, save_tokens, RefreshError, Stored,
    Tokens,
};

/// Why a sign-in step failed. `code()` is the stable name clients see; the
/// message is plain English for the person signing in and never holds a
/// token, code or verifier.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum OauthError {
    #[error(
        "the service's sign-in server doesn't support PKCE with S256, so Zwiim won't sign in to it"
    )]
    NoS256,
    #[error("the browser's answer didn't match this sign-in")]
    State,
    #[error("{0}")]
    Issuer(String),
    /// The person said no in the browser, or the server did.
    #[error("the sign-in was denied")]
    Denied,
    #[error("the sign-in wasn't finished in time")]
    Timeout,
    #[error("this sign-in server doesn't register apps by itself; enter a client ID")]
    ClientNeeded,
    #[error("{0}")]
    Token(String),
    /// The token endpoint said no to the client or the code, as opposed to
    /// not answering: the client may be one the server no longer takes.
    #[error("{0}")]
    TokenRefused(String),
    #[error("{0}")]
    Discovery(String),
    #[error("the credential store is unavailable: {0}")]
    StoreUnavailable(String),
    #[error("{0}")]
    Internal(String),
}

impl OauthError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NoS256 => "oauth_no_s256",
            Self::State => "oauth_state",
            Self::Issuer(_) => "oauth_issuer",
            Self::Denied => "oauth_denied",
            Self::Timeout => "oauth_timeout",
            Self::ClientNeeded => "oauth_client_needed",
            Self::Token(_) | Self::TokenRefused(_) => "oauth_token",
            Self::Discovery(_) => "oauth_discovery",
            Self::StoreUnavailable(_) => "credential_store_unavailable",
            Self::Internal(_) => "internal",
        }
    }
}

#[cfg(test)]
pub(crate) mod support;
#[cfg(test)]
mod tests;

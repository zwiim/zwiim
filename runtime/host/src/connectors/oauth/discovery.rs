//! Finds the authorization server of a service that wants a sign-in (design
//! r3 §5.7 step 1): the protected-resource metadata its 401 points to, or the
//! well-known addresses when it points nowhere, then the authorization
//! server's own metadata. Every fetch is an uncredentialed GET through
//! egress, which follows only redirects to origins found so far.

use serde::de::DeserializeOwned;
use url::Url;

use super::{
    resource_metadata_candidates, resource_metadata_url, server_metadata_candidates, OauthError,
    ResourceMetadata, ServerMetadata,
};
use crate::connectors::definition::{Endpoint, Purpose};
use crate::connectors::egress::{EgressGuard, EgressHttpClient, EndpointRule, NetworkClass};

/// The most a metadata document may be.
const MAX_METADATA_BYTES: usize = 64 * 1024;

/// What discovery found, for the sign-in to use and the person to see.
#[derive(Clone, Debug)]
pub struct Discovered {
    pub issuer: String,
    /// The `resource` (RFC 8707) tokens are asked for.
    pub resource: String,
    pub metadata: ServerMetadata,
    /// The scopes the resource lists, if it lists any.
    pub scopes: Vec<String>,
    /// Every origin the sign-in will contact, with its purpose. The person
    /// sees these before the browser opens; they are saved once it succeeds.
    pub origins: Vec<Endpoint>,
}

impl Discovered {
    /// The origins as egress rules, in `network`'s class, for a guard that
    /// the rest of the sign-in uses ([`EgressGuard::with_discovery`]).
    pub fn rules(&self, network: NetworkClass) -> Result<Vec<EndpointRule>, OauthError> {
        self.origins
            .iter()
            .map(|e| rule(&e.origin, e.credentials, network))
            .collect()
    }
}

/// Discovers the authorization server for the MCP server at `resource`.
/// `challenge` is the `WWW-Authenticate` of its 401, if there was one.
/// `guard` holds the connector's rules, and `network` is their class.
pub async fn discover(
    guard: &EgressGuard,
    network: NetworkClass,
    resource: &Url,
    challenge: Option<&str>,
) -> Result<Discovered, OauthError> {
    let mut found = Vec::new();
    let mut origins: Vec<Endpoint> = Vec::new();

    let mut candidates = Vec::new();
    candidates.extend(challenge.and_then(resource_metadata_url));
    candidates.extend(resource_metadata_candidates(resource));
    let mut protected: Option<ResourceMetadata> = None;
    for candidate in candidates {
        if let Some(meta) = fetch::<ResourceMetadata>(guard, network, &mut found, &candidate).await
        {
            let same =
                Url::parse(&meta.resource).is_ok_and(|url| url.origin() == resource.origin());
            if !same {
                return Err(OauthError::Discovery(
                    "the service's sign-in information is about another server".into(),
                ));
            }
            origins.push(listed(&candidate, Purpose::OauthMetadata, false));
            protected = Some(meta);
            break;
        }
    }
    // A service with no protected-resource metadata is its own
    // authorization server (MCP 2025-03-26).
    let issuers = match &protected {
        Some(meta) if !meta.authorization_servers.is_empty() => meta.authorization_servers.clone(),
        Some(_) => {
            return Err(OauthError::Discovery(
                "the service doesn't name a sign-in server".into(),
            ))
        }
        None => vec![resource.origin().ascii_serialization()],
    };

    for issuer in &issuers {
        let Ok(issuer_url) = Url::parse(issuer) else {
            continue;
        };
        for candidate in server_metadata_candidates(&issuer_url) {
            let Some(metadata) =
                fetch::<ServerMetadata>(guard, network, &mut found, &candidate).await
            else {
                continue;
            };
            metadata.check(issuer)?;
            origins.push(listed(&candidate, Purpose::OauthMetadata, false));
            origins.push(listed_str(
                &metadata.authorization_endpoint,
                Purpose::Authorize,
                false,
            ));
            origins.push(listed_str(
                &metadata.token_endpoint,
                Purpose::OauthToken,
                true,
            ));
            if let Some(endpoint) = &metadata.registration_endpoint {
                origins.push(listed_str(endpoint, Purpose::OauthMetadata, false));
            }
            // Where the tokens are revoked at the end: it takes the client's
            // own credentials, like the token endpoint.
            if let Some(endpoint) = &metadata.revocation_endpoint {
                origins.push(listed_str(endpoint, Purpose::OauthToken, true));
            }
            let mut seen = Vec::new();
            origins.retain(|e| {
                let key = (e.origin.clone(), e.purpose);
                !seen.contains(&key) && {
                    seen.push(key);
                    true
                }
            });
            let scopes = protected
                .as_ref()
                .map(|meta| meta.scopes_supported.clone())
                .filter(|scopes| !scopes.is_empty())
                .unwrap_or_else(|| metadata.scopes_supported.clone());
            return Ok(Discovered {
                // The spelling the server uses for itself, which its `iss`
                // and its registered clients go by.
                issuer: metadata.issuer.clone(),
                resource: protected
                    .map(|meta| meta.resource)
                    .unwrap_or_else(|| resource.to_string()),
                metadata,
                scopes,
                origins,
            });
        }
    }
    Err(OauthError::Discovery(
        "couldn't find the service's sign-in server".into(),
    ))
}

/// GETs `url` and reads it as `T`. Anything that goes wrong, including a
/// refused redirect, means this isn't the place, so the next candidate is
/// tried. `found` collects the origins of the candidates reached so far, so
/// a redirect between them is allowed.
async fn fetch<T: DeserializeOwned>(
    guard: &EgressGuard,
    network: NetworkClass,
    found: &mut Vec<EndpointRule>,
    url: &Url,
) -> Option<T> {
    let rule = rule(&url.origin().ascii_serialization(), false, network).ok()?;
    found.push(rule);
    let client =
        EgressHttpClient::new(std::sync::Arc::new(guard.with_discovery(found.clone()))).ok()?;
    let response = client.discover(url.clone()).await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body = response.bytes_up_to(MAX_METADATA_BYTES).await.ok()?;
    serde_json::from_slice(&body).ok()
}

fn rule(
    origin: &str,
    credentials: bool,
    network: NetworkClass,
) -> Result<EndpointRule, OauthError> {
    EndpointRule::new(origin, credentials, network)
        .map_err(|e| OauthError::Discovery(format!("the sign-in server's address is refused: {e}")))
}

fn listed(url: &Url, purpose: Purpose, credentials: bool) -> Endpoint {
    Endpoint {
        origin: url.origin().ascii_serialization(),
        purpose,
        credentials,
    }
}

fn listed_str(url: &str, purpose: Purpose, credentials: bool) -> Endpoint {
    // `check` has accepted these as URLs.
    let origin = Url::parse(url)
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_default();
    Endpoint {
        origin,
        purpose,
        credentials,
    }
}

#[cfg(test)]
mod tests;

//! What a service and its authorization server say about themselves:
//! protected-resource metadata (RFC 9728), authorization-server metadata
//! (RFC 8414, or OpenID's equivalent) and the `WWW-Authenticate` challenge
//! that points to them. Parsing and checking only; fetching goes through
//! egress.

use std::net::IpAddr;

use serde::Deserialize;
use url::{Host, Url};

use super::OauthError;

/// Whether `a` and `b` name the same authorization server: compared as
/// parsed URLs, so the spelling of scheme, host or default port doesn't
/// matter, with one trailing `/` either way, as the MCP SDK's `issuersMatch`
/// does. Servers often advertise one spelling and answer with the other.
pub fn issuers_match(a: &str, b: &str) -> bool {
    let parsed = |s: &str| Url::parse(s).map_or_else(|_| s.to_string(), String::from);
    let (a, b) = (parsed(a), parsed(b));
    a == b || a.strip_suffix('/') == Some(b.as_str()) || b.strip_suffix('/') == Some(a.as_str())
}

/// RFC 9728: which authorization servers a resource accepts tokens from.
#[derive(Clone, Debug, Deserialize)]
pub struct ResourceMetadata {
    pub resource: String,
    #[serde(default)]
    pub authorization_servers: Vec<String>,
    #[serde(default)]
    pub scopes_supported: Vec<String>,
}

/// RFC 8414: an authorization server's endpoints and abilities.
#[derive(Clone, Debug, Deserialize)]
pub struct ServerMetadata {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    #[serde(default)]
    pub registration_endpoint: Option<String>,
    #[serde(default)]
    pub revocation_endpoint: Option<String>,
    #[serde(default)]
    pub code_challenge_methods_supported: Vec<String>,
    #[serde(default)]
    pub token_endpoint_auth_methods_supported: Vec<String>,
    #[serde(default)]
    pub client_id_metadata_document_supported: Option<bool>,
    #[serde(default)]
    pub authorization_response_iss_parameter_supported: Option<bool>,
    #[serde(default)]
    pub scopes_supported: Vec<String>,
}

impl ServerMetadata {
    /// Refuses metadata that can't be signed in with: an `issuer` other than
    /// the one it was looked up for (RFC 8414 §3.3, so a server can't hand
    /// over someone else's metadata), no `S256`, or an endpoint that isn't
    /// https. A loopback address may use http, for a server on the user's own
    /// machine.
    pub fn check(&self, expected_issuer: &str) -> Result<(), OauthError> {
        if !issuers_match(&self.issuer, expected_issuer) {
            return Err(OauthError::Issuer(format!(
                "the sign-in server says it is {}, not {expected_issuer}",
                self.issuer
            )));
        }
        if !self
            .code_challenge_methods_supported
            .iter()
            .any(|method| method == "S256")
        {
            return Err(OauthError::NoS256);
        }
        let endpoints = [
            ("issuer", Some(&self.issuer)),
            ("authorization endpoint", Some(&self.authorization_endpoint)),
            ("token endpoint", Some(&self.token_endpoint)),
            ("registration endpoint", self.registration_endpoint.as_ref()),
            ("revocation endpoint", self.revocation_endpoint.as_ref()),
        ];
        for (name, endpoint) in endpoints {
            let Some(endpoint) = endpoint else { continue };
            if !secure(endpoint) {
                return Err(OauthError::Discovery(format!(
                    "the sign-in server's {name} isn't an https address"
                )));
            }
        }
        Ok(())
    }

    /// Whether the callback must carry `iss` (RFC 9207).
    pub fn iss_required(&self) -> bool {
        self.authorization_response_iss_parameter_supported == Some(true)
    }
}

/// Whether `url` is https, or http to a loopback address.
fn secure(url: &str) -> bool {
    let Ok(url) = Url::parse(url) else {
        return false;
    };
    match (url.scheme(), url.host()) {
        ("https", Some(_)) => true,
        ("http", Some(Host::Ipv4(ip))) => IpAddr::V4(ip).is_loopback(),
        ("http", Some(Host::Ipv6(ip))) => IpAddr::V6(ip).is_loopback(),
        _ => false,
    }
}

/// The value of parameter `name` in a `WWW-Authenticate` header, if any
/// challenge in it has one. Values may be quoted (with `\` escapes) or bare;
/// names are matched without regard to case.
pub fn challenge_param(challenge: &str, name: &str) -> Option<String> {
    let bytes = challenge.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        // A parameter starts after whitespace or a comma.
        while i < bytes.len() && (bytes[i] == b',' || bytes[i].is_ascii_whitespace()) {
            i += 1;
        }
        let start = i;
        while i < bytes.len() && !matches!(bytes[i], b'=' | b',' | b' ' | b'\t') {
            i += 1;
        }
        let key = &challenge[start..i];
        // `Bearer resource_metadata=...`: the scheme is followed by a space,
        // so a bare word is a scheme and the next word starts a parameter.
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        let value = if bytes.get(i) == Some(&b'"') {
            i += 1;
            let mut value = String::new();
            while i < bytes.len() && bytes[i] != b'"' {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    i += 1;
                }
                let ch = challenge[i..].chars().next()?;
                value.push(ch);
                i += ch.len_utf8();
            }
            i += 1;
            value
        } else {
            let start = i;
            while i < bytes.len() && bytes[i] != b',' && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            challenge[start..i].to_string()
        };
        if key.eq_ignore_ascii_case(name) {
            return Some(value);
        }
    }
    None
}

/// The `resource_metadata` URL a 401 challenge points to.
pub fn resource_metadata_url(challenge: &str) -> Option<Url> {
    let url = Url::parse(&challenge_param(challenge, "resource_metadata")?).ok()?;
    matches!(url.scheme(), "http" | "https").then_some(url)
}

/// Where protected-resource metadata may be for `resource`, when its 401
/// named no URL: the well-known path with the resource's path added, then
/// at the origin's root.
pub fn resource_metadata_candidates(resource: &Url) -> Vec<Url> {
    let mut urls = Vec::new();
    let path = resource.path().trim_end_matches('/');
    if !path.is_empty() {
        urls.push(well_known(resource, "oauth-protected-resource", path));
    }
    urls.push(well_known(resource, "oauth-protected-resource", ""));
    urls
}

/// Where the metadata of the authorization server `issuer` may be, in the
/// order to try: RFC 8414, then OpenID Connect discovery, each with the
/// issuer's path inserted after `/.well-known/`, and OpenID's appended form.
pub fn server_metadata_candidates(issuer: &Url) -> Vec<Url> {
    let path = issuer.path().trim_end_matches('/');
    let mut urls = vec![well_known(issuer, "oauth-authorization-server", path)];
    urls.push(well_known(issuer, "openid-configuration", path));
    if !path.is_empty() {
        let mut appended = issuer.clone();
        appended.set_path(&format!("{path}/.well-known/openid-configuration"));
        urls.push(appended);
    }
    urls
}

fn well_known(base: &Url, name: &str, path: &str) -> Url {
    let mut url = base.clone();
    url.set_path(&format!("/.well-known/{name}{path}"));
    url.set_query(None);
    url.set_fragment(None);
    url
}

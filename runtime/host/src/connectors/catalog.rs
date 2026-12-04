//! The built-in catalog: services Zwiim knows by name, so adding one doesn't
//! mean knowing its address (design r3 §4.5). It ships inside the Host as
//! `catalog.json`; there are no remote updates.
//!
//! A client names an entry by id and never sends the address, so only the
//! Host builds a `catalog_verified` definition (design r3 §5.1).

use std::sync::OnceLock;

use chrono::{DateTime, Utc};
use serde::Deserialize;
use url::Url;

use super::definition::{
    oauth_auth, static_auth, Auth, ConnectorDefinition, DefinitionError, Display, Endpoint,
    Purpose, Runtime, Security, Source, SourceKind, Trust, ZCD_VERSION,
};
use super::egress::NetworkClass;

const FILE: &str = include_str!("catalog.json");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    entries: Vec<CatalogEntry>,
}

/// One service in the catalog.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogEntry {
    /// Stable, lowercase: `linear`.
    pub id: String,
    pub name: String,
    /// One plain line on what an agent can do with it.
    pub description: String,
    pub url: String,
    pub auth: CatalogAuth,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum CatalogAuth {
    /// A sign-in in the browser.
    Oauth,
    None,
    /// A key the user pastes in. `format` holds `{}` where the key goes.
    Key {
        header: String,
        format: String,
        /// Where to get one, in a few words.
        hint: String,
        hint_url: Option<String>,
    },
}

/// Every entry, in the order they are shown.
pub fn entries() -> &'static [CatalogEntry] {
    static ENTRIES: OnceLock<Vec<CatalogEntry>> = OnceLock::new();
    ENTRIES.get_or_init(|| {
        serde_json::from_str::<File>(FILE)
            .expect("catalog.json is valid")
            .entries
    })
}

pub fn entry(id: &str) -> Option<&'static CatalogEntry> {
    entries().iter().find(|e| e.id == id)
}

impl CatalogEntry {
    /// A new definition for this entry. Each connector gets its own, so a
    /// second account of the same service shares nothing with the first:
    /// its id is the entry's id and a random suffix.
    pub fn definition(&self, now: DateTime<Utc>) -> Result<ConnectorDefinition, DefinitionError> {
        let url = Url::parse(&self.url)
            .map_err(|_| DefinitionError::Invalid(format!("{}: the URL isn't a URL", self.id)))?;
        let (auth, credentials) = match &self.auth {
            CatalogAuth::None => (Auth::None, false),
            CatalogAuth::Oauth => (oauth_auth(), true),
            CatalogAuth::Key { header, format, .. } => (static_auth(header, format), true),
        };
        let definition = ConnectorDefinition {
            zcd_version: ZCD_VERSION,
            id: format!("{}_{}", self.id, uuid::Uuid::new_v4().simple()),
            version: "1".into(),
            display: Display {
                name: self.name.clone(),
                description: Some(self.description.clone()),
                icon: None,
            },
            publisher: None,
            trust: Trust::CatalogVerified,
            runtime: Runtime::McpHttp {
                url: url.to_string(),
                protocol: None,
            },
            auth,
            security: Security {
                endpoints: vec![Endpoint {
                    origin: url.origin().ascii_serialization(),
                    purpose: Purpose::Mcp,
                    credentials,
                }],
                filesystem: Vec::new(),
                network_class: NetworkClass::Public,
            },
            source: Source {
                kind: SourceKind::Catalog,
                reference: Some(self.id.clone()),
                imported_at: now,
            },
        };
        definition.validate()?;
        Ok(definition)
    }
}

#[cfg(test)]
mod tests;
